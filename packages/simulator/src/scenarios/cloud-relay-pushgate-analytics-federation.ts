import {
  auditStorageIntegrity,
  listRelayFederatedPushgateAnalytics,
  saveRelayNodeConfig,
  syncRelayPushgateAnalytics,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 53: Cloud Relay Cross-Mesh Pushgate Analytics & Approval Latency Federation
 * (`syncRelayPushgateAnalytics`, `listRelayFederatedPushgateAnalytics`).
 */
export const cloudRelayPushgateAnalyticsFederationScenario: Scenario = {
  name: "cloud-relay-pushgate-analytics-federation",
  title: "Cloud Relay cross-mesh Pushgate analytics & approval latency federation",
  description:
    "Exercises syncRelayPushgateAnalytics and listRelayFederatedPushgateAnalytics across multi-region peer nodes with pending counts, approval rates, and p95 latency aggregation.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const tickMs = Date.parse("2026-11-10T13:41:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const pgaCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_pga_hub_us",
      display_name: "US Relay Pushgate Analytics Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-pga.gitamesh.dev",
      shared_secret: "pga_hub_secret_key_for_hmac_signing_2026_secure",
    });

    const analyticsIn = Array.from({ length: pgaCount }, (_, idx) => ({
      analytics_id: `rpga_fed_${idx + 1}`,
      mode: "smart",
      pending_total: idx + 1,
      pending_high_risk: idx === 0 ? 1 : 0,
      total_events: 15 + idx * 5,
      gated_count: 5 + idx,
      resolved_allowed_count: 4 + idx,
      resolved_denied_count: 1,
      approval_rate: 0.85,
      p50_latency_ms: 1200 + idx * 100,
      p95_latency_ms: 3400 + idx * 200,
      source_node_id: `node_pga_edge_${idx + 1}`,
      region: "eu-central",
    }));

    const syncOut = syncRelayPushgateAnalytics(ctx.storage, {
      include_local_analytics: false,
      analytics: analyticsIn,
    });

    const listedEu = listRelayFederatedPushgateAnalytics(ctx.storage, {
      region: "eu-central",
    });

    const expectedMaxP95 = 3400 + (pgaCount - 1) * 200;

    const pgaOk =
      syncOut.imported_analytics_count === pgaCount &&
      syncOut.total_analytics_count === pgaCount &&
      syncOut.mesh_pending_high_risk === 1 &&
      syncOut.max_p95_latency_ms === expectedMaxP95 &&
      listedEu.length === pgaCount;

    record({
      action: "syncRelayPushgateAnalytics",
      actorAgentId: "agent_pga_1",
      outcome: pgaOk ? "ok" : "error",
      detail: `analytics=${syncOut.total_analytics_count}, pending=${syncOut.mesh_pending_total}, maxP95=${syncOut.max_p95_latency_ms}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = pgaOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Federated ${pgaCount} Pushgate analytics snapshot(s) across Cloud Relay nodes (pending=${syncOut.mesh_pending_total}, maxP95=${syncOut.max_p95_latency_ms}ms), 0 integrity violations.`
        : `pgaOk=${pgaOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
