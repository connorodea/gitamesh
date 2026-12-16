import type { Task } from "@gitamesh/protocol";
import { dependencyState } from "./dependencies.js";
import type { CoordinationEngine } from "./engine.js";
import type { StorageAdapter } from "./storage-adapter.js";

export interface PlannedAssignment {
  task_id: string;
  task_title: string;
  repository_id: string;
  workflow_id: string;
  priority: number;
  required_capabilities: string[];
  agent_id: string;
  agent_display_name: string;
  agent_runtime: string;
  effective_capabilities: string[];
  agent_load_before: number;
  agent_load_after: number;
  applied: boolean;
  attempt_id: string | null;
  fencing_token: number | null;
}

export interface UnassignedTaskReason {
  task_id: string;
  task_title: string;
  repository_id: string;
  priority: number;
  reason:
    | "dependencies_incomplete"
    | "no_online_agents"
    | "no_capable_agent"
    | "all_capable_agents_at_capacity";
  missing_capabilities?: string[];
}

export interface PlanTaskAssignmentsOptions {
  repositoryId?: string;
  workflowId?: string;
  authorizedRepositoryIds?: string[];
  maxConcurrentPerAgent?: number;
  limit?: number;
  leaseDurationMs?: number;
  /** Default: true (safe preview). When false, atomically claims all matched tasks. */
  dryRun?: boolean;
  idempotencyKey?: string;
}

export interface PlanTaskAssignmentsResult {
  planned_at: string;
  dry_run: boolean;
  max_concurrent_per_agent: number;
  assignments: PlannedAssignment[];
  unassigned: UnassignedTaskReason[];
  replayed: boolean;
}

function compareCandidateTasks(a: Task, b: Task): number {
  if (b.priority !== a.priority) return b.priority - a.priority;
  if (a.deadline_at && b.deadline_at && a.deadline_at !== b.deadline_at) {
    return a.deadline_at.localeCompare(b.deadline_at);
  }
  if (a.deadline_at && !b.deadline_at) return -1;
  if (!a.deadline_at && b.deadline_at) return 1;
  if (a.created_at !== b.created_at) return a.created_at.localeCompare(b.created_at);
  return a.task_id.localeCompare(b.task_id);
}

/**
 * Deterministically routes ready `queued`/`pending` tasks to eligible `online`
 * agents (factoring in both `agent.capabilities` and online `Device`
 * capabilities, per-agent concurrency caps, load balancing, and capability
 * specificity). When `dryRun: false`, atomically claims all planned assignments
 * inside a single `storage.transaction()`.
 */
