import {
  auditStorageIntegrity,
  delegateRelayTaskSync,
  failoverRelayNodeSync,
  listRelayFederatedLocks,
  listRelayFrames,
  manageRelayPeers,
  saveRelayNodeConfig,
  syncRelayLocks,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 35: Cloud Relay Cross-Mesh Automated Failover & Stale-Peer Rerouter
 * (`failoverRelayNodeSync`).
 */
export const cloudRelayNodeFailoverScenario: Scenario = {
  name: "cloud-relay-node-failover",
  title: "Cloud Relay cross-mesh automated node failover, stranded frame rerouting, and orphaned federated lock release",
  description:
    "Exercises failoverRelayNodeSync across multi-region peer nodes, marking a failed node offline, rerouting stranded queued frames with fresh HMAC signatures to a healthy fallback peer, and releasing orphaned federated path locks.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const tickMs = Date.parse("2026-11-10T11:28:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const strandedFrameCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_fo_hub_us",
      display_name: "US Relay Failover Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-fo.gitamesh.dev",
      shared_secret: "fo_hub_secret_key_for_hmac_signing_2026_secure",
    });

    manageRelayPeers(ctx.storage, {
      operation: "upsert",
      node_id: "node_fo_edge_failed",
      display_name: "Failing EU Edge",
      role: "edge",
      region: "eu-central",
      transport: "reverse-tunnel",
      status: "tunnel_active",
      capabilities: ["code", "deploy"],
      agents: [
        {
          agent_id: "agent_fo_failed",
          display_name: "Failed Edge Worker",
          runtime: "claude-code",
          status: "online",
          capabilities: ["code", "deploy"],
        },
      ],
    });

    manageRelayPeers(ctx.storage, {
      operation: "upsert",
      node_id: "node_fo_edge_healthy",
      display_name: "Healthy AP Edge",
      role: "edge",
      region: "ap-northeast",
      transport: "reverse-tunnel",
      status: "tunnel_active",
      capabilities: ["code", "deploy"],
      agents: [
        {
          agent_id: "agent_fo_healthy",
          display_name: "Healthy Edge Worker",
          runtime: "claude-code",
          status: "online",
          capabilities: ["code", "deploy"],
        },
      ],
    });

    // Queue stranded frames targeting node_fo_edge_failed
    for (let i = 0; i < strandedFrameCount; i += 1) {
      delegateRelayTaskSync(ctx.storage, ctx.engine, {
        target_address: "mesh://node_fo_edge_failed/agent_fo_failed",
        title: `Stranded task #${i + 1}`,
        description: "Will be rerouted on node failover",
      });
    }

    // Seed an active federated lock held by node_fo_edge_failed
    syncRelayLocks(ctx.storage, {
      include_local_locks: false,
      locks: [
        {
          lock_id: "lock_fo_orphaned_1",
          source_node_id: "node_fo_edge_failed",
          region: "eu-central",
          repository_id: "repo_fo",
          agent_id: "agent_fo_failed",
          paths: ["packages/core/**"],
          expires_at: "2026-11-10T12:00:00.000Z",
        },
      ],
    });

    const dryOut = failoverRelayNodeSync(ctx.storage, {
      failed_node_id: "node_fo_edge_failed",
      fallback_node_id: "node_fo_edge_healthy",
      dry_run: true,
    });

    const execOut = failoverRelayNodeSync(ctx.storage, {
      failed_node_id: "node_fo_edge_failed",
      fallback_node_id: "node_fo_edge_healthy",
      dry_run: false,
    });

    const framesForHealthy = listRelayFrames(ctx.storage, {
      targetNodeId: "node_fo_edge_healthy",
      status: "queued",
    });
    const remainingLocks = listRelayFederatedLocks(ctx.storage);

    const failoverOk =
      dryOut.dry_run === true &&
      dryOut.rerouted_frames_count === strandedFrameCount &&
      execOut.dry_run === false &&
      execOut.marked_offline_count === 1 &&
      execOut.rerouted_frames_count === strandedFrameCount &&
      execOut.released_federated_locks_count === 1 &&
      framesForHealthy.length === strandedFrameCount &&
      remainingLocks.length === 0;

    record({
      action: "failoverRelayNodeSync",
      actorAgentId: "agent_fo_healthy",
      outcome: failoverOk ? "ok" : "error",
      detail: `rerouted=${execOut.rerouted_frames_count}, released_locks=${execOut.released_federated_locks_count}, remaining_locks=${remainingLocks.length}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = failoverOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Executed cross-mesh failover for node_fo_edge_failed -> node_fo_edge_healthy (reroutedFrames=${execOut.rerouted_frames_count}, releasedLocks=${execOut.released_federated_locks_count}), 0 integrity violations.`
        : `failoverOk=${failoverOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
