import {
  auditStorageIntegrity,
  listRelayFederatedTaskImpacts,
  saveRelayNodeConfig,
  syncRelayTaskImpacts,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
  * Scenario 56: Cloud Relay Cross-Mesh Task Impact & Blast-Radius Federation
  * (`syncRelayTaskImpacts`, `listRelayFederatedTaskImpacts`).
  */
export const cloudRelayTaskImpactFederationScenario: Scenario = {
  name: "cloud-relay-task-impact-federation",
  title: "Cloud Relay cross-mesh task impact & blast-radius federation",
  description:
    "Exercises syncRelayTaskImpacts and listRelayFederatedTaskImpacts across multi-region peer nodes with downstream blast-radius aggregation.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const tickMs = Date.parse("2026-11-10T14:00:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const tiCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_ti_hub_us",
      display_name: "US Relay Task Impact Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-ti.gitamesh.dev",
      shared_secret: "ti_hub_secret_key_for_hmac_signing_2026_secure",
    });

    const impactsIn = Array.from({ length: tiCount }, (_, idx) => ({
      impact_id: `rti_fed_${idx + 1}`,
      task_id: `task_root_fed_${idx + 1}`,
      workflow_id: "wf_ti_1",
      repository_id: "repo_ti_1",
      title: `Root Critical Task ${idx + 1}`,
      status: "running",
      priority: 95,
      direct_dependents_count: 2,
      transitive_dependents_count: 5,
      critical_blast_radius: true,
      max_downstream_depth: 3,
      blocked_downstream_count: 4,
      source_node_id: `node_ti_edge_${idx + 1}`,
      region: "eu-central",
    }));

    const syncOut = syncRelayTaskImpacts(ctx.storage, {
      include_local_impacts: false,
      task_impacts: impactsIn,
    });

    const listedEu = listRelayFederatedTaskImpacts(ctx.storage, {
      region: "eu-central",
      criticalOnly: true,
    });

    const tiOk =
      syncOut.imported_impacts_count === tiCount &&
      syncOut.total_impacts_count === tiCount &&
      syncOut.critical_blast_radius_count === tiCount &&
      syncOut.max_transitive_dependents_count === 5 &&
      syncOut.total_blocked_downstream_count === tiCount * 4 &&
      listedEu.length === tiCount;

    record({
      action: "syncRelayTaskImpacts",
      actorAgentId: "agent_ti_1",
      outcome: tiOk ? "ok" : "error",
      detail: `impacts=${syncOut.total_impacts_count}, critical=${syncOut.critical_blast_radius_count}, maxTransitive=${syncOut.max_transitive_dependents_count}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = tiOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Federated ${tiCount} task impact snapshot(s) across Cloud Relay nodes (critical=${syncOut.critical_blast_radius_count}, maxTransitive=${syncOut.max_transitive_dependents_count}, blockedDownstream=${syncOut.total_blocked_downstream_count}), 0 integrity violations.`
        : `tiOk=${tiOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
