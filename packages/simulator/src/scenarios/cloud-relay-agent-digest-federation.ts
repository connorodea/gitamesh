import {
  auditStorageIntegrity,
  listRelayFederatedAgentDigests,
  saveRelayNodeConfig,
  syncRelayAgentDigests,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 57: Cloud Relay Cross-Mesh Agent Wakeup Digest & Inbox Federation
 * (`syncRelayAgentDigests`, `listRelayFederatedAgentDigests`).
 */
export const cloudRelayAgentDigestFederationScenario: Scenario = {
  name: "cloud-relay-agent-digest-federation",
  title: "Cloud Relay cross-mesh agent wakeup digest & inbox federation",
  description:
    "Exercises syncRelayAgentDigests and listRelayFederatedAgentDigests across multi-region peer nodes with unread inbox and active lock aggregation.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const tickMs = Date.parse("2026-11-10T14:06:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const adCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_ad_hub_us",
      display_name: "US Relay Agent Digest Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-ad.gitamesh.dev",
      shared_secret: "ad_hub_secret_key_for_hmac_signing_2026_secure",
    });

    const digestsIn = Array.from({ length: adCount }, (_, idx) => ({
      digest_id: `rad_fed_${idx + 1}`,
      agent_id: `agent_fed_digest_${idx + 1}`,
      display_name: `Federated Agent ${idx + 1}`,
      runtime: "claude-code",
      status: "online",
      active_attempts_count: 1,
      unread_messages_count: 3,
      active_locks_count: 2,
      recommended_tasks_count: 4,
      attention_required: true,
      source_node_id: `node_ad_edge_${idx + 1}`,
      region: "eu-central",
    }));

    const syncOut = syncRelayAgentDigests(ctx.storage, {
      include_local_digests: false,
      agent_digests: digestsIn,
    });

    const listedEu = listRelayFederatedAgentDigests(ctx.storage, {
      region: "eu-central",
      attentionOnly: true,
    });

    const adOk =
      syncOut.imported_digests_count === adCount &&
      syncOut.total_digests_count === adCount &&
      syncOut.attention_required_count === adCount &&
      syncOut.total_unread_messages_count === adCount * 3 &&
      syncOut.total_active_locks_count === adCount * 2 &&
      listedEu.length === adCount;

    record({
      action: "syncRelayAgentDigests",
      actorAgentId: "agent_ad_1",
      outcome: adOk ? "ok" : "error",
      detail: `digests=${syncOut.total_digests_count}, attention=${syncOut.attention_required_count}, unread=${syncOut.total_unread_messages_count}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = adOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Federated ${adCount} agent wakeup digest snapshot(s) across Cloud Relay nodes (attention=${syncOut.attention_required_count}, unread=${syncOut.total_unread_messages_count}, locks=${syncOut.total_active_locks_count}), 0 integrity violations.`
        : `adOk=${adOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
