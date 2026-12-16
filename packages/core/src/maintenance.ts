import {
  GitameshError,
  MESSAGE_BROADCAST,
  type Agent,
  type Message,
  type PathLock,
  type TaskAttempt,
} from "@gitamesh/protocol";
import { GRAPH_PROJECTOR_ID, GraphAnalyticsEngine } from "./analytics.js";
import type { CoordinationEngine } from "./engine.js";
import { SETTLED_TASK_STATES } from "./orchestration.js";
import { canTransitionAgent } from "./state-machines.js";
import {
  CURRENT_SCHEMA_VERSION,
  type EventWithCursor,
  type PruneRetentionCounts,
  type StorageAdapter,
} from "./storage-adapter.js";

export interface IntegrityViolation {
  code:
    | "duplicate_active_attempt"
    | "orphaned_active_attempt"
    | "active_attempt_on_settled_task"
    | "orphaned_resource_claim"
    | "stale_claim_fencing_token"
    | "non_monotonic_repository_sequence"
    | "outdated_schema_version";
  entity_id: string;
  detail: string;
}

export interface StorageIntegrityReport {
  healthy: boolean;
  checked_at: string;
  schema: {
    current_version: number;
    applied_version: number;
    up_to_date: boolean;
  };
  counts: {
    repositories: number;
    agents: number;
    devices: number;
    workflows: number;
    tasks: number;
    active_attempts: number;
    active_claims: number;
    unreleased_locks: number;
    events: number;
    messages: number;
    webhooks: number;
  };
  violations: IntegrityViolation[];
}

export function auditStorageIntegrity(storage: StorageAdapter): StorageIntegrityReport {
  const checkedAt = storage.now();
  const violations: IntegrityViolation[] = [];

  const migrations = storage.listSchemaMigrations();
  const appliedVersion =
    migrations.length > 0 ? migrations[migrations.length - 1]!.version : 0;
  const upToDate = appliedVersion >= CURRENT_SCHEMA_VERSION;
  if (!upToDate) {
    violations.push({
      code: "outdated_schema_version",
      entity_id: "schema_migrations",
      detail: `Applied schema version ${appliedVersion} is behind CURRENT_SCHEMA_VERSION ${CURRENT_SCHEMA_VERSION}.`,
    });
  }

  const repositories = storage.listRepositories();
  const agents = storage.listAgents();
  const devices = storage.listDevices();
  const workflows = storage.listWorkflows();
  const tasks = storage.listTasks();
  const taskById = new Map(tasks.map((t) => [t.task_id, t]));
  const activeAttempts = storage.listActiveAttempts();
  const activeAttemptById = new Map(activeAttempts.map((a) => [a.attempt_id, a]));
  const activeClaims = storage.listActiveResourceClaims();
  const unreleasedLocks = storage.listUnreleasedPathLocks();
  const allEvents = storage.listAllEvents();
  const messages = storage.listMessages();
  const webhooks = storage.listWebhooks();

  // Invariant A & B: at-most-one active attempt per task + valid task state
  const seenActiveByTask = new Map<string, string>();
  for (const attempt of activeAttempts) {
    const prev = seenActiveByTask.get(attempt.task_id);
    if (prev) {
      violations.push({
        code: "duplicate_active_attempt",
        entity_id: attempt.task_id,
        detail: `Task ${attempt.task_id} has multiple active attempts (${prev}, ${attempt.attempt_id}).`,
      });
    } else {
      seenActiveByTask.set(attempt.task_id, attempt.attempt_id);
    }

    const parentTask = taskById.get(attempt.task_id);
    if (!parentTask) {
      violations.push({
        code: "orphaned_active_attempt",
        entity_id: attempt.attempt_id,
        detail: `Active attempt ${attempt.attempt_id} references missing task ${attempt.task_id}.`,
      });
    } else if (SETTLED_TASK_STATES.has(parentTask.status)) {
      violations.push({
        code: "active_attempt_on_settled_task",
        entity_id: attempt.attempt_id,
        detail: `Active attempt ${attempt.attempt_id} belongs to settled task ${parentTask.task_id} (${parentTask.status}).`,
      });
    }
  }

  // Invariant C: active resource claims belong to active attempts with matching fencing_token
  for (const claim of activeClaims) {
    const ownerAttempt = activeAttemptById.get(claim.attempt_id);
    if (!ownerAttempt) {
      violations.push({
        code: "orphaned_resource_claim",
        entity_id: claim.resource_claim_id,
        detail: `Active resource claim ${claim.resource_claim_id} references non-active attempt ${claim.attempt_id}.`,
      });
    } else if (ownerAttempt.fencing_token !== claim.fencing_token) {
      violations.push({
        code: "stale_claim_fencing_token",
        entity_id: claim.resource_claim_id,
        detail: `Claim ${claim.resource_claim_id} fencing_token (${claim.fencing_token}) != attempt fencing_token (${ownerAttempt.fencing_token}).`,
      });
    }
  }

  // Invariant D: monotonic per-repository event sequences
  for (const repo of repositories) {
    const repoEvents = storage.listEventsForRepository(repo.repository_id);
    let lastSeq = 0;
    for (const ev of repoEvents) {
      if (ev.repository_sequence <= lastSeq) {
        violations.push({
          code: "non_monotonic_repository_sequence",
          entity_id: ev.event_id,
          detail: `Event ${ev.event_id} in ${repo.repository_id} has sequence ${ev.repository_sequence} <= previous ${lastSeq}.`,
        });
      }
      lastSeq = ev.repository_sequence;
    }
  }

  return {
    healthy: violations.length === 0,
    checked_at: checkedAt,
    schema: {
      current_version: CURRENT_SCHEMA_VERSION,
      applied_version: appliedVersion,
      up_to_date: upToDate,
    },
    counts: {
      repositories: repositories.length,
      agents: agents.length,
      devices: devices.length,
      workflows: workflows.length,
      tasks: tasks.length,
      active_attempts: activeAttempts.length,
      active_claims: activeClaims.length,
      unreleased_locks: unreleasedLocks.length,
      events: allEvents.length,
      messages: messages.length,
      webhooks: webhooks.length,
    },
    violations,
  };
}

export interface CompactStorageOptions {
  now?: string;
  retainEventsDays?: number;
  retainEventsBeforeIso?: string;
  retainWebhookDeliveriesDays?: number;
  retainWebhookDeliveriesBeforeIso?: string;
  retainIdempotencyDays?: number;
  retainIdempotencyBeforeIso?: string;
  retainReleasedLocksDays?: number;
  retainReleasedLocksBeforeIso?: string;
  dryRun?: boolean;
}

export interface CompactStorageReport extends PruneRetentionCounts {
  compacted_at: string;
  dry_run: boolean;
  safe_max_event_cursor: number | null;
  protected_task_count: number;
}

function daysAgoIso(nowMs: number, days: number | undefined): string | undefined {
  if (days === undefined) return undefined;
  return new Date(nowMs - Math.max(0, days) * 86_400_000).toISOString();
}

/**
 * Safely prunes historical storage rows while protecting:
 *  1. Unprojected events needed by `GraphAnalyticsEngine` (syncs projection first).
 *  2. Undispatched events needed by enabled `WebhookSubscription`s.
 *  3. Events belonging to non-settled tasks or children of non-settled parent
 *     orchestrations (so `collectSubtaskResults` never loses child outcomes).
 *  4. Active/retrying webhook deliveries and unreleased path locks.
 */
