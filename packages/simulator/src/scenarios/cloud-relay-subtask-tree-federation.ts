import {
  auditStorageIntegrity,
  listRelayFederatedSubtaskTrees,
  saveRelayNodeConfig,
  syncRelaySubtaskTrees,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 55: Cloud Relay Cross-Mesh Subtask Tree & Fan-In Progress Federation
 * (`syncRelaySubtaskTrees`, `listRelayFederatedSubtaskTrees`).
 */
export const cloudRelaySubtaskTreeFederationScenario: Scenario = {
  name: "cloud-relay-subtask-tree-federation",
  title: "Cloud Relay cross-mesh subtask tree & fan-in progress federation",
  description:
    "Exercises syncRelaySubtaskTrees and listRelayFederatedSubtaskTrees across multi-region peer nodes with subtask completion ratio aggregation.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const tickMs = Date.parse("2026-11-10T13:51:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const stCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_st_hub_us",
      display_name: "US Relay Subtask Tree Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-st.gitamesh.dev",
      shared_secret: "st_hub_secret_key_for_hmac_signing_2026_secure",
    });

    const treesIn = Array.from({ length: stCount }, (_, idx) => ({
      tree_id: `rst_fed_${idx + 1}`,
      parent_task_id: `task_parent_fed_${idx + 1}`,
      workflow_id: "wf_st_1",
      repository_id: "repo_st_1",
      parent_title: `Parent Fan-Out Task ${idx + 1}`,
      parent_status: "running",
      join_policy: "all",
      subtask_count: 4,
      completed_subtask_count: 3,
      failed_subtask_count: 0,
      running_subtask_count: 1,
      completion_ratio: 0.75,
      source_node_id: `node_st_edge_${idx + 1}`,
      region: "eu-central",
    }));

    const syncOut = syncRelaySubtaskTrees(ctx.storage, {
      include_local_trees: false,
      subtask_trees: treesIn,
    });

    const listedEu = listRelayFederatedSubtaskTrees(ctx.storage, {
      region: "eu-central",
    });

    const stOk =
      syncOut.imported_trees_count === stCount &&
      syncOut.total_trees_count === stCount &&
      syncOut.total_subtasks_count === stCount * 4 &&
      syncOut.completed_subtasks_count === stCount * 3 &&
      syncOut.avg_completion_ratio === 0.75 &&
      listedEu.length === stCount;

    record({
      action: "syncRelaySubtaskTrees",
      actorAgentId: "agent_st_1",
      outcome: stOk ? "ok" : "error",
      detail: `trees=${syncOut.total_trees_count}, subtasks=${syncOut.completed_subtasks_count}/${syncOut.total_subtasks_count}, avgRatio=${syncOut.avg_completion_ratio}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = stOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Federated ${stCount} subtask tree snapshot(s) across Cloud Relay nodes (subtasks=${syncOut.completed_subtasks_count}/${syncOut.total_subtasks_count}, avgRatio=${syncOut.avg_completion_ratio}), 0 integrity violations.`
        : `stOk=${stOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
