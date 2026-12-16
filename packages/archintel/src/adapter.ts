import { CoordinationEngine, currentProgressAttempt, pathGlobsOverlap, canonicalizePathGlob } from "@gitamesh/core";
import type { StorageAdapter } from "@gitamesh/core";
import type { Task, EventEnvelope } from "@gitamesh/protocol";
import { GitameshError } from "@gitamesh/protocol";
import { ArchitectureEventSchema, AuthorizationSchema, SnapshotSchema, ValidationReceiptSchema, RemediationContractSchema, digest, contentId, assertContentId, RevisionSchema } from "./contracts.js";
import type { Authorization, Execution, Holder, Snapshot, Finding, RemediationContract, ValidationReceipt } from "./contracts.js";

export function architectureError(code: string, detail: string, status = 409): never {
  throw new GitameshError({ type: `https://gitamesh.dev/problems/architecture/${code}`, title: code, status, detail });
}
type ContractView = { contract: RemediationContract; task_id: string; state: "proposed" | "approved" | "stale" | "resolved" };
export interface IncrementalInvalidation {
  changed_paths: string[];
  affected_paths: string[];
  affected_components: string[];
  reusable_components: { component_id: string; digest: string }[];
}

export interface ProvenanceRecord {
  artifact_kind: "snapshot" | "contract" | "receipt";
  artifact_id: string;
  artifact_digest: string;
  repository_id: string;
  revision: string;
  task_id: string;
  execution_id: string;
  attempt_id: string;
  parent_execution_id: string | null;
  parent_chain: string[];
  agent_id: string;
  workspace_session_id: string;
  contract_digest: string | null;
  input_snapshot: string | null;
  validation_results: { passed: boolean; checks_count: number } | null;
  completed_at: string;
}

export interface ArchitectureView {
  repository_id: string; snapshots: Snapshot[]; current_snapshot: string | null; verified_baseline: string | null;
  findings: { finding: Finding; snapshot_id: string; state: "detected" | "stale" | "resolved" | "reopened" }[];
  contracts: ContractView[]; receipts: ValidationReceipt[]; invalidated: string[];
}

/** Event projections are disposable; GitaMesh tasks and events are the only authority. */
export class ArchitectureAdapter {
  readonly engine: CoordinationEngine;
  constructor(readonly storage: StorageAdapter) { this.engine = new CoordinationEngine(storage); }

  private repository(repositoryId: string) {
    const repo = this.storage.getRepository(repositoryId);
    if (!repo) architectureError("repository-not-registered", repositoryId, 404);
    return repo;
  }

  events(repositoryId: string) {
    this.repository(repositoryId);
    return this.storage.listEventsForRepository(repositoryId).flatMap(event => {
      if (!event.event_type.startsWith("architecture.")) return [];
      const parsed = ArchitectureEventSchema.safeParse(event.payload.architecture);
      if (!parsed.success || parsed.data.event_type !== event.event_type || digest(parsed.data.data) !== parsed.data.artifact_digest) architectureError("invalid-history", event.event_id);
      return [{ event, ...parsed.data }];
    });
  }