export function compactStorage(
  storage: StorageAdapter,
  options: CompactStorageOptions = {},
): CompactStorageReport {
  const nowIso = options.now ?? storage.now();
  const nowMs = Date.parse(nowIso);

  const eventsBeforeIso =
    options.retainEventsBeforeIso ?? daysAgoIso(nowMs, options.retainEventsDays);
  const webhookDeliveriesBeforeIso =
    options.retainWebhookDeliveriesBeforeIso ??
    daysAgoIso(nowMs, options.retainWebhookDeliveriesDays);
  const idempotencyBeforeIso =
    options.retainIdempotencyBeforeIso ?? daysAgoIso(nowMs, options.retainIdempotencyDays);
  const releasedLocksBeforeIso =
    options.retainReleasedLocksBeforeIso ?? daysAgoIso(nowMs, options.retainReleasedLocksDays);

  let safeMaxCursor: number | undefined;
  const protectedTaskIds = new Set<string>();

  if (eventsBeforeIso) {
    if (!options.dryRun) {
      const analytics = new GraphAnalyticsEngine(storage);
      analytics.syncProjection();
    }
    const graphCp = storage.getGraphCheckpoint(GRAPH_PROJECTOR_ID);
    const { nextCursor } = storage.listEventsSince(0, { limit: 1 });
    // Determine highest cursor safely processed by both graph projector and enabled webhooks
    const cursors: number[] = [];
    if (graphCp) cursors.push(graphCp.last_applied_cursor);
    else if (options.dryRun) {
      const latest = storage.listEventsSince(0, { limit: 100_000 });
      cursors.push(latest.nextCursor);
    } else {
      cursors.push(nextCursor);
    }
    for (const wh of storage.listWebhooks({ enabledOnly: true })) {
      cursors.push(wh.last_dispatched_cursor);
    }
    safeMaxCursor = cursors.length > 0 ? Math.min(...cursors) : 0;

    // Protect all non-settled tasks and any child of a non-settled parent task
    const allTasks = storage.listTasks();
    const unsettledIds = new Set(
      allTasks.filter((t) => !SETTLED_TASK_STATES.has(t.status)).map((t) => t.task_id),
    );
    for (const t of allTasks) {
      if (unsettledIds.has(t.task_id) || (t.parent_task_id && unsettledIds.has(t.parent_task_id))) {
        protectedTaskIds.add(t.task_id);
      }
    }
  }

  const counts = storage.pruneRetention({
    eventsBeforeIso,
    maxEventCursorInclusive: safeMaxCursor,
    protectedTaskIds: [...protectedTaskIds],
    webhookDeliveriesBeforeIso,
    idempotencyBeforeIso,
    releasedLocksBeforeIso,
    dryRun: options.dryRun,
  });

  return {
    compacted_at: nowIso,
    dry_run: Boolean(options.dryRun),
    safe_max_event_cursor: safeMaxCursor ?? null,
    protected_task_count: protectedTaskIds.size,
    ...counts,
  };
}

export interface PortableSnapshot {
  format: "gitamesh-portable-snapshot-v1";
  schema_version: number;
  exported_at: string;
  namespace_filter: string | null;
  migrations: ReturnType<StorageAdapter["listSchemaMigrations"]>;
  repositories: ReturnType<StorageAdapter["listRepositories"]>;
  agents: ReturnType<StorageAdapter["listAgents"]>;
  devices: ReturnType<StorageAdapter["listDevices"]>;
  workflows: ReturnType<StorageAdapter["listWorkflows"]>;
  tasks: ReturnType<StorageAdapter["listTasks"]>;
  unreleased_locks: ReturnType<StorageAdapter["listUnreleasedPathLocks"]>;
  webhooks: Array<Omit<ReturnType<StorageAdapter["listWebhooks"]>[number], "secret"> & { has_secret: boolean }>;
  prompts: ReturnType<StorageAdapter["listPromptTemplates"]>;
  guardrails: ReturnType<StorageAdapter["listGuardrailRules"]>;
  datasets: ReturnType<StorageAdapter["listDatasets"]>;
  experiments: ReturnType<StorageAdapter["listExperiments"]>;
}

/**
 * Exports a portable, secret-redacted JSON snapshot of mesh state (never
 * exports raw bearer token hashes or webhook signing secrets).
 */
export function exportPortableSnapshot(
  storage: StorageAdapter,
  options?: { namespaceId?: string },
): PortableSnapshot {
  const ns = options?.namespaceId;
  const repositories = storage
    .listRepositories()
    .filter((r) => (ns ? r.namespace_id === ns : true));
  const repoIds = new Set(repositories.map((r) => r.repository_id));

  return {
    format: "gitamesh-portable-snapshot-v1",
    schema_version: CURRENT_SCHEMA_VERSION,
    exported_at: storage.now(),
    namespace_filter: ns ?? null,
    migrations: storage.listSchemaMigrations(),
    repositories,
    agents: storage.listAgents().filter((a) => (ns ? a.namespace_id === ns : true)),
    devices: storage.listDevices({ namespaceId: ns }),
    workflows: storage
      .listWorkflows()
      .filter((w) => (ns ? repoIds.has(w.repository_id) : true)),
    tasks: storage
      .listTasks()
      .filter((t) => (ns ? repoIds.has(t.repository_id) : true)),
    unreleased_locks: storage
      .listUnreleasedPathLocks()
      .filter((l) => (ns ? repoIds.has(l.repository_id) : true)),
    webhooks: storage.listWebhooks({ namespaceId: ns }).map(({ secret, ...rest }) => ({
      ...rest,
      has_secret: Boolean(secret && secret.length > 0),
    })),
    prompts: storage.listPromptTemplates({ namespaceId: ns }),
    guardrails: storage.listGuardrailRules({ namespaceId: ns }),
    datasets: storage.listDatasets({ namespaceId: ns }),
    experiments: storage.listExperiments({ namespaceId: ns }),
  };
}

export interface ImportPortableSnapshotOptions {
  dryRun?: boolean;
}

export interface ImportPortableSnapshotReport {
  restored_at: string;
  dry_run: boolean;
  source_schema_version: number;
  counts: {
    repositories: number;
    agents: number;
    devices: number;
    workflows: number;
    tasks: number;
    requeued_inflight_tasks: number;
    unreleased_locks: number;
    webhooks: number;
    disabled_webhooks_needing_secret_rotation: number;
    prompts: number;
    guardrails: number;
    datasets: number;
    experiments: number;
  };
  integrity_healthy: boolean;
}

/**
 * Validates and idempotently merges a `PortableSnapshot` into any `StorageAdapter`
 * (supporting SQLite <-> Postgres cross-backend disaster recovery):
 *  - Normalizes orphaned in-flight tasks (`running` / `claiming` /
 *    `awaiting_approval` with no active attempt on the target DB) back to
 *    `queued` so workers can safely claim them.
 *  - Preserves existing webhook secrets when updating in-place, or disables
 *    newly imported webhooks (`enabled: false`) until the operator rotates
 *    their redacted signing secret.
 */
