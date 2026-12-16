import {
  auditStorageIntegrity,
  listRelayFederatedDatasetExports,
  saveRelayNodeConfig,
  syncRelayDatasetExports,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 68: Cloud Relay Cross-Mesh Dataset Export Bundle & Portable JSONL Corpus Federation
 * (`syncRelayDatasetExports`, `listRelayFederatedDatasetExports`).
 */
export const cloudRelayDatasetExportFederationScenario: Scenario = {
  name: "cloud-relay-dataset-export-federation",
  title: "Cloud Relay cross-mesh dataset export bundle & portable JSONL corpus federation",
  description:
    "Exercises syncRelayDatasetExports and listRelayFederatedDatasetExports across multi-region peer nodes with export format, exported item count, SHA-256 digest, and integrity verification.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const tickMs = Date.parse("2026-11-10T15:30:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const exportCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_dex_hub_us",
      display_name: "US Relay Dataset Export Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-dex.gitamesh.dev",
      shared_secret: "dex_hub_secret_key_for_hmac_signing_2026_secure",
    });

    const exportsIn = Array.from({ length: exportCount }, (_, idx) => ({
      dataset_export_id: `rdex_fed_${idx + 1}`,
      dataset_id: `ds_corpus_${idx + 1}`,
      dataset_name: `Golden Corpus ${idx + 1}`,
      export_format: "jsonl" as const,
      exported_items_count: 15,
      sha256_digest: `sha256_fed_corpus_${idx + 1}`,
      integrity_verified: true,
      source_node_id: `node_dex_edge_${idx + 1}`,
      region: "eu-central",
    }));

    const syncOut = syncRelayDatasetExports(ctx.storage, {
      include_local_exports: false,
      dataset_exports: exportsIn,
    });

    const listedEu = listRelayFederatedDatasetExports(ctx.storage, {
      region: "eu-central",
      exportFormat: "jsonl",
    });

    const dexOk =
      syncOut.imported_exports_count === exportCount &&
      syncOut.total_exports_count === exportCount &&
      syncOut.verified_integrity_count === exportCount &&
      syncOut.total_exported_items_count === exportCount * 15 &&
      listedEu.length === exportCount;

    record({
      action: "syncRelayDatasetExports",
      actorAgentId: "agent_dex_1",
      outcome: dexOk ? "ok" : "error",
      detail: `exports=${syncOut.total_exports_count}, verified=${syncOut.verified_integrity_count}, items=${syncOut.total_exported_items_count}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = dexOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Federated ${exportCount} dataset export bundle snapshot(s) across Cloud Relay nodes (verified=${syncOut.verified_integrity_count}, exportedItems=${syncOut.total_exported_items_count}), 0 integrity violations.`
        : `dexOk=${dexOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