  view(repositoryId: string): ArchitectureView {
    const snapshots = new Map<string, Snapshot>();
    const findings = new Map<string, ArchitectureView["findings"][number]>();
    const contracts = new Map<string, ContractView>();
    const receipts: ValidationReceipt[] = [];
    const invalidated = new Set<string>();
    let current: string | null = null, baseline: string | null = null;
    for (const item of this.events(repositoryId)) {
      const data = item.data as any;
      switch (item.event_type) {
        case "architecture.snapshot.created": {
          const snapshot = SnapshotSchema.parse(data.snapshot); snapshots.set(snapshot.snapshot_id, snapshot); current = snapshot.snapshot_id; break;
        }
        case "architecture.snapshot.invalidated":
          invalidated.add(data.snapshot_id);
          for (const finding of findings.values()) if (finding.snapshot_id === data.snapshot_id) finding.state = "stale";
          for (const contract of contracts.values()) if (contract.contract.input_snapshot === data.snapshot_id && contract.state !== "resolved") contract.state = "stale";
          break;
        case "architecture.finding.detected": case "architecture.finding.updated":
          findings.set(data.finding.finding_id, { finding: FindingSchemaParse(data.finding), snapshot_id: data.snapshot_id, state: "detected" }); break;
        case "architecture.remediation.proposed": {
          const contract = RemediationContractSchema.parse(data.contract); contracts.set(contract.contract_id, { contract, task_id: data.task_id, state: "proposed" }); break;
        }
        case "architecture.remediation.approved": {
          const contract = contracts.get(data.contract_id); if (contract) contract.state = "approved"; break;
        }
        case "architecture.verification.completed": {
          const receipt = ValidationReceiptSchema.parse(data.receipt); receipts.push(receipt);
          if (receipt.passed && receipt.target_kind === "snapshot") baseline = receipt.candidate_snapshot;
          break;
        }
        case "architecture.finding.resolved": case "architecture.finding.reopened": {
          const finding = findings.get(data.finding_id);
          if (finding) finding.state = item.event_type.endsWith(".resolved") ? "resolved" : "reopened";
          if (item.event_type.endsWith(".resolved")) { const c = contracts.get(data.contract_id); if (c) c.state = "resolved"; baseline = data.candidate_snapshot; }
          break;
        }
      }
    }
    return { repository_id: repositoryId, snapshots: [...snapshots.values()], current_snapshot: current, verified_baseline: baseline, findings: [...findings.values()], contracts: [...contracts.values()], receipts, invalidated: [...invalidated] };
  }

  private emit(repositoryId: string, eventType: string, data: Record<string, unknown>, execution: Execution | null, taskId?: string) {
    const repo = this.repository(repositoryId);
    const payload = ArchitectureEventSchema.parse({ schema_version: 1, event_type: eventType, artifact_digest: digest(data), data });
    return this.storage.appendEvent({ schema_version: 1, event_type: eventType, occurred_at: this.storage.now(), namespace_id: repo.namespace_id,
      repository_id: repositoryId, workflow_id: execution ? this.storage.getTask(execution.task_id)!.workflow_id : null,
      task_id: execution?.task_id ?? taskId ?? null, attempt_id: execution?.attempt_id ?? null, agent_id: execution?.agent_id ?? null,
      workspace_session_id: execution?.workspace_session_id ?? null, correlation_id: execution?.attempt_id ?? taskId ?? null,
      causation_id: execution?.parent_execution_id ?? null, idempotency_key: null, payload: { architecture: payload }, metadata: { architecture_schema_version: 1 } });
  }

  private replay<T>(repositoryId: string, operation: string, key: string, input: unknown, action: () => T): T {
    const repo = this.repository(repositoryId);
    const cacheKey = `archintel:1:${repo.namespace_id}:${repositoryId}:${operation}:${key}`;
    const hash = digest(input);
    const prior = this.storage.lookupIdempotentResult<{ digest: string; result: T }>(cacheKey);
    if (prior) {
      if (prior.digest !== hash) architectureError("idempotency-conflict", "The key was already used for different inputs");
      return prior.result;
    }
    const result = action(); this.storage.recordIdempotentResult(cacheKey, { digest: hash, result }); return result;
  }

  requestAnalysis(repositoryId: string, revision: string, configurationDigest: string, key: string): Task {
    RevisionSchema.parse(revision);
    return this.storage.transaction(() => this.replay(repositoryId, "request", key, { revision, configurationDigest }, () => {
      const task = this.task(repositoryId, revision, "Architecture analysis", "pending", { configuration_digest: configurationDigest });
      this.emit(repositoryId, "architecture.analysis.requested", { revision, configuration_digest: configurationDigest, task_id: task.task_id }, null, task.task_id);
      return task;
    }));
  }

