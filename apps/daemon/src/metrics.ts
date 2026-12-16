import {
  computePushgateAnalytics,
  getRelayStateSnapshot,
  type StorageAdapter,
} from "@gitamesh/core";

/**
 * In-process counters for the things that are cheap to increment at the
 * point of occurrence but not cheap (or not meaningful) to derive from a
 * `SELECT` — websocket client count, lease-expiration count, claim
 * conflicts. Task counts by state ARE derived on demand from storage
 * (`countTasksByStatus`) since that's a trivial grouped count.
 */
export class Metrics {
  leaseExpirations = 0;
  claimConflicts = 0;
  deadlineEscalations = 0;
  webhookDeliveries: Record<"delivered" | "failed" | "dead_letter", number> = {
    delivered: 0,
    failed: 0,
    dead_letter: 0,
  };
  private wsClients = 0;

  incrementLeaseExpirations(n: number): void {
    this.leaseExpirations += n;
  }

  incrementClaimConflicts(): void {
    this.claimConflicts += 1;
  }

  incrementDeadlineEscalations(n: number): void {
    this.deadlineEscalations += n;
  }

  incrementWebhookDelivery(outcome: "delivered" | "failed" | "dead_letter"): void {
    this.webhookDeliveries[outcome] += 1;
  }

  wsClientConnected(): void {
    this.wsClients += 1;
  }

  wsClientDisconnected(): void {
    this.wsClients = Math.max(0, this.wsClients - 1);
  }

  get wsClientCount(): number {
    return this.wsClients;
  }
}

