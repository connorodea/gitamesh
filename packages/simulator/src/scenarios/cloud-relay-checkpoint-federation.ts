import {
  auditStorageIntegrity,
  listRelayFederatedCheckpoints,
  saveRelayNodeConfig,
  syncRelayCheckpoints,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 47: Cloud Relay Cross-Mesh Graph Checkpoint & State Snapshot Federation
 * (`syncRelayCheckpoints`, `listRelayFederatedCheckpoints`).
 */
export const cloudRelayCheckpointFederationScenario: Scenario = {
  name: "cloud-relay-checkpoint-federation",
  title: "Cloud Relay cross-mesh graph checkpoint & state snapshot federation",
  description:
    "Exercises syncRelayCheckpoints and listRelayFederatedCheckpoints across multi-region peer nodes with cursor lag tracking, currentOnly filtering, and node/edge aggregation.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const tickMs = Date.parse("2026-11-10T13:05:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const cpCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_cp_hub_us",
      display_name: "US Relay Checkpoint Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-cp.gitamesh.dev",
      shared_secret: "cp_hub_secret_key_for_hmac_signing_2026_secure",
    });

    const checkpointsIn = Array.from({ length: cpCount }, (_, idx) => ({
      checkpoint_id: `rcp_fed_${idx + 1}`,
      projector_id: `property_graph_v${idx + 1}`,
      projection_version: 1,
      last_applied_cursor: 100 + idx * 10,
      latest_source_cursor: 100 + idx * 10,
      graph_nodes_count: 25 + idx * 5,
      graph_edges_count: 50 + idx * 10,
      source_node_id: "node_cp_edge_eu",
      region: "eu-central",
    }));

    const syncOut = syncRelayCheckpoints(ctx.storage, {
      include_local_checkpoints: false,
      checkpoints: checkpointsIn,
    });

    const listedCurrent = listRelayFederatedCheckpoints(ctx.storage, {
      region: "eu-central",
      currentOnly: true,
    });

    const cpOk =
      syncOut.imported_checkpoints_count === cpCount &&
      syncOut.total_checkpoints_count === cpCount &&
      syncOut.current_checkpoints_count === cpCount &&
      syncOut.total_graph_nodes_count > 0 &&
      syncOut.total_graph_edges_count > 0 &&
      listedCurrent.length === cpCount;

    record({
      action: "syncRelayCheckpoints",
      actorAgentId: "agent_cp_1",
      outcome: cpOk ? "ok" : "error",
      detail: `checkpoints=${syncOut.total_checkpoints_count}, nodes=${syncOut.total_graph_nodes_count}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = cpOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Federated ${cpCount} graph checkpoint(s) across Cloud Relay nodes (nodes=${syncOut.total_graph_nodes_count}, edges=${syncOut.total_graph_edges_count}), 0 integrity violations.`
        : `cpOk=${cpOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