  private task(repositoryId: string, revision: string, title: string, status: Task["status"], data: unknown, dependencies: string[] = []): Task {
    this.repository(repositoryId);
    for (const dependency of dependencies) if (this.storage.getTask(dependency)?.repository_id !== repositoryId) architectureError("cross-repository-dependency", dependency);
    const now = this.storage.now();
    const task: Task = { task_id: this.storage.generateId("task"), repository_id: repositoryId, workflow_id: "wf_architecture", parent_task_id: null,
      title, description: JSON.stringify({ archintel: 1, data }), status, priority: 0, required_capabilities: ["architecture"], dependencies,
      join_policy: "all", base_sha: revision, branch: null, idempotency_key: null, deadline_at: null, created_at: now, updated_at: now };
    this.storage.saveTask(task); return task;
  }

  claim(taskId: string, agentId: string, workspaceSessionId: string) {
    return this.storage.transaction(() => {
      const task = this.storage.getTask(taskId);
      if (!task) architectureError("task-not-found", taskId, 404);
      const agent = this.storage.getAgent(agentId);
      if (!agent || agent.namespace_id !== this.repository(task.repository_id).namespace_id || ["revoked", "offline"].includes(agent.status)) architectureError("agent-not-eligible", agentId, 403);
      const view = this.view(task.repository_id);
      const contract = view.contracts.find(c => c.task_id === taskId);
      if (contract) {
        if (contract.state !== "approved") architectureError("authorization-required", contract.state, 403);
        this.currentSnapshot(task.repository_id, contract.contract.input_snapshot);
      } else if (!this.events(task.repository_id).some(e => e.event.task_id === taskId && e.event_type === "architecture.analysis.requested")) {
        const meta = JSON.parse(task.description);
        if (!meta?.data?.verification_target) architectureError("architecture-task-required", taskId);
      }
      const paths = contract?.contract.paths ?? [];
      const now = Date.parse(this.storage.now());
      for (const lock of this.storage.listUnreleasedPathLocks(task.repository_id)) {
        if (lock.agent_id === agentId || Date.parse(lock.expires_at) <= now) continue;
        if (paths.some(p => lock.paths.some(q => pathGlobsOverlap(canonicalizePathGlob(p), canonicalizePathGlob(q))))) architectureError("path-locked", lock.lock_id);
      }
      const claim = this.engine.claimTask({ taskId, agentId, workspaceSessionId,
        requiredResources: contract ? paths.map(resourceKey => ({ resourceKey, resourceType: "path" as const, mode: "write" as const })) : [{ resourceType: "custom", resourceKey: `architecture:${taskId}`, mode: "exclusive" }] });
      for (const path of paths) this.storage.savePathLock({ lock_id: this.storage.generateId("lock"), repository_id: task.repository_id, task_id: taskId,
        agent_id: agentId, paths: [path], acquired_at: this.storage.now(), heartbeat_at: this.storage.now(), expires_at: claim.attempt.expires_at, released_at: null });
      const execution = this.execution({ task_id: taskId, attempt_id: claim.attempt.attempt_id, fencing_token: claim.fencingToken });
      this.emit(task.repository_id, "architecture.analysis.started", { task_id: taskId }, execution);
      return claim;
    });
  }

  execution(holder: Holder, parentExecutionId: string | null = null): Execution {
    const attempt = currentProgressAttempt(this.storage, holder.task_id, holder.attempt_id, holder.fencing_token);
    const task = this.storage.getTask(holder.task_id)!; this.repository(task.repository_id);
    if (parentExecutionId) {
      const parent = this.storage.getAttempt(parentExecutionId);
      if (!parent || this.storage.getTask(parent.task_id)?.repository_id !== task.repository_id) architectureError("invalid-parent-execution", parentExecutionId);
    }
    return { repository_id: task.repository_id, revision: RevisionSchema.parse(task.base_sha), task_id: task.task_id,
      attempt_id: attempt.attempt_id, execution_id: attempt.attempt_id, agent_id: attempt.agent_id, workspace_session_id: attempt.workspace_session_id,
      fencing_token: holder.fencing_token, parent_execution_id: parentExecutionId };
  }

