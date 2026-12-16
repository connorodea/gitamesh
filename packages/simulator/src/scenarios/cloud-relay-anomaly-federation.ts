import {
  auditStorageIntegrity,
  listRelayFederatedAnomalies,
  saveRelayNodeConfig,
  syncRelayAnomalies,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 48: Cloud Relay Cross-Mesh Trace Anomaly & Latency Outlier Federation
 * (`syncRelayAnomalies`, `listRelayFederatedAnomalies`).
 */
export const cloudRelayAnomalyFederationScenario: Scenario = {
  name: "cloud-relay-anomaly-federation",
  title: "Cloud Relay cross-mesh trace anomaly & latency outlier federation",
  description:
    "Exercises syncRelayAnomalies and listRelayFederatedAnomalies across multi-region peer nodes with severity/kind filtering and critical anomaly aggregation.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const tickMs = Date.parse("2026-11-10T13:10:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const anomCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_anom_hub_us",
      display_name: "US Relay Anomaly Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-anom.gitamesh.dev",
      shared_secret: "anom_hub_secret_key_for_hmac_signing_2026_secure",
    });

    const anomaliesIn = Array.from({ length: anomCount }, (_, idx) => ({
      anomaly_id: `ranom_fed_${idx + 1}`,
      trace_id: `trace_eu_${idx + 1}`,
      name: `EU Agent Trace #${idx + 1}`,
      agent_id: `agent_eu_${idx + 1}`,
      status: "completed",
      severity: "critical" as const,
      kinds: ["latency_outlier", "cost_outlier", `kind_${idx + 1}`],
      reasons: ["duration_ms=42000 exceeds baseline"],
      duration_ms: 42000 + idx * 1000,
      total_tokens: 18000 + idx * 500,
      total_cost_usd: 1.25 + idx * 0.25,
      error_span_count: 1,
      max_same_tool_calls: 4,
      source_node_id: "node_anom_edge_eu",
      region: "eu-central",
    }));

    const syncOut = syncRelayAnomalies(ctx.storage, {
      include_local_anomalies: false,
      anomalies: anomaliesIn,
    });

    const listedCritical = listRelayFederatedAnomalies(ctx.storage, {
      region: "eu-central",
      severity: "critical",
      kind: "latency_outlier",
    });

    const anomOk =
      syncOut.imported_anomalies_count === anomCount &&
      syncOut.total_anomalies_count === anomCount &&
      syncOut.critical_anomalies_count === anomCount &&
      syncOut.distinct_kinds_count === anomCount + 2 &&
      listedCritical.length === anomCount;

    record({
      action: "syncRelayAnomalies",
      actorAgentId: "agent_eu_1",
      outcome: anomOk ? "ok" : "error",
      detail: `anomalies=${syncOut.total_anomalies_count}, critical=${syncOut.critical_anomalies_count}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = anomOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Federated ${anomCount} trace anomaly record(s) across Cloud Relay nodes (critical=${syncOut.critical_anomalies_count}, kinds=${syncOut.distinct_kinds_count}), 0 integrity violations.`
        : `anomOk=${anomOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