export function importPortableSnapshot(
  storage: StorageAdapter,
  snapshot: PortableSnapshot,
  options: ImportPortableSnapshotOptions = {},
): ImportPortableSnapshotReport {
  if (!snapshot || snapshot.format !== "gitamesh-portable-snapshot-v1") {
    throw new GitameshError({
      type: "https://gitamesh.dev/problems/invalid-portable-snapshot",
      title: "Invalid portable snapshot format",
      status: 422,
      detail: `Expected format="gitamesh-portable-snapshot-v1", got "${String((snapshot as { format?: unknown })?.format)}".`,
    });
  }
  if (
    typeof snapshot.schema_version !== "number" ||
    snapshot.schema_version < 1 ||
    snapshot.schema_version > CURRENT_SCHEMA_VERSION
  ) {
    throw new GitameshError({
      type: "https://gitamesh.dev/problems/incompatible-snapshot-version",
      title: "Incompatible snapshot schema version",
      status: 422,
      detail: `Snapshot schema_version ${snapshot.schema_version} exceeds daemon CURRENT_SCHEMA_VERSION ${CURRENT_SCHEMA_VERSION}.`,
    });
  }

  const dryRun = Boolean(options.dryRun);
  const nowIso = storage.now();

  const repos = snapshot.repositories ?? [];
  const agents = snapshot.agents ?? [];
  const devices = snapshot.devices ?? [];
  const workflows = snapshot.workflows ?? [];
  const tasks = snapshot.tasks ?? [];
  const locks = snapshot.unreleased_locks ?? [];
  const webhooks = snapshot.webhooks ?? [];
  const prompts = snapshot.prompts ?? [];
  const guardrails = snapshot.guardrails ?? [];
  const datasets = snapshot.datasets ?? [];
  const experiments = snapshot.experiments ?? [];

  let requeuedInflightTasks = 0;
  let disabledWebhooks = 0;

  storage.transaction(() => {
    for (const r of repos) {
      if (!dryRun) storage.saveRepository(r);
    }
    for (const a of agents) {
      if (!dryRun) storage.saveAgent(a);
    }
    for (const d of devices) {
      if (!dryRun) storage.saveDevice(d);
    }
    for (const wf of workflows) {
      if (!dryRun) storage.saveWorkflow(wf);
    }
    for (const t of tasks) {
      const isInflight =
        t.status === "running" ||
        t.status === "claiming" ||
        t.status === "awaiting_approval";
      const hasActiveAttempt =
        isInflight && storage.getActiveAttemptsForTask(t.task_id).length > 0;
      const normalizedStatus = isInflight && !hasActiveAttempt ? "queued" : t.status;
      if (normalizedStatus !== t.status) {
        requeuedInflightTasks += 1;
      }
      if (!dryRun) {
        storage.saveTask({
          ...t,
          status: normalizedStatus,
        });
      }
    }
    for (const l of locks) {
      if (!dryRun) storage.savePathLock(l);
    }
    for (const p of prompts) {
      if (!dryRun) storage.savePromptTemplate(p);
    }
    for (const g of guardrails) {
      if (!dryRun) storage.saveGuardrailRule(g);
    }
    for (const ds of datasets) {
      if (!dryRun) storage.saveDataset(ds);
    }
    for (const exp of experiments) {
      if (!dryRun) storage.saveExperiment(exp);
    }
    for (const wh of webhooks) {
      const { has_secret: _hasSecret, ...rest } = wh;
      const existing = storage.getWebhook(wh.webhook_id);
      if (existing) {
        if (!dryRun) {
          storage.saveWebhook({
            ...rest,
            secret: existing.secret,
          });
        }
      } else {
        if (rest.enabled) disabledWebhooks += 1;
        if (!dryRun) {
          storage.saveWebhook({
            ...rest,
            enabled: false,
            secret: "whsec_restored_rotate_secret_before_enabling",
          });
        }
      }
    }
  });

  const integrity = auditStorageIntegrity(storage);

  return {
    restored_at: nowIso,
    dry_run: dryRun,
    source_schema_version: snapshot.schema_version,
    counts: {
      repositories: repos.length,
      agents: agents.length,
      devices: devices.length,
      workflows: workflows.length,
      tasks: tasks.length,
      requeued_inflight_tasks: requeuedInflightTasks,
      unreleased_locks: locks.length,
      webhooks: webhooks.length,
      disabled_webhooks_needing_secret_rotation: disabledWebhooks,
      prompts: prompts.length,
      guardrails: guardrails.length,
      datasets: datasets.length,
      experiments: experiments.length,
    },
    integrity_healthy: integrity.healthy,
  };
}

export interface SweepStaleAgentsOptions {
  staleThresholdMs?: number;
  targetStatus?: "stale" | "offline";
  releaseLocks?: boolean;
  expireLeases?: boolean;
  dryRun?: boolean;
  namespaceId?: string;
  authorizedNamespaces?: string[];
  activeExecutionAgentIds?: Iterable<string>;
}

export interface SweptAgentItem {
  agent_id: string;
  display_name: string;
  runtime: string;
  namespace_id: string;
  previous_status: string;
  next_status: "stale" | "offline";
  last_heartbeat_at: string | null;
  idle_ms: number | null;
}

export interface SweepStaleAgentsReport {
  swept_at: string;
  dry_run: boolean;
  stale_threshold_ms: number;
  target_status: "stale" | "offline";
  swept_agent_count: number;
  released_lock_count: number;
  expired_attempt_count: number;
  swept_agents: SweptAgentItem[];
  released_lock_ids: string[];
  expired_attempt_ids: string[];
}

/**
 * Sweeps agents whose `last_heartbeat_at` exceeds `staleThresholdMs` into
 * `"offline"` or `"stale"`, optionally releasing their unreleased `PathLock`s
 * and expiring stale `TaskAttempt` leases. Supports `dryRun: true` preview.
 */