  private owned(holder: Holder, supplied: Execution) {
    const expected = this.execution(holder, supplied.parent_execution_id);
    if (digest(expected) !== digest(supplied)) architectureError("lineage-mismatch", "Artifact identity does not match its current GitaMesh attempt");
    return expected;
  }

  private currentSnapshot(repositoryId: string, snapshotId: string): Snapshot {
    const view = this.view(repositoryId), snapshot = view.snapshots.find(s => s.snapshot_id === snapshotId);
    if (!snapshot || view.current_snapshot !== snapshotId || view.invalidated.includes(snapshotId)) architectureError("stale-snapshot", snapshotId);
    return snapshot;
  }

  publishSnapshot(holder: Holder, raw: unknown, key: string): Snapshot {
    const snapshot = SnapshotSchema.parse(raw); assertContentId(snapshot, "snapshot_id");
    return this.storage.transaction(() => {
      const execution = this.owned(holder, snapshot.execution);
      if (snapshot.repository_id !== execution.repository_id || snapshot.revision !== execution.revision || snapshot.working_tree_fingerprint !== null) architectureError("snapshot-binding", "Snapshot must describe the claimed immutable commit");
      const requested = this.events(snapshot.repository_id).find(e => e.event.task_id === holder.task_id && e.event_type === "architecture.analysis.requested");
      if (!requested || requested.data.configuration_digest !== snapshot.configuration_digest) architectureError("configuration-mismatch", "Snapshot configuration differs from the requested analysis");
      for (const finding of snapshot.findings) {
        if (finding.repository_id !== snapshot.repository_id || finding.finding_id !== digest({ repository_id: finding.repository_id, rule_id: finding.rule_id, paths: [...finding.paths].sort() })) architectureError("finding-binding", finding.finding_id);
      }
      if (snapshot.evidence_digest !== digest(snapshot.sources)) architectureError("evidence-digest", "Source manifest changed");
      return this.replay(snapshot.repository_id, "snapshot", key, snapshot, () => {
        const before = this.view(snapshot.repository_id);
        const prior = before.snapshots.find(s => s.snapshot_id === before.current_snapshot);
        if (prior && prior.snapshot_id !== snapshot.snapshot_id) {
          const invalidation = incrementalInvalidation(prior, snapshot);
          if (invalidation.changed_paths.length || prior.revision !== snapshot.revision || prior.configuration_digest !== snapshot.configuration_digest) {
            this.invalidate(execution, prior.snapshot_id, invalidation);
          }
        }
        this.emit(snapshot.repository_id, "architecture.snapshot.created", { snapshot }, execution);
        for (const finding of snapshot.findings) this.emit(snapshot.repository_id, before.findings.some(f => f.finding.finding_id === finding.finding_id) ? "architecture.finding.updated" : "architecture.finding.detected", { finding, snapshot_id: snapshot.snapshot_id }, execution);
        return snapshot;
      });
    });
  }

  private invalidate(execution: Execution, snapshotId: string, invalidation: IncrementalInvalidation) {
    this.emit(execution.repository_id, "architecture.snapshot.invalidated", {
      snapshot_id: snapshotId,
      paths: invalidation.changed_paths,
      affected_paths: invalidation.affected_paths,
      affected_components: invalidation.affected_components,
      reusable_components: invalidation.reusable_components,
    }, execution);
    for (const c of this.view(execution.repository_id).contracts.filter(c => c.contract.input_snapshot === snapshotId && c.state !== "resolved")) {
      const task = this.storage.getTask(c.task_id)!;
      if (["pending", "queued", "awaiting_approval"].includes(task.status)) this.storage.saveTask({ ...task, status: "blocked", updated_at: this.storage.now() });
    }
  }

