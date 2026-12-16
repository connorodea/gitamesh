import {
  auditStorageIntegrity,
  getRelayRoutingTable,
  listRelayFederatedTraces,
  manageRelayPeers,
  saveRelayNodeConfig,
  syncRelayTraces,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 24: Cloud Relay Catalyst Trace Federation & Cross-Mesh Routing
 * Table (`syncRelayTraces`, `listRelayFederatedTraces`, `getRelayRoutingTable`).
 */
export const cloudRelayTracesAndRoutingScenario: Scenario = {
  name: "cloud-relay-traces-and-routing",
  title: "Cloud Relay cross-mesh Catalyst trace federation & capability-aware routing table",
  description:
    "Exercises syncRelayTraces across multi-region edge nodes with local Catalyst trace ingestion and getRelayRoutingTable reachability/capability ranking.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    let tickMs = Date.parse("2026-11-10T09:30:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const traceCount = randInt(ctx.rng, 2, 4);

    // 1. Configure Hub node & local agent
    ctx.storage.saveAgent({
      agent_id: "agent_hub_local",
      namespace_id: "default",
      display_name: "Cloud Hub Local Agent",
      runtime: "antigravity",
      version: "0.2.0",
      capabilities: ["mesh", "relay", "eval"],
      status: "online",
      access_mode: "full_access",
      last_heartbeat_at: ctx.storage.now(),
      metadata: {},
    });

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_hub_global",
      display_name: "Global Cloud Relay Hub",
      role: "hub",
      region: "us-east",
      public_url: "https://relay.gitamesh.dev",
      auto_expose_local_agents: true,
    });

    // 2. Register 2 remote peers (one direct-https EU peer, one reverse-tunnel APAC peer)
    tickMs += 100;
    manageRelayPeers(ctx.storage, {
      operation: "upsert",
      node_id: "node_peer_eu",
      display_name: "EU Direct HTTPS Peer",
      role: "hybrid",
      region: "eu-west",
      endpoint_url: "https://eu.relay.gitamesh.dev",
      transport: "direct-https",
      status: "online",
      latency_ms: 18,
      agents: [
        {
          agent_id: "agent_claude_eu",
          display_name: "Claude Code EU Worker",
          runtime: "claude-code",
          status: "online",
          capabilities: ["code", "mesh"],
        },
      ],
      tools: [
        {
          name: "eu_code_review",
          description: "Remote EU code review tool",
        },
      ],
    });

    manageRelayPeers(ctx.storage, {
      operation: "upsert",
      node_id: "node_edge_apac",
      display_name: "APAC Reverse-Tunnel Edge",
      role: "edge",
      region: "ap-northeast",
      transport: "reverse-tunnel",
      status: "tunnel_active",
      latency_ms: 55,
      agents: [
        {
          agent_id: "agent_agy_apac",
          display_name: "Antigravity APAC Worker",
          runtime: "antigravity",
          status: "online",
          capabilities: ["code", "eval"],
        },
      ],
      tools: [],
    });

    // 3. Synchronize federated Catalyst traces from remote edge nodes
    tickMs += 100;
    const tracesToSync = Array.from({ length: traceCount }, (_, idx) => ({
      trace_id: `tr_sim_relay_${idx + 1}`,
      name: `Federated Edge Run #${idx + 1}`,
      status: "completed" as const,
      source_node_id: idx % 2 === 0 ? "node_peer_eu" : "node_edge_apac",
      source_agent: idx % 2 === 0 ? "agent_claude_eu" : "agent_agy_apac",
      total_tokens: 400 + idx * 150,
      total_cost_usd: Number((0.002 + idx * 0.001).toFixed(4)),
      duration_ms: 120 + idx * 40,
      eval_score: 0.92,
      span_count: 3,
      started_at: ctx.storage.now(),
    }));

    const syncOut = syncRelayTraces(ctx.storage, {
      source_node_id: "node_peer_eu",
      include_local_catalyst_traces: false,
      ingest_into_catalyst: true,
      traces: tracesToSync,
    });
    const federatedTraces = listRelayFederatedTraces(ctx.storage);
    const localIngestedTraces = ctx.storage.listTraces();

    const tracesOk =
      syncOut.imported_traces_count === traceCount &&
      syncOut.ingested_into_catalyst_count === traceCount &&
      federatedTraces.length === traceCount &&
      localIngestedTraces.length === traceCount;

    record({
      action: "syncRelayTracesAndIngestCatalyst",
      actorAgentId: "agent_claude_eu",
      outcome: tracesOk ? "ok" : "error",
      detail: `imported=${syncOut.imported_traces_count}, ingested=${syncOut.ingested_into_catalyst_count}, totalTokens=${syncOut.summary.total_tokens}`,
    });

    // 4. Compute cross-mesh routing table and filter by capability/runtime
    tickMs += 50;
    const fullTable = getRelayRoutingTable(ctx.storage);
    const claudeCodeTable = getRelayRoutingTable(ctx.storage, {
      capability: "code",
      runtime: "claude-code",
      reachableOnly: true,
    });

    const routingOk =
      fullTable.total_routes === 3 &&
      fullTable.reachable_routes === 3 &&
      fullTable.recommended_route?.preferred_transport === "local" &&
      claudeCodeTable.total_routes === 1 &&
      claudeCodeTable.recommended_route?.mesh_uri ===
        "mesh://node_peer_eu/agent_claude_eu" &&
      claudeCodeTable.recommended_route?.preferred_transport === "direct-https";

    record({
      action: "computeRelayRoutingTable",
      actorAgentId: "agent_hub_local",
      outcome: routingOk ? "ok" : "error",
      detail: `totalRoutes=${fullTable.total_routes}, claudeBest=${claudeCodeTable.recommended_route?.mesh_uri ?? "none"}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allPassed = tracesOk && routingOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allPassed ? "pass" : "fail",
      reason: allPassed
        ? `Federated ${traceCount} Catalyst trace(s) across 3 mesh nodes and verified capability-ranked routing table with 0 integrity violations.`
        : `Scenario failed: tracesOk=${tracesOk}, routingOk=${routingOk}, integrity=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
