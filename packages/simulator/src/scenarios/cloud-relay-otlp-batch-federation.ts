import {
  auditStorageIntegrity,
  listRelayFederatedOtlpBatches,
  saveRelayNodeConfig,
  syncRelayOtlpBatches,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 64: Cloud Relay Cross-Mesh OTLP Trace Export/Import & OpenTelemetry Span Lineage Federation
 * (`syncRelayOtlpBatches`, `listRelayFederatedOtlpBatches`).
 */
export const cloudRelayOtlpBatchFederationScenario: Scenario = {
  name: "cloud-relay-otlp-batch-federation",
  title: "Cloud Relay cross-mesh OTLP trace export/import & OpenTelemetry span lineage federation",
  description:
    "Exercises syncRelayOtlpBatches and listRelayFederatedOtlpBatches across multi-region peer nodes with export/import directions, resourceSpans counts, gen_ai.* attribute counts, and lineage verification.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const tickMs = Date.parse("2026-11-10T14:59:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const batchCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_otlp_hub_us",
      display_name: "US Relay OTLP Batch Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-otlp.gitamesh.dev",
      shared_secret: "otlp_hub_secret_key_for_hmac_signing_2026_secure",
    });

    const batchesIn = Array.from({ length: batchCount }, (_, idx) => ({
      otlp_batch_id: `rotlp_fed_${idx + 1}`,
      trace_id: `tr_otlp_${idx + 1}`,
      trace_name: `OTLP Trace ${idx + 1}`,
      direction: "export" as const,
      resource_spans_count: 1,
      total_spans_count: 6,
      gen_ai_attributes_count: 24,
      lineage_verified: true,
      source_node_id: `node_otlp_edge_${idx + 1}`,
      region: "eu-central",
    }));

    const syncOut = syncRelayOtlpBatches(ctx.storage, {
      include_local_batches: false,
      otlp_batches: batchesIn,
    });

    const listedEu = listRelayFederatedOtlpBatches(ctx.storage, {
      region: "eu-central",
      direction: "export",
      verifiedOnly: true,
    });

    const obOk =
      syncOut.imported_batches_count === batchCount &&
      syncOut.total_batches_count === batchCount &&
      syncOut.verified_lineage_count === batchCount &&
      syncOut.total_spans_count === batchCount * 6 &&
      syncOut.total_gen_ai_attributes_count === batchCount * 24 &&
      listedEu.length === batchCount;

    record({
      action: "syncRelayOtlpBatches",
      actorAgentId: "agent_otlp_1",
      outcome: obOk ? "ok" : "error",
      detail: `batches=${syncOut.total_batches_count}, verified=${syncOut.verified_lineage_count}, spans=${syncOut.total_spans_count}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = obOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Federated ${batchCount} OTLP trace batch snapshot(s) across Cloud Relay nodes (verified=${syncOut.verified_lineage_count}, spans=${syncOut.total_spans_count}), 0 integrity violations.`
        : `obOk=${obOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