  propose(holder: Holder, snapshotId: string, findingId: string): ContractView {
    return this.storage.transaction(() => {
      const execution = this.execution(holder), snapshot = this.currentSnapshot(execution.repository_id, snapshotId);
      if (execution.revision !== snapshot.revision) architectureError("revision-mismatch", snapshot.revision);
      const finding = snapshot.findings.find(f => f.finding_id === findingId);
      if (!finding) architectureError("finding-not-found", findingId, 404);
      const existing = this.view(execution.repository_id).contracts.find(c => c.contract.finding_id === findingId && c.contract.input_snapshot === snapshotId);
      if (existing) return existing;
      const body = { schema_version: 1 as const, repository_id: execution.repository_id, finding_id: findingId, input_snapshot: snapshotId, expected_revision: snapshot.revision,
        paths: finding.paths, components: finding.components, shared_contracts: sharedDependencies(snapshot, finding.paths), acceptance_rule: finding.rule_id,
        constraints: ["local branch and commits only", "no paid API calls", "independent verification required"], execution, created_at: this.storage.now(),
        adc: { protocol: "gitamesh-architecture-proposal/1" as const, target: "agent-delivery-control" as const, authorization_required: true as const } };
      const contract = RemediationContractSchema.parse({ ...body, contract_id: digest(body) });
      const task = this.task(execution.repository_id, snapshot.revision, `Remediate: ${finding.title}`, "awaiting_approval", { contract_id: contract.contract_id }, [holder.task_id]);
      this.emit(execution.repository_id, "architecture.remediation.proposed", { contract, task_id: task.task_id }, execution);
      return { contract, task_id: task.task_id, state: "proposed" };
    });
  }

  /** Caller must pass the daemon's existing admin authorization gate first. */
  approve(holder: Holder, raw: Authorization): ContractView {
    const authorization = AuthorizationSchema.parse(raw);
    return this.storage.transaction(() => {
      const execution = this.execution(holder), view = this.view(execution.repository_id);
      const c = view.contracts.find(c => c.contract.contract_id === authorization.contract_id);
      if (!c) architectureError("contract-not-found", authorization.contract_id, 404);
      const snapshot = this.currentSnapshot(execution.repository_id, c.contract.input_snapshot);
      if (authorization.input_snapshot !== snapshot.snapshot_id || authorization.expected_revision !== snapshot.revision || execution.revision !== snapshot.revision || Date.parse(authorization.expires_at) <= Date.parse(this.storage.now())) architectureError("stale-authorization", "Authorization must bind current evidence and be unexpired");
      if (c.state === "approved") return c;
      if (c.state !== "proposed") architectureError("contract-not-proposed", c.state);
      const task = this.storage.getTask(c.task_id)!;
      if (task.status !== "awaiting_approval") architectureError("task-not-awaiting-approval", task.status);
      this.storage.saveTask({ ...task, status: "queued", updated_at: this.storage.now() });
      this.emit(execution.repository_id, "architecture.remediation.approved", { contract_id: c.contract.contract_id, authorization }, execution);
      return { ...c, state: "approved" };
    });
  }

  requestVerification(repositoryId: string, candidateSnapshotId: string, targetKind: "snapshot" | "remediation", targetId: string, key: string): Task {
    return this.storage.transaction(() => this.replay(repositoryId, "verification-request", key, { candidateSnapshotId, targetKind, targetId }, () => {
      const snapshot = this.currentSnapshot(repositoryId, candidateSnapshotId);
      if (targetKind === "snapshot" && targetId !== candidateSnapshotId) architectureError("target-mismatch", targetId);
      if (targetKind === "remediation" && !this.view(repositoryId).contracts.some(c => c.contract.contract_id === targetId)) architectureError("contract-not-found", targetId, 404);
      return this.task(repositoryId, snapshot.revision, "Independent architecture verification", "pending", { verification_target: targetId, target_kind: targetKind, candidate_snapshot: candidateSnapshotId });
    }));
  }

