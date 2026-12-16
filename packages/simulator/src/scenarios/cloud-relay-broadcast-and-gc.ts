import {
  auditStorageIntegrity,
  compactRelayFrames,
  listRelayFrames,
  saveRelayNodeConfig,
  searchMeshEntities,
  syncRelayFederation,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 25: Cloud Relay Reverse-Tunnel Mailbox Compaction & Unified Search
 * (`compactRelayFrames`, `searchMeshEntities` over `relay_memories` & `relay_sessions`).
 */
export const cloudRelayBroadcastAndGcScenario: Scenario = {
  name: "cloud-relay-broadcast-and-gc",
  title: "Cloud Relay reverse-tunnel mailbox GC & unified search across federated memories/sessions",
  description:
    "Exercises reverse-tunnel frame expiration and settled-frame pruning (compactRelayFrames) alongside unified cross-mesh search over relay_memories and relay_sessions.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    let tickMs = Date.parse("2026-11-10T10:00:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const frameCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_hub_gc",
      display_name: "GC Relay Hub",
      role: "hub",
      region: "us-east",
    });

    // 1. Sync federated LoopMem memory and record a virtual SSH session transcript
    syncRelayFederation(ctx.storage, {
      memories: [
        {
          memory_id: "rmem_search_01",
          key: "relay.quorum.topology",
          content: "Multi-region relay broadcast quorum runbook",
          tags: ["quorum", "broadcast"],
          source_node_id: "node_edge_eu",
        },
      ],
    });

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
      correlation_id: "rsess_search_01",
      causation_id: null,
      idempotency_key: null,
      payload: {
        session_id: "rsess_search_01",
        target_address: "mesh://node_edge_eu/agent_claude_eu",
        target_node_id: "node_edge_eu",
        target_agent: "agent_claude_eu",
        operator: "agent_i_4d",
        status: "active",
        command_entry: {
          cmd_id: "rcmd_search_01",
          command: "broadcast quorum ping",
          routed_via: "reverse-tunnel",
          frame_id: null,
          pushgate_req_id: null,
          ok: true,
          output: "Broadcasted quorum ping across 3 nodes",
          structured_result: null,
          executed_at: ctx.storage.now(),
        },
      },
      metadata: {},
    });

    const searchRes = searchMeshEntities(ctx.storage, {
      query: "quorum",
      types: ["relay_memories", "relay_sessions"],
    });
    const searchOk =
      searchRes.total_matches === 2 &&
      searchRes.counts_by_type.relay_memories === 1 &&
      searchRes.counts_by_type.relay_sessions === 1;

    record({
      action: "searchRelayMemoriesAndSessions",
      actorAgentId: "agent_i_4d",
      outcome: searchOk ? "ok" : "error",
      detail: `matches=${searchRes.total_matches}, memories=${searchRes.counts_by_type.relay_memories}, sessions=${searchRes.counts_by_type.relay_sessions}`,
    });

    // 2. Enqueue reverse-tunnel frames and advance clock past TTL to test compactRelayFrames
    const nowSec = Math.floor(tickMs / 1000);
    for (let i = 0; i < frameCount; i += 1) {
      const frameId = `rf_sim_gc_${i + 1}`;
      ctx.storage.appendEvent({
        schema_version: 1,
        event_type: "relay.frame_enqueued",
        occurred_at: ctx.storage.now(),
        namespace_id: "default",
        repository_id: null,
        workflow_id: null,
        task_id: null,
        attempt_id: null,
        agent_id: "agent_claude_eu",
        workspace_session_id: null,
        correlation_id: frameId,
        causation_id: null,
        idempotency_key: null,
        payload: {
          frame: {
            frame_id: frameId,
            namespace_id: "default",
            source_node_id: "node_hub_gc",
            source_agent: "agent_i_4d",
            target_node_id: "node_edge_eu",
            target_agent: "agent_claude_eu",
            method: "agent.message",
            tool_name: null,
            params: { body: `Broadcast #${i + 1}` },
            signature: "sig_sim_gc",
            status: "queued",
            response: null,
            created_at: ctx.storage.now(),
            expires_at: nowSec + 60,
          },
        },
        metadata: {},
      });
    }

    // Advance clock by 120 seconds so frames are older than 60s
    tickMs += 120_000;
    const gcDry = compactRelayFrames(ctx.storage, {
      max_age_seconds: 30,
      prune_settled: true,
      dry_run: true,
    });
    const gcApplied = compactRelayFrames(ctx.storage, {
      max_age_seconds: 30,
      prune_settled: true,
      dry_run: false,
    });
    const afterFrames = listRelayFrames(ctx.storage);

    const gcOk =
      gcDry.pruned_count === frameCount &&
      gcApplied.pruned_count === frameCount &&
      gcApplied.remaining_frames === 0 &&
      afterFrames.length === 0;

    record({
      action: "compactAndPruneRelayFrames",
      actorAgentId: "agent_i_4d",
      outcome: gcOk ? "ok" : "error",
      detail: `scanned=${gcApplied.scanned_frames}, pruned=${gcApplied.pruned_count}, remaining=${gcApplied.remaining_frames}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = searchOk && gcOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Indexed 1 federated memory + 1 virtual SSH session in unified search and pruned ${frameCount} expired reverse-tunnel frame(s) with 0 storage integrity violations.`
        : `searchOk=${searchOk}, gcOk=${gcOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
