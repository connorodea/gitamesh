import {
  auditStorageIntegrity,
  listRelayFederatedSyntheticAugmentations,
  saveRelayNodeConfig,
  syncRelaySyntheticAugmentations,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 70: Cloud Relay Cross-Mesh Synthetic Dataset Expansion & Adversarial Augmentation Federation
 * (`syncRelaySyntheticAugmentations`, `listRelayFederatedSyntheticAugmentations`).
 */
export const cloudRelaySyntheticAugmentationFederationScenario: Scenario = {
  name: "cloud-relay-synthetic-augmentation-federation",
  title: "Cloud Relay cross-mesh synthetic dataset expansion & adversarial augmentation federation",
  description:
    "Exercises syncRelaySyntheticAugmentations and listRelayFederatedSyntheticAugmentations across multi-region peer nodes with expansion strategies, base/augmented item counts, and adversarial ratio verification.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const tickMs = Date.parse("2026-11-10T15:50:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const augCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_sa_hub_us",
      display_name: "US Relay Synthetic Augmentation Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-sa.gitamesh.dev",
      shared_secret: "sa_hub_secret_key_for_hmac_signing_2026_secure",
    });

    const augsIn = Array.from({ length: augCount }, (_, idx) => ({
      augmentation_id: `rsa_fed_${idx + 1}`,
      dataset_id: `ds_aug_${idx + 1}`,
      dataset_name: `Adversarial Corpus ${idx + 1}`,
      strategy: "adversarial_edge_cases",
      base_items_count: 5,
      augmented_items_count: 10,
      adversarial_ratio: 0.6667,
      adversarial_verified: true,
      source_node_id: `node_sa_edge_${idx + 1}`,
      region: "eu-central",
    }));

    const syncOut = syncRelaySyntheticAugmentations(ctx.storage, {
      include_local_augmentations: false,
      synthetic_augmentations: augsIn,
    });

    const listedEu = listRelayFederatedSyntheticAugmentations(ctx.storage, {
      region: "eu-central",
    });

    const saOk =
      syncOut.imported_augmentations_count === augCount &&
      syncOut.total_augmentations_count === augCount &&
      syncOut.adversarial_verified_count === augCount &&
      syncOut.total_augmented_items_count === augCount * 10 &&
      listedEu.length === augCount;

    record({
      action: "syncRelaySyntheticAugmentations",
      actorAgentId: "agent_sa_1",
      outcome: saOk ? "ok" : "error",
      detail: `augs=${syncOut.total_augmentations_count}, verified=${syncOut.adversarial_verified_count}, totalItems=${syncOut.total_augmented_items_count}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = saOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Federated ${augCount} synthetic dataset augmentation snapshot(s) across Cloud Relay nodes (verified=${syncOut.adversarial_verified_count}, totalItems=${syncOut.total_augmented_items_count}), 0 integrity violations.`
        : `saOk=${saOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