  recordValidation(holder: Holder, raw: unknown, key: string): ValidationReceipt {
    const receipt = ValidationReceiptSchema.parse(raw); assertContentId(receipt, "receipt_id");
    return this.storage.transaction(() => {
      const execution = this.owned(holder, receipt.execution);
      const view = this.view(execution.repository_id), candidate = this.currentSnapshot(execution.repository_id, receipt.candidate_snapshot);
      const meta = JSON.parse(this.storage.getTask(holder.task_id)!.description).data;
      if (receipt.repository_id !== execution.repository_id || execution.revision !== candidate.revision || meta?.verification_target !== receipt.target_id || meta?.candidate_snapshot !== receipt.candidate_snapshot || meta?.target_kind !== receipt.target_kind) architectureError("verification-binding", "Receipt does not match the assigned verifier task");
      if (execution.agent_id === candidate.execution.agent_id) architectureError("independent-verifier-required", "Candidate analyzer cannot verify its own snapshot", 403);
      if (receipt.target_kind === "snapshot") {
        if (receipt.target_id !== candidate.snapshot_id || receipt.input_snapshot !== candidate.snapshot_id || receipt.contract_digest !== null) architectureError("target-mismatch", receipt.target_id);
      } else {
        const c = view.contracts.find(c => c.contract.contract_id === receipt.target_id);
        if (!c || receipt.input_snapshot !== c.contract.input_snapshot || receipt.contract_digest !== digest(c.contract) || !this.events(execution.repository_id).some(e => e.event_type === "architecture.remediation.approved" && e.data.contract_id === c.contract.contract_id)) architectureError("contract-binding", receipt.target_id);
        const original = view.snapshots.find(s => s.snapshot_id === c.contract.input_snapshot)!;
        const implementation = candidate.execution.parent_execution_id && this.storage.getAttempt(candidate.execution.parent_execution_id);
        if (!implementation || implementation.task_id !== c.task_id) architectureError("candidate-lineage", "Candidate analysis must descend from the authorized implementation attempt");
        const agents = new Set([original.execution.agent_id, c.contract.execution.agent_id]);
        for (const event of this.storage.listEventsForRepository(execution.repository_id)) if (event.task_id === c.task_id && event.agent_id) agents.add(event.agent_id);
        if (agents.has(execution.agent_id)) architectureError("independent-verifier-required", "Implementer cannot verify the remediation", 403);
      }
      if (receipt.passed && receipt.checks.some(c => c.exit_code !== 0 || c.passed_count < 1)) architectureError("failed-check", "A passing receipt must include observed passing checks");
      if (Date.parse(receipt.completed_at) > Date.parse(this.storage.now()) + 1000) architectureError("future-receipt", receipt.completed_at);
      return this.replay(execution.repository_id, "validation", key, receipt, () => { this.emit(execution.repository_id, "architecture.verification.completed", { receipt }, execution); return receipt; });
    });
  }

  reconcile(holder: Holder, contractId: string, receiptId: string) {
    return this.storage.transaction(() => {
      const execution = this.execution(holder), view = this.view(execution.repository_id);
      const c = view.contracts.find(c => c.contract.contract_id === contractId), receipt = view.receipts.find(r => r.receipt_id === receiptId);
      if (!c || !receipt || receipt.target_id !== contractId || receipt.target_kind !== "remediation") architectureError("verification-required", "No accepted independent receipt for this contract");
      const candidate = this.currentSnapshot(execution.repository_id, receipt.candidate_snapshot);
      if (execution.revision !== candidate.revision) architectureError("revision-mismatch", candidate.revision);
      const resolved = receipt.passed && !candidate.findings.some(f => f.finding_id === c.contract.finding_id);
      const previous = this.events(execution.repository_id).find(e => e.event_type === (resolved ? "architecture.finding.resolved" : "architecture.finding.reopened") && e.data.receipt_id === receiptId && e.data.contract_id === contractId);
      if (!previous) this.emit(execution.repository_id, resolved ? "architecture.finding.resolved" : "architecture.finding.reopened", { finding_id: c.contract.finding_id, contract_id: contractId, receipt_id: receiptId, candidate_snapshot: candidate.snapshot_id }, execution);
      return { resolved, finding_id: c.contract.finding_id, candidate_snapshot: candidate.snapshot_id };
    });
  }