export function sweepStaleAgentPresence(
  storage: StorageAdapter,
  engine: CoordinationEngine,
  options: SweepStaleAgentsOptions = {},
): SweepStaleAgentsReport {
  const nowIso = storage.now();
  const nowMs = Date.parse(nowIso);
  const staleThresholdMs = Math.max(1_000, options.staleThresholdMs ?? 300_000);
  const targetStatus: "stale" | "offline" = options.targetStatus ?? "offline";
  const releaseLocks = options.releaseLocks ?? true;
  const expireLeases = options.expireLeases ?? true;
  const dryRun = Boolean(options.dryRun);
  const activeExecIds = new Set(options.activeExecutionAgentIds ?? []);
  const allowedNs =
    options.authorizedNamespaces && options.authorizedNamespaces.length > 0
      ? new Set(options.authorizedNamespaces)
      : null;

  const isNamespaceAllowed = (ns: string): boolean => {
    if (options.namespaceId && ns !== options.namespaceId) return false;
    if (allowedNs && !allowedNs.has(ns)) return false;
    return true;
  };

  const repoNamespaceMap = new Map<string, string>();
  for (const repo of storage.listRepositories()) {
    repoNamespaceMap.set(repo.repository_id, repo.namespace_id);
  }
  const isRepoAllowed = (repoId: string): boolean => {
    const ns = repoNamespaceMap.get(repoId) ?? "default";
    return isNamespaceAllowed(ns);
  };

  const sweptAgents: SweptAgentItem[] = [];
  const sweptAgentIds = new Set<string>();
  const releasedLockIds: string[] = [];
  let expiredAttemptIds: string[] = [];

  storage.transaction(() => {
    for (const agent of storage.listAgents()) {
      if (!isNamespaceAllowed(agent.namespace_id)) continue;
      if (activeExecIds.has(agent.agent_id)) continue;
      if (agent.status === targetStatus) continue;
      if (
        agent.status !== "online" &&
        agent.status !== "draining" &&
        !(targetStatus === "offline" && agent.status === "stale")
      ) {
        continue;
      }
      if (!canTransitionAgent(agent.status, targetStatus)) continue;

      let idleMs: number | null = null;
      if (agent.last_heartbeat_at) {
        idleMs = Math.max(0, nowMs - Date.parse(agent.last_heartbeat_at));
        if (idleMs < staleThresholdMs) continue;
      } else if (agent.status !== "stale") {
        continue;
      }

      sweptAgentIds.add(agent.agent_id);
      sweptAgents.push({
        agent_id: agent.agent_id,
        display_name: agent.display_name,
        runtime: agent.runtime,
        namespace_id: agent.namespace_id,
        previous_status: agent.status,
        next_status: targetStatus,
        last_heartbeat_at: agent.last_heartbeat_at,
        idle_ms: idleMs,
      });

      if (!dryRun) {
        storage.saveAgent({
          ...agent,
          status: targetStatus,
        });
        storage.appendEvent({
          schema_version: 1,
          event_type:
            targetStatus === "offline" ? "agent.stale_offline" : "agent.stale",
          occurred_at: nowIso,
          namespace_id: agent.namespace_id,
          repository_id: null,
          workflow_id: null,
          task_id: null,
          attempt_id: null,
          agent_id: agent.agent_id,
          workspace_session_id: null,
          correlation_id: null,
          causation_id: null,
          idempotency_key: null,
          payload: {
            previous_status: agent.status,
            next_status: targetStatus,
            last_heartbeat_at: agent.last_heartbeat_at,
            idle_ms: idleMs,
            stale_threshold_ms: staleThresholdMs,
          },
          metadata: {},
        });
      }
    }

    if (releaseLocks) {
      for (const lock of storage.listUnreleasedPathLocks()) {
        if (lock.released_at !== null) continue;
        if (!isRepoAllowed(lock.repository_id)) continue;
        const heldBySweptAgent = sweptAgentIds.has(lock.agent_id);
        const alreadyExpired = lock.expires_at <= nowIso;
        if (!heldBySweptAgent && !alreadyExpired) continue;

        releasedLockIds.push(lock.lock_id);
        if (!dryRun) {
          storage.savePathLock({
            ...lock,
            released_at: nowIso,
          });
          storage.appendEvent({
            schema_version: 1,
            event_type: "lock.released",
            occurred_at: nowIso,
            namespace_id: repoNamespaceMap.get(lock.repository_id) ?? "default",
            repository_id: lock.repository_id,
            workflow_id: null,
            task_id: lock.task_id,
            attempt_id: null,
            agent_id: lock.agent_id,
            workspace_session_id: null,
            correlation_id: null,
            causation_id: null,
            idempotency_key: null,
            payload: {
              lock_id: lock.lock_id,
              paths: lock.paths,
              reason: heldBySweptAgent ? "stale_agent_sweep" : "lock_expired",
            },
            metadata: {},
          });
        }
      }
    }
  });

  if (expireLeases) {
    if (dryRun) {
      expiredAttemptIds = storage
        .listExpiredAttempts(nowIso)
        .filter((att) => {
          const task = storage.getTask(att.task_id);
          return task ? isRepoAllowed(task.repository_id) : true;
        })
        .map((att) => att.attempt_id);
    } else if (!allowedNs && !options.namespaceId) {
      const expired = engine.expireStaleLeases();
      expiredAttemptIds = expired.expiredAttemptIds;
    } else {
      expiredAttemptIds = storage
        .listExpiredAttempts(nowIso)
        .filter((att) => {
          const task = storage.getTask(att.task_id);
          return task ? isRepoAllowed(task.repository_id) : false;
        })
        .map((att) => att.attempt_id);
      if (expiredAttemptIds.length > 0) {
        engine.expireStaleLeases();
      }
    }
  }

  return {
    swept_at: nowIso,
    dry_run: dryRun,
    stale_threshold_ms: staleThresholdMs,
    target_status: targetStatus,
    swept_agent_count: sweptAgents.length,
    released_lock_count: releasedLockIds.length,
    expired_attempt_count: expiredAttemptIds.length,
    swept_agents: sweptAgents,
    released_lock_ids: releasedLockIds,
    expired_attempt_ids: expiredAttemptIds,
  };
}

export interface QueryAuditTrailOptions {
  since?: number;
  limit?: number;
  namespaceId?: string;
  authorizedNamespaces?: string[];
  repositoryId?: string;
  workflowId?: string;
  taskId?: string;
  attemptId?: string;
  agentId?: string;
  correlationId?: string;
  eventType?: string;
  eventTypePrefix?: string;
}

export interface AuditTrailReport {
  queried_at: string;
  total_matched: number;
  returned_count: number;
  next_cursor: number;
  counts_by_type: Record<string, number>;
  events: EventWithCursor[];
}

/**
 * Queries the append-only coordination event ledger with server-side filtering
 * by entity IDs (`workflowId`, `taskId`, `attemptId`, `agentId`, `repositoryId`,
 * `correlationId`) and `eventType` / `eventTypePrefix`, preserving monotonic
 * event cursors and multi-tenant isolation.
 */
export function queryEntityAuditTrail(
  storage: StorageAdapter,
  options: QueryAuditTrailOptions = {},
): AuditTrailReport {
  const nowIso = storage.now();
  const limit = Math.max(1, Math.min(options.limit ?? 200, 1000));
  const startSince = Math.max(0, options.since ?? 0);
  const allowedNs =
    options.authorizedNamespaces && options.authorizedNamespaces.length > 0
      ? new Set(options.authorizedNamespaces)
      : null;

  const repoNsMap = new Map<string, string>();
  for (const repo of storage.listRepositories()) {
    repoNsMap.set(repo.repository_id, repo.namespace_id);
  }

  const effectiveEventNamespace = (ev: EventWithCursor): string => {
    if (ev.repository_id && repoNsMap.has(ev.repository_id)) {
      return repoNsMap.get(ev.repository_id)!;
    }
    return ev.namespace_id;
  };

  const events: EventWithCursor[] = [];
  const countsByType: Record<string, number> = {};
  let totalMatched = 0;
  let scanCursor = startSince;
  let truncatedCursor: number | null = null;

  while (true) {
    const page = storage.listEventsSince(scanCursor, {
      repositoryId: options.repositoryId,
      limit: 1000,
    });
    if (page.events.length === 0) {
      scanCursor = page.nextCursor;
      break;
    }

    for (const ev of page.events) {
      const evNs = effectiveEventNamespace(ev);
      if (allowedNs && !allowedNs.has(evNs) && !allowedNs.has(ev.namespace_id)) {
        continue;
      }
      if (options.namespaceId && evNs !== options.namespaceId && ev.namespace_id !== options.namespaceId) {
        continue;
      }
      if (options.repositoryId && ev.repository_id !== options.repositoryId) continue;
      if (options.workflowId && ev.workflow_id !== options.workflowId) continue;
      if (options.taskId && ev.task_id !== options.taskId) continue;
      if (options.attemptId && ev.attempt_id !== options.attemptId) continue;
      if (options.agentId && ev.agent_id !== options.agentId) continue;
      if (options.correlationId && ev.correlation_id !== options.correlationId) continue;
      if (options.eventType && ev.event_type !== options.eventType) continue;
      if (options.eventTypePrefix && !ev.event_type.startsWith(options.eventTypePrefix)) {
        continue;
      }

      totalMatched += 1;
      countsByType[ev.event_type] = (countsByType[ev.event_type] ?? 0) + 1;
      if (events.length < limit) {
        events.push(ev);
      } else if (truncatedCursor === null) {
        truncatedCursor = events[events.length - 1]!.cursor;
      }
    }

    if (page.nextCursor <= scanCursor) {
      break;
    }
    scanCursor = page.nextCursor;
  }

  return {
    queried_at: nowIso,
    total_matched: totalMatched,
    returned_count: events.length,
    next_cursor: truncatedCursor !== null ? truncatedCursor : scanCursor,
    counts_by_type: countsByType,
    events,
  };
}

