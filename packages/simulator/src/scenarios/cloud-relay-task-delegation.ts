import {
  auditStorageIntegrity,
  delegateRelayTaskSync,
  manageRelayPeers,
  pollRelayFrames,
  saveRelayNodeConfig,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 27: Cloud Relay Cross-Mesh Task Delegation & Routing Fallback
 * (`delegateRelayTaskSync`, `pollRelayFrames`).
 */
export const cloudRelayTaskDelegationScenario: Scenario = {
  name: "cloud-relay-task-delegation",
  title: "Cloud Relay cross-mesh task delegation across local and reverse-tunnel routes",
  description:
    "Exercises capability-routed cross-mesh task delegation (delegateRelayTaskSync) to both local hub agents and remote reverse-tunnel peer agents.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    let tickMs = Date.parse("2026-11-10T10:15:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const remoteTaskCount = randInt(ctx.rng, 2, 4);

    ctx.storage.saveAgent({
      agent_id: "agent_del_local",
      namespace_id: "default",
      display_name: "Local Delegation Worker",
      runtime: "antigravity",
      version: "0.2.0",
      capabilities: ["mesh", "local-exec"],
      status: "online",
      access_mode: "full_access",
      last_heartbeat_at: ctx.storage.now(),
      metadata: {},
    });

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_del_hub",
      display_name: "Delegation Relay Hub",
      role: "hub",
      region: "us-east",
      auto_expose_local_agents: true,
    });

    manageRelayPeers(ctx.storage, {
      operation: "upsert",
      node_id: "node_del_edge_eu",
      display_name: "EU Edge Delegation Peer",
      role: "edge",
      region: "eu-west",
      transport: "reverse-tunnel",
      status: "tunnel_active",
      agents: [
        {
          agent_id: "agent_del_eu",
          display_name: "EU GPU Worker",
          runtime: "claude-code",
          status: "online",
          capabilities: ["gpu-synthesis", "code"],
        },
      ],
    });

    // 1. Delegate a task matching local capability -> executes immediately on local node
    const localDel = delegateRelayTaskSync(ctx.storage, ctx.engine, {
      capability: "local-exec",
      repository_id: "repo_del_sim",
      workflow_id: "wf_del_sim",
      title: "Run local verification pass",
      source_agent: "agent_i_4d",
    });

    const localOk =
      localDel.routed_via === "local" &&
      localDel.frame_status === "responded" &&
      Boolean(localDel.dispatched_task_id);

    record({
      action: "delegateLocalRelayTask",
      actorAgentId: "agent_i_4d",
      outcome: localOk ? "ok" : "error",
      detail: `routedVia=${localDel.routed_via}, dispatched=${Boolean(localDel.dispatched_task_id)}`,
    });

    // 2. Delegate remoteTaskCount tasks matching remote capability "gpu-synthesis" -> queued in reverse-tunnel mailbox
    let remoteQueuedCount = 0;
    for (let i = 0; i < remoteTaskCount; i += 1) {
      tickMs += 50;
      const remDel = delegateRelayTaskSync(ctx.storage, ctx.engine, {
        capability: "gpu-synthesis",
        prefer_remote: true,
        repository_id: "repo_del_sim",
        workflow_id: "wf_del_sim",
        title: `Remote GPU synthesis shard #${i + 1}`,
        source_agent: "agent_i_4d",
      });
      if (
        remDel.routed_via === "reverse-tunnel" &&
        remDel.target_node_id === "node_del_edge_eu" &&
        remDel.frame_status === "queued"
      ) {
        remoteQueuedCount += 1;
      }
    }

    const polled = pollRelayFrames(ctx.storage, {
      node_id: "node_del_edge_eu",
      mark_delivered: true,
    });
    const remoteOk =
      remoteQueuedCount === remoteTaskCount &&
      polled.length === remoteTaskCount &&
      polled.every((f) => f.method === "task.dispatch" && f.status === "delivered");

    record({
      action: "delegateAndPollRemoteRelayTasks",
      actorAgentId: "agent_del_eu",
      outcome: remoteOk ? "ok" : "error",
      detail: `queued=${remoteQueuedCount}, polled=${polled.length}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = localOk && remoteOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Delegated 1 local task (${localDel.routed_via}) and ${remoteTaskCount} remote GPU task(s) via reverse-tunnel mailbox with 0 storage integrity violations.`
        : `localOk=${localOk}, remoteOk=${remoteOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