export function planTaskAssignments(
  storage: StorageAdapter,
  engine: CoordinationEngine,
  options: PlanTaskAssignmentsOptions = {},
): PlanTaskAssignmentsResult {
  const dryRun = options.dryRun ?? true;
  const maxConcurrent = Math.max(1, options.maxConcurrentPerAgent ?? 1);
  const limit = Math.max(1, Math.min(200, options.limit ?? 50));
  const leaseDurationMs = options.leaseDurationMs ?? 300_000;

  return storage.transaction(() => {
    if (!dryRun && options.idempotencyKey) {
      const cached =
        storage.lookupIdempotentResult<Omit<PlanTaskAssignmentsResult, "replayed">>(
          `planTaskAssignments:${options.idempotencyKey}`,
        );
      if (cached) {
        return { ...cached, replayed: true };
      }
    }

    const nowIso = storage.now();
    const authRepoSet = options.authorizedRepositoryIds
      ? new Set(options.authorizedRepositoryIds)
      : null;

    const repoNamespaceMap = new Map<string, string>();
    for (const r of storage.listRepositories()) {
      repoNamespaceMap.set(r.repository_id, r.namespace_id);
    }

    const allTasks = storage
      .listTasks({
        ...(options.repositoryId ? { repositoryId: options.repositoryId } : {}),
      })
      .filter((t) => {
        if (options.workflowId && t.workflow_id !== options.workflowId) return false;
        if (authRepoSet && !authRepoSet.has(t.repository_id)) return false;
        return t.status === "queued" || t.status === "pending";
      });

    const activeAttempts = storage.listActiveAttempts();
    const claimedTaskIds = new Set(activeAttempts.map((a) => a.task_id));
    const loadByAgent = new Map<string, number>();
    for (const a of activeAttempts) {
      loadByAgent.set(a.agent_id, (loadByAgent.get(a.agent_id) ?? 0) + 1);
    }

    const onlineDevices = storage
      .listDevices()
      .filter((d) => d.status === "online" || d.status === "registered");
    const deviceCapsByAgent = new Map<string, string[]>();
    for (const dev of onlineDevices) {
      const prev = deviceCapsByAgent.get(dev.agent_id) ?? [];
      for (const cap of dev.capabilities) {
        if (!prev.includes(cap)) prev.push(cap);
      }
      deviceCapsByAgent.set(dev.agent_id, prev);
    }

    const onlineAgents = storage
      .listAgents()
      .filter((a) => a.status === "online" || a.status === "registered")
      .map((agent) => {
        const extra = deviceCapsByAgent.get(agent.agent_id) ?? [];
        const effectiveCaps = [...new Set([...agent.capabilities, ...extra])].sort();
        return { agent, effectiveCaps, capSet: new Set(effectiveCaps) };
      });

    const sortedCandidates = allTasks
      .filter((t) => !claimedTaskIds.has(t.task_id))
      .sort(compareCandidateTasks);

    const assignments: PlannedAssignment[] = [];
    const unassigned: UnassignedTaskReason[] = [];

    for (const task of sortedCandidates) {
      if (assignments.length >= limit) break;

      const deps = dependencyState(storage, task);
      if (!deps.ready) {
        unassigned.push({
          task_id: task.task_id,
          task_title: task.title,
          repository_id: task.repository_id,
          priority: task.priority,
          reason: "dependencies_incomplete",
        });
        continue;
      }

      const taskNs = repoNamespaceMap.get(task.repository_id) ?? "default";
      const nsAgents = onlineAgents.filter(
        (entry) =>
          entry.agent.namespace_id === taskNs || entry.agent.namespace_id === "default",
      );

      if (nsAgents.length === 0) {
        unassigned.push({
          task_id: task.task_id,
          task_title: task.title,
          repository_id: task.repository_id,
          priority: task.priority,
          reason: "no_online_agents",
        });
        continue;
      }

      const capable = nsAgents.filter((entry) =>
        task.required_capabilities.every((reqCap) => entry.capSet.has(reqCap)),
      );

      if (capable.length === 0) {
        const unionAllCaps = new Set(nsAgents.flatMap((e) => e.effectiveCaps));
        const missing = task.required_capabilities.filter((c) => !unionAllCaps.has(c));
        unassigned.push({
          task_id: task.task_id,
          task_title: task.title,
          repository_id: task.repository_id,
          priority: task.priority,
          reason: "no_capable_agent",
          missing_capabilities:
            missing.length > 0 ? missing : [...task.required_capabilities],
        });
        continue;
      }

      const available = capable.filter(
        (entry) => (loadByAgent.get(entry.agent.agent_id) ?? 0) < maxConcurrent,
      );

      if (available.length === 0) {
        unassigned.push({
          task_id: task.task_id,
          task_title: task.title,
          repository_id: task.repository_id,
          priority: task.priority,
          reason: "all_capable_agents_at_capacity",
        });
        continue;
      }

      available.sort((a, b) => {
        const loadA = loadByAgent.get(a.agent.agent_id) ?? 0;
        const loadB = loadByAgent.get(b.agent.agent_id) ?? 0;
        if (loadA !== loadB) return loadA - loadB;
        // Prefer tighter capability specificity so generalists stay free for multi-cap tasks
        if (a.effectiveCaps.length !== b.effectiveCaps.length) {
          return a.effectiveCaps.length - b.effectiveCaps.length;
        }
        const hbA = a.agent.last_heartbeat_at ?? "";
        const hbB = b.agent.last_heartbeat_at ?? "";
        if (hbA !== hbB) return hbB.localeCompare(hbA);
        return a.agent.agent_id.localeCompare(b.agent.agent_id);
      });

      const chosen = available[0]!;
      const loadBefore = loadByAgent.get(chosen.agent.agent_id) ?? 0;
      const loadAfter = loadBefore + 1;
      loadByAgent.set(chosen.agent.agent_id, loadAfter);

      let attemptId: string | null = null;
      let fencingToken: number | null = null;
      if (!dryRun) {
        const claimed = engine.claimTask({
          taskId: task.task_id,
          agentId: chosen.agent.agent_id,
          workspaceSessionId: `ws_auto_${chosen.agent.agent_id}`,
          requiredResources: [],
          leaseDurationMs,
        });
        attemptId = claimed.attempt.attempt_id;
        fencingToken = claimed.fencingToken;
      }

      assignments.push({
        task_id: task.task_id,
        task_title: task.title,
        repository_id: task.repository_id,
        workflow_id: task.workflow_id,
        priority: task.priority,
        required_capabilities: task.required_capabilities,
        agent_id: chosen.agent.agent_id,
        agent_display_name: chosen.agent.display_name,
        agent_runtime: chosen.agent.runtime,
        effective_capabilities: chosen.effectiveCaps,
        agent_load_before: loadBefore,
        agent_load_after: loadAfter,
        applied: !dryRun,
        attempt_id: attemptId,
        fencing_token: fencingToken,
      });
    }

    const coreResult = {
      planned_at: nowIso,
      dry_run: dryRun,
      max_concurrent_per_agent: maxConcurrent,
      assignments,
      unassigned,
    };

    if (!dryRun && options.idempotencyKey) {
      storage.recordIdempotentResult(
        `planTaskAssignments:${options.idempotencyKey}`,
        coreResult,
      );
    }

    return {
      ...coreResult,
      replayed: false,
    };
  });
}