export interface PulseAgentSessionOptions {
  agentIdOrName: string;
  leaseDurationMs?: number;
  lockTtlSeconds?: number;
  repositoryId?: string;
  authorizedNamespaces?: string[];
}

export interface PulseAgentSessionReport {
  pulsed_at: string;
  agent: Agent;
  renewed_attempt_count: number;
  renewed_lock_count: number;
  unread_message_count: number;
  renewed_attempts: TaskAttempt[];
  renewed_locks: PathLock[];
  unread_messages: Message[];
}

/**
 * Single-call periodic agent tick helper: atomically marks the agent `online`,
 * renews all active non-expired `TaskAttempt` leases + `ResourceClaim`s owned
 * by the agent, renews all active `PathLock`s held by the agent, and returns
 * unread inbox messages.
 */
export function pulseAgentSession(
  storage: StorageAdapter,
  engine: CoordinationEngine,
  options: PulseAgentSessionOptions,
): PulseAgentSessionReport {
  const found =
    storage.getAgent(options.agentIdOrName) ??
    storage
      .listAgents()
      .find(
        (a) => a.display_name.toLowerCase() === options.agentIdOrName.toLowerCase(),
      );

  if (!found) {
    throw new GitameshError({
      type: "https://gitamesh.dev/problems/agent-not-found",
      title: "Agent not found",
      status: 404,
      detail: `No agent exists with id or display_name "${options.agentIdOrName}".`,
    });
  }

  if (
    options.authorizedNamespaces &&
    options.authorizedNamespaces.length > 0 &&
    !options.authorizedNamespaces.includes(found.namespace_id)
  ) {
    throw new GitameshError({
      type: "https://gitamesh.dev/problems/tenant-forbidden",
      title: "Forbidden for tenant namespace",
      status: 403,
      detail: `Token is not authorized for agent namespace "${found.namespace_id}".`,
    });
  }

  if (found.status !== "online" && !canTransitionAgent(found.status, "online")) {
    throw new GitameshError({
      type: "https://gitamesh.dev/problems/invalid-state-transition",
      title: "Invalid state transition",
      status: 409,
      detail: `Agent ${found.agent_id} cannot transition from "${found.status}" to "online".`,
    });
  }

  return storage.transaction(() => {
    const nowIso = storage.now();
    const nowMs = Date.parse(nowIso);
    const lockTtlSec = Math.max(1, Math.min(86_400, options.lockTtlSeconds ?? 1_800));
    const newLockExpiresAt = new Date(nowMs + lockTtlSec * 1_000).toISOString();

    const updatedAgent: Agent = {
      ...found,
      status: "online",
      last_heartbeat_at: nowIso,
    };
    storage.saveAgent(updatedAgent);
    storage.appendEvent({
      schema_version: 1,
      event_type: "agent.heartbeat",
      occurred_at: nowIso,
      namespace_id: updatedAgent.namespace_id,
      repository_id: null,
      workflow_id: null,
      task_id: null,
      attempt_id: null,
      agent_id: updatedAgent.agent_id,
      workspace_session_id: null,
      correlation_id: null,
      causation_id: null,
      idempotency_key: null,
      payload: { via: "session_pulse" },
      metadata: {},
    });

    const repoNsMap = new Map<string, string>();
    for (const r of storage.listRepositories()) {
      repoNsMap.set(r.repository_id, r.namespace_id);
    }

    const renewedAttempts: TaskAttempt[] = [];
    for (const att of storage.listActiveAttempts()) {
      if (att.agent_id !== updatedAgent.agent_id) continue;
      if (att.expires_at <= nowIso) continue;
      if (att.status !== "leased" && att.status !== "running") continue;
      if (att.fencing_token === null) continue;
      const task = storage.getTask(att.task_id);
      if (options.repositoryId && task?.repository_id !== options.repositoryId) {
        continue;
      }
      const hb = engine.heartbeatAttempt({
        attemptId: att.attempt_id,
        fencingToken: att.fencing_token,
        leaseDurationMs: options.leaseDurationMs,
      });
      renewedAttempts.push(hb.attempt);
    }

    const renewedLocks: PathLock[] = [];
    for (const lock of storage.listUnreleasedPathLocks(options.repositoryId)) {
      if (lock.agent_id !== updatedAgent.agent_id) continue;
      if (lock.released_at !== null || lock.expires_at <= nowIso) continue;
      const renewed: PathLock = {
        ...lock,
        heartbeat_at: nowIso,
        expires_at: newLockExpiresAt,
      };
      storage.savePathLock(renewed);
      renewedLocks.push(renewed);
      storage.appendEvent({
        schema_version: 1,
        event_type: "lock.heartbeat",
        occurred_at: nowIso,
        namespace_id: repoNsMap.get(lock.repository_id) ?? updatedAgent.namespace_id,
        repository_id: lock.repository_id,
        workflow_id: null,
        task_id: lock.task_id,
        attempt_id: null,
        agent_id: updatedAgent.agent_id,
        workspace_session_id: null,
        correlation_id: null,
        causation_id: null,
        idempotency_key: null,
        payload: { lock_id: lock.lock_id, expires_at: newLockExpiresAt },
        metadata: {},
      });
    }

    const allUnread = storage
      .listMessages({ repositoryId: options.repositoryId })
      .filter((m) => {
        if (m.to !== updatedAgent.agent_id && m.to !== MESSAGE_BROADCAST) return false;
        if (m.from === updatedAgent.agent_id) return false;
        if (m.acked_by.some((ack) => ack.agent_id === updatedAgent.agent_id)) return false;
        return true;
      });

    return {
      pulsed_at: nowIso,
      agent: updatedAgent,
      renewed_attempt_count: renewedAttempts.length,
      renewed_lock_count: renewedLocks.length,
      unread_message_count: allUnread.length,
      renewed_attempts: renewedAttempts,
      renewed_locks: renewedLocks,
      unread_messages: allUnread.slice(0, 25),
    };
  });
}

