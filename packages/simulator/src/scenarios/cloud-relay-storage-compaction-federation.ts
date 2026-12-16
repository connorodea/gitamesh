import {
  auditStorageIntegrity,
  listRelayFederatedStorageCompactions,
  saveRelayNodeConfig,
  syncRelayStorageCompactions,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 78: Cloud Relay Cross-Mesh Storage Retention Compaction & Snapshot Hygiene Federation
 * (`syncRelayStorageCompactions`, `listRelayFederatedStorageCompactions`).
 */
export const cloudRelayStorageCompactionFederationScenario: Scenario = {
  name: "cloud-relay-storage-compaction-federation",
  title:
    "Cloud Relay cross-mesh storage retention compaction & snapshot hygiene federation",
  description:
    "Exercises syncRelayStorageCompactions and listRelayFederatedStorageCompactions across multi-region peer nodes with pruned events, idempotency keys, released locks, and cursor-safety verification.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const tickMs = Date.parse("2026-11-10T16:37:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const scCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_sc_hub_us",
      display_name: "US Relay Storage Compaction Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-sc.gitamesh.dev",
      shared_secret: "sc_hub_secret_key_for_hmac_signing_2026_secure",
    });

    const compactionsIn = Array.from({ length: scCount }, (_, idx) => ({
      compaction_id: `rsc_fed_${idx + 1}`,
      pruned_events_count: 25 + idx * 10,
      pruned_idempotency_keys_count: 8,
      pruned_released_locks_count: 4,
      remaining_events_count: 150,
      cursor_safety_verified: true,
      source_node_id: `node_sc_edge_${idx + 1}`,
      region: "eu-central",
    }));

    const syncOut = syncRelayStorageCompactions(ctx.storage, {
      include_local_compactions: false,
      storage_compactions: compactionsIn,
    });

    const listedEu = listRelayFederatedStorageCompactions(ctx.storage, {
      region: "eu-central",
    });

    const scOk =
      syncOut.imported_compactions_count === scCount &&
      syncOut.total_compactions_count === scCount &&
      syncOut.cursor_safe_count === scCount &&
      listedEu.length === scCount;

    record({
      action: "syncRelayStorageCompactions",
      actorAgentId: "agent_sc_1",
      outcome: scOk ? "ok" : "error",
      detail: `compactions=${syncOut.total_compactions_count}, cursorSafe=${syncOut.cursor_safe_count}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = scOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Federated ${scCount} storage compaction snapshot(s) across Cloud Relay nodes (cursor_safe=${syncOut.cursor_safe_count}), 0 integrity violations.`
        : `scOk=${scOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