  finish(holder: Holder, result: Record<string, unknown> = {}) {
    return this.storage.transaction(() => {
      const execution = this.execution(holder), c = this.view(execution.repository_id).contracts.find(c => c.task_id === holder.task_id);
      if (c && c.state !== "resolved") architectureError("verification-required", "Remediation completion requires independent reconciliation");
      const response = this.engine.completeAttempt({ attemptId: holder.attempt_id, fencingToken: holder.fencing_token, result });
      for (const lock of this.storage.listUnreleasedPathLocks(execution.repository_id)) if (lock.task_id === holder.task_id && lock.agent_id === execution.agent_id) this.storage.savePathLock({ ...lock, released_at: this.storage.now() });
      return response;
    });
  }

  assertTaskCompletion(taskId: string) {
    const task = this.storage.getTask(taskId);
    if (!task) return;
    let metadata: any;
    try { metadata = JSON.parse(task.description); } catch { return; }
    if (metadata?.archintel !== 1 || !metadata.data?.contract_id) return;
    const contract = this.view(task.repository_id).contracts.find(c => c.task_id === taskId);
    if (!contract || contract.state !== "resolved") architectureError("verification-required", "Architecture remediation requires independent validation and reconciliation");
  }

  lineage(repositoryId: string): ProvenanceRecord[] {
    const view = this.view(repositoryId);
    const parentOf = new Map<string, string | null>();
    for (const s of view.snapshots) parentOf.set(s.execution.attempt_id, s.execution.parent_execution_id);
    for (const c of view.contracts) parentOf.set(c.contract.execution.attempt_id, c.contract.execution.parent_execution_id);
    for (const r of view.receipts) parentOf.set(r.execution.attempt_id, r.execution.parent_execution_id);
    const chain = (attemptId: string): string[] => {
      const out: string[] = [];
      let cursor = parentOf.get(attemptId) ?? null;
      const seen = new Set<string>([attemptId]);
      while (cursor && !seen.has(cursor)) {
        seen.add(cursor);
        out.push(cursor);
        cursor = parentOf.get(cursor) ?? null;
      }
      return out;
    };
    const records: ProvenanceRecord[] = [];
    for (const s of view.snapshots) {
      records.push({
        artifact_kind: "snapshot",
        artifact_id: s.snapshot_id,
        artifact_digest: digest(s),
        repository_id: s.repository_id,
        revision: s.revision,
        task_id: s.execution.task_id,
        execution_id: s.execution.execution_id,
        attempt_id: s.execution.attempt_id,
        parent_execution_id: s.execution.parent_execution_id,
        parent_chain: chain(s.execution.attempt_id),
        agent_id: s.execution.agent_id,
        workspace_session_id: s.execution.workspace_session_id,
        contract_digest: null,
        input_snapshot: null,
        validation_results: null,
        completed_at: s.generated_at,
      });
    }
    for (const c of view.contracts) {
      records.push({
        artifact_kind: "contract",
        artifact_id: c.contract.contract_id,
        artifact_digest: digest(c.contract),
        repository_id: c.contract.repository_id,
        revision: c.contract.expected_revision,
        task_id: c.contract.execution.task_id,
        execution_id: c.contract.execution.execution_id,
        attempt_id: c.contract.execution.attempt_id,
        parent_execution_id: c.contract.execution.parent_execution_id,
        parent_chain: chain(c.contract.execution.attempt_id),
        agent_id: c.contract.execution.agent_id,
        workspace_session_id: c.contract.execution.workspace_session_id,
        contract_digest: digest(c.contract),
        input_snapshot: c.contract.input_snapshot,
        validation_results: null,
        completed_at: c.contract.created_at,
      });
    }
    for (const r of view.receipts) {
      records.push({
        artifact_kind: "receipt",
        artifact_id: r.receipt_id,
        artifact_digest: digest(r),
        repository_id: r.repository_id,
        revision: r.execution.revision,
        task_id: r.execution.task_id,
        execution_id: r.execution.execution_id,
        attempt_id: r.execution.attempt_id,
        parent_execution_id: r.execution.parent_execution_id,
        parent_chain: chain(r.execution.attempt_id),
        agent_id: r.execution.agent_id,
        workspace_session_id: r.execution.workspace_session_id,
        contract_digest: r.contract_digest,
        input_snapshot: r.input_snapshot,
        validation_results: { passed: r.passed, checks_count: r.checks.length },
        completed_at: r.completed_at,
      });
    }
    return records;
  }

