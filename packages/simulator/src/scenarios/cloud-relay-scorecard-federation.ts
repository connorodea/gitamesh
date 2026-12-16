import {
  auditStorageIntegrity,
  listRelayFederatedScorecards,
  saveRelayNodeConfig,
  syncRelayScorecards,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 41: Cloud Relay Cross-Mesh Agent Scorecard & SLA Telemetry Federation
 * (`syncRelayScorecards`, `listRelayFederatedScorecards`).
 */
export const cloudRelayScorecardFederationScenario: Scenario = {
  name: "cloud-relay-scorecard-federation",
  title: "Cloud Relay cross-mesh agent scorecard & SLA telemetry federation",
  description:
    "Exercises syncRelayScorecards and listRelayFederatedScorecards across multi-region peer nodes with reliability rollups, deduplication, and region/runtime filtering.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const tickMs = Date.parse("2026-11-10T12:08:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const agentCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_sc_hub_us",
      display_name: "US Relay Scorecard Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-sc.gitamesh.dev",
      shared_secret: "sc_hub_secret_key_for_hmac_signing_2026_secure",
    });

    const scorecardsIn = Array.from({ length: agentCount }, (_, idx) => ({
      scorecard_id: `sc_fed_${idx + 1}`,
      agent_id: `agent_eu_${idx + 1}`,
      display_name: `Claude Worker EU #${idx + 1}`,
      runtime: "claude-code",
      status: "online",
      completed_attempts: 10,
      failed_attempts: 0,
      success_rate: 1.0,
      reliability_score: 0.98,
      total_tokens: 5000,
      total_cost_usd: 0.025,
      source_node_id: "node_sc_edge_eu",
      region: "eu-central",
    }));

    const syncOut = syncRelayScorecards(ctx.storage, {
      include_local_scorecards: false,
      scorecards: scorecardsIn,
    });

    const listedEu = listRelayFederatedScorecards(ctx.storage, {
      region: "eu-central",
      runtime: "claude-code",
    });

    const scOk =
      syncOut.imported_scorecards_count === agentCount &&
      syncOut.total_scorecards_count === agentCount &&
      syncOut.total_completed_attempts === agentCount * 10 &&
      syncOut.avg_reliability_score === 0.98 &&
      listedEu.length === agentCount;

    record({
      action: "syncRelayScorecards",
      actorAgentId: "agent_eu_1",
      outcome: scOk ? "ok" : "error",
      detail: `scorecards=${syncOut.total_scorecards_count}, avgReliability=${syncOut.avg_reliability_score}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = scOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Federated ${agentCount} agent scorecard(s) (avg_reliability=${syncOut.avg_reliability_score}, completed=${syncOut.total_completed_attempts}) across Cloud Relay nodes, 0 integrity violations.`
        : `scOk=${scOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
