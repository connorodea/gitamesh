import {
  auditStorageIntegrity,
  listRelayFederatedOverdueTasks,
  saveRelayNodeConfig,
  syncRelayOverdueTasks,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 54: Cloud Relay Cross-Mesh Overdue Task & Escalation Alert Federation
 * (`syncRelayOverdueTasks`, `listRelayFederatedOverdueTasks`).
 */
export const cloudRelayOverdueTaskFederationScenario: Scenario = {
  name: "cloud-relay-overdue-task-federation",
  title: "Cloud Relay cross-mesh overdue task & escalation alert federation",
  description:
    "Exercises syncRelayOverdueTasks and listRelayFederatedOverdueTasks across multi-region peer nodes with escalation filtering and max overdue duration aggregation.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const tickMs = Date.parse("2026-11-10T13:46:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const otCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_ot_hub_us",
      display_name: "US Relay Overdue Task Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-ot.gitamesh.dev",
      shared_secret: "ot_hub_secret_key_for_hmac_signing_2026_secure",
    });

    const overdueIn = Array.from({ length: otCount }, (_, idx) => ({
      overdue_id: `rot_fed_${idx + 1}`,
      task_id: `task_ot_fed_${idx + 1}`,
      workflow_id: "wf_ot_1",
      repository_id: "repo_ot_1",
      title: `Overdue Federated Task ${idx + 1}`,
      status: "running",
      priority: 90 - idx * 5,
      deadline_at: new Date(tickMs - (idx + 1) * 60_000).toISOString(),
      overdue_by_ms: (idx + 1) * 60_000,
      owner_agent_id: `agent_ot_${idx + 1}`,
      escalated: idx === 0,
      source_node_id: `node_ot_edge_${idx + 1}`,
      region: "eu-central",
    }));

    const syncOut = syncRelayOverdueTasks(ctx.storage, {
      include_local_overdue: false,
      overdue_tasks: overdueIn,
    });

    const listedEscalated = listRelayFederatedOverdueTasks(ctx.storage, {
      region: "eu-central",
      escalated: true,
    });

    const expectedMaxOverdue = otCount * 60_000;

    const otOk =
      syncOut.imported_overdue_count === otCount &&
      syncOut.total_overdue_count === otCount &&
      syncOut.escalated_count === 1 &&
      syncOut.max_overdue_by_ms === expectedMaxOverdue &&
      listedEscalated.length === 1;

    record({
      action: "syncRelayOverdueTasks",
      actorAgentId: "agent_ot_1",
      outcome: otOk ? "ok" : "error",
      detail: `overdue=${syncOut.total_overdue_count}, escalated=${syncOut.escalated_count}, maxOverdue=${syncOut.max_overdue_by_ms}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = otOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Federated ${otCount} overdue task snapshot(s) across Cloud Relay nodes (escalated=1, maxOverdue=${syncOut.max_overdue_by_ms}ms), 0 integrity violations.`
        : `otOk=${otOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