function escapeLabel(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

/** Renders Prometheus text exposition format. Hand-rolled — no metrics library needed for this small a surface. */
export function renderPrometheus(storage: StorageAdapter, metrics: Metrics): string {
  const lines: string[] = [];

  lines.push("# HELP gitamesh_tasks_total Number of tasks currently in each state.");
  lines.push("# TYPE gitamesh_tasks_total gauge");
  const byStatus = storage.countTasksByStatus();
  for (const [status, count] of Object.entries(byStatus)) {
    lines.push(`gitamesh_tasks_total{status="${escapeLabel(status)}"} ${count}`);
  }
  if (Object.keys(byStatus).length === 0) {
    // Emit nothing extra; an empty gauge family with only HELP/TYPE lines
    // is valid Prometheus exposition format.
  }

  lines.push("# HELP gitamesh_lease_expirations_total Total attempts whose lease expired and were reclaimed.");
  lines.push("# TYPE gitamesh_lease_expirations_total counter");
  lines.push(`gitamesh_lease_expirations_total ${metrics.leaseExpirations}`);

  lines.push("# HELP gitamesh_claim_conflicts_total Total task/resource claim attempts rejected due to a conflict.");
  lines.push("# TYPE gitamesh_claim_conflicts_total counter");
  lines.push(`gitamesh_claim_conflicts_total ${metrics.claimConflicts}`);

  lines.push("# HELP gitamesh_websocket_clients_connected Currently connected /v1/events/stream WebSocket clients.");
  lines.push("# TYPE gitamesh_websocket_clients_connected gauge");
  lines.push(`gitamesh_websocket_clients_connected ${metrics.wsClientCount}`);

  lines.push("# HELP gitamesh_traces_total Number of recorded agent traces by status.");
  lines.push("# TYPE gitamesh_traces_total gauge");
  const tracesByStatus = storage.countTracesByStatus();
  for (const [status, count] of Object.entries(tracesByStatus)) {
    lines.push(`gitamesh_traces_total{status="${escapeLabel(status)}"} ${count}`);
  }

  const migrations = storage.listSchemaMigrations();
  const appliedVersion =
    migrations.length > 0 ? migrations[migrations.length - 1]!.version : 0;
  lines.push("# HELP gitamesh_schema_version Highest applied durable storage migration version.");
  lines.push("# TYPE gitamesh_schema_version gauge");
  lines.push(`gitamesh_schema_version ${appliedVersion}`);

  lines.push("# HELP gitamesh_webhook_deliveries_total Total outbound webhook delivery attempts by outcome.");
  lines.push("# TYPE gitamesh_webhook_deliveries_total counter");
  for (const [outcome, count] of Object.entries(metrics.webhookDeliveries)) {
    lines.push(`gitamesh_webhook_deliveries_total{outcome="${escapeLabel(outcome)}"} ${count}`);
  }

  const nowMs = Date.parse(storage.now());
  const settled = new Set(["completed", "failed", "cancelled", "dead_letter"]);
  const overdueCount = storage
    .listTasks()
    .filter(
      (t) =>
        !settled.has(t.status) &&
        t.deadline_at !== null &&
        Date.parse(t.deadline_at) <= nowMs,
    ).length;
  lines.push("# HELP gitamesh_tasks_overdue_total Number of non-settled tasks whose deadline_at has passed.");
  lines.push("# TYPE gitamesh_tasks_overdue_total gauge");
  lines.push(`gitamesh_tasks_overdue_total ${overdueCount}`);

  lines.push("# HELP gitamesh_deadline_escalations_total Total task deadline warnings and auto-cancellations emitted.");
  lines.push("# TYPE gitamesh_deadline_escalations_total counter");
  lines.push(`gitamesh_deadline_escalations_total ${metrics.deadlineEscalations}`);

  const agentCounts = new Map<string, number>();
  for (const agent of storage.listAgents()) {
    const key = `${escapeLabel(agent.status)}|${escapeLabel(agent.runtime)}`;
    agentCounts.set(key, (agentCounts.get(key) ?? 0) + 1);
  }
  lines.push("# HELP gitamesh_agents_total Number of registered agents by status and runtime.");
  lines.push("# TYPE gitamesh_agents_total gauge");
  for (const [compound, count] of [...agentCounts.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const [status, runtime] = compound.split("|");
    lines.push(`gitamesh_agents_total{status="${status}",runtime="${runtime}"} ${count}`);
  }

  const wfCounts = new Map<string, number>();
  for (const wf of storage.listWorkflows()) {
    const s = escapeLabel(wf.status);
    wfCounts.set(s, (wfCounts.get(s) ?? 0) + 1);
  }
  lines.push("# HELP gitamesh_workflows_total Number of workflows by status.");
  lines.push("# TYPE gitamesh_workflows_total gauge");
  for (const [status, count] of [...wfCounts.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    lines.push(`gitamesh_workflows_total{status="${status}"} ${count}`);
  }

  const activeLocks = storage
    .listUnreleasedPathLocks()
    .filter((l) => Date.parse(l.expires_at) > nowMs).length;
  lines.push("# HELP gitamesh_active_locks_total Number of unexpired advisory path locks.");
  lines.push("# TYPE gitamesh_active_locks_total gauge");
  lines.push(`gitamesh_active_locks_total ${activeLocks}`);

  const experimentCount = storage.listExperiments().length;
  lines.push("# HELP gitamesh_eval_experiments_total Total Catalyst evaluation experiments recorded.");
  lines.push("# TYPE gitamesh_eval_experiments_total gauge");
  lines.push(`gitamesh_eval_experiments_total ${experimentCount}`);

  const pushgateAnalytics = computePushgateAnalytics(storage);
  lines.push("# HELP gitamesh_pushgate_pending_requests Number of pending Pushgate human-in-the-loop requests by kind.");
  lines.push("# TYPE gitamesh_pushgate_pending_requests gauge");
  lines.push(`gitamesh_pushgate_pending_requests{kind="approval"} ${pushgateAnalytics.pending_counts.approvals}`);
  lines.push(`gitamesh_pushgate_pending_requests{kind="question"} ${pushgateAnalytics.pending_counts.questions}`);

  lines.push("# HELP gitamesh_pushgate_audit_events_total Total Pushgate audit log events recorded.");
  lines.push("# TYPE gitamesh_pushgate_audit_events_total gauge");
  lines.push(`gitamesh_pushgate_audit_events_total ${pushgateAnalytics.audit_totals.total_events}`);

  lines.push("# HELP gitamesh_pushgate_resolution_latency_p95_ms 95th percentile operator resolution latency in milliseconds for Pushgate requests.");
  lines.push("# TYPE gitamesh_pushgate_resolution_latency_p95_ms gauge");
  lines.push(`gitamesh_pushgate_resolution_latency_p95_ms ${pushgateAnalytics.resolution_latency_ms.p95_ms}`);

  const relayState = getRelayStateSnapshot(storage);
  lines.push("# HELP gitamesh_relay_peers_total Number of federated Cloud Relay peer nodes by reachability.");
  lines.push("# TYPE gitamesh_relay_peers_total gauge");
  lines.push(`gitamesh_relay_peers_total{state="online"} ${relayState.counts.peers_online}`);
  lines.push(
    `gitamesh_relay_peers_total{state="offline"} ${Math.max(0, relayState.counts.peers_total - relayState.counts.peers_online)}`,
  );

  lines.push("# HELP gitamesh_relay_federated_agents_total Total agents exposed across the federated Cloud Relay mesh.");
  lines.push("# TYPE gitamesh_relay_federated_agents_total gauge");
  lines.push(`gitamesh_relay_federated_agents_total ${relayState.counts.federated_agents_total}`);

  lines.push("# HELP gitamesh_relay_federated_tools_total Total MCP tools exposed across the federated Cloud Relay mesh.");
  lines.push("# TYPE gitamesh_relay_federated_tools_total gauge");
  lines.push(`gitamesh_relay_federated_tools_total ${relayState.counts.federated_tools_total}`);

  lines.push("# HELP gitamesh_relay_frames_total Number of Cloud Relay RPC frames by status.");
  lines.push("# TYPE gitamesh_relay_frames_total gauge");
  lines.push(`gitamesh_relay_frames_total{status="queued"} ${relayState.counts.queued_frames}`);
  lines.push(`gitamesh_relay_frames_total{status="responded"} ${relayState.counts.responded_frames}`);

  lines.push("# HELP gitamesh_relay_federated_memories_total Total LoopMem memory entries federated across the Cloud Relay mesh.");
  lines.push("# TYPE gitamesh_relay_federated_memories_total gauge");
  lines.push(`gitamesh_relay_federated_memories_total ${relayState.counts.federated_memories_total}`);

  lines.push("# HELP gitamesh_relay_federated_traces_total Total Catalyst agent traces federated across the Cloud Relay mesh.");
  lines.push("# TYPE gitamesh_relay_federated_traces_total gauge");
  lines.push(`gitamesh_relay_federated_traces_total ${relayState.counts.federated_traces_total}`);

  lines.push("# HELP gitamesh_relay_ssh_sessions_total Total Cloud Relay virtual SSH sessions recorded.");
  lines.push("# TYPE gitamesh_relay_ssh_sessions_total gauge");
  lines.push(`gitamesh_relay_ssh_sessions_total ${relayState.counts.virtual_ssh_sessions_total}`);

  return lines.join("\n") + "\n";
}
