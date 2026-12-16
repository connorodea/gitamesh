import {
  auditStorageIntegrity,
  listRelayFederatedExperimentDiffs,
  saveRelayNodeConfig,
  syncRelayExperimentDiffs,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 65: Cloud Relay Cross-Mesh Experiment Regression Diffing & Metric Delta Federation
 * (`syncRelayExperimentDiffs`, `listRelayFederatedExperimentDiffs`).
 */
export const cloudRelayExperimentDiffFederationScenario: Scenario = {
  name: "cloud-relay-experiment-diff-federation",
  title: "Cloud Relay cross-mesh experiment regression diffing & metric delta federation",
  description:
    "Exercises syncRelayExperimentDiffs and listRelayFederatedExperimentDiffs across multi-region peer nodes with baseline/candidate pass rates, pass rate deltas, verdicts, and improved/regressed item counts.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const tickMs = Date.parse("2026-11-10T15:06:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const diffCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_ed_hub_us",
      display_name: "US Relay Experiment Diff Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-ed.gitamesh.dev",
      shared_secret: "ed_hub_secret_key_for_hmac_signing_2026_secure",
    });

    const diffsIn = Array.from({ length: diffCount }, (_, idx) => ({
      diff_id: `red_fed_${idx + 1}`,
      baseline_experiment_id: `exp_base_${idx + 1}`,
      candidate_experiment_id: `exp_cand_${idx + 1}`,
      dataset_id: `ds_bench_${idx + 1}`,
      baseline_pass_rate: 0.8,
      candidate_pass_rate: 0.96,
      pass_rate_delta: 0.16,
      verdict: "improved" as const,
      regressed_items_count: 0,
      improved_items_count: 8,
      source_node_id: `node_ed_edge_${idx + 1}`,
      region: "eu-central",
    }));

    const syncOut = syncRelayExperimentDiffs(ctx.storage, {
      include_local_diffs: false,
      experiment_diffs: diffsIn,
    });

    const listedEu = listRelayFederatedExperimentDiffs(ctx.storage, {
      region: "eu-central",
      verdict: "improved",
    });

    const edOk =
      syncOut.imported_diffs_count === diffCount &&
      syncOut.total_diffs_count === diffCount &&
      syncOut.improved_verdicts_count === diffCount &&
      syncOut.regressed_verdicts_count === 0 &&
      syncOut.max_pass_rate_delta === 0.16 &&
      listedEu.length === diffCount;

    record({
      action: "syncRelayExperimentDiffs",
      actorAgentId: "agent_ed_1",
      outcome: edOk ? "ok" : "error",
      detail: `diffs=${syncOut.total_diffs_count}, improved=${syncOut.improved_verdicts_count}, maxDelta=${syncOut.max_pass_rate_delta}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = edOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Federated ${diffCount} experiment regression diff snapshot(s) across Cloud Relay nodes (improved=${syncOut.improved_verdicts_count}, maxDelta=${syncOut.max_pass_rate_delta}), 0 integrity violations.`
        : `edOk=${edOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
