import { MESSAGE_BROADCAST } from "@gitamesh/protocol";
import type { StorageAdapter } from "./storage-adapter.js";

function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}

function round6(n: number): number {
  return Math.round(n * 1_000_000) / 1_000_000;
}

export interface AgentScorecardEntry {
  agent_id: string;
  display_name: string;
  runtime: string;
  namespace_id: string;
  status: string;
  capabilities: string[];
  attempts: {
    total: number;
    active: number;
    completed: number;
    failed: number;
    expired: number;
    success_rate: number | null;
    mean_duration_ms: number | null;
  };
  collaboration: {
    messages_sent: number;
    messages_acked: number;
    unread_inbox_count: number;
    held_locks_count: number;
  };
  catalyst: {
    trace_count: number;
    total_tokens: number;
    total_cost_usd: number;
    cost_per_completed_attempt_usd: number | null;
  };
  reliability_score: number | null;
}

export interface FleetScorecardOptions {
  namespaceId?: string;
  repositoryId?: string;
  authorizedRepositoryIds?: string[];
  allowedNamespaces?: string[];
  runtime?: string;
  agentId?: string;
  sinceIso?: string;
}

export interface FleetScorecardReport {
  generated_at: string;
  fleet_totals: {
    agent_count: number;
    online_agent_count: number;
    total_completed_attempts: number;
    total_failed_attempts: number;
    total_expired_attempts: number;
    overall_success_rate: number | null;
    total_tokens: number;
    total_cost_usd: number;
  };
  agents: AgentScorecardEntry[];
}

/**
 * Computes per-agent and fleet-wide SLA, reliability, collaboration, and
 * Catalyst token/cost efficiency scorecards across durable storage.
 */
