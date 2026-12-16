import {
  auditStorageIntegrity,
  delegateRelayTaskSync,
  getRelayMeshDigest,
  manageRelayPeers,
  saveRelayNodeConfig,
  syncRelayEvents,
  syncRelayLocks,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 30: Cloud Relay Cross-Mesh Wakeup Digest & Federated Inbox Aggregation
 * (`getRelayMeshDigest`).
 */
export const cloudRelayMeshDigestScenario: Scenario = {
  name: "cloud-relay-mesh-digest",
  title: "Cloud Relay cross-mesh wakeup digest aggregating topology, routes, mailbox frames, federated locks/events, and agent focus",
  description:
    "Exercises getRelayMeshDigest across multi-region peer nodes, delegated cross-mesh tasks, federated locks, and replicated events.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    let tickMs = Date.parse("2026-11-10T10:40:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const peerCount = randInt(ctx.rng, 2, 3);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_dg_hub_us",
      display_name: "US Relay Digest Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-dg.gitamesh.dev",
      shared_secret: "dg_hub_secret_key_for_hmac_signing_2026_secure",
    });

    for (let i = 0; i < peerCount; i += 1) {
      manageRelayPeers(ctx.storage, {
        operation: "upsert",
        node_id: `node_dg_edge_${i + 1}`,
        display_name: `Digest Edge #${i + 1}`,
        role: "edge",
        region: i % 2 === 0 ? "eu-central" : "ap-northeast",
        transport: "reverse-tunnel",
        status: "tunnel_active",
        capabilities: ["code", "gpu-digest"],
        agents: [
          {
            agent_id: `agent_dg_${i + 1}`,
            display_name: `Digest Agent #${i + 1}`,
            runtime: "claude-code",
            status: "online",
            capabilities: ["code", "gpu-digest"],
          },
        ],
      });
    }

    tickMs += 50;
    delegateRelayTaskSync(ctx.storage, ctx.engine, {
      capability: "gpu-digest",
      prefer_remote: true,
      repository_id: "repo_dg_sim",
      workflow_id: "wf_dg_sim",
      title: "Delegated task for digest verification",
    });

    syncRelayLocks(ctx.storage, {
      repository_id: "repo_dg_sim",
      include_local_locks: false,
      locks: [
        {
          lock_id: "lock_dg_1",
          repository_id: "repo_dg_sim",
          paths: ["packages/core/**"],
          source_node_id: "node_dg_edge_1",
          region: "eu-central",
          agent_id: "agent_dg_1",
        },
      ],
    });

    syncRelayEvents(ctx.storage, {
      include_local_events: false,
      events: [
        {
          event_id: "ev_dg_1",
          event_type: "task.completed",
          source_node_id: "node_dg_edge_1",
          region: "eu-central",
          agent_id: "agent_dg_1",
        },
      ],
    });

    const digest = getRelayMeshDigest(ctx.storage, {
      agent_id: "agent_dg_1",
      repository_id: "repo_dg_sim",
    });

    const digestOk =
      digest.local_node.health_status === "healthy" &&
      digest.local_node.health_score === 100 &&
      digest.topology_summary.total_nodes === peerCount + 1 &&
      digest.routing_summary.reachable_routes >= peerCount &&
      digest.mailbox_summary.total_queued_frames_across_mesh === 1 &&
      digest.mailbox_summary.recent_delegated_tasks_count === 1 &&
      digest.federation_summary.active_federated_locks_count === 1 &&
      digest.federation_summary.total_replicated_events_count === 1 &&
      digest.agent_focus.active_locks_held_count === 1;

    record({
      action: "getRelayMeshDigest",
      actorAgentId: "agent_dg_1",
      outcome: digestOk ? "ok" : "error",
      detail: `nodes=${digest.topology_summary.total_nodes}, score=${digest.local_node.health_score}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = digestOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Computed cross-mesh digest across ${digest.topology_summary.total_nodes} nodes (score=${digest.local_node.health_score}/100, queuedFrames=${digest.mailbox_summary.total_queued_frames_across_mesh}, locks=${digest.federation_summary.active_federated_locks_count}, events=${digest.federation_summary.total_replicated_events_count}), 0 integrity violations.`
        : `digestOk=${digestOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
