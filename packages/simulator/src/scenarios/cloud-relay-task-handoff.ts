import {
  auditStorageIntegrity,
  handoffRelayTaskSync,
  listRelayMemories,
  manageRelayPeers,
  saveRelayNodeConfig,
  syncRelayLocks,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 34: Cloud Relay Cross-Mesh Agent Task Handoff & Context Transfer
 * (`handoffRelayTaskSync`).
 */
export const cloudRelayTaskHandoffScenario: Scenario = {
  name: "cloud-relay-task-handoff",
  title: "Cloud Relay cross-mesh agent task handoff, federated lock release, LoopMem context transfer, and tunnel frame queueing",
  description:
    "Exercises handoffRelayTaskSync across multi-region peer nodes with automated federated lock release, LoopMem context injection, and reverse-tunnel handoff frame enqueueing.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const tickMs = Date.parse("2026-11-10T11:20:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const memoryCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_ho_hub_us",
      display_name: "US Relay Handoff Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-ho.gitamesh.dev",
      shared_secret: "ho_hub_secret_key_for_hmac_signing_2026_secure",
    });

    manageRelayPeers(ctx.storage, {
      operation: "upsert",
      node_id: "node_ho_edge_eu",
      display_name: "EU Handoff Edge",
      role: "edge",
      region: "eu-central",
      transport: "reverse-tunnel",
      status: "tunnel_active",
      capabilities: ["code", "deploy", "gpu-h100"],
      agents: [
        {
          agent_id: "agent_ho_eu_1",
          display_name: "EU Handoff Receiver",
          runtime: "claude-code",
          status: "online",
          capabilities: ["code", "deploy", "gpu-h100"],
        },
      ],
    });

    // Seed an active federated lock held by agent_ho_us_1 on task_ho_1
    syncRelayLocks(ctx.storage, {
      include_local_locks: false,
      locks: [
        {
          lock_id: "lock_ho_1",
          source_node_id: "node_ho_hub_us",
          region: "us-west",
          repository_id: "repo_ho",
          task_id: "task_ho_1",
          agent_id: "agent_ho_us_1",
          paths: ["packages/core/**"],
          expires_at: "2026-11-10T12:00:00.000Z",
        },
      ],
    });

    const memoryEntries = Array.from({ length: memoryCount }, (_, idx) => ({
      key: `handoff.ctx.${idx + 1}`,
      content: `Handoff context checkpoint #${idx + 1} for task_ho_1`,
      tags: ["handoff", "task_ho_1"],
    }));

    const out = handoffRelayTaskSync(ctx.storage, ctx.engine, {
      task_id: "task_ho_1",
      from_agent: "agent_ho_us_1",
      capability: "gpu-h100",
      prefer_remote: true,
      summary: "Completed core implementation; handing off GPU benchmark verification to EU node.",
      next_steps: ["Run GPU benchmark suite", "Verify OpenAPI parity"],
      memory_entries: memoryEntries,
    });

    const memoriesAfter = listRelayMemories(ctx.storage);

    const handoffOk =
      Boolean(out.handoff_id) &&
      Boolean(out.frame_id) &&
      out.target_node_id === "node_ho_edge_eu" &&
      out.target_agent_id === "agent_ho_eu_1" &&
      out.routed_via === "reverse-tunnel" &&
      out.frame_status === "queued" &&
      out.released_locks_count === 1 &&
      out.synced_memories_count === memoryCount &&
      memoriesAfter.length === memoryCount;

    record({
      action: "handoffRelayTaskSync",
      actorAgentId: "agent_ho_us_1",
      outcome: handoffOk ? "ok" : "error",
      detail: `target=${out.target_mesh_uri}, routed_via=${out.routed_via}, released_locks=${out.released_locks_count}, memories=${out.synced_memories_count}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = handoffOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Handed off task_ho_1 to ${out.target_mesh_uri} via ${out.routed_via} (releasedLocks=${out.released_locks_count}, syncedMemories=${out.synced_memories_count}), 0 integrity violations.`
        : `handoffOk=${handoffOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