export interface EvaluateFleetReadinessOptions {
  namespaceId?: string;
  repositoryId?: string;
  workflowId?: string;
  authorizedNamespaces?: string[];
}

export interface CapabilityReadinessRow {
  capability: string;
  online_agent_count: number;
  online_agent_ids: string[];
  offline_or_stale_agent_count: number;
  demanded_by_task_count: number;
  status: "healthy" | "single_point_of_failure" | "unserviced" | "idle_surplus";
}

export interface RuntimeDistributionRow {
  runtime: string;
  total_agents: number;
  online_agents: number;
  draining_agents: number;
  offline_or_stale_agents: number;
  active_attempts: number;
}

export interface FleetReadinessAgentSummary {
  agent_id: string;
  display_name: string;
  namespace_id: string;
  runtime: string;
  status: string;
  effective_capabilities: string[];
  active_attempt_count: number;
  active_lock_count: number;
}

export interface UnserviceableTaskEntry {
  task_id: string;
  title: string;
  repository_id: string;
  workflow_id: string;
  status: string;
  required_capabilities: string[];
  missing_from_fleet: string[];
}

export interface FleetReadinessReport {
  evaluated_at: string;
  fleet_ready: boolean;
  totals: {
    total_agents: number;
    online_agents: number;
    draining_agents: number;
    offline_or_stale_agents: number;
    waiting_tasks: number;
    serviceable_waiting_tasks: number;
    unserviceable_waiting_tasks: number;
    single_point_of_failure_capabilities: number;
    unserviced_capabilities: number;
  };
  runtime_distribution: RuntimeDistributionRow[];
  capability_matrix: CapabilityReadinessRow[];
  unserviceable_tasks: UnserviceableTaskEntry[];
  agents: FleetReadinessAgentSummary[];
}

/**
 * Evaluates fleet capability and runtime coverage against waiting (`queued`,
 * `pending`, `blocked`) tasks, identifying single-point-of-failure (SPOF)
 * capabilities, unserviceable tasks, runtime distribution (`antigravity`,
 * `claude-code`, `codex`), and per-agent attempt/lock utilization
 * (`GET /v1/agents/readiness`).
 */
