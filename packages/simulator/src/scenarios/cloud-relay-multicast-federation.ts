import {
  auditStorageIntegrity,
  listRelayFederatedMulticasts,
  saveRelayNodeConfig,
  syncRelayMulticasts,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 81: Cloud Relay Cross-Mesh Agent Capability Multicast & Broadcast Delivery Federation
 * (`syncRelayMulticasts`, `listRelayFederatedMulticasts`).
 */
export const cloudRelayMulticastFederationScenario: Scenario = {
  name: "cloud-relay-multicast-federation",
  title:
    "Cloud Relay cross-mesh agent capability multicast & broadcast delivery federation",
  description:
    "Exercises syncRelayMulticasts and listRelayFederatedMulticasts across multi-region peer nodes with capability fan-out counts, delivery rates, and full-delivery verification.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const tickMs = Date.parse("2026-11-10T16:57:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const mcCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_mc_hub_us",
      display_name: "US Relay Multicast Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-mc.gitamesh.dev",
      shared_secret: "mc_hub_secret_key_for_hmac_signing_2026_secure",
    });

    const multicastsIn = Array.from({ length: mcCount }, (_, idx) => ({
      multicast_id: `rmc_fed_${idx + 1}`,
      target_capability: idx % 2 === 0 ? "code" : "eval",
      matched_agents_count: 5 + idx,
      delivered_messages_count: 5 + idx,
      delivery_rate: 1.0,
      full_delivery_verified: true,
      source_node_id: `node_mc_edge_${idx + 1}`,
      region: "eu-central",
    }));

    const syncOut = syncRelayMulticasts(ctx.storage, {
      include_local_multicasts: false,
      multicasts: multicastsIn,
    });

    const listedEu = listRelayFederatedMulticasts(ctx.storage, {
      region: "eu-central",
    });

    const mcOk =
      syncOut.imported_multicasts_count === mcCount &&
      syncOut.total_multicasts_count === mcCount &&
      syncOut.full_delivery_count === mcCount &&
      listedEu.length === mcCount;

    record({
      action: "syncRelayMulticasts",
      actorAgentId: "agent_mc_1",
      outcome: mcOk ? "ok" : "error",
      detail: `multicasts=${syncOut.total_multicasts_count}, fullDelivery=${syncOut.full_delivery_count}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = mcOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Federated ${mcCount} multicast delivery snapshot(s) across Cloud Relay nodes (full_delivery=${syncOut.full_delivery_count}), 0 integrity violations.`
        : `mcOk=${mcOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
