import { createHash } from "node:crypto";
import {
  ARCHITECTURE,
  ArchitectureFacts,
  ArchitectureProposal,
  ArchitectureRequest,
  ArchitectureSnapshot,
  ArchitectureVerificationReceipt,
  GitameshError,
  architectureEventType,
  pathLockConflict,
  resourceConflict,
  type ArchitectureAction,
  type ArchitectureEvent,
  type ArchitectureLifecycleState,
  type ArchitectureProvider,
  type EventEnvelope,
  type PathLock,
  type Repository,
  type Task,
} from "@gitamesh/protocol";
import {
  CoordinationEngine,
  canonicalizePathGlob,
  currentProgressAttempt,
  pathGlobsOverlap,
  type StorageAdapter,
} from "@gitamesh/core";

export type ArchitectureRole = "author" | "independent";

const PROBLEM_BASE = "https://gitamesh.dev/problems";
const REVISION_RE = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const WORKFLOW_ID = "wf_architecture";

function archError(slug: string, title: string, status: number, detail: string, extensions?: Record<string, unknown>): GitameshError {
  return new GitameshError({
    type: `${PROBLEM_BASE}/${slug}`,
    title,
    status,
    detail,
    ...(extensions ? { extensions } : {}),
  });
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

export function sha256(value: unknown): string {
  const input = typeof value === "string" ? value : canonicalJson(value);
  return createHash("sha256").update(input, "utf8").digest("hex");
}

function isActivePathLock(lock: PathLock, nowIso: string): boolean {
  return lock.released_at === null && lock.expires_at > nowIso;
}

export interface ProjectedArchitecture {
  snapshots: ArchitectureSnapshot[];
  latest: ArchitectureSnapshot | null;
  baseline: ArchitectureSnapshot | null;
  stale: string[];
  proposals: ArchitectureProposal[];
  receipts: ArchitectureVerificationReceipt[];
  resolved: string[];
  reopened: string[];
  lifecycle: Record<string, ArchitectureLifecycleState>;
  eventsCount: number;
}

/**
 * Pure, idempotent, replay-safe projection over existing GitaMesh events for a
 * repository. Duplicate event deliveries (same event_id or duplicate digests)
 * change neither artifacts nor proposals nor receipts.
 */
export function project(events: readonly EventEnvelope[]): ProjectedArchitecture {
  const seenEventIds = new Set<string>();
  const snapshotsByKey = new Map<string, ArchitectureSnapshot>();
  const snapshotsByDigest = new Map<string, ArchitectureSnapshot>();
  const snapshots: ArchitectureSnapshot[] = [];
  const staleSet = new Set<string>();
  const proposalsByDigest = new Map<string, ArchitectureProposal>();
  const proposals: ArchitectureProposal[] = [];
  const receiptsByAttempt = new Map<string, ArchitectureVerificationReceipt>();
  const receipts: ArchitectureVerificationReceipt[] = [];
  const resolvedSet = new Set<string>();
  const reopenedSet = new Set<string>();
  const lifecycle: Record<string, ArchitectureLifecycleState> = {};

  let latest: ArchitectureSnapshot | null = null;
  let baseline: ArchitectureSnapshot | null = null;
  let eventsCount = 0;

  for (const event of events) {
    if (!event.event_type.startsWith("architecture.")) continue;
    if (seenEventIds.has(event.event_id)) continue;
    seenEventIds.add(event.event_id);
    eventsCount += 1;

    const payload = event.payload ?? {};

    switch (event.event_type) {
      case architectureEventType("snapshot.created"): {
        const parsed = ArchitectureSnapshot.safeParse(payload.snapshot);
        if (!parsed.success) break;
        const snap = parsed.data;
        const key = `${snap.artifactDigest}:${snap.attemptId}`;
        if (!snapshotsByKey.has(key)) {
          snapshotsByKey.set(key, snap);
          snapshots.push(snap);
        }
        snapshotsByDigest.set(snap.artifactDigest, snapshotsByKey.get(key)!);
        latest = snapshotsByKey.get(key)!;
        for (const f of snap.findings) {
          if (!lifecycle[f.id] || lifecycle[f.id] === "DISCOVERED") {
            lifecycle[f.id] = "DIAGNOSED";
          }
        }
        break;
      }
      case architectureEventType("snapshot.invalidated"): {
        const digest = payload.snapshotDigest;
        if (typeof digest === "string") {
          staleSet.add(digest);
          const snap = snapshotsByDigest.get(digest);
          if (snap) {
            for (const f of snap.findings) {
              if (lifecycle[f.id] !== "RESOLVED") {
                lifecycle[f.id] = "STALE";
              }
            }
          }
        }
        break;
      }
      case architectureEventType("finding.detected"): {
        const findingId = payload.findingId;
        if (typeof findingId === "string") {
          resolvedSet.delete(findingId);
          lifecycle[findingId] = "DIAGNOSED";
        }
        break;
      }
      case architectureEventType("finding.updated"): {
        const findingId = payload.findingId;
        if (typeof findingId === "string" && lifecycle[findingId] !== "PROPOSED") {
          lifecycle[findingId] = "DIAGNOSED";
        }
        break;
      }
      case architectureEventType("finding.resolved"): {
        const findingId = payload.findingId;
        if (typeof findingId === "string") {
          resolvedSet.add(findingId);
          reopenedSet.delete(findingId);
          lifecycle[findingId] = "RESOLVED";
        }
        break;
      }
      case architectureEventType("finding.reopened"): {
        const findingId = payload.findingId;
        if (typeof findingId === "string") {
          resolvedSet.delete(findingId);
          reopenedSet.add(findingId);
          lifecycle[findingId] = "REOPENED";
        }
        break;
      }
      case architectureEventType("remediation.proposed"): {
        const parsed = ArchitectureProposal.safeParse(payload.proposal);
        if (!parsed.success) break;
        const proposal = parsed.data;
        if (!proposalsByDigest.has(proposal.contractDigest)) {
          proposalsByDigest.set(proposal.contractDigest, proposal);
          proposals.push(proposal);
        }
        lifecycle[proposal.findingId] = "PROPOSED";
        break;
      }
      case architectureEventType("remediation.approved"): {
        const findingId = payload.findingId;
        if (typeof findingId === "string") {
          lifecycle[findingId] = "APPROVED";
        }
        break;
      }
      case architectureEventType("verification.completed"): {
        const parsed = ArchitectureVerificationReceipt.safeParse(payload.receipt);
        if (!parsed.success) break;
        const receipt = parsed.data;
        if (!receiptsByAttempt.has(receipt.attemptId)) {
          receiptsByAttempt.set(receipt.attemptId, receipt);
          receipts.push(receipt);
        }
        if (receipt.verdict === "verified") {
          const verifiedSnap =
            snapshotsByKey.get(`${receipt.verifiedSnapshot}:${receipt.attemptId}`) ??
            snapshotsByDigest.get(receipt.verifiedSnapshot);
          if (verifiedSnap) baseline = verifiedSnap;
        }
        for (const id of receipt.resolvedFindingIds) {
          resolvedSet.add(id);
          reopenedSet.delete(id);
          lifecycle[id] = "RESOLVED";
        }
        for (const id of receipt.reopenedFindingIds) {
          resolvedSet.delete(id);
          reopenedSet.add(id);
          lifecycle[id] = "REOPENED";
        }
        break;
      }
      default:
        break;
    }
  }

  return {
    snapshots,
    latest,
    baseline,
    stale: [...staleSet],
    proposals,
    receipts,
    resolved: [...resolvedSet],
    reopened: [...reopenedSet],
    lifecycle,
    eventsCount,
  };
}

/**
 * Thin architecture coordination adapter. Reuses GitaMesh's CoordinationEngine,
 * StorageAdapter, Task/Attempt/Lease/ResourceClaim/PathLock/EventEnvelope
 * contracts directly — zero parallel task DB, lock manager, or identity system.
 */
export class ArchitectureAdapter {
  private readonly engine: CoordinationEngine;
  private readonly allowedRepos: Set<string>;

  constructor(
    private readonly storage: StorageAdapter,
    private readonly provider: ArchitectureProvider | null,
    allowedRepos: Iterable<string>,
  ) {
    if (provider && provider.schema !== ARCHITECTURE) {
      throw archError(
        "architecture-provider-incompatible",
        "Incompatible architecture provider",
        500,
        `Architecture provider must implement schema ${ARCHITECTURE}.`,
      );
    }
    this.engine = new CoordinationEngine(storage);
    this.allowedRepos = new Set(allowedRepos);
  }

  private emit(
    event: ArchitectureEvent,
    repositoryId: string,
    payload: Record<string, unknown>,
    ctx?: {
      taskId?: string | null;
      attemptId?: string | null;
      agentId?: string | null;
      workspaceSessionId?: string | null;
      causationId?: string | null;
      idempotencyKey?: string | null;
    },
  ): EventEnvelope {
    return this.storage.appendEvent({
      schema_version: 1,
      event_type: architectureEventType(event),
      occurred_at: this.storage.now(),
      namespace_id: repositoryId,
      repository_id: repositoryId,
      workflow_id: WORKFLOW_ID,
      task_id: ctx?.taskId ?? null,
      attempt_id: ctx?.attemptId ?? null,
      agent_id: ctx?.agentId ?? null,
      workspace_session_id: ctx?.workspaceSessionId ?? null,
      correlation_id: null,
      causation_id: ctx?.causationId ?? null,
      idempotency_key: ctx?.idempotencyKey ?? null,
      payload,
      metadata: { schema: ARCHITECTURE },
    });
  }

  private resolveRepository(repoRef?: string): Repository {
    if (!repoRef) {
      throw archError("repository-required", "Repository required", 400, "Specify --repo <id-or-name>.");
    }
    const repos = this.storage.listRepositories();
    const match = repos.find((r) => r.repository_id === repoRef || r.display_name === repoRef);
    if (!match) {
      throw archError(
        "repository-not-registered",
        "Repository not registered",
        404,
        `No registered repository matches "${repoRef}".`,
        { repo: repoRef },
      );
    }
    if (!this.allowedRepos.has(match.repository_id)) {
      throw archError(
        "repository-not-approved",
        "Repository not approved for architecture analysis",
        403,
        `Repository "${match.repository_id}" is not in the approved architecture allowlist.`,
        { repository_id: match.repository_id },
      );
    }
    return match;
  }

  private requireProvider(): ArchitectureProvider {
    if (!this.provider) {
      throw archError(
        "architecture-provider-unavailable",
        "Architecture provider unavailable",
        503,
        "No trusted architecture provider is configured for this daemon.",
      );
    }
    return this.provider;
  }

  private resolveRevision(provider: ArchitectureProvider, repositoryId: string): string {
    const rev = provider.revision(repositoryId);
    if (!REVISION_RE.test(rev)) {
      throw archError(
        "invalid-revision",
        "Invalid Git revision",
        400,
        `Architecture provider returned mutable or invalid revision "${rev}"; full commit SHA required.`,
      );
    }
    return rev;
  }

  private requireActor(req: ArchitectureRequest): { agentId: string; workspaceSessionId: string } {
    const agentId = req.agentId;
    if (!agentId) {
      throw archError("agent-required", "Agent identity required", 400, "Mutating architecture operations require agentId.");
    }
    if (!this.storage.getAgent(agentId)) {
      throw archError("agent-not-found", "Agent not found", 404, `No registered agent exists with id ${agentId}.`);
    }
    return {
      agentId,
      workspaceSessionId: req.workspaceSessionId ?? "default",
    };
  }

  private stateFor(repositoryId: string): ProjectedArchitecture {
    return project(this.storage.listEventsForRepository(repositoryId));
  }

  private isSnapshotStaleForPaths(
    provider: ArchitectureProvider,
    repositoryId: string,
    snap: ArchitectureSnapshot,
    state: ProjectedArchitecture,
    paths: readonly string[],
  ): { stale: boolean; currentRevision: string; changedPaths: string[] } {
    const currentRevision = this.resolveRevision(provider, repositoryId);
    if (state.stale.includes(snap.artifactDigest)) {
      return { stale: true, currentRevision, changedPaths: [] };
    }
    if (currentRevision === snap.revision) {
      return { stale: false, currentRevision, changedPaths: [] };
    }
    const changedPaths = provider.changes(repositoryId, snap.revision, currentRevision);
    if (changedPaths.length === 0) {
      return { stale: false, currentRevision, changedPaths };
    }
    const watched = new Set([...Object.keys(snap.files), ...paths]);
    const relevant = changedPaths.some((p) => watched.has(p));
    return { stale: relevant, currentRevision, changedPaths };
  }

  async execute(
    action: ArchitectureAction,
    rawRequest: ArchitectureRequest,
    role: ArchitectureRole = "author",
    signal?: AbortSignal,
  ): Promise<unknown> {
    const req = ArchitectureRequest.parse(rawRequest);
    const effectiveSignal = signal ?? new AbortController().signal;

    if (effectiveSignal.aborted) {
      throw archError("request-cancelled", "Request cancelled", 499, "Architecture operation was cancelled.");
    }

    // Batch mode (`--all`) for analyze / status / discover / doctor.
    if (req.all && (action === "analyze" || action === "diagnose" || action === "status" || action === "discover")) {
      const repos = this.storage.listRepositories().filter((r) => this.allowedRepos.has(r.repository_id));
      const results: unknown[] = [];
      for (const repo of repos) {
        if (effectiveSignal.aborted) {
          throw archError("request-cancelled", "Request cancelled", 499, "Architecture batch operation was cancelled.");
        }
        const single = await this.execute(action, { ...req, all: undefined, repo: repo.repository_id }, role, effectiveSignal);
        results.push(single);
      }
      return results;
    }

    if (action === "doctor") {
      const registered = this.storage.listRepositories();
      const approved = registered.filter((r) => this.allowedRepos.has(r.repository_id));
      return {
        schema: ARCHITECTURE,
        providerConfigured: this.provider !== null,
        providerSchema: this.provider?.schema ?? null,
        allowedRepositories: [...this.allowedRepos],
        registeredApprovedCount: approved.length,
        ok: this.provider !== null,
      };
    }

    const repo = this.resolveRepository(req.repo);
    const repositoryId = repo.repository_id;
    const state = this.stateFor(repositoryId);

    // --- Read-only actions (zero mutations, zero claims, zero locks) ---
    switch (action) {
      case "status": {
        const revision = this.provider ? this.resolveRevision(this.provider, repositoryId) : null;
        const tasks = this.storage.listTasks({ repositoryId }).filter((t) => t.workflow_id === WORKFLOW_ID);
        return {
          schema: ARCHITECTURE,
          repo: repositoryId,
          repositoryId,
          displayName: repo.display_name,
          revision,
          latest: state.latest,
          baseline: state.baseline,
          stale: state.stale,
          openFindings: state.latest
            ? state.latest.findings.filter((f) => !state.resolved.includes(f.id)).length
            : 0,
          proposalsCount: state.proposals.length,
          receiptsCount: state.receipts.length,
          lifecycle: state.lifecycle,
          tasksCount: tasks.length,
        };
      }

      case "discover": {
        const revision = this.provider ? this.resolveRevision(this.provider, repositoryId) : null;
        return {
          schema: ARCHITECTURE,
          repo: repositoryId,
          repositoryId,
          displayName: repo.display_name,
          gitCommonDir: repo.git_common_dir,
          defaultBranch: repo.default_branch,
          revision,
          providerSchema: this.provider?.schema ?? null,
          latestSnapshot: state.latest?.artifactDigest ?? null,
          baselineSnapshot: state.baseline?.artifactDigest ?? null,
        };
      }

      case "findings": {
        const snap = req.snapshot
          ? state.snapshots.find((s) => s.artifactDigest === req.snapshot) ?? null
          : state.latest;
        return {
          schema: ARCHITECTURE,
          repositoryId,
          snapshot: snap?.artifactDigest ?? null,
          revision: snap?.revision ?? null,
          stale: snap ? state.stale.includes(snap.artifactDigest) : false,
          findings: snap?.findings ?? [],
          resolved: state.resolved,
          reopened: state.reopened,
          lifecycle: state.lifecycle,
        };
      }

      case "contracts": {
        return {
          schema: ARCHITECTURE,
          repositoryId,
          proposals: state.proposals.map((p) => ({
            ...p,
            stale: state.stale.includes(p.inputSnapshot),
            lifecycle: state.lifecycle[p.findingId] ?? "PROPOSED",
          })),
        };
      }

      case "dependencies": {
        const snap = req.snapshot
          ? state.snapshots.find((s) => s.artifactDigest === req.snapshot) ?? null
          : state.latest;
        if (!snap) {
          return { schema: ARCHITECTURE, repositoryId, snapshot: null, component: req.component ?? null, edges: [], incoming: [], outgoing: [], files: {} };
        }
        const edges = req.component
          ? snap.edges.filter((e) => e.from === req.component || e.to === req.component)
          : snap.edges;
        const incoming = req.component ? snap.edges.filter((e) => e.to === req.component).map((e) => e.from) : [];
        const outgoing = req.component ? snap.edges.filter((e) => e.from === req.component).map((e) => e.to) : [];
        return {
          schema: ARCHITECTURE,
          repositoryId,
          snapshot: snap.artifactDigest,
          revision: snap.revision,
          component: req.component ?? null,
          edges,
          incoming: [...new Set(incoming)].sort(),
          outgoing: [...new Set(outgoing)].sort(),
          files: snap.files,
        };
      }

      case "affected": {
        const snap = req.snapshot
          ? state.snapshots.find((s) => s.artifactDigest === req.snapshot) ?? null
          : state.latest;
        const paths = req.paths ?? [];
        if (!snap) {
          return {
            schema: ARCHITECTURE,
            repositoryId,
            snapshot: null,
            paths,
            components: [],
            dependencies: [],
            shared: [],
            findings: [],
            advisory: true,
            enforceable: false,
          };
        }
        const pathComponents = new Map<string, string[]>();
        const allComponents = new Set<string>();
        for (const p of paths) {
          const comps = new Set<string>();
          if (snap.files[p]) comps.add(snap.files[p]!);
          for (const f of snap.findings) {
            if (f.paths.includes(p)) {
              for (const c of f.components) comps.add(c);
            }
          }
          pathComponents.set(p, [...comps]);
          for (const c of comps) allComponents.add(c);
        }

        // Compute outgoing dependencies per input component; dependencies referenced
        // by >= 2 distinct input components (or paths) are surfaced as advisory shared dependencies.
        const depReferencers = new Map<string, Set<string>>();
        const allDeps = new Set<string>();
        for (const comp of allComponents) {
          for (const edge of snap.edges) {
            if (edge.from === comp) {
              allDeps.add(edge.to);
              if (!depReferencers.has(edge.to)) depReferencers.set(edge.to, new Set());
              depReferencers.get(edge.to)!.add(comp);
            }
          }
        }
        const shared = [...depReferencers.entries()]
          .filter(([, refs]) => refs.size >= 2)
          .map(([dep]) => dep)
          .sort();

        const touchedFindings = snap.findings.filter(
          (f) => f.paths.some((p) => paths.includes(p)) || f.components.some((c) => allComponents.has(c)),
        );

        return {
          schema: ARCHITECTURE,
          repositoryId,
          snapshot: snap.artifactDigest,
          revision: snap.revision,
          paths,
          components: [...allComponents].sort(),
          dependencies: [...allDeps].sort(),
          shared,
          findings: touchedFindings,
          advisory: true,
          enforceable: false,
        };
      }

      case "diff": {
        const fromSnap = req.from
          ? state.snapshots.find((s) => s.revision === req.from) ?? null
          : state.baseline ?? (state.snapshots.length >= 2 ? state.snapshots[state.snapshots.length - 2]! : null);
        const toSnap = req.to
          ? state.snapshots.find((s) => s.revision === req.to) ?? null
          : state.latest;
        const fromFiles = new Set(Object.keys(fromSnap?.files ?? {}));
        const toFiles = new Set(Object.keys(toSnap?.files ?? {}));
        const fromEdges = new Set((fromSnap?.edges ?? []).map((e) => `${e.from}->${e.to}`));
        const toEdges = new Set((toSnap?.edges ?? []).map((e) => `${e.from}->${e.to}`));
        const fromFindings = new Set((fromSnap?.findings ?? []).map((f) => f.id));
        const toFindings = new Set((toSnap?.findings ?? []).map((f) => f.id));

        return {
          schema: ARCHITECTURE,
          repositoryId,
          fromSnapshot: fromSnap?.artifactDigest ?? null,
          toSnapshot: toSnap?.artifactDigest ?? null,
          fromRevision: fromSnap?.revision ?? null,
          toRevision: toSnap?.revision ?? null,
          addedFiles: [...toFiles].filter((f) => !fromFiles.has(f)).sort(),
          removedFiles: [...fromFiles].filter((f) => !toFiles.has(f)).sort(),
          addedEdges: [...toEdges].filter((e) => !fromEdges.has(e)).sort(),
          removedEdges: [...fromEdges].filter((e) => !toEdges.has(e)).sort(),
          addedFindings: [...toFindings].filter((f) => !fromFindings.has(f)).sort(),
          resolvedFindings: [...fromFindings].filter((f) => !toFindings.has(f)).sort(),
          unchangedFindings: [...toFindings].filter((f) => fromFindings.has(f)).sort(),
        };
      }

      case "evidence": {
        const snap = req.snapshot
          ? state.snapshots.find((s) => s.artifactDigest === req.snapshot) ?? null
          : state.latest;
        const receipts = snap
          ? state.receipts.filter((r) => r.verifiedSnapshot === snap.artifactDigest || r.inputSnapshot === snap.artifactDigest)
          : state.receipts;
        return {
          schema: ARCHITECTURE,
          repositoryId,
          snapshot: snap,
          stale: snap ? state.stale.includes(snap.artifactDigest) : false,
          receipts,
        };
      }

      case "lineage": {
        let snap: ArchitectureSnapshot | null = null;
        if (req.attemptId) {
          snap = state.snapshots.find((s) => s.attemptId === req.attemptId) ?? null;
        } else if (req.taskId) {
          snap = state.snapshots.find((s) => s.taskId === req.taskId) ?? null;
        } else if (req.snapshot) {
          // Prefer the most recent execution producing this artifact digest.
          for (let i = state.snapshots.length - 1; i >= 0; i -= 1) {
            if (state.snapshots[i]!.artifactDigest === req.snapshot) {
              snap = state.snapshots[i]!;
              break;
            }
          }
        } else {
          snap = state.latest;
        }
        const task = snap ? this.storage.getTask(snap.taskId) ?? null : null;
        const attempt = snap ? this.storage.getAttempt(snap.attemptId) ?? null : null;
        const parentAttempt = snap?.parentAttemptId ? this.storage.getAttempt(snap.parentAttemptId) ?? null : null;
        const proposals = snap ? state.proposals.filter((p) => p.inputSnapshot === snap.artifactDigest) : [];
        const receipts = snap
          ? state.receipts.filter((r) => r.verifiedSnapshot === snap.artifactDigest || r.inputSnapshot === snap.artifactDigest)
          : [];
        return {
          schema: ARCHITECTURE,
          repositoryId,
          repository: repo,
          revision: snap?.revision ?? null,
          snapshot: snap,
          stale: snap ? state.stale.includes(snap.artifactDigest) : false,
          task,
          attempt,
          parentAttempt,
          proposals,
          receipts,
        };
      }

      case "open": {
        return {
          schema: ARCHITECTURE,
          repositoryId,
          displayName: repo.display_name,
          latestSnapshot: state.latest?.artifactDigest ?? null,
          baselineSnapshot: state.baseline?.artifactDigest ?? null,
          renderingOwner: "archify",
          note: "Diagram rendering remains external via Archify; GitaMesh performs no browser launch or source mutation.",
        };
      }

      // --- State-changing actions ---
      case "analyze":
      case "diagnose":
        return this.runAnalysis(action, repo, req, effectiveSignal);

      case "propose":
        return this.runPropose(repo, req);

      case "verify":
        return this.runVerify(repo, req, role, effectiveSignal);

      case "reconcile":
        return this.runReconcile(repo, req);
    }
  }

  private async runAnalysis(
    action: "analyze" | "diagnose",
    repo: Repository,
    req: ArchitectureRequest,
    signal: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const provider = this.requireProvider();
    const repositoryId = repo.repository_id;
    const revision = this.resolveRevision(provider, repositoryId);

    if (req.dryRun) {
      return {
        schema: ARCHITECTURE,
        action,
        repo: repositoryId,
        repositoryId,
        displayName: repo.display_name,
        revision,
        dryRun: true,
        mutations: 0,
      };
    }

    const actor = this.requireActor(req);
    const prevState = this.stateFor(repositoryId);
    const prevSnapshot = prevState.latest;
    const changedPaths =
      prevSnapshot && prevSnapshot.revision !== revision
        ? provider.changes(repositoryId, prevSnapshot.revision, revision)
        : [];

    // Atomically resolve/create the GitaMesh task and claim it via CoordinationEngine.
    const idempotencyKey = `arch:${action}:${repositoryId}:${revision}`;
    const claimed = this.storage.transaction(() => {
      const existingTasks = this.storage
        .listTasks({ repositoryId })
        .filter((t) => t.idempotency_key === idempotencyKey && t.status !== "completed" && t.status !== "cancelled");

      let task: Task;
      if (existingTasks.length > 0) {
        task = existingTasks[0]!;
      } else {
        const now = this.storage.now();
        task = {
          task_id: this.storage.generateId("task"),
          workflow_id: WORKFLOW_ID,
          repository_id: repositoryId,
          parent_task_id: null,
          title: `Architecture ${action}: ${repo.display_name}@${revision.slice(0, 12)}`,
          description: `Source-backed architecture ${action} for ${repositoryId} at ${revision}`,
          status: "pending",
          priority: 0,
          required_capabilities: [],
          dependencies: [],
          join_policy: "all",
          base_sha: revision,
          branch: repo.default_branch,
          idempotency_key: idempotencyKey,
          deadline_at: null,
          created_at: now,
          updated_at: now,
        };
        this.storage.saveTask(task);
        this.storage.appendEvent({
          schema_version: 1,
          event_type: "task.created",
          occurred_at: now,
          namespace_id: repositoryId,
          repository_id: repositoryId,
          workflow_id: WORKFLOW_ID,
          task_id: task.task_id,
          attempt_id: null,
          agent_id: actor.agentId,
          workspace_session_id: actor.workspaceSessionId,
          correlation_id: null,
          causation_id: null,
          idempotency_key: idempotencyKey,
          payload: { title: task.title },
          metadata: {},
        });
        this.emit("analysis.requested", repositoryId, {
          action,
          repositoryId,
          revision,
          taskId: task.task_id,
        }, {
          taskId: task.task_id,
          agentId: actor.agentId,
          workspaceSessionId: actor.workspaceSessionId,
          idempotencyKey,
        });
      }

      const claim = this.engine.claimTask({
        taskId: task.task_id,
        agentId: actor.agentId,
        workspaceSessionId: actor.workspaceSessionId,
        requiredResources: [
          {
            resourceType: "custom",
            resourceKey: `architecture/${action}`,
            mode: "exclusive",
          },
        ],
      });

      this.emit("analysis.started", repositoryId, {
        action,
        repositoryId,
        revision,
        taskId: task.task_id,
        attemptId: claim.attempt.attempt_id,
      }, {
        taskId: task.task_id,
        attemptId: claim.attempt.attempt_id,
        agentId: actor.agentId,
        workspaceSessionId: actor.workspaceSessionId,
      });

      return { task, claim };
    });

    const { task, claim } = claimed;
    let rawFacts: ArchitectureFacts;
    try {
      rawFacts = await provider.analyze({
        repositoryId,
        revision,
        previous: prevSnapshot ?? undefined,
        changedPaths,
        signal,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.storage.transaction(() => {
        try {
          this.engine.failAttempt({
            attemptId: claim.attempt.attempt_id,
            fencingToken: claim.fencingToken,
            error: message,
          });
        } catch {
          // Lease may already be expired or superseded; still record analysis failure.
        }
        this.emit("analysis.failed", repositoryId, {
          action,
          repositoryId,
          revision,
          taskId: task.task_id,
          attemptId: claim.attempt.attempt_id,
          error: message,
        }, {
          taskId: task.task_id,
          attemptId: claim.attempt.attempt_id,
          agentId: actor.agentId,
          workspaceSessionId: actor.workspaceSessionId,
        });
      });
      throw err;
    }

    const facts = ArchitectureFacts.parse(rawFacts);

    // Publish inside one atomic transaction, fenced on the live, unexpired lease.
    const snapshot = this.storage.transaction(() => {
      currentProgressAttempt(this.storage, task.task_id, claim.attempt.attempt_id, claim.fencingToken);

      const artifactDigest = sha256({
        schema: ARCHITECTURE,
        repositoryId,
        revision,
        analyzer: facts.analyzer,
        configDigest: facts.configDigest,
        evidenceDigest: facts.evidenceDigest,
        files: facts.files,
        edges: facts.edges,
        findings: facts.findings,
      });

      const snap = ArchitectureSnapshot.parse({
        schema: ARCHITECTURE,
        repositoryId,
        revision,
        fingerprint: null,
        artifactDigest,
        taskId: task.task_id,
        attemptId: claim.attempt.attempt_id,
        agentId: actor.agentId,
        workspaceSessionId: actor.workspaceSessionId,
        parentAttemptId: null,
        inputSnapshot: prevSnapshot?.artifactDigest ?? null,
        completedAt: this.storage.now(),
        ...facts,
      });

      this.emit("snapshot.created", repositoryId, { snapshot: snap }, {
        taskId: task.task_id,
        attemptId: claim.attempt.attempt_id,
        agentId: actor.agentId,
        workspaceSessionId: actor.workspaceSessionId,
      });

      const prevFindingsById = new Map((prevSnapshot?.findings ?? []).map((f) => [f.id, f]));
      for (const finding of snap.findings) {
        const previous = prevFindingsById.get(finding.id);
        if (!previous) {
          this.emit("finding.detected", repositoryId, {
            findingId: finding.id,
            code: finding.code,
            severity: finding.severity,
            snapshotDigest: snap.artifactDigest,
            evidenceDigest: finding.evidenceDigest,
          }, {
            taskId: task.task_id,
            attemptId: claim.attempt.attempt_id,
            agentId: actor.agentId,
            workspaceSessionId: actor.workspaceSessionId,
          });
        } else if (previous.evidenceDigest !== finding.evidenceDigest) {
          this.emit("finding.updated", repositoryId, {
            findingId: finding.id,
            code: finding.code,
            severity: finding.severity,
            snapshotDigest: snap.artifactDigest,
            previousEvidenceDigest: previous.evidenceDigest,
            evidenceDigest: finding.evidenceDigest,
          }, {
            taskId: task.task_id,
            attemptId: claim.attempt.attempt_id,
            agentId: actor.agentId,
            workspaceSessionId: actor.workspaceSessionId,
          });
        }
      }

      this.engine.completeAttempt({
        attemptId: claim.attempt.attempt_id,
        fencingToken: claim.fencingToken,
        result: { artifactDigest: snap.artifactDigest, revision: snap.revision },
      });

      return snap;
    });

    return {
      schema: ARCHITECTURE,
      action,
      repo: repositoryId,
      repositoryId,
      revision,
      snapshot,
      taskId: task.task_id,
      attemptId: claim.attempt.attempt_id,
      mutations: 1,
    };
  }

  private async runPropose(repo: Repository, req: ArchitectureRequest): Promise<Record<string, unknown>> {
    const provider = this.requireProvider();
    const repositoryId = repo.repository_id;
    const state = this.stateFor(repositoryId);

    const snap = req.snapshot
      ? state.snapshots.find((s) => s.artifactDigest === req.snapshot) ?? null
      : state.latest;
    if (!snap) {
      throw archError("snapshot-not-found", "Architecture snapshot not found", 404, "No matching architecture snapshot exists for this repository.");
    }
    if (!req.findingId) {
      throw archError("finding-required", "Finding id required", 400, "Specify findingId to propose remediation.");
    }
    const finding = snap.findings.find((f) => f.id === req.findingId);
    if (!finding) {
      throw archError("finding-not-found", "Finding not found", 404, `Finding "${req.findingId}" does not exist in snapshot ${snap.artifactDigest}.`);
    }

    const staleness = this.isSnapshotStaleForPaths(provider, repositoryId, snap, state, finding.paths);
    if (staleness.stale) {
      throw archError(
        "snapshot-stale",
        "Snapshot is stale",
        409,
        `Snapshot ${snap.artifactDigest} (revision ${snap.revision}) is stale relative to ${staleness.currentRevision}; re-analyze before proposing remediation.`,
        { snapshot: snap.artifactDigest, snapshotRevision: snap.revision, currentRevision: staleness.currentRevision, changedPaths: staleness.changedPaths },
      );
    }

    const paths = [...new Set(finding.paths)].sort();
    const dependencies = [...new Set(
      snap.edges
        .filter((e) => finding.components.includes(e.from))
        .map((e) => e.to),
    )].sort();
    const acceptance = `Recompute architecture snapshot independently and verify finding ${finding.id} (${finding.code}) is resolved.`;
    const contractDigest = sha256({
      schema: ARCHITECTURE,
      repositoryId,
      revision: snap.revision,
      findingId: finding.id,
      inputSnapshot: snap.artifactDigest,
      paths,
      dependencies,
      acceptance,
    });

    const proposal = ArchitectureProposal.parse({
      schema: ARCHITECTURE,
      repositoryId,
      revision: snap.revision,
      findingId: finding.id,
      inputSnapshot: snap.artifactDigest,
      contractDigest,
      paths,
      dependencies,
      acceptance,
    });

    if (req.dryRun) {
      return {
        schema: ARCHITECTURE,
        action: "propose",
        repo: repositoryId,
        repositoryId,
        proposal,
        dryRun: true,
        mutations: 0,
      };
    }

    const actor = this.requireActor(req);

    return this.storage.transaction(() => {
      const now = this.storage.now();
      // Respect existing active path locks held by any other agent.
      const canonicalPaths = paths.map((p) => canonicalizePathGlob(p));
      for (const lock of this.storage.listUnreleasedPathLocks(repositoryId)) {
        if (lock.agent_id === actor.agentId || !isActivePathLock(lock, now)) continue;
        for (const p of canonicalPaths) {
          const conflictingPath = lock.paths.find((held) => pathGlobsOverlap(p, held));
          if (conflictingPath !== undefined) {
            throw pathLockConflict({
              path: p,
              conflictingPath,
              lockId: lock.lock_id,
              holderAgentId: lock.agent_id,
              holderDisplayName: this.storage.getAgent(lock.agent_id)?.display_name ?? lock.agent_id,
              expiresAt: lock.expires_at,
            });
          }
        }
      }

      // Also respect active path resource claims held by any other agent.
      for (const claim of this.storage.getActiveResourceClaims(repositoryId)) {
        if (claim.resource_type !== "path" || claim.mode === "read") continue;
        const holderAttempt = this.storage.getAttempt(claim.attempt_id);
        if (holderAttempt?.agent_id === actor.agentId) continue;
        for (const p of canonicalPaths) {
          if (pathGlobsOverlap(p, claim.resource_key)) {
            throw resourceConflict({
              resourceKey: p,
              mode: "write",
              conflictingResourceKey: claim.resource_key,
            });
          }
        }
      }

      // Deduplicate against existing proposals / held remediation tasks for the same finding.
      const currentState = this.stateFor(repositoryId);
      const existingProposal = currentState.proposals.find(
        (p) => p.contractDigest === contractDigest || (p.findingId === finding.id && !currentState.stale.includes(p.inputSnapshot)),
      );
      const idempotencyKey = `arch:propose:${repositoryId}:${finding.id}:${snap.artifactDigest}`;
      const existingTask = this.storage
        .listTasks({ repositoryId })
        .find((t) => t.idempotency_key === idempotencyKey);

      if (existingProposal || existingTask) {
        return {
          schema: ARCHITECTURE,
          action: "propose",
          repo: repositoryId,
          repositoryId,
          proposal: existingProposal ?? proposal,
          taskId: existingTask?.task_id ?? null,
          replayed: true,
          mutations: 0,
        };
      }

      // Create a held GitaMesh task in `awaiting_approval` — NEVER claimable before external delivery authorization.
      const task: Task = {
        task_id: this.storage.generateId("task"),
        workflow_id: WORKFLOW_ID,
        repository_id: repositoryId,
        parent_task_id: snap.taskId,
        title: `Remediation proposal: ${finding.code} (${finding.id})`,
        description: JSON.stringify(proposal),
        status: "awaiting_approval",
        priority: 0,
        required_capabilities: [],
        dependencies: [],
        join_policy: "all",
        base_sha: snap.revision,
        branch: repo.default_branch,
        idempotency_key: idempotencyKey,
        deadline_at: null,
        created_at: now,
        updated_at: now,
      };
      this.storage.saveTask(task);
      this.storage.appendEvent({
        schema_version: 1,
        event_type: "task.created",
        occurred_at: now,
        namespace_id: repositoryId,
        repository_id: repositoryId,
        workflow_id: WORKFLOW_ID,
        task_id: task.task_id,
        attempt_id: null,
        agent_id: actor.agentId,
        workspace_session_id: actor.workspaceSessionId,
        correlation_id: null,
        causation_id: null,
        idempotency_key: idempotencyKey,
        payload: { title: task.title, status: task.status },
        metadata: {},
      });
      this.emit("remediation.proposed", repositoryId, {
        proposal,
        taskId: task.task_id,
      }, {
        taskId: task.task_id,
        agentId: actor.agentId,
        workspaceSessionId: actor.workspaceSessionId,
        idempotencyKey,
      });

      return {
        schema: ARCHITECTURE,
        action: "propose",
        repo: repositoryId,
        repositoryId,
        proposal,
        taskId: task.task_id,
        replayed: false,
        mutations: 1,
      };
    });
  }

  private async runVerify(
    repo: Repository,
    req: ArchitectureRequest,
    role: ArchitectureRole,
    signal: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const provider = this.requireProvider();
    const repositoryId = repo.repository_id;
    const state = this.stateFor(repositoryId);

    if (role !== "independent") {
      throw archError(
        "independent-verification-required",
        "Independent verification required",
        403,
        "Remediation and baseline verification requires an independent verifier role; author self-verification is refused.",
      );
    }

    const prevSnap = req.snapshot
      ? state.snapshots.find((s) => s.artifactDigest === req.snapshot) ?? null
      : state.latest;
    if (!prevSnap) {
      throw archError("snapshot-not-found", "Architecture snapshot not found", 404, "No prior architecture snapshot exists to verify against.");
    }

    const revision = this.resolveRevision(provider, repositoryId);
    if (req.dryRun) {
      return {
        schema: ARCHITECTURE,
        action: "verify",
        repo: repositoryId,
        repositoryId,
        revision,
        inputSnapshot: prevSnap.artifactDigest,
        dryRun: true,
        mutations: 0,
      };
    }

    const actor = this.requireActor(req);
    const rootAuthorId = prevSnap.parentAttemptId
      ? this.storage.getAttempt(prevSnap.parentAttemptId)?.agent_id ?? prevSnap.agentId
      : prevSnap.agentId;
    if (
      actor.agentId === rootAuthorId ||
      (prevSnap.revision === revision && actor.agentId === prevSnap.agentId)
    ) {
      throw archError(
        "independent-verification-required",
        "Independent verifier required",
        403,
        `Agent "${actor.agentId}" cannot independently verify snapshot ${prevSnap.artifactDigest}; independent verification must be performed by a different agent from the author.`,
      );
    }

    const changedPaths =
      prevSnap.revision !== revision
        ? provider.changes(repositoryId, prevSnap.revision, revision)
        : [];

    const claimed = this.storage.transaction(() => {
      const now = this.storage.now();
      const task: Task = {
        task_id: this.storage.generateId("task"),
        workflow_id: WORKFLOW_ID,
        repository_id: repositoryId,
        parent_task_id: prevSnap.taskId,
        title: `Architecture verification: ${repo.display_name}@${revision.slice(0, 12)}`,
        description: `Independent source-backed verification against ${prevSnap.artifactDigest}`,
        status: "pending",
        priority: 0,
        required_capabilities: [],
        dependencies: [],
        join_policy: "all",
        base_sha: revision,
        branch: repo.default_branch,
        idempotency_key: null,
        deadline_at: null,
        created_at: now,
        updated_at: now,
      };
      this.storage.saveTask(task);
      const claim = this.engine.claimTask({
        taskId: task.task_id,
        agentId: actor.agentId,
        workspaceSessionId: actor.workspaceSessionId,
        requiredResources: [
          {
            resourceType: "custom",
            resourceKey: "architecture/verify",
            mode: "exclusive",
          },
        ],
      });
      this.emit("analysis.started", repositoryId, {
        action: "verify",
        repositoryId,
        revision,
        taskId: task.task_id,
        attemptId: claim.attempt.attempt_id,
        parentAttemptId: prevSnap.attemptId,
      }, {
        taskId: task.task_id,
        attemptId: claim.attempt.attempt_id,
        agentId: actor.agentId,
        workspaceSessionId: actor.workspaceSessionId,
      });
      return { task, claim };
    });

    const { task, claim } = claimed;
    let rawFacts: ArchitectureFacts;
    try {
      rawFacts = await provider.analyze({
        repositoryId,
        revision,
        previous: prevSnap,
        changedPaths,
        signal,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.storage.transaction(() => {
        try {
          this.engine.failAttempt({
            attemptId: claim.attempt.attempt_id,
            fencingToken: claim.fencingToken,
            error: message,
          });
        } catch {
          // Ignore if lease already expired.
        }
        this.emit("analysis.failed", repositoryId, {
          action: "verify",
          repositoryId,
          revision,
          taskId: task.task_id,
          attemptId: claim.attempt.attempt_id,
          error: message,
        }, {
          taskId: task.task_id,
          attemptId: claim.attempt.attempt_id,
          agentId: actor.agentId,
          workspaceSessionId: actor.workspaceSessionId,
        });
      });
      throw err;
    }

    const facts = ArchitectureFacts.parse(rawFacts);

    const outcome = this.storage.transaction(() => {
      currentProgressAttempt(this.storage, task.task_id, claim.attempt.attempt_id, claim.fencingToken);
      const now = this.storage.now();

      const artifactDigest = sha256({
        schema: ARCHITECTURE,
        repositoryId,
        revision,
        analyzer: facts.analyzer,
        configDigest: facts.configDigest,
        evidenceDigest: facts.evidenceDigest,
        files: facts.files,
        edges: facts.edges,
        findings: facts.findings,
      });

      const verifiedSnap = ArchitectureSnapshot.parse({
        schema: ARCHITECTURE,
        repositoryId,
        revision,
        fingerprint: null,
        artifactDigest,
        taskId: task.task_id,
        attemptId: claim.attempt.attempt_id,
        agentId: actor.agentId,
        workspaceSessionId: actor.workspaceSessionId,
        parentAttemptId: prevSnap.attemptId,
        inputSnapshot: prevSnap.artifactDigest,
        completedAt: now,
        ...facts,
      });

      this.emit("snapshot.created", repositoryId, { snapshot: verifiedSnap }, {
        taskId: task.task_id,
        attemptId: claim.attempt.attempt_id,
        agentId: actor.agentId,
        workspaceSessionId: actor.workspaceSessionId,
      });

      const currentFindingIds = new Set(facts.findings.map((f) => f.id));
      const prevFindingIds = new Set(prevSnap.findings.map((f) => f.id));
      const resolvedFindingIds = [...prevFindingIds].filter((id) => !currentFindingIds.has(id)).sort();
      const remainingFindingIds = [...prevFindingIds].filter((id) => currentFindingIds.has(id)).sort();
      const reopenedFindingIds = state.resolved.filter((id) => currentFindingIds.has(id)).sort();

      for (const findingId of resolvedFindingIds) {
        this.emit("finding.resolved", repositoryId, {
          findingId,
          inputSnapshot: prevSnap.artifactDigest,
          verifiedSnapshot: verifiedSnap.artifactDigest,
        }, {
          taskId: task.task_id,
          attemptId: claim.attempt.attempt_id,
          agentId: actor.agentId,
          workspaceSessionId: actor.workspaceSessionId,
        });
      }

      for (const findingId of reopenedFindingIds) {
        this.emit("finding.reopened", repositoryId, {
          findingId,
          verifiedSnapshot: verifiedSnap.artifactDigest,
        }, {
          taskId: task.task_id,
          attemptId: claim.attempt.attempt_id,
          agentId: actor.agentId,
          workspaceSessionId: actor.workspaceSessionId,
        });
      }

      const matchingProposal = state.proposals.find((p) => p.inputSnapshot === prevSnap.artifactDigest) ?? null;
      const receipt = ArchitectureVerificationReceipt.parse({
        schema: ARCHITECTURE,
        repositoryId,
        revision,
        inputSnapshot: prevSnap.artifactDigest,
        verifiedSnapshot: verifiedSnap.artifactDigest,
        taskId: task.task_id,
        attemptId: claim.attempt.attempt_id,
        parentAttemptId: prevSnap.attemptId,
        agentId: actor.agentId,
        workspaceSessionId: actor.workspaceSessionId,
        contractDigest: matchingProposal?.contractDigest ?? null,
        resolvedFindingIds,
        remainingFindingIds,
        reopenedFindingIds,
        verdict: "verified",
        completedAt: now,
      });

      this.emit("verification.completed", repositoryId, { receipt }, {
        taskId: task.task_id,
        attemptId: claim.attempt.attempt_id,
        agentId: actor.agentId,
        workspaceSessionId: actor.workspaceSessionId,
      });

      this.engine.completeAttempt({
        attemptId: claim.attempt.attempt_id,
        fencingToken: claim.fencingToken,
        result: { verifiedSnapshot: verifiedSnap.artifactDigest, resolvedFindingIds, remainingFindingIds },
      });

      return { snapshot: verifiedSnap, receipt };
    });

    return {
      schema: ARCHITECTURE,
      action: "verify",
      repo: repositoryId,
      repositoryId,
      revision,
      snapshot: outcome.snapshot,
      receipt: outcome.receipt,
      taskId: task.task_id,
      attemptId: claim.attempt.attempt_id,
      mutations: 1,
    };
  }

  private async runReconcile(repo: Repository, req: ArchitectureRequest): Promise<Record<string, unknown>> {
    const provider = this.requireProvider();
    const repositoryId = repo.repository_id;
    const state = this.stateFor(repositoryId);
    const currentRevision = this.resolveRevision(provider, repositoryId);

    const toInvalidate: Array<{
      snapshotDigest: string;
      fromRevision: string;
      toRevision: string;
      changedPaths: string[];
      affectedComponents: string[];
      invalidatedFindingIds: string[];
      invalidatedProposalDigests: string[];
    }> = [];

    for (const snap of state.snapshots) {
      if (state.stale.includes(snap.artifactDigest)) continue;
      if (snap.revision === currentRevision) continue;
      const changedPaths = provider.changes(repositoryId, snap.revision, currentRevision);
      if (changedPaths.length === 0) continue;

      const watched = new Set([
        ...Object.keys(snap.files),
        ...snap.findings.flatMap((f) => f.paths),
      ]);
      const affectedFiles = changedPaths.filter((p) => watched.has(p));
      if (affectedFiles.length === 0) continue;

      const affectedComponents = new Set<string>();
      for (const f of affectedFiles) {
        if (snap.files[f]) affectedComponents.add(snap.files[f]!);
      }
      // Include directly dependent components.
      for (const edge of snap.edges) {
        if (affectedComponents.has(edge.to)) affectedComponents.add(edge.from);
      }

      const invalidatedFindingIds = snap.findings
        .filter((f) => f.paths.some((p) => affectedFiles.includes(p)) || f.components.some((c) => affectedComponents.has(c)))
        .map((f) => f.id);
      const invalidatedProposalDigests = state.proposals
        .filter((p) => p.inputSnapshot === snap.artifactDigest)
        .map((p) => p.contractDigest);

      toInvalidate.push({
        snapshotDigest: snap.artifactDigest,
        fromRevision: snap.revision,
        toRevision: currentRevision,
        changedPaths: affectedFiles,
        affectedComponents: [...affectedComponents].sort(),
        invalidatedFindingIds,
        invalidatedProposalDigests,
      });
    }

    if (req.dryRun) {
      return {
        schema: ARCHITECTURE,
        action: "reconcile",
        repo: repositoryId,
        repositoryId,
        revision: currentRevision,
        wouldInvalidate: toInvalidate,
        dryRun: true,
        mutations: 0,
      };
    }

    const actor = this.requireActor(req);
    if (toInvalidate.length > 0) {
      this.storage.transaction(() => {
        for (const item of toInvalidate) {
          this.emit("snapshot.invalidated", repositoryId, item, {
            agentId: actor.agentId,
            workspaceSessionId: actor.workspaceSessionId,
          });
        }
      });
    }

    return {
      schema: ARCHITECTURE,
      action: "reconcile",
      repo: repositoryId,
      repositoryId,
      revision: currentRevision,
      invalidated: toInvalidate,
      mutations: toInvalidate.length,
    };
  }
}
