import {
  auditStorageIntegrity,
  listRelayFederatedExecutionGraphs,
  saveRelayNodeConfig,
  syncRelayExecutionGraphs,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 71: Cloud Relay Cross-Mesh Trace Execution Graph & Span Topology Federation
 * (`syncRelayExecutionGraphs`, `listRelayFederatedExecutionGraphs`).
 */
export const cloudRelayExecutionGraphFederationScenario: Scenario = {
  name: "cloud-relay-execution-graph-federation",
  title: "Cloud Relay cross-mesh trace execution graph & span topology federation",
  description:
    "Exercises syncRelayExecutionGraphs and listRelayFederatedExecutionGraphs across multi-region peer nodes with span node counts, parent-child edge counts, max depth, handoff edges, and DAG acyclicity verification.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const tickMs = Date.parse("2026-11-10T15:55:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const graphCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_eg_hub_us",
      display_name: "US Relay Execution Graph Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-eg.gitamesh.dev",
      shared_secret: "eg_hub_secret_key_for_hmac_signing_2026_secure",
    });

    const graphsIn = Array.from({ length: graphCount }, (_, idx) => ({
      execution_graph_id: `reg_fed_${idx + 1}`,
      trace_id: `tr_eg_${idx + 1}`,
      trace_name: `Multi-Agent DAG Trace ${idx + 1}`,
      nodes_count: 6,
      edges_count: 5,
      max_depth: 3,
      handoff_edges_count: 2,
      dag_acyclic_verified: true,
      source_node_id: `node_eg_edge_${idx + 1}`,
      region: "eu-central",
    }));

    const syncOut = syncRelayExecutionGraphs(ctx.storage, {
      include_local_graphs: false,
      execution_graphs: graphsIn,
    });

    const listedEu = listRelayFederatedExecutionGraphs(ctx.storage, {
      region: "eu-central",
    });

    const egOk =
      syncOut.imported_graphs_count === graphCount &&
      syncOut.total_graphs_count === graphCount &&
      syncOut.dag_acyclic_verified_count === graphCount &&
      syncOut.total_nodes_count === graphCount * 6 &&
      syncOut.total_edges_count === graphCount * 5 &&
      listedEu.length === graphCount;

    record({
      action: "syncRelayExecutionGraphs",
      actorAgentId: "agent_eg_1",
      outcome: egOk ? "ok" : "error",
      detail: `graphs=${syncOut.total_graphs_count}, acyclic=${syncOut.dag_acyclic_verified_count}, nodes=${syncOut.total_nodes_count}, edges=${syncOut.total_edges_count}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = egOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Federated ${graphCount} trace execution graph snapshot(s) across Cloud Relay nodes (acyclic=${syncOut.dag_acyclic_verified_count}, nodes=${syncOut.total_nodes_count}, edges=${syncOut.total_edges_count}), 0 integrity violations.`
        : `egOk=${egOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
