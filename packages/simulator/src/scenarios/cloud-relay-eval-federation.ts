import {
  auditStorageIntegrity,
  listRelayFederatedEvals,
  saveRelayNodeConfig,
  syncRelayEvals,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 37: Cloud Relay Cross-Mesh Dataset & Eval Experiment Federation
 * (`syncRelayEvals`, `listRelayFederatedEvals`).
 */
export const cloudRelayEvalFederationScenario: Scenario = {
  name: "cloud-relay-eval-federation",
  title: "Cloud Relay cross-mesh Catalyst evaluation dataset and benchmark experiment federation",
  description:
    "Exercises syncRelayEvals and listRelayFederatedEvals across multi-region peer nodes with deduplication, pass-rate aggregation, and region/node filtering.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const tickMs = Date.parse("2026-11-10T11:45:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const datasetCount = randInt(ctx.rng, 2, 4);
    const experimentCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_eval_hub_us",
      display_name: "US Relay Eval Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-eval.gitamesh.dev",
      shared_secret: "eval_hub_secret_key_for_hmac_signing_2026_secure",
    });

    const datasetsIn = Array.from({ length: datasetCount }, (_, idx) => ({
      dataset_id: `ds_fed_${idx + 1}`,
      name: `mesh-benchmark-dataset-${idx + 1}`,
      description: `Federated evaluation dataset #${idx + 1}`,
      item_count: 10 + idx * 5,
      source_node_id: "node_eval_edge_eu",
      region: "eu-central",
    }));

    const experimentsIn = Array.from({ length: experimentCount }, (_, idx) => ({
      experiment_id: `exp_fed_${idx + 1}`,
      dataset_id: `ds_fed_${(idx % datasetCount) + 1}`,
      name: `mesh-benchmark-exp-${idx + 1}`,
      status: "completed" as const,
      total_items: 20,
      evaluated_items: 20,
      pass_rate: 0.9,
      metrics: ["faithfulness", "answer_relevancy"],
      source_node_id: "node_eval_edge_eu",
      region: "eu-central",
    }));

    const syncOut = syncRelayEvals(ctx.storage, {
      include_local_evals: false,
      datasets: datasetsIn,
      experiments: experimentsIn,
    });

    const listedEu = listRelayFederatedEvals(ctx.storage, {
      region: "eu-central",
    });

    const evalOk =
      syncOut.imported_datasets_count === datasetCount &&
      syncOut.imported_experiments_count === experimentCount &&
      syncOut.total_datasets_count === datasetCount &&
      syncOut.total_experiments_count === experimentCount &&
      syncOut.avg_pass_rate === 0.9 &&
      listedEu.datasets.length === datasetCount &&
      listedEu.experiments.length === experimentCount;

    record({
      action: "syncRelayEvals",
      actorAgentId: "agent_eval_eu_1",
      outcome: evalOk ? "ok" : "error",
      detail: `datasets=${syncOut.total_datasets_count}, experiments=${syncOut.total_experiments_count}, avgPassRate=${syncOut.avg_pass_rate}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = evalOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Federated ${datasetCount} evaluation dataset(s) and ${experimentCount} benchmark experiment(s) across Cloud Relay nodes (avgPassRate=${syncOut.avg_pass_rate}), 0 integrity violations.`
        : `evalOk=${evalOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