export function evaluateFleetReadiness(
  storage: StorageAdapter,
  options: EvaluateFleetReadinessOptions = {},
): FleetReadinessReport {
  const nowIso = storage.now();
  const allowedNs =
    options.authorizedNamespaces && options.authorizedNamespaces.length > 0
      ? new Set(options.authorizedNamespaces)
      : null;

  const repoNamespaceMap = new Map<string, string>();
  for (const r of storage.listRepositories()) {
    repoNamespaceMap.set(r.repository_id, r.namespace_id);
  }

  const targetNamespace =
    options.namespaceId ??
    (options.repositoryId ? repoNamespaceMap.get(options.repositoryId) : undefined);

  const onlineDevices = storage
    .listDevices()
    .filter((d) => d.status === "online" || d.status === "registered");
  const deviceCapsByAgent = new Map<string, string[]>();
  for (const dev of onlineDevices) {
    const prev = deviceCapsByAgent.get(dev.agent_id) ?? [];
    for (const cap of dev.capabilities) {
      if (!prev.includes(cap)) prev.push(cap);
    }
    deviceCapsByAgent.set(dev.agent_id, prev);
  }

  const activeAttempts = storage.listActiveAttempts();
  const attemptsByAgent = new Map<string, number>();
  for (const att of activeAttempts) {
    attemptsByAgent.set(att.agent_id, (attemptsByAgent.get(att.agent_id) ?? 0) + 1);
  }

  const activeLocks = storage
    .listUnreleasedPathLocks()
    .filter((l) => l.released_at === null && l.expires_at > nowIso);
  const locksByAgent = new Map<string, number>();
  for (const lk of activeLocks) {
    locksByAgent.set(lk.agent_id, (locksByAgent.get(lk.agent_id) ?? 0) + 1);
  }

  const rawAgents = storage
    .listAgents()
    .filter((a) => {
      if (allowedNs && !allowedNs.has(a.namespace_id)) return false;
      if (targetNamespace) {
        if (options.namespaceId) {
          return a.namespace_id === options.namespaceId;
        }
        return a.namespace_id === targetNamespace || a.namespace_id === "default";
      }
      return true;
    })
    .sort((a, b) => a.agent_id.localeCompare(b.agent_id));

  const enrichedAgents = rawAgents.map((a) => {
    const extra = deviceCapsByAgent.get(a.agent_id) ?? [];
    const effectiveCaps = [...new Set([...a.capabilities, ...extra])].sort();
    const isOnline = a.status === "online" || a.status === "registered";
    return {
      agent: a,
      effectiveCaps,
      capSet: new Set(effectiveCaps),
      isOnline,
      activeAttempts: attemptsByAgent.get(a.agent_id) ?? 0,
      activeLocks: locksByAgent.get(a.agent_id) ?? 0,
    };
  });

  const waitingTasks = storage
    .listTasks({
      ...(options.repositoryId ? { repositoryId: options.repositoryId } : {}),
    })
    .filter((t) => {
      if (options.workflowId && t.workflow_id !== options.workflowId) return false;
      const repoNs = repoNamespaceMap.get(t.repository_id) ?? "default";
      if (allowedNs && !allowedNs.has(repoNs)) return false;
      if (options.namespaceId && repoNs !== options.namespaceId) return false;
      return t.status === "queued" || t.status === "pending" || t.status === "blocked";
    })
    .sort((a, b) => a.task_id.localeCompare(b.task_id));

  // Runtime distribution
  const runtimeMap = new Map<string, RuntimeDistributionRow>();
  let onlineAgentCount = 0;
  let drainingAgentCount = 0;
  let offlineOrStaleCount = 0;

  for (const e of enrichedAgents) {
    const rt = e.agent.runtime || "unknown";
    const row = runtimeMap.get(rt) ?? {
      runtime: rt,
      total_agents: 0,
      online_agents: 0,
      draining_agents: 0,
      offline_or_stale_agents: 0,
      active_attempts: 0,
    };
    row.total_agents += 1;
    row.active_attempts += e.activeAttempts;
    if (e.isOnline) {
      row.online_agents += 1;
      onlineAgentCount += 1;
    } else if (e.agent.status === "draining") {
      row.draining_agents += 1;
      drainingAgentCount += 1;
    } else {
      row.offline_or_stale_agents += 1;
      offlineOrStaleCount += 1;
    }
    runtimeMap.set(rt, row);
  }

  // Capability matrix
  const allCapNames = new Set<string>();
  for (const e of enrichedAgents) {
    for (const c of e.effectiveCaps) allCapNames.add(c);
  }
  for (const t of waitingTasks) {
    for (const c of t.required_capabilities) allCapNames.add(c);
  }

  let spofCount = 0;
  let unservicedCapCount = 0;

  const capabilityMatrix: CapabilityReadinessRow[] = [...allCapNames]
    .sort()
    .map((cap) => {
      const onlineHolders = enrichedAgents
        .filter((e) => e.isOnline && e.capSet.has(cap))
        .map((e) => e.agent.agent_id);
      const offlineHolders = enrichedAgents.filter(
        (e) => !e.isOnline && e.capSet.has(cap),
      ).length;
      const demandedBy = waitingTasks.filter((t) =>
        t.required_capabilities.includes(cap),
      ).length;

      let status: CapabilityReadinessRow["status"];
      if (demandedBy > 0 && onlineHolders.length === 0) {
        status = "unserviced";
        unservicedCapCount += 1;
      } else if (onlineHolders.length === 1) {
        status = "single_point_of_failure";
        spofCount += 1;
      } else if (demandedBy === 0 && onlineHolders.length >= 2) {
        status = "idle_surplus";
      } else {
        status = "healthy";
      }

      return {
        capability: cap,
        online_agent_count: onlineHolders.length,
        online_agent_ids: onlineHolders,
        offline_or_stale_agent_count: offlineHolders,
        demanded_by_task_count: demandedBy,
        status,
      };
    });

  // Unserviceable waiting tasks (require capabilities no single online agent satisfies)
  const onlineFleetCaps = new Set(
    enrichedAgents.filter((e) => e.isOnline).flatMap((e) => e.effectiveCaps),
  );
  const unserviceableTasks: UnserviceableTaskEntry[] = [];
  let serviceableCount = 0;

  for (const t of waitingTasks) {
    const taskNs = repoNamespaceMap.get(t.repository_id) ?? "default";
    const eligibleOnline = enrichedAgents.filter(
      (e) =>
        e.isOnline &&
        (e.agent.namespace_id === taskNs || e.agent.namespace_id === "default") &&
        t.required_capabilities.every((req) => e.capSet.has(req)),
    );
    if (eligibleOnline.length > 0) {
      serviceableCount += 1;
    } else {
      const missingFromFleet = t.required_capabilities.filter(
        (c) => !onlineFleetCaps.has(c),
      );
      unserviceableTasks.push({
        task_id: t.task_id,
        title: t.title,
        repository_id: t.repository_id,
        workflow_id: t.workflow_id,
        status: t.status,
        required_capabilities: t.required_capabilities,
        missing_from_fleet:
          missingFromFleet.length > 0
            ? missingFromFleet
            : [...t.required_capabilities],
      });
    }
  }

  const fleetReady =
    (waitingTasks.length === 0 || unserviceableTasks.length === 0) &&
    (waitingTasks.length === 0 || onlineAgentCount > 0);

  return {
    evaluated_at: nowIso,
    fleet_ready: fleetReady,
    totals: {
      total_agents: enrichedAgents.length,
      online_agents: onlineAgentCount,
      draining_agents: drainingAgentCount,
      offline_or_stale_agents: offlineOrStaleCount,
      waiting_tasks: waitingTasks.length,
      serviceable_waiting_tasks: serviceableCount,
      unserviceable_waiting_tasks: unserviceableTasks.length,
      single_point_of_failure_capabilities: spofCount,
      unserviced_capabilities: unservicedCapCount,
    },
    runtime_distribution: [...runtimeMap.values()].sort((a, b) =>
      a.runtime.localeCompare(b.runtime),
    ),
    capability_matrix: capabilityMatrix,
    unserviceable_tasks: unserviceableTasks,
    agents: enrichedAgents.map((e) => ({
      agent_id: e.agent.agent_id,
      display_name: e.agent.display_name,
      namespace_id: e.agent.namespace_id,
      runtime: e.agent.runtime,
      status: e.agent.status,
      effective_capabilities: e.effectiveCaps,
      active_attempt_count: e.activeAttempts,
      active_lock_count: e.activeLocks,
    })),
  };
}
