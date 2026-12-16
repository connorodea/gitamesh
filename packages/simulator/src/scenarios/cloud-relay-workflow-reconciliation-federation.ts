import {
  auditStorageIntegrity,
  listRelayFederatedWorkflowReconciliations,
  saveRelayNodeConfig,
  syncRelayWorkflowReconciliations,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 79: Cloud Relay Cross-Mesh Workflow Reconciler & Auto-Settlement Federation
 * (`syncRelayWorkflowReconciliations`, `listRelayFederatedWorkflowReconciliations`).
 */
export const cloudRelayWorkflowReconciliationFederationScenario: Scenario = {
  name: "cloud-relay-workflow-reconciliation-federation",
  title:
    "Cloud Relay cross-mesh workflow reconciler & auto-settlement federation",
  description:
    "Exercises syncRelayWorkflowReconciliations and listRelayFederatedWorkflowReconciliations across multi-region peer nodes with completed task tallies and auto-settlement verification.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const tickMs = Date.parse("2026-11-10T16:45:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const wrCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_wr_hub_us",
      display_name: "US Relay Workflow Reconciler Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-wr.gitamesh.dev",
      shared_secret: "wr_hub_secret_key_for_hmac_signing_2026_secure",
    });

    const reconciliationsIn = Array.from({ length: wrCount }, (_, idx) => ({
      reconciliation_id: `rwr_fed_${idx + 1}`,
      workflow_id: `wf_fed_${idx + 1}`,
      workflow_name: `Federated Workflow ${idx + 1}`,
      total_tasks_count: 4 + idx,
      completed_tasks_count: 4 + idx,
      settled_status: "completed" as const,
      auto_settled: true,
      source_node_id: `node_wr_edge_${idx + 1}`,
      region: "eu-central",
    }));

    const syncOut = syncRelayWorkflowReconciliations(ctx.storage, {
      include_local_reconciliations: false,
      workflow_reconciliations: reconciliationsIn,
    });

    const listedEu = listRelayFederatedWorkflowReconciliations(ctx.storage, {
      region: "eu-central",
    });

    const wrOk =
      syncOut.imported_reconciliations_count === wrCount &&
      syncOut.total_reconciliations_count === wrCount &&
      syncOut.auto_settled_count === wrCount &&
      listedEu.length === wrCount;

    record({
      action: "syncRelayWorkflowReconciliations",
      actorAgentId: "agent_wr_1",
      outcome: wrOk ? "ok" : "error",
      detail: `reconciliations=${syncOut.total_reconciliations_count}, autoSettled=${syncOut.auto_settled_count}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = wrOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Federated ${wrCount} workflow reconciliation snapshot(s) across Cloud Relay nodes (auto_settled=${syncOut.auto_settled_count}), 0 integrity violations.`
        : `wrOk=${wrOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
