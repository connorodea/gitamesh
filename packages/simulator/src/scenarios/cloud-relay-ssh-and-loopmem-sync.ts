import {
  auditStorageIntegrity,
  execRelayCommand,
  listRelayMemories,
  listRelaySessions,
  saveRelayNodeConfig,
  syncRelayFederation,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 23: Cloud Relay Cross-Mesh LoopMem Memory Federation & Virtual SSH
 * Session Multiplexer (`syncRelayFederation`, `listRelayMemories`, `listRelaySessions`).
 */
export const cloudRelaySshAndLoopmemSyncScenario: Scenario = {
  name: "cloud-relay-ssh-and-loopmem-sync",
  title: "Cloud Relay cross-mesh LoopMem memory federation & virtual SSH session transcripts",
  description:
    "Exercises syncRelayFederation across multi-region peer nodes, deduplicated LoopMem shared memory replication, and virtual SSH session transcript reconstruction (listRelaySessions).",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    let tickMs = Date.parse("2026-11-10T09:00:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const memCount = randInt(ctx.rng, 2, 4);

    // 1. Configure Hub node & local agent
    ctx.storage.saveAgent({
      agent_id: "agent_hub_coord",
      namespace_id: "default",
      display_name: "Cloud Hub Coordinator",
      runtime: "antigravity",
      version: "0.2.0",
      capabilities: ["mesh", "relay", "loopmem"],
      status: "online",
      access_mode: "full_access",
      last_heartbeat_at: ctx.storage.now(),
      metadata: {},
    });

    const hubCfg = saveRelayNodeConfig(ctx.storage, {
      node_id: "node_hub_us_west",
      display_name: "US-West Relay Hub",
      role: "hybrid",
      region: "us-west",
      auto_expose_local_agents: true,
    });

    // 2. Synchronize peer directory + federated LoopMem memories from an edge peer
    const memoriesToSync = Array.from({ length: memCount }, (_, idx) => ({
      memory_id: `rmem_sim_${idx + 1}`,
      key: `federated-fact-${idx + 1}`,
      content: `Cross-mesh LoopMem entry #${idx + 1} from node_edge_eu`,
      tags: ["federated", "loopmem", `wave26-${idx + 1}`],
      source_node_id: "node_edge_eu",
      source_agent: "agent_claude_eu",
      updated_at: ctx.storage.now(),
    }));

    tickMs += 100;
    const syncRes = syncRelayFederation(ctx.storage, {
      peer: {
        node_id: "node_edge_eu",
        display_name: "EU Edge Relay Node",
        role: "edge",
        region: "eu-central",
        transport: "reverse-tunnel",
        status: "tunnel_active",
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
            name: "eu_audit_check",
            description: "Run EU compliance check on edge node",
          },
        ],
      },
      memories: memoriesToSync,
    });

    const listedMems = listRelayMemories(ctx.storage);
    const syncOk =
      hubCfg.node_id === "node_hub_us_west" &&
      syncRes.imported_memories_count === memCount &&
      syncRes.total_memories === memCount &&
      listedMems.length === memCount &&
      syncRes.exported_bundle.agents.length >= 2 &&
      syncRes.exported_bundle.tools.length >= 2;

    record({
      action: "syncRelayFederationAndLoopMem",
      actorAgentId: "agent_claude_eu",
      outcome: syncOk ? "ok" : "error",
      detail: `importedMems=${syncRes.imported_memories_count}, exportedAgents=${syncRes.exported_bundle.agents.length}, exportedTools=${syncRes.exported_bundle.tools.length}`,
    });

    // 3. Record virtual SSH session commands and reconstruct session transcript
    const sessionId = "rsess_sim_eu_01";
    const commands = ["status", "digest", "memories"];
    for (let i = 0; i < commands.length; i += 1) {
      tickMs += 50;
      const cmd = commands[i]!;
      ctx.storage.appendEvent({
        schema_version: 1,
        event_type: "relay.session_command",
        occurred_at: ctx.storage.now(),
        namespace_id: "default",
        repository_id: null,
        workflow_id: null,
        task_id: null,
        attempt_id: null,
        agent_id: "agent_claude_eu",
        workspace_session_id: null,
        correlation_id: sessionId,
        causation_id: null,
        idempotency_key: null,
        payload: {
          session_id: sessionId,
          target_address: "mesh://node_edge_eu/agent_claude_eu",
          target_node_id: "node_edge_eu",
          target_agent: "agent_claude_eu",
          operator: "agent_hub_coord",
          status: "active",
          command_entry: {
            cmd_id: `rcmd_sim_${i + 1}`,
            command: cmd,
            routed_via: "reverse-tunnel",
            frame_id: `rf_sim_${i + 1}`,
            pushgate_req_id: i === 2 ? "pg_req_sim_01" : null,
            ok: true,
            output: `executed ${cmd} on mesh://node_edge_eu/agent_claude_eu`,
            structured_result: { cmd, index: i },
            executed_at: ctx.storage.now(),
          },
        },
        metadata: {},
      });
    }

    const sessions = listRelaySessions(ctx.storage);
    const hasExecFn = typeof execRelayCommand === "function";
    const sessionOk =
      hasExecFn &&
      sessions.length === 1 &&
      sessions[0]!.session_id === sessionId &&
      sessions[0]!.command_count === 3 &&
      sessions[0]!.commands[2]!.pushgate_req_id === "pg_req_sim_01";

    record({
      action: "reconstructVirtualSshSession",
      actorAgentId: "agent_hub_coord",
      outcome: sessionOk ? "ok" : "error",
      detail: `sessionId=${sessionId}, commands=${sessions[0]?.command_count ?? 0}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allPassed = syncOk && sessionOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allPassed ? "pass" : "fail",
      reason: allPassed
        ? `Synchronized ${memCount} LoopMem shared memories and peer directory from node_edge_eu, and reconstructed virtual SSH session transcript (${commands.length} commands) with 0 integrity violations.`
        : `Wave 26 Cloud Relay SSH & LoopMem sync scenario failed (sync=${syncOk}, session=${sessionOk}, integrity=${integrity.healthy}).`,
      timeline: entries,
    };
  },
};