  resolveProvenance(repositoryId: string, artifactId: string): ProvenanceRecord {
    const record = this.lineage(repositoryId).find(r => r.artifact_id === artifactId);
    if (!record) architectureError("artifact-not-found", artifactId, 404);
    return record;
  }

  fail(holder: Holder, message: string) {
    return this.storage.transaction(() => {
      const execution = this.execution(holder);
      this.emit(execution.repository_id, "architecture.analysis.failed", { detail: message.slice(0, 2000) }, execution);
      return this.engine.failAttempt({ attemptId: holder.attempt_id, fencingToken: holder.fencing_token, error: message.slice(0, 2000) });
    });
  }
}

// Kept here to force validation during event replay, including older persisted payloads.
import { FindingSchema } from "./contracts.js";
function FindingSchemaParse(value: unknown) { return FindingSchema.parse(value); }

export function changedPaths(before: Snapshot, after: Snapshot): string[] {
  const old = new Map(before.sources.map(s => [s.path, s.digest])), next = new Map(after.sources.map(s => [s.path, s.digest]));
  return [...new Set([...old.keys(), ...next.keys()])].filter(p => old.get(p) !== next.get(p)).sort();
}
export function incrementalInvalidation(before: Snapshot, after: Snapshot): IncrementalInvalidation {
  const changed = changedPaths(before, after);
  const affected = new Set(changed);
  const edges = [...before.dependencies, ...after.dependencies];
  let expanded = true;
  while (expanded) {
    expanded = false;
    for (const edge of edges) {
      if (affected.has(edge.to) && !affected.has(edge.from)) {
        affected.add(edge.from);
        expanded = true;
      }
    }
  }
  const sourceDigest = new Map(after.sources.map(s => [s.path, s.digest]));
  const affectedComponents: string[] = [];
  const reusableComponents: { component_id: string; digest: string }[] = [];
  for (const component of after.components) {
    if (component.paths.some(p => affected.has(p))) {
      affectedComponents.push(component.component_id);
    } else {
      reusableComponents.push({
        component_id: component.component_id,
        digest: digest(component.paths.map(p => [p, sourceDigest.get(p) ?? null])),
      });
    }
  }
  return {
    changed_paths: changed,
    affected_paths: [...affected].sort(),
    affected_components: affectedComponents.sort(),
    reusable_components: reusableComponents.sort((a, b) => a.component_id.localeCompare(b.component_id)),
  };
}
export function sharedDependencies(snapshot: Snapshot, paths: string[]): string[] {
  const affected = new Set(paths);
  return [...new Set(snapshot.dependencies.filter(d => affected.has(d.from) || affected.has(d.to)).map(d => d.to))].sort();
}
export function semanticConflicts(snapshot: Snapshot, tasks: { task_id: string; paths: string[] }[]) {
  const warnings: { left: string; right: string; shared: string[]; advisory: true }[] = [];
  for (let i = 0; i < tasks.length; i++) for (let j = i + 1; j < tasks.length; j++) {
    const left = tasks[i]!, right = tasks[j]!, dependencies = new Set(sharedDependencies(snapshot, left.paths));
    const shared = sharedDependencies(snapshot, right.paths).filter(p => dependencies.has(p));
    if (shared.length) warnings.push({ left: left.task_id, right: right.task_id, shared, advisory: true });
  }
  return warnings;
}