export interface BatchAgentHeartbeatEntry {
  agent_id: string;
  metadata?: Record<string, unknown>;
}

export interface BatchHeartbeatAgentsOptions {
  entries: Array<string | BatchAgentHeartbeatEntry>;
  authorizedNamespaces?: string[];
}

export interface BatchHeartbeatAgentsReport {
  pulsed_at: string;
  requested_count: number;
  updated_count: number;
  agents: Agent[];
  not_found: string[];
  skipped_invalid_transition: Array<{ agent_id: string; status: string }>;
  skipped_unauthorized_namespace: string[];
}

/**
 * Atomically marks up to hundreds of local/fleet agents `online` (merging
 * optional `metadata` patches) in a single storage transaction and HTTP
 * round-trip (`POST /v1/agents/batch-heartbeat`).
 */
export function batchHeartbeatAgents(
  storage: StorageAdapter,
  options: BatchHeartbeatAgentsOptions,
): BatchHeartbeatAgentsReport {
  const allowedNs =
    options.authorizedNamespaces && options.authorizedNamespaces.length > 0
      ? new Set(options.authorizedNamespaces)
      : null;

  return storage.transaction(() => {
    const nowIso = storage.now();
    const allAgents = storage.listAgents();
    const byId = new Map<string, Agent>();
    const byDisplayLower = new Map<string, Agent>();
    for (const a of allAgents) {
      byId.set(a.agent_id, a);
      byDisplayLower.set(a.display_name.toLowerCase(), a);
    }

    const updatedAgents: Agent[] = [];
    const notFound: string[] = [];
    const skippedInvalid: Array<{ agent_id: string; status: string }> = [];
    const skippedUnauthorized: string[] = [];
    const seenAgentIds = new Set<string>();

    for (const rawEntry of options.entries) {
      const idOrName = typeof rawEntry === "string" ? rawEntry : rawEntry.agent_id;
      const metaPatch = typeof rawEntry === "string" ? undefined : rawEntry.metadata;

      const found =
        byId.get(idOrName) ?? byDisplayLower.get(idOrName.toLowerCase());
      if (!found) {
        notFound.push(idOrName);
        continue;
      }

      if (allowedNs && !allowedNs.has(found.namespace_id)) {
        skippedUnauthorized.push(found.agent_id);
        continue;
      }

      if (seenAgentIds.has(found.agent_id)) {
        continue;
      }
      seenAgentIds.add(found.agent_id);

      if (found.status !== "online" && !canTransitionAgent(found.status, "online")) {
        skippedInvalid.push({ agent_id: found.agent_id, status: found.status });
        continue;
      }

      const updated: Agent = {
        ...found,
        status: "online",
        last_heartbeat_at: nowIso,
        ...(metaPatch ? { metadata: { ...found.metadata, ...metaPatch } } : {}),
      };
      storage.saveAgent(updated);
      byId.set(updated.agent_id, updated);
      byDisplayLower.set(updated.display_name.toLowerCase(), updated);
      updatedAgents.push(updated);

      storage.appendEvent({
        schema_version: 1,
        event_type: "agent.heartbeat",
        occurred_at: nowIso,
        namespace_id: updated.namespace_id,
        repository_id: null,
        workflow_id: null,
        task_id: null,
        attempt_id: null,
        agent_id: updated.agent_id,
        workspace_session_id: null,
        correlation_id: null,
        causation_id: null,
        idempotency_key: null,
        payload: { via: "batch_heartbeat" },
        metadata: {},
      });
    }

    return {
      pulsed_at: nowIso,
      requested_count: options.entries.length,
      updated_count: updatedAgents.length,
      agents: updatedAgents,
      not_found: notFound,
      skipped_invalid_transition: skippedInvalid,
      skipped_unauthorized_namespace: skippedUnauthorized,
    };
  });
}

export interface MulticastMessageOptions {
  from: string;
  body: string;
  agentIds?: string[];
  runtime?: string;
  capabilities?: string[];
  onlineOnly?: boolean;
  repositoryId?: string | null;
  taskId?: string | null;
  conversationId?: string | null;
  replyToId?: string | null;
  sourceRef?: string | null;
  authorizedNamespaces?: string[];
  dryRun?: boolean;
}

export interface MulticastMessageReport {
  sent_at: string;
  dry_run: boolean;
  from: string;
  conversation_id: string;
  repository_id: string | null;
  task_id: string | null;
  matched_count: number;
  recipient_agent_ids: string[];
  not_found_agent_ids: string[];
  messages: Message[];
}

/**
 * Atomically multicasts a coordinated message sharing a single `conversation_id`
 * to a filtered cohort of peer agents (by explicit `agentIds`, `runtime`, and/or
 * `capabilities`) in one transaction (`POST /v1/messages/multicast`).
 */
