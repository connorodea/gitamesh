import {
  auditStorageIntegrity,
  listRelayFederatedPromptSweeps,
  saveRelayNodeConfig,
  syncRelayPromptSweeps,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 59: Cloud Relay Cross-Mesh Prompt Version Sweep & A/B Ranking Federation
 * (`syncRelayPromptSweeps`, `listRelayFederatedPromptSweeps`).
 */
export const cloudRelayPromptSweepFederationScenario: Scenario = {
  name: "cloud-relay-prompt-sweep-federation",
  title: "Cloud Relay cross-mesh prompt version sweep & A/B ranking federation",
  description:
    "Exercises syncRelayPromptSweeps and listRelayFederatedPromptSweeps across multi-region peer nodes with winning version pass-rate, lift delta, and auto-promotion aggregation.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const tickMs = Date.parse("2026-11-10T14:25:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const sweepCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_ps_hub_us",
      display_name: "US Relay Prompt Sweep Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-ps.gitamesh.dev",
      shared_secret: "ps_hub_secret_key_for_hmac_signing_2026_secure",
    });

    const sweepsIn = Array.from({ length: sweepCount }, (_, idx) => ({
      sweep_id: `rps_fed_${idx + 1}`,
      prompt_name: `coordinator_system_prompt_${idx + 1}`,
      dataset_id: `ds_bench_${idx + 1}`,
      versions_evaluated: ["v1", "v2", "v3"],
      winning_version: "v3",
      winning_pass_rate: 0.96,
      baseline_pass_rate: 0.8,
      lift_delta: 0.16,
      total_items_evaluated: 30,
      auto_promoted: true,
      source_node_id: `node_ps_edge_${idx + 1}`,
      region: "eu-central",
    }));

    const syncOut = syncRelayPromptSweeps(ctx.storage, {
      include_local_sweeps: false,
      prompt_sweeps: sweepsIn,
    });

    const listedEu = listRelayFederatedPromptSweeps(ctx.storage, {
      region: "eu-central",
      autoPromotedOnly: true,
    });

    const psOk =
      syncOut.imported_sweeps_count === sweepCount &&
      syncOut.total_sweeps_count === sweepCount &&
      syncOut.auto_promoted_count === sweepCount &&
      syncOut.avg_winning_pass_rate === 0.96 &&
      syncOut.max_lift_delta === 0.16 &&
      listedEu.length === sweepCount;

    record({
      action: "syncRelayPromptSweeps",
      actorAgentId: "agent_ps_1",
      outcome: psOk ? "ok" : "error",
      detail: `sweeps=${syncOut.total_sweeps_count}, autoPromoted=${syncOut.auto_promoted_count}, avgWinRate=${syncOut.avg_winning_pass_rate}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = psOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Federated ${sweepCount} prompt version sweep snapshot(s) across Cloud Relay nodes (autoPromoted=${syncOut.auto_promoted_count}, avgWinRate=${syncOut.avg_winning_pass_rate}, maxLift=${syncOut.max_lift_delta}), 0 integrity violations.`
        : `psOk=${psOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
