import {
  auditStorageIntegrity,
  listRelayFederatedDatasetSplits,
  saveRelayNodeConfig,
  syncRelayDatasetSplits,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 60: Cloud Relay Cross-Mesh Dataset Holdout Split & Partition Lineage Federation
 * (`syncRelayDatasetSplits`, `listRelayFederatedDatasetSplits`).
 */
export const cloudRelayDatasetSplitFederationScenario: Scenario = {
  name: "cloud-relay-dataset-split-federation",
  title: "Cloud Relay cross-mesh dataset holdout split & partition lineage federation",
  description:
    "Exercises syncRelayDatasetSplits and listRelayFederatedDatasetSplits across multi-region peer nodes with holdout partition counts, seeds, and zero-leakage verification.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const tickMs = Date.parse("2026-11-10T14:35:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const splitCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_ds_hub_us",
      display_name: "US Relay Dataset Split Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-ds.gitamesh.dev",
      shared_secret: "ds_hub_secret_key_for_hmac_signing_2026_secure",
    });

    const splitsIn = Array.from({ length: splitCount }, (_, idx) => ({
      split_id: `rds_fed_${idx + 1}`,
      source_dataset_id: `ds_source_${idx + 1}`,
      source_dataset_name: `Golden Eval Corpus ${idx + 1}`,
      split_names: ["train", "val", "test"],
      split_ratios: [0.7, 0.15, 0.15],
      total_items_count: 100,
      partitioned_items_count: 100,
      seed: 2026 + idx,
      zero_leakage_verified: true,
      source_node_id: `node_ds_edge_${idx + 1}`,
      region: "eu-central",
    }));

    const syncOut = syncRelayDatasetSplits(ctx.storage, {
      include_local_splits: false,
      dataset_splits: splitsIn,
    });

    const listedEu = listRelayFederatedDatasetSplits(ctx.storage, {
      region: "eu-central",
      verifiedOnly: true,
    });

    const dsOk =
      syncOut.imported_splits_count === splitCount &&
      syncOut.total_splits_count === splitCount &&
      syncOut.verified_zero_leakage_count === splitCount &&
      syncOut.total_partitioned_items_count === splitCount * 100 &&
      listedEu.length === splitCount;

    record({
      action: "syncRelayDatasetSplits",
      actorAgentId: "agent_ds_1",
      outcome: dsOk ? "ok" : "error",
      detail: `splits=${syncOut.total_splits_count}, verified=${syncOut.verified_zero_leakage_count}, partitionedItems=${syncOut.total_partitioned_items_count}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = dsOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Federated ${splitCount} dataset holdout split snapshot(s) across Cloud Relay nodes (verified=${syncOut.verified_zero_leakage_count}, partitionedItems=${syncOut.total_partitioned_items_count}), 0 integrity violations.`
        : `dsOk=${dsOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