export function multicastMessage(
  storage: StorageAdapter,
  options: MulticastMessageOptions,
): MulticastMessageReport {
  const hasExplicitIds = Boolean(options.agentIds && options.agentIds.length > 0);
  const hasRuntime = Boolean(options.runtime && options.runtime.trim().length > 0);
  const hasCapabilities = Boolean(options.capabilities && options.capabilities.length > 0);

  if (!hasExplicitIds && !hasRuntime && !hasCapabilities) {
    throw new GitameshError({
      type: "https://gitamesh.dev/problems/invalid-request",
      title: "Missing multicast selector",
      status: 400,
      detail:
        "Provide at least one recipient selector: agent_ids, runtime, or capabilities.",
    });
  }

  const allAgents = storage.listAgents();
  const byId = new Map<string, Agent>();
  const byDisplayLower = new Map<string, Agent>();
  for (const a of allAgents) {
    byId.set(a.agent_id, a);
    byDisplayLower.set(a.display_name.toLowerCase(), a);
  }

  const sender =
    byId.get(options.from) ?? byDisplayLower.get(options.from.toLowerCase());
  if (!sender) {
    throw new GitameshError({
      type: "https://gitamesh.dev/problems/agent-not-found",
      title: "Agent not found",
      status: 404,
      detail: `No sender agent exists with id or display_name "${options.from}".`,
    });
  }

  const allowedNs =
    options.authorizedNamespaces && options.authorizedNamespaces.length > 0
      ? new Set(options.authorizedNamespaces)
      : null;

  if (allowedNs && !allowedNs.has(sender.namespace_id)) {
    throw new GitameshError({
      type: "https://gitamesh.dev/problems/tenant-forbidden",
      title: "Forbidden for tenant namespace",
      status: 403,
      detail: `Token is not authorized for sender namespace "${sender.namespace_id}".`,
    });
  }

  const repositoryId = options.repositoryId ?? null;
  const taskId = options.taskId ?? null;
  if (taskId && !storage.getTask(taskId)) {
    throw new GitameshError({
      type: "https://gitamesh.dev/problems/task-not-found",
      title: "Task not found",
      status: 404,
      detail: `No task exists with id ${taskId}.`,
    });
  }

  const repoNs = repositoryId
    ? (storage.getRepository(repositoryId)?.namespace_id ?? sender.namespace_id)
    : sender.namespace_id;

  if (allowedNs && !allowedNs.has(repoNs)) {
    throw new GitameshError({
      type: "https://gitamesh.dev/problems/tenant-forbidden",
      title: "Forbidden for tenant namespace",
      status: 403,
      detail: `Token is not authorized for repository namespace "${repoNs}".`,
    });
  }

  const onlineOnly =
    options.onlineOnly !== undefined
      ? options.onlineOnly
      : hasRuntime || hasCapabilities;

  const targetAgents: Agent[] = [];
  const seenRecipientIds = new Set<string>();
  const notFoundIds: string[] = [];

  if (hasExplicitIds) {
    for (const raw of options.agentIds!) {
      const found = byId.get(raw) ?? byDisplayLower.get(raw.toLowerCase());
      if (!found) {
        notFoundIds.push(raw);
        continue;
      }
      if (found.agent_id === sender.agent_id) continue;
      if (found.status === "revoked") continue;
      if (found.namespace_id !== sender.namespace_id) continue;
      if (allowedNs && !allowedNs.has(found.namespace_id)) continue;
      if (onlineOnly && found.status !== "online") continue;
      if (!seenRecipientIds.has(found.agent_id)) {
        seenRecipientIds.add(found.agent_id);
        targetAgents.push(found);
      }
    }
  }

  if (hasRuntime || hasCapabilities) {
    const rtLower = options.runtime?.trim().toLowerCase();
    const reqCaps = options.capabilities ?? [];
    for (const candidate of allAgents) {
      if (candidate.agent_id === sender.agent_id) continue;
      if (candidate.status === "revoked") continue;
      if (candidate.namespace_id !== sender.namespace_id) continue;
      if (allowedNs && !allowedNs.has(candidate.namespace_id)) continue;
      if (onlineOnly && candidate.status !== "online") continue;
      if (rtLower && candidate.runtime.toLowerCase() !== rtLower) continue;
      if (
        reqCaps.length > 0 &&
        !reqCaps.every((cap) => candidate.capabilities.includes(cap))
      ) {
        continue;
      }
      if (!seenRecipientIds.has(candidate.agent_id)) {
        seenRecipientIds.add(candidate.agent_id);
        targetAgents.push(candidate);
      }
    }
  }

  targetAgents.sort((a, b) => a.agent_id.localeCompare(b.agent_id));
  const dryRun = options.dryRun ?? false;

  return storage.transaction(() => {
    const nowIso = storage.now();
    const conversationId =
      options.conversationId && options.conversationId.trim().length > 0
        ? options.conversationId.trim()
        : dryRun
          ? "conv_preview"
          : storage.generateId("conv");

    const messages: Message[] = [];
    for (let i = 0; i < targetAgents.length; i += 1) {
      const target = targetAgents[i]!;
      const msg: Message = {
        message_id: dryRun ? `preview_msg_${i + 1}` : storage.generateId("msg"),
        from: sender.agent_id,
        to: target.agent_id,
        repository_id: repositoryId,
        task_id: taskId,
        conversation_id: conversationId,
        ...(options.replyToId !== undefined ? { reply_to_id: options.replyToId } : {}),
        ...(options.sourceRef !== undefined ? { source_ref: options.sourceRef } : {}),
        body: options.body,
        created_at: nowIso,
        acked_by: [],
      };
      messages.push(msg);

      if (!dryRun) {
        storage.appendMessage(msg);
        storage.appendEvent({
          schema_version: 1,
          event_type: "message.sent",
          occurred_at: nowIso,
          namespace_id: repoNs,
          repository_id: repositoryId,
          workflow_id: null,
          task_id: taskId,
          attempt_id: null,
          agent_id: sender.agent_id,
          workspace_session_id: null,
          correlation_id: conversationId,
          causation_id: null,
          idempotency_key: null,
          payload: {
            message_id: msg.message_id,
            to: target.agent_id,
            conversation_id: conversationId,
            multicast: true,
          },
          metadata: {},
        });
      }
    }

    return {
      sent_at: nowIso,
      dry_run: dryRun,
      from: sender.agent_id,
      conversation_id: conversationId,
      repository_id: repositoryId,
      task_id: taskId,
      matched_count: targetAgents.length,
      recipient_agent_ids: targetAgents.map((a) => a.agent_id),
      not_found_agent_ids: notFoundIds,
      messages,
    };
  });
}

export interface ReleaseAgentPathLocksOptions {
  agentIdOrName: string;
  repositoryId?: string;
  taskId?: string;
  dryRun?: boolean;
  authorizedNamespaces?: string[];
}

export interface ReleaseAgentPathLocksReport {
  released_at: string;
  dry_run: boolean;
  agent_id: string;
  released_count: number;
  released_lock_ids: string[];
  locks: PathLock[];
}

/**
 * Releases all active `PathLock`s held by `agentIdOrName` (optionally scoped by
 * `repositoryId` and/or `taskId`) in a single storage transaction
 * (`POST /v1/locks/release-all`).
 */
export function releaseAgentPathLocks(
  storage: StorageAdapter,
  options: ReleaseAgentPathLocksOptions,
): ReleaseAgentPathLocksReport {
  const allAgents = storage.listAgents();
  const agent =
    storage.getAgent(options.agentIdOrName) ??
    allAgents.find(
      (a) => a.display_name.toLowerCase() === options.agentIdOrName.toLowerCase(),
    );
  if (!agent) {
    throw new GitameshError({
      type: "https://gitamesh.dev/problems/agent-not-found",
      title: "Agent not found",
      status: 404,
      detail: `No agent exists with id or display_name "${options.agentIdOrName}".`,
    });
  }

  const allowedNs =
    options.authorizedNamespaces && options.authorizedNamespaces.length > 0
      ? new Set(options.authorizedNamespaces)
      : null;

  if (allowedNs && !allowedNs.has(agent.namespace_id)) {
    throw new GitameshError({
      type: "https://gitamesh.dev/problems/tenant-forbidden",
      title: "Forbidden for tenant namespace",
      status: 403,
      detail: `Token is not authorized for agent namespace "${agent.namespace_id}".`,
    });
  }

  const dryRun = options.dryRun ?? false;

  return storage.transaction(() => {
    const nowIso = storage.now();
    const repoNsMap = new Map<string, string>();
    for (const r of storage.listRepositories()) {
      repoNsMap.set(r.repository_id, r.namespace_id);
    }

    const releasedLocks: PathLock[] = [];
    for (const existing of storage.listUnreleasedPathLocks(options.repositoryId)) {
      if (existing.agent_id !== agent.agent_id) continue;
      if (existing.released_at !== null || existing.expires_at <= nowIso) continue;
      if (options.taskId && existing.task_id !== options.taskId) continue;
      const repoNs = repoNsMap.get(existing.repository_id) ?? agent.namespace_id;
      if (allowedNs && !allowedNs.has(repoNs)) continue;

      const updated: PathLock = {
        ...existing,
        released_at: nowIso,
      };
      releasedLocks.push(updated);

      if (!dryRun) {
        storage.savePathLock(updated);
        storage.appendEvent({
          schema_version: 1,
          event_type: "lock.released",
          occurred_at: nowIso,
          namespace_id: repoNs,
          repository_id: updated.repository_id,
          workflow_id: null,
          task_id: updated.task_id,
          attempt_id: null,
          agent_id: agent.agent_id,
          workspace_session_id: null,
          correlation_id: null,
          causation_id: null,
          idempotency_key: null,
          payload: { lock_id: updated.lock_id, via: "release_all" },
          metadata: {},
        });
      }
    }

    return {
      released_at: nowIso,
      dry_run: dryRun,
      agent_id: agent.agent_id,
      released_count: releasedLocks.length,
      released_lock_ids: releasedLocks.map((l) => l.lock_id),
      locks: releasedLocks,
    };
  });
}

