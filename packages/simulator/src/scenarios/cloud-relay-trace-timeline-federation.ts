import {
  auditStorageIntegrity,
  listRelayFederatedTraceTimelines,
  saveRelayNodeConfig,
  syncRelayTraceTimelines,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 72: Cloud Relay Cross-Mesh Trace Timeline & Critical Span Latency Federation
 * (`syncRelayTraceTimelines`, `listRelayFederatedTraceTimelines`).
 */
export const cloudRelayTraceTimelineFederationScenario: Scenario = {
  name: "cloud-relay-trace-timeline-federation",
  title: "Cloud Relay cross-mesh trace timeline & critical span latency federation",
  description:
    "Exercises syncRelayTraceTimelines and listRelayFederatedTraceTimelines across multi-region peer nodes with span counts, total duration, critical span name/latency, and SLA compliance verification.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const tickMs = Date.parse("2026-11-10T16:00:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const tlCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_tt_hub_us",
      display_name: "US Relay Trace Timeline Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-tt.gitamesh.dev",
      shared_secret: "tt_hub_secret_key_for_hmac_signing_2026_secure",
    });

    const timelinesIn = Array.from({ length: tlCount }, (_, idx) => ({
      trace_timeline_id: `rtt_fed_${idx + 1}`,
      trace_id: `tr_tl_${idx + 1}`,
      trace_name: `Federated Timeline Trace ${idx + 1}`,
      spans_count: 5,
      total_duration_ms: 420,
      critical_span_name: "llm.completion",
      critical_span_duration_ms: 280,
      sla_compliant: true,
      source_node_id: `node_tt_edge_${idx + 1}`,
      region: "eu-central",
    }));

    const syncOut = syncRelayTraceTimelines(ctx.storage, {
      include_local_timelines: false,
      trace_timelines: timelinesIn,
    });

    const listedEu = listRelayFederatedTraceTimelines(ctx.storage, {
      region: "eu-central",
    });

    const ttOk =
      syncOut.imported_timelines_count === tlCount &&
      syncOut.total_timelines_count === tlCount &&
      syncOut.sla_compliant_count === tlCount &&
      syncOut.max_critical_span_duration_ms === 280 &&
      listedEu.length === tlCount;

    record({
      action: "syncRelayTraceTimelines",
      actorAgentId: "agent_tt_1",
      outcome: ttOk ? "ok" : "error",
      detail: `timelines=${syncOut.total_timelines_count}, slaCompliant=${syncOut.sla_compliant_count}, maxCritMs=${syncOut.max_critical_span_duration_ms}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = ttOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Federated ${tlCount} trace timeline snapshot(s) across Cloud Relay nodes (slaCompliant=${syncOut.sla_compliant_count}, maxCritMs=${syncOut.max_critical_span_duration_ms}), 0 integrity violations.`
        : `ttOk=${ttOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