export function computeFleetScorecard(
  storage: StorageAdapter,
  options: FleetScorecardOptions = {},
): FleetScorecardReport {
  const nowIso = storage.now();
  const allowedNs =
    options.allowedNamespaces && options.allowedNamespaces.length > 0
      ? new Set(options.allowedNamespaces)
      : null;
  const authRepos =
    options.authorizedRepositoryIds !== undefined
      ? new Set(options.authorizedRepositoryIds)
      : null;

  const repoAllowed = (repoId: string | null): boolean => {
    if (options.repositoryId && repoId !== options.repositoryId) return false;
    if (authRepos && (!repoId || !authRepos.has(repoId))) return false;
    if (options.namespaceId && repoId) {
      const repoNs = storage.getRepository(repoId)?.namespace_id ?? "default";
      if (repoNs !== options.namespaceId) return false;
    }
    return true;
  };

  const agents = storage.listAgents().filter((a) => {
    if (options.namespaceId && a.namespace_id !== options.namespaceId) return false;
    if (allowedNs && !allowedNs.has(a.namespace_id)) return false;
    if (options.runtime && a.runtime !== options.runtime) return false;
    if (options.agentId && a.agent_id !== options.agentId && a.display_name !== options.agentId) {
      return false;
    }
    return true;
  });

  const agentIdSet = new Set(agents.map((a) => a.agent_id));

  interface MutableStats {
    totalAttempts: number;
    activeAttempts: number;
    completedAttempts: number;
    failedAttempts: number;
    expiredAttempts: number;
    durationSumMs: number;
    durationSamples: number;
    messagesSent: number;
    messagesAcked: number;
    unreadInbox: number;
    heldLocks: number;
    traceCount: number;
    totalTokens: number;
    totalCostUsd: number;
  }

  const statsByAgent = new Map<string, MutableStats>();
  for (const a of agents) {
    statsByAgent.set(a.agent_id, {
      totalAttempts: 0,
      activeAttempts: 0,
      completedAttempts: 0,
      failedAttempts: 0,
      expiredAttempts: 0,
      durationSumMs: 0,
      durationSamples: 0,
      messagesSent: 0,
      messagesAcked: 0,
      unreadInbox: 0,
      heldLocks: 0,
      traceCount: 0,
      totalTokens: 0,
      totalCostUsd: 0,
    });
  }

  const tasks = storage
    .listTasks({ repositoryId: options.repositoryId })
    .filter((t) => repoAllowed(t.repository_id));

  for (const task of tasks) {
    for (const att of storage.listAttemptsForTask(task.task_id)) {
      if (options.sinceIso && att.started_at < options.sinceIso) continue;
      const st = statsByAgent.get(att.agent_id);
      if (!st) continue;
      st.totalAttempts += 1;
      if (att.status === "created" || att.status === "leased" || att.status === "running") {
        st.activeAttempts += 1;
      } else if (att.status === "completed") {
        st.completedAttempts += 1;
      } else if (att.status === "failed") {
        st.failedAttempts += 1;
      } else if (att.status === "expired") {
        st.expiredAttempts += 1;
      }
      if (att.completed_at) {
        const dur = Date.parse(att.completed_at) - Date.parse(att.started_at);
        if (Number.isFinite(dur) && dur >= 0) {
          st.durationSumMs += dur;
          st.durationSamples += 1;
        }
      }
    }
  }

  const messages = storage
    .listMessages({ repositoryId: options.repositoryId, since: options.sinceIso })
    .filter((m) => repoAllowed(m.repository_id));

  for (const m of messages) {
    const senderStats = statsByAgent.get(m.from);
    if (senderStats) senderStats.messagesSent += 1;

    const ackedSet = new Set(m.acked_by.map((ack) => ack.agent_id));
    for (const ackAgentId of ackedSet) {
      const ackStats = statsByAgent.get(ackAgentId);
      if (ackStats) ackStats.messagesAcked += 1;
    }

    if (m.to === MESSAGE_BROADCAST) {
      for (const a of agents) {
        if (a.agent_id === m.from) continue;
        if (!ackedSet.has(a.agent_id)) {
          statsByAgent.get(a.agent_id)!.unreadInbox += 1;
        }
      }
    } else if (agentIdSet.has(m.to) && m.from !== m.to && !ackedSet.has(m.to)) {
      statsByAgent.get(m.to)!.unreadInbox += 1;
    }
  }

  for (const lock of storage.listUnreleasedPathLocks(options.repositoryId)) {
    if (lock.released_at !== null || lock.expires_at <= nowIso) continue;
    if (!repoAllowed(lock.repository_id)) continue;
    const st = statsByAgent.get(lock.agent_id);
    if (st) st.heldLocks += 1;
  }

  for (const trace of storage.listTraces({
    repositoryId: options.repositoryId,
    namespaceId: options.namespaceId,
    limit: 10_000,
  })) {
    if (!repoAllowed(trace.repository_id)) continue;
    if (options.sinceIso && trace.started_at < options.sinceIso) continue;
    if (!trace.agent_id) continue;
    const st = statsByAgent.get(trace.agent_id);
    if (!st) continue;
    st.traceCount += 1;
    st.totalTokens +=
      trace.token_usage?.total_tokens ??
      (trace.token_usage?.prompt_tokens ?? 0) + (trace.token_usage?.completion_tokens ?? 0);
    st.totalCostUsd += trace.total_cost_usd ?? 0;
  }

  let fleetCompleted = 0;
  let fleetFailed = 0;
  let fleetExpired = 0;
  let fleetTokens = 0;
  let fleetCostUsd = 0;

  const entries: AgentScorecardEntry[] = agents.map((a) => {
    const st = statsByAgent.get(a.agent_id)!;
    const settled = st.completedAttempts + st.failedAttempts + st.expiredAttempts;
    const successRate = settled > 0 ? round4(st.completedAttempts / settled) : null;
    const meanDur =
      st.durationSamples > 0 ? Math.round(st.durationSumMs / st.durationSamples) : null;
    const roundedCost = round6(st.totalCostUsd);
    const costPerCompleted =
      st.completedAttempts > 0 ? round6(roundedCost / st.completedAttempts) : null;

    let reliabilityScore: number | null = null;
    if (settled > 0) {
      const raw =
        (successRate ?? 0) * 100 -
        Math.min(20, st.expiredAttempts * 5) -
        Math.min(10, st.unreadInbox);
      reliabilityScore = round4(Math.max(0, Math.min(100, raw)));
    }

    fleetCompleted += st.completedAttempts;
    fleetFailed += st.failedAttempts;
    fleetExpired += st.expiredAttempts;
    fleetTokens += st.totalTokens;
    fleetCostUsd += st.totalCostUsd;

    return {
      agent_id: a.agent_id,
      display_name: a.display_name,
      runtime: a.runtime,
      namespace_id: a.namespace_id,
      status: a.status,
      capabilities: a.capabilities,
      attempts: {
        total: st.totalAttempts,
        active: st.activeAttempts,
        completed: st.completedAttempts,
        failed: st.failedAttempts,
        expired: st.expiredAttempts,
        success_rate: successRate,
        mean_duration_ms: meanDur,
      },
      collaboration: {
        messages_sent: st.messagesSent,
        messages_acked: st.messagesAcked,
        unread_inbox_count: st.unreadInbox,
        held_locks_count: st.heldLocks,
      },
      catalyst: {
        trace_count: st.traceCount,
        total_tokens: st.totalTokens,
        total_cost_usd: roundedCost,
        cost_per_completed_attempt_usd: costPerCompleted,
      },
      reliability_score: reliabilityScore,
    };
  });

  entries.sort((a, b) => {
    if (b.attempts.completed !== a.attempts.completed) {
      return b.attempts.completed - a.attempts.completed;
    }
    const relA = a.reliability_score ?? -1;
    const relB = b.reliability_score ?? -1;
    if (relB !== relA) return relB - relA;
    return a.agent_id.localeCompare(b.agent_id);
  });

  const fleetSettled = fleetCompleted + fleetFailed + fleetExpired;

  return {
    generated_at: nowIso,
    fleet_totals: {
      agent_count: entries.length,
      online_agent_count: entries.filter((e) => e.status === "online").length,
      total_completed_attempts: fleetCompleted,
      total_failed_attempts: fleetFailed,
      total_expired_attempts: fleetExpired,
      overall_success_rate:
        fleetSettled > 0 ? round4(fleetCompleted / fleetSettled) : null,
      total_tokens: fleetTokens,
      total_cost_usd: round6(fleetCostUsd),
    },
    agents: entries,
  };
}