export interface TransferPathLockOptions {
  lockId: string;
  fromAgentId: string;
  toAgentId: string;
  ttlSeconds?: number;
  taskId?: string | null;
  authorizedNamespaces?: string[];
}

export interface TransferPathLockReport {
  transferred_at: string;
  previous_lock_id: string;
  from_agent_id: string;
  to_agent_id: string;
  lock: PathLock & { holder_display_name: string };
}

/**
 * Zero-gap atomic ownership transfer of an active `PathLock` from `fromAgentId`
 * to `toAgentId` without releasing the path globs in between
 * (`POST /v1/locks/:lockId/transfer`).
 */
export function transferPathLock(
  storage: StorageAdapter,
  options: TransferPathLockOptions,
): TransferPathLockReport {
  const allAgents = storage.listAgents();
  const resolveAgent = (idOrName: string): Agent | undefined =>
    storage.getAgent(idOrName) ??
    allAgents.find((a) => a.display_name.toLowerCase() === idOrName.toLowerCase());

  const fromAgent = resolveAgent(options.fromAgentId);
  if (!fromAgent) {
    throw new GitameshError({
      type: "https://gitamesh.dev/problems/agent-not-found",
      title: "Agent not found",
      status: 404,
      detail: `No holder agent exists with id or display_name "${options.fromAgentId}".`,
    });
  }

  const toAgent = resolveAgent(options.toAgentId);
  if (!toAgent) {
    throw new GitameshError({
      type: "https://gitamesh.dev/problems/agent-not-found",
      title: "Agent not found",
      status: 404,
      detail: `No target agent exists with id or display_name "${options.toAgentId}".`,
    });
  }

  if (toAgent.status === "revoked") {
    throw new GitameshError({
      type: "https://gitamesh.dev/problems/invalid-state-transition",
      title: "Target agent is revoked",
      status: 409,
      detail: `Cannot transfer lock ${options.lockId} to revoked agent ${toAgent.agent_id}.`,
    });
  }

  if (fromAgent.namespace_id !== toAgent.namespace_id) {
    throw new GitameshError({
      type: "https://gitamesh.dev/problems/tenant-forbidden",
      title: "Cross-namespace lock transfer forbidden",
      status: 403,
      detail: `Cannot transfer lock across namespaces ("${fromAgent.namespace_id}" -> "${toAgent.namespace_id}").`,
    });
  }

  const allowedNs =
    options.authorizedNamespaces && options.authorizedNamespaces.length > 0
      ? new Set(options.authorizedNamespaces)
      : null;

  if (allowedNs && !allowedNs.has(fromAgent.namespace_id)) {
    throw new GitameshError({
      type: "https://gitamesh.dev/problems/tenant-forbidden",
      title: "Forbidden for tenant namespace",
      status: 403,
      detail: `Token is not authorized for namespace "${fromAgent.namespace_id}".`,
    });
  }

  return storage.transaction(() => {
    const existing = storage.getPathLock(options.lockId);
    if (!existing) {
      throw new GitameshError({
        type: "https://gitamesh.dev/problems/lock-not-found",
        title: "Lock not found",
        status: 404,
        detail: `No path lock exists with id ${options.lockId}.`,
      });
    }

    if (existing.agent_id !== fromAgent.agent_id) {
      throw new GitameshError({
        type: "https://gitamesh.dev/problems/not-lock-holder",
        title: "Not the lock holder",
        status: 403,
        detail: `Lock ${options.lockId} is held by ${existing.agent_id}, not ${fromAgent.agent_id}.`,
      });
    }

    if (existing.released_at !== null) {
      throw new GitameshError({
        type: "https://gitamesh.dev/problems/lock-already-released",
        title: "Lock already released",
        status: 409,
        detail: `Lock ${options.lockId} was already released at ${existing.released_at}.`,
      });
    }

    const nowIso = storage.now();
    if (existing.expires_at <= nowIso) {
      throw new GitameshError({
        type: "https://gitamesh.dev/problems/lock-expired",
        title: "Lock expired",
        status: 409,
        detail: `Lock ${options.lockId} expired at ${existing.expires_at}; acquire it again.`,
      });
    }

    if (options.taskId && !storage.getTask(options.taskId)) {
      throw new GitameshError({
        type: "https://gitamesh.dev/problems/task-not-found",
        title: "Task not found",
        status: 404,
        detail: `No task exists with id ${options.taskId}.`,
      });
    }

    const repoNs =
      storage.getRepository(existing.repository_id)?.namespace_id ?? fromAgent.namespace_id;
    if (allowedNs && !allowedNs.has(repoNs)) {
      throw new GitameshError({
        type: "https://gitamesh.dev/problems/tenant-forbidden",
        title: "Forbidden for tenant namespace",
        status: 403,
        detail: `Token is not authorized for repository namespace "${repoNs}".`,
      });
    }

    const prevTtlSeconds = Math.max(
      1,
      Math.round(
        (Date.parse(existing.expires_at) - Date.parse(existing.heartbeat_at)) / 1_000,
      ),
    );
    const effectiveTtl = Math.max(
      1,
      Math.min(86_400, options.ttlSeconds ?? prevTtlSeconds),
    );
    const newExpiresAt = new Date(Date.parse(nowIso) + effectiveTtl * 1_000).toISOString();

    const releasedPrevious: PathLock = {
      ...existing,
      released_at: nowIso,
    };
    storage.savePathLock(releasedPrevious);

    const nextLock: PathLock = {
      lock_id: storage.generateId("lock"),
      repository_id: existing.repository_id,
      agent_id: toAgent.agent_id,
      task_id: options.taskId !== undefined ? options.taskId : existing.task_id,
      paths: [...existing.paths],
      acquired_at: nowIso,
      heartbeat_at: nowIso,
      expires_at: newExpiresAt,
      released_at: null,
    };
    storage.savePathLock(nextLock);
    storage.appendEvent({
      schema_version: 1,
      event_type: "lock.transferred",
      occurred_at: nowIso,
      namespace_id: repoNs,
      repository_id: nextLock.repository_id,
      workflow_id: null,
      task_id: nextLock.task_id,
      attempt_id: null,
      agent_id: toAgent.agent_id,
      workspace_session_id: null,
      correlation_id: null,
      causation_id: null,
      idempotency_key: null,
      payload: {
        previous_lock_id: existing.lock_id,
        lock_id: nextLock.lock_id,
        from_agent_id: fromAgent.agent_id,
        to_agent_id: toAgent.agent_id,
        expires_at: newExpiresAt,
      },
      metadata: {},
    });

    return {
      transferred_at: nowIso,
      previous_lock_id: existing.lock_id,
      from_agent_id: fromAgent.agent_id,
      to_agent_id: toAgent.agent_id,
      lock: {
        ...nextLock,
        holder_display_name: toAgent.display_name,
      },
    };
  });
}
