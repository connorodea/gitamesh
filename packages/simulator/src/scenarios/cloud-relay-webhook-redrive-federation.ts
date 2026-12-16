import {
  auditStorageIntegrity,
  listRelayFederatedWebhookRedrives,
  saveRelayNodeConfig,
  syncRelayWebhookRedrives,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 84: Cloud Relay Cross-Mesh Webhook Dead-Letter Redrive & Delivery Replay Federation
 * (`syncRelayWebhookRedrives`, `listRelayFederatedWebhookRedrives`).
 */
export const cloudRelayWebhookRedriveFederationScenario: Scenario = {
  name: "cloud-relay-webhook-redrive-federation",
  title:
    "Cloud Relay cross-mesh webhook dead-letter redrive & delivery replay federation",
  description:
    "Exercises syncRelayWebhookRedrives and listRelayFederatedWebhookRedrives across multi-region peer nodes with redriven/succeeded delivery counts and replay verification.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const tickMs = Date.parse("2026-11-10T17:55:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const wrdCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_wrd_hub_us",
      display_name: "US Relay Webhook Redrive Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-wrd.gitamesh.dev",
      shared_secret: "wrd_hub_secret_key_for_hmac_signing_2026_secure",
    });

    const redrivesIn = Array.from({ length: wrdCount }, (_, idx) => ({
      redrive_id: `rwrd_fed_${idx + 1}`,
      webhook_id: `wh_fed_${idx + 1}`,
      event_type: "task.completed",
      redriven_deliveries_count: 2 + idx,
      succeeded_deliveries_count: 2 + idx,
      replay_verified: true,
      source_node_id: `node_wrd_edge_${idx + 1}`,
      region: "eu-central",
    }));

    const syncOut = syncRelayWebhookRedrives(ctx.storage, {
      include_local_redrives: false,
      webhook_redrives: redrivesIn,
    });

    const listedEu = listRelayFederatedWebhookRedrives(ctx.storage, {
      region: "eu-central",
    });

    const wrdOk =
      syncOut.imported_redrives_count === wrdCount &&
      syncOut.total_redrives_count === wrdCount &&
      syncOut.replay_verified_count === wrdCount &&
      listedEu.length === wrdCount;

    record({
      action: "syncRelayWebhookRedrives",
      actorAgentId: "agent_wrd_1",
      outcome: wrdOk ? "ok" : "error",
      detail: `redrives=${syncOut.total_redrives_count}, replayVerified=${syncOut.replay_verified_count}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = wrdOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Federated ${wrdCount} webhook redrive snapshot(s) across Cloud Relay nodes (replay_verified=${syncOut.replay_verified_count}), 0 integrity violations.`
        : `wrdOk=${wrdOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
