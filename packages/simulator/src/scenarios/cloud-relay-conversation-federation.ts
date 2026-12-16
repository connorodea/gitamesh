import {
  auditStorageIntegrity,
  listRelayFederatedConversations,
  saveRelayNodeConfig,
  syncRelayConversations,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 58: Cloud Relay Cross-Mesh Conversation Thread & Multicast Cohort Federation
 * (`syncRelayConversations`, `listRelayFederatedConversations`).
 */
export const cloudRelayConversationFederationScenario: Scenario = {
  name: "cloud-relay-conversation-federation",
  title: "Cloud Relay cross-mesh conversation thread & multicast cohort federation",
  description:
    "Exercises syncRelayConversations and listRelayFederatedConversations across multi-region peer nodes with multicast cohort and message count aggregation.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const tickMs = Date.parse("2026-11-10T14:15:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const convCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_conv_hub_us",
      display_name: "US Relay Conversation Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-conv.gitamesh.dev",
      shared_secret: "conv_hub_secret_key_for_hmac_signing_2026_secure",
    });

    const convsIn = Array.from({ length: convCount }, (_, idx) => ({
      thread_id: `rconv_fed_${idx + 1}`,
      conversation_id: `conv_fed_${idx + 1}`,
      repository_id: "repo_conv_1",
      task_id: `task_conv_${idx + 1}`,
      participant_ids: ["agent_lead_1", "agent_peer_2", "agent_peer_3"],
      message_count: 5,
      unacked_count: 2,
      last_sender: "agent_lead_1",
      last_message_preview: `Coordinated multicast update ${idx + 1}`,
      is_multicast: true,
      source_node_id: `node_conv_edge_${idx + 1}`,
      region: "eu-central",
    }));

    const syncOut = syncRelayConversations(ctx.storage, {
      include_local_conversations: false,
      conversations: convsIn,
    });

    const listedEu = listRelayFederatedConversations(ctx.storage, {
      region: "eu-central",
      multicastOnly: true,
    });

    const convOk =
      syncOut.imported_conversations_count === convCount &&
      syncOut.total_conversations_count === convCount &&
      syncOut.multicast_conversations_count === convCount &&
      syncOut.total_messages_count === convCount * 5 &&
      syncOut.total_unacked_count === convCount * 2 &&
      listedEu.length === convCount;

    record({
      action: "syncRelayConversations",
      actorAgentId: "agent_conv_1",
      outcome: convOk ? "ok" : "error",
      detail: `conversations=${syncOut.total_conversations_count}, multicast=${syncOut.multicast_conversations_count}, messages=${syncOut.total_messages_count}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = convOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Federated ${convCount} conversation thread snapshot(s) across Cloud Relay nodes (multicast=${syncOut.multicast_conversations_count}, messages=${syncOut.total_messages_count}, unacked=${syncOut.total_unacked_count}), 0 integrity violations.`
        : `convOk=${convOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
