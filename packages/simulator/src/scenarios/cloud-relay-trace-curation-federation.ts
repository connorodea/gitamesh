import {
  auditStorageIntegrity,
  listRelayFederatedTraceCurations,
  saveRelayNodeConfig,
  syncRelayTraceCurations,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 61: Cloud Relay Cross-Mesh Trace Curation & Golden Dataset Promotion Federation
 * (`syncRelayTraceCurations`, `listRelayFederatedTraceCurations`).
 */
export const cloudRelayTraceCurationFederationScenario: Scenario = {
  name: "cloud-relay-trace-curation-federation",
  title: "Cloud Relay cross-mesh trace curation & golden dataset promotion federation",
  description:
    "Exercises syncRelayTraceCurations and listRelayFederatedTraceCurations across multi-region peer nodes with curated trace IDs, score thresholds, and golden dataset promotions.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const tickMs = Date.parse("2026-11-10T14:40:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const curationCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_tc_hub_us",
      display_name: "US Relay Trace Curation Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-tc.gitamesh.dev",
      shared_secret: "tc_hub_secret_key_for_hmac_signing_2026_secure",
    });

    const curationsIn = Array.from({ length: curationCount }, (_, idx) => ({
      curation_id: `rtc_fed_${idx + 1}`,
      target_dataset_id: `ds_golden_${idx + 1}`,
      target_dataset_name: `Golden Curated Traces ${idx + 1}`,
      curated_trace_ids: [`tr_${idx}_1`, `tr_${idx}_2`, `tr_${idx}_3`],
      curated_traces_count: 3,
      min_score_threshold: 0.85,
      avg_curated_score: 0.96,
      status_filter: "completed",
      promoted_to_golden: true,
      source_node_id: `node_tc_edge_${idx + 1}`,
      region: "eu-central",
    }));

    const syncOut = syncRelayTraceCurations(ctx.storage, {
      include_local_curations: false,
      trace_curations: curationsIn,
    });

    const listedEu = listRelayFederatedTraceCurations(ctx.storage, {
      region: "eu-central",
      promotedOnly: true,
    });

    const tcOk =
      syncOut.imported_curations_count === curationCount &&
      syncOut.total_curations_count === curationCount &&
      syncOut.promoted_golden_count === curationCount &&
      syncOut.total_curated_traces_count === curationCount * 3 &&
      syncOut.avg_curated_score === 0.96 &&
      listedEu.length === curationCount;

    record({
      action: "syncRelayTraceCurations",
      actorAgentId: "agent_tc_1",
      outcome: tcOk ? "ok" : "error",
      detail: `curations=${syncOut.total_curations_count}, golden=${syncOut.promoted_golden_count}, curatedTraces=${syncOut.total_curated_traces_count}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = tcOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Federated ${curationCount} trace curation snapshot(s) across Cloud Relay nodes (golden=${syncOut.promoted_golden_count}, curatedTraces=${syncOut.total_curated_traces_count}), 0 integrity violations.`
        : `tcOk=${tcOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
