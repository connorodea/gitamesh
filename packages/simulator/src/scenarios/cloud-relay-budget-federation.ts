import {
  auditStorageIntegrity,
  listRelayFederatedBudgets,
  saveRelayNodeConfig,
  syncRelayBudgets,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 49: Cloud Relay Cross-Mesh Trace Budget & Spend Guardrail Federation
 * (`syncRelayBudgets`, `listRelayFederatedBudgets`).
 */
export const cloudRelayBudgetFederationScenario: Scenario = {
  name: "cloud-relay-budget-federation",
  title: "Cloud Relay cross-mesh trace budget & spend guardrail federation",
  description:
    "Exercises syncRelayBudgets and listRelayFederatedBudgets across multi-region peer nodes with withinBudget filtering and mesh-wide token/cost aggregation.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const tickMs = Date.parse("2026-11-10T13:15:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const bgCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_bg_hub_us",
      display_name: "US Relay Budget Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-bg.gitamesh.dev",
      shared_secret: "bg_hub_secret_key_for_hmac_signing_2026_secure",
    });

    const budgetsIn = Array.from({ length: bgCount }, (_, idx) => ({
      budget_id: `rbg_fed_${idx + 1}`,
      within_budget: idx === 0 ? false : true,
      trace_count: 10 + idx * 5,
      prompt_tokens: 5000 + idx * 1000,
      completion_tokens: 2500 + idx * 500,
      total_tokens: 7500 + idx * 1500,
      total_cost_usd: 0.45 + idx * 0.15,
      max_duration_ms: 12000 + idx * 1000,
      breach_count: idx === 0 ? 1 : 0,
      breach_kinds: idx === 0 ? ["total_cost_usd_exceeded"] : [],
      source_node_id: `node_bg_edge_${idx + 1}`,
      region: "eu-central",
    }));

    const syncOut = syncRelayBudgets(ctx.storage, {
      include_local_budgets: false,
      budgets: budgetsIn,
    });

    const listedOver = listRelayFederatedBudgets(ctx.storage, {
      region: "eu-central",
      withinBudget: false,
    });

    const bgOk =
      syncOut.imported_budgets_count === bgCount &&
      syncOut.total_budgets_count === bgCount &&
      syncOut.over_budget_nodes_count === 1 &&
      syncOut.within_budget_nodes_count === bgCount - 1 &&
      syncOut.mesh_total_tokens > 0 &&
      syncOut.mesh_total_cost_usd > 0 &&
      listedOver.length === 1;

    record({
      action: "syncRelayBudgets",
      actorAgentId: "agent_bg_1",
      outcome: bgOk ? "ok" : "error",
      detail: `budgets=${syncOut.total_budgets_count}, over=${syncOut.over_budget_nodes_count}, tokens=${syncOut.mesh_total_tokens}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = bgOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Federated ${bgCount} node budget snapshot(s) across Cloud Relay nodes (over_budget=1, mesh_tokens=${syncOut.mesh_total_tokens}), 0 integrity violations.`
        : `bgOk=${bgOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
