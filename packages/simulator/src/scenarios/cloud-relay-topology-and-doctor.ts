import {
  auditStorageIntegrity,
  diagnoseRelayHealth,
  getRelayTopologyGraph,
  manageRelayPeers,
  saveRelayNodeConfig,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 26: Cloud Relay Cross-Mesh Topology Matrix & Health Doctor
 * (`getRelayTopologyGraph`, `diagnoseRelayHealth`).
 */
export const cloudRelayTopologyAndDoctorScenario: Scenario = {
  name: "cloud-relay-topology-and-doctor",
  title: "Cloud Relay cross-mesh topology graph, regional latency matrix & health doctor",
  description:
    "Exercises multi-region Cloud Relay topology graph construction (getRelayTopologyGraph) and readiness/health diagnostics (diagnoseRelayHealth) across healthy and degraded peer states.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    let tickMs = Date.parse("2026-11-10T10:05:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const peerCount = randInt(ctx.rng, 2, 4);

    ctx.storage.saveAgent({
      agent_id: "agent_topo_hub",
      namespace_id: "default",
      display_name: "Topology Hub Agent",
      runtime: "antigravity",
      version: "0.2.0",
      capabilities: ["mesh", "relay"],
      status: "online",
      access_mode: "full_access",
      last_heartbeat_at: ctx.storage.now(),
      metadata: {},
    });

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_topo_hub",
      display_name: "Global Topology Hub",
      role: "hub",
      region: "us-east",
      public_url: "https://topo.relay.gitamesh.dev",
      shared_secret: "topo_hub_hmac_signing_secret_key_2026",
      auto_expose_local_agents: true,
    });

    const regions = ["eu-west", "ap-northeast", "us-west", "sa-east"];
    for (let i = 0; i < peerCount; i += 1) {
      const reg = regions[i % regions.length]!;
      manageRelayPeers(ctx.storage, {
        operation: "upsert",
        node_id: `node_peer_${i + 1}`,
        display_name: `Peer Node ${i + 1} (${reg})`,
        role: i % 2 === 0 ? "edge" : "hybrid",
        region: reg,
        transport: i % 2 === 0 ? "reverse-tunnel" : "direct-https",
        endpoint_url: i % 2 === 0 ? null : `https://${reg}.relay.gitamesh.dev`,
        status: "online",
        latency_ms: 20 + i * 12,
        agents: [
          {
            agent_id: `agent_peer_${i + 1}`,
            display_name: `Peer Agent ${i + 1}`,
            runtime: i % 2 === 0 ? "claude-code" : "antigravity",
            status: "online",
            capabilities: ["code", "mesh"],
          },
        ],
        tools: [
          {
            name: `peer_tool_${i + 1}`,
            description: `Tool on peer ${i + 1}`,
          },
        ],
      });
    }

    const topo = getRelayTopologyGraph(ctx.storage);
    const topoOk =
      topo.summary.total_nodes === peerCount + 1 &&
      topo.summary.online_nodes === peerCount + 1 &&
      topo.summary.total_links === peerCount &&
      topo.summary.healthy_links === peerCount &&
      topo.summary.total_regions === peerCount + 1;

    record({
      action: "computeRelayTopologyGraph",
      actorAgentId: "agent_topo_hub",
      outcome: topoOk ? "ok" : "error",
      detail: `nodes=${topo.summary.total_nodes}, links=${topo.summary.total_links}, regions=${topo.summary.total_regions}, avgLatency=${topo.summary.avg_latency_ms}ms`,
    });

    // Run Relay Doctor when all links are healthy
    const healthyDoc = diagnoseRelayHealth(ctx.storage);
    const healthyOk =
      healthyDoc.overall_status === "healthy" &&
      healthyDoc.score === 100 &&
      healthyDoc.checks.every((c) => c.status === "ok");

    // Transition one peer to offline and verify Relay Doctor detects degraded peer_connectivity
    tickMs += 1000;
    manageRelayPeers(ctx.storage, {
      operation: "upsert",
      node_id: "node_peer_1",
      status: "offline",
    });
    const degradedDoc = diagnoseRelayHealth(ctx.storage);
    const degradedOk =
      degradedDoc.overall_status === "degraded" &&
      degradedDoc.score === 85 &&
      degradedDoc.checks.find((c) => c.id === "peer_connectivity")?.status ===
        "warn";

    record({
      action: "diagnoseRelayHealth",
      actorAgentId: "agent_topo_hub",
      outcome: healthyOk && degradedOk ? "ok" : "error",
      detail: `healthyScore=${healthyDoc.score}, degradedScore=${degradedDoc.score}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = topoOk && healthyOk && degradedOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Constructed ${topo.summary.total_nodes}-node/${topo.summary.total_regions}-region topology graph and verified Relay Doctor transitions from 100/healthy to 85/degraded with 0 integrity violations.`
        : `topoOk=${topoOk}, healthyOk=${healthyOk}, degradedOk=${degradedOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
