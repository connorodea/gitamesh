import {
  auditStorageIntegrity,
  listRelayFederatedAgentPresence,
  saveRelayNodeConfig,
  syncRelayAgents,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 46: Cloud Relay Cross-Mesh Agent Presence & Capability Directory Federation
 * (`syncRelayAgents`, `listRelayFederatedAgentPresence`).
 */
export const cloudRelayAgentPresenceFederationScenario: Scenario = {
  name: "cloud-relay-agent-presence-federation",
  title: "Cloud Relay cross-mesh agent presence & capability directory federation",
  description:
    "Exercises syncRelayAgents and listRelayFederatedAgentPresence across multi-region peer nodes with runtime/capability/status filtering and distinct capability counting.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const tickMs = Date.parse("2026-11-10T12:51:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const agentCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_ag_hub_us",
      display_name: "US Relay Agent Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-ag.gitamesh.dev",
      shared_secret: "ag_hub_secret_key_for_hmac_signing_2026_secure",
    });

    const agentsIn = Array.from({ length: agentCount }, (_, idx) => ({
      agent_id: `agent_fed_${idx + 1}`,
      display_name: `EU Agent #${idx + 1}`,
      runtime: idx % 2 === 0 ? "claude-code" : "antigravity",
      version: "1.0.0",
      capabilities: ["code", "mesh", `cap_${idx + 1}`],
      status: "online",
      access_mode: "full_access",
      source_node_id: "node_ag_edge_eu",
      region: "eu-central",
    }));

    const syncOut = syncRelayAgents(ctx.storage, {
      include_local_agents: false,
      agents: agentsIn,
    });

    const listedEu = listRelayFederatedAgentPresence(ctx.storage, {
      region: "eu-central",
      capability: "mesh",
      status: "online",
    });

    const agOk =
      syncOut.imported_agents_count === agentCount &&
      syncOut.total_agents_count === agentCount &&
      syncOut.online_agents_count === agentCount &&
      syncOut.distinct_capabilities_count === agentCount + 2 &&
      listedEu.length === agentCount;

    record({
      action: "syncRelayAgents",
      actorAgentId: "agent_fed_1",
      outcome: agOk ? "ok" : "error",
      detail: `agents=${syncOut.total_agents_count}, caps=${syncOut.distinct_capabilities_count}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = agOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Federated ${agentCount} agent presence record(s) across Cloud Relay nodes (distinct_capabilities=${syncOut.distinct_capabilities_count}), 0 integrity violations.`
        : `agOk=${agOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
