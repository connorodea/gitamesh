import {
  auditStorageIntegrity,
  listRelayFederatedPromptDiffs,
  saveRelayNodeConfig,
  syncRelayPromptDiffs,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 67: Cloud Relay Cross-Mesh Prompt Template Version Diffing & Variable Drift Federation
 * (`syncRelayPromptDiffs`, `listRelayFederatedPromptDiffs`).
 */
export const cloudRelayPromptDiffFederationScenario: Scenario = {
  name: "cloud-relay-prompt-diff-federation",
  title: "Cloud Relay cross-mesh prompt template version diffing & variable drift federation",
  description:
    "Exercises syncRelayPromptDiffs and listRelayFederatedPromptDiffs across multi-region peer nodes with baseline/candidate versions, added/removed lines, added/removed variables, and variable drift detection.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const tickMs = Date.parse("2026-11-10T15:23:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const diffCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_pd_hub_us",
      display_name: "US Relay Prompt Diff Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-pd.gitamesh.dev",
      shared_secret: "pd_hub_secret_key_for_hmac_signing_2026_secure",
    });

    const diffsIn = Array.from({ length: diffCount }, (_, idx) => ({
      prompt_diff_id: `rpd_fed_${idx + 1}`,
      prompt_name: `prompt_triage_${idx + 1}`,
      baseline_version: "v1.0",
      candidate_version: "v2.0",
      added_lines_count: 5,
      removed_lines_count: 2,
      added_variables: ["tenant_id", "safety_tier"],
      removed_variables: [],
      has_variable_drift: true,
      source_node_id: `node_pd_edge_${idx + 1}`,
      region: "eu-central",
    }));

    const syncOut = syncRelayPromptDiffs(ctx.storage, {
      include_local_diffs: false,
      prompt_diffs: diffsIn,
    });

    const listedEu = listRelayFederatedPromptDiffs(ctx.storage, {
      region: "eu-central",
      hasVariableDrift: true,
    });

    const pdOk =
      syncOut.imported_diffs_count === diffCount &&
      syncOut.total_diffs_count === diffCount &&
      syncOut.variable_drift_count === diffCount &&
      syncOut.total_changed_lines_count === diffCount * 7 &&
      listedEu.length === diffCount;

    record({
      action: "syncRelayPromptDiffs",
      actorAgentId: "agent_pd_1",
      outcome: pdOk ? "ok" : "error",
      detail: `diffs=${syncOut.total_diffs_count}, drift=${syncOut.variable_drift_count}, changedLines=${syncOut.total_changed_lines_count}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = pdOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Federated ${diffCount} prompt template version diff snapshot(s) across Cloud Relay nodes (variableDrift=${syncOut.variable_drift_count}, changedLines=${syncOut.total_changed_lines_count}), 0 integrity violations.`
        : `pdOk=${pdOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
