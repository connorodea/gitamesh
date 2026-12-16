import {
  auditStorageIntegrity,
  listRelayFederatedTraceCosts,
  saveRelayNodeConfig,
  syncRelayTraceCosts,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 73: Cloud Relay Cross-Mesh Trace Cost & Model Token Efficiency Federation
 * (`syncRelayTraceCosts`, `listRelayFederatedTraceCosts`).
 */
export const cloudRelayTraceCostFederationScenario: Scenario = {
  name: "cloud-relay-trace-cost-federation",
  title: "Cloud Relay cross-mesh trace cost & model token efficiency federation",
  description:
    "Exercises syncRelayTraceCosts and listRelayFederatedTraceCosts across multi-region peer nodes with primary model names, prompt/completion/total token counts, USD cost attribution, and cost efficiency verification.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const tickMs = Date.parse("2026-11-10T16:05:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const costCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_tc_hub_us",
      display_name: "US Relay Trace Cost Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-tc.gitamesh.dev",
      shared_secret: "tc_hub_secret_key_for_hmac_signing_2026_secure",
    });

    const costsIn = Array.from({ length: costCount }, (_, idx) => ({
      trace_cost_id: `rtc_fed_${idx + 1}`,
      trace_id: `tr_cost_${idx + 1}`,
      trace_name: `Federated Cost Trace ${idx + 1}`,
      primary_model: "claude-4-sonnet",
      prompt_tokens: 500,
      completion_tokens: 250,
      total_tokens: 750,
      total_cost_usd: 0.005,
      cost_efficient: true,
      source_node_id: `node_tc_edge_${idx + 1}`,
      region: "eu-central",
    }));

    const syncOut = syncRelayTraceCosts(ctx.storage, {
      include_local_costs: false,
      trace_costs: costsIn,
    });

    const listedEu = listRelayFederatedTraceCosts(ctx.storage, {
      region: "eu-central",
    });

    const tcOk =
      syncOut.imported_costs_count === costCount &&
      syncOut.total_costs_count === costCount &&
      syncOut.cost_efficient_count === costCount &&
      syncOut.total_tokens_count === costCount * 750 &&
      listedEu.length === costCount;

    record({
      action: "syncRelayTraceCosts",
      actorAgentId: "agent_tc_1",
      outcome: tcOk ? "ok" : "error",
      detail: `costs=${syncOut.total_costs_count}, efficient=${syncOut.cost_efficient_count}, tokens=${syncOut.total_tokens_count}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = tcOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Federated ${costCount} trace cost snapshot(s) across Cloud Relay nodes (efficient=${syncOut.cost_efficient_count}, tokens=${syncOut.total_tokens_count}), 0 integrity violations.`
        : `tcOk=${tcOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
