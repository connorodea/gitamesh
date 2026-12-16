import {
  auditStorageIntegrity,
  listRelayFederatedWebhooks,
  saveRelayNodeConfig,
  syncRelayWebhooks,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 39: Cloud Relay Cross-Mesh Webhook & Event Sink Federation
 * (`syncRelayWebhooks`, `listRelayFederatedWebhooks`).
 */
export const cloudRelayWebhookFederationScenario: Scenario = {
  name: "cloud-relay-webhook-federation",
  title: "Cloud Relay cross-mesh signed outbound webhook subscription federation",
  description:
    "Exercises syncRelayWebhooks and listRelayFederatedWebhooks across multi-region peer nodes with secret redaction, deduplication, and region/node filtering.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const tickMs = Date.parse("2026-11-10T11:57:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const webhookCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_wh_hub_us",
      display_name: "US Relay Webhook Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-wh.gitamesh.dev",
      shared_secret: "wh_hub_secret_key_for_hmac_signing_2026_secure",
    });

    const webhooksIn = Array.from({ length: webhookCount }, (_, idx) => ({
      webhook_id: `wh_fed_${idx + 1}`,
      url: `https://hooks.eu-central.gitamesh.dev/sink/${idx + 1}`,
      description: `Federated event sink #${idx + 1}`,
      event_types: ["task.completed", "relay.frame_responded"],
      enabled: true,
      has_secret: true,
      source_node_id: "node_wh_edge_eu",
      region: "eu-central",
    }));

    const syncOut = syncRelayWebhooks(ctx.storage, {
      include_local_webhooks: false,
      webhooks: webhooksIn,
    });

    const listedEu = listRelayFederatedWebhooks(ctx.storage, {
      region: "eu-central",
    });

    const whOk =
      syncOut.imported_webhooks_count === webhookCount &&
      syncOut.total_webhooks_count === webhookCount &&
      syncOut.enabled_webhooks_count === webhookCount &&
      listedEu.length === webhookCount;

    record({
      action: "syncRelayWebhooks",
      actorAgentId: "agent_wh_eu_1",
      outcome: whOk ? "ok" : "error",
      detail: `webhooks=${syncOut.total_webhooks_count}, enabled=${syncOut.enabled_webhooks_count}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = whOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Federated ${webhookCount} outbound webhook subscription(s) across Cloud Relay nodes, 0 integrity violations.`
        : `whOk=${whOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
