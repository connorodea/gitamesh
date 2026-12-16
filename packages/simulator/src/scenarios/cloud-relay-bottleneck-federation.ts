import {
  auditStorageIntegrity,
  listRelayFederatedBottlenecks,
  saveRelayNodeConfig,
  syncRelayBottlenecks,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 50: Cloud Relay Cross-Mesh Workflow Bottleneck & Critical-Path Federation
 * (`syncRelayBottlenecks`, `listRelayFederatedBottlenecks`).
 */
export const cloudRelayBottleneckFederationScenario: Scenario = {
  name: "cloud-relay-bottleneck-federation",
  title: "Cloud Relay cross-mesh workflow bottleneck & critical-path federation",
  description:
    "Exercises syncRelayBottlenecks and listRelayFederatedBottlenecks across multi-region peer nodes with activeOnly filtering and critical-path / bottleneck score aggregation.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const tickMs = Date.parse("2026-11-10T13:20:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const bnCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_bn_hub_us",
      display_name: "US Relay Bottleneck Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-bn.gitamesh.dev",
      shared_secret: "bn_hub_secret_key_for_hmac_signing_2026_secure",
    });

    const bottlenecksIn = Array.from({ length: bnCount }, (_, idx) => ({
      bottleneck_id: `rbn_fed_${idx + 1}`,
      workflow_id: `wf_eu_${idx + 1}`,
      workflow_name: `EU Pipeline #${idx + 1}`,
      repository_id: "repo_gitamesh",
      all_settled: false,
      project_remaining_span: 4 + idx,
      critical_path_count: 3 + idx,
      ready_critical_count: 1,
      parallelism_width: 2 + (idx % 2),
      top_bottleneck_task_id: `task_eu_crit_${idx + 1}`,
      top_bottleneck_score: 180 + idx * 20,
      source_node_id: "node_bn_edge_eu",
      region: "eu-central",
    }));

    const syncOut = syncRelayBottlenecks(ctx.storage, {
      include_local_bottlenecks: false,
      bottlenecks: bottlenecksIn,
    });

    const listedActive = listRelayFederatedBottlenecks(ctx.storage, {
      region: "eu-central",
      activeOnly: true,
    });

    const bnOk =
      syncOut.imported_bottlenecks_count === bnCount &&
      syncOut.total_bottlenecks_count === bnCount &&
      syncOut.active_workflows_count === bnCount &&
      syncOut.total_critical_path_tasks_count > 0 &&
      syncOut.max_bottleneck_score >= 180 &&
      listedActive.length === bnCount;

    record({
      action: "syncRelayBottlenecks",
      actorAgentId: "agent_bn_1",
      outcome: bnOk ? "ok" : "error",
      detail: `bottlenecks=${syncOut.total_bottlenecks_count}, active=${syncOut.active_workflows_count}, maxScore=${syncOut.max_bottleneck_score}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = bnOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Federated ${bnCount} workflow bottleneck snapshot(s) across Cloud Relay nodes (active=${syncOut.active_workflows_count}, maxScore=${syncOut.max_bottleneck_score}), 0 integrity violations.`
        : `bnOk=${bnOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
