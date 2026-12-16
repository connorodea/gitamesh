import {
  auditStorageIntegrity,
  listRelayFederatedTraceEvaluations,
  saveRelayNodeConfig,
  syncRelayTraceEvaluations,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 69: Cloud Relay Cross-Mesh Trace Evaluation Verdict & Rubric Score Federation
 * (`syncRelayTraceEvaluations`, `listRelayFederatedTraceEvaluations`).
 */
export const cloudRelayTraceEvaluationFederationScenario: Scenario = {
  name: "cloud-relay-trace-evaluation-federation",
  title: "Cloud Relay cross-mesh trace evaluation verdict & rubric score federation",
  description:
    "Exercises syncRelayTraceEvaluations and listRelayFederatedTraceEvaluations across multi-region peer nodes with metric names, rubric scores, pass/fail verdicts, and evaluation reasons.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const tickMs = Date.parse("2026-11-10T15:35:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const evalCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_te_hub_us",
      display_name: "US Relay Trace Evaluation Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-te.gitamesh.dev",
      shared_secret: "te_hub_secret_key_for_hmac_signing_2026_secure",
    });

    const evalsIn = Array.from({ length: evalCount }, (_, idx) => ({
      trace_evaluation_id: `rte_fed_${idx + 1}`,
      trace_id: `tr_eval_${idx + 1}`,
      trace_name: `Federated Trace ${idx + 1}`,
      metric_name: "faithfulness",
      score: 0.96,
      passed: true,
      reason: "High faithfulness to grounding context",
      source_node_id: `node_te_edge_${idx + 1}`,
      region: "eu-central",
    }));

    const syncOut = syncRelayTraceEvaluations(ctx.storage, {
      include_local_evaluations: false,
      trace_evaluations: evalsIn,
    });

    const listedEu = listRelayFederatedTraceEvaluations(ctx.storage, {
      region: "eu-central",
      passed: true,
    });

    const teOk =
      syncOut.imported_evaluations_count === evalCount &&
      syncOut.total_evaluations_count === evalCount &&
      syncOut.passed_evaluations_count === evalCount &&
      syncOut.avg_score === 0.96 &&
      listedEu.length === evalCount;

    record({
      action: "syncRelayTraceEvaluations",
      actorAgentId: "agent_te_1",
      outcome: teOk ? "ok" : "error",
      detail: `evals=${syncOut.total_evaluations_count}, passed=${syncOut.passed_evaluations_count}, avgScore=${syncOut.avg_score}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = teOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Federated ${evalCount} trace evaluation verdict snapshot(s) across Cloud Relay nodes (passed=${syncOut.passed_evaluations_count}, avgScore=${syncOut.avg_score}), 0 integrity violations.`
        : `teOk=${teOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
