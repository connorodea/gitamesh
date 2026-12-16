import {
  auditStorageIntegrity,
  dispatchRelayRpc,
  generateRelayDeployManifests,
  generateRelaySshSpec,
  getRelayStateSnapshot,
  manageRelayPeers,
  parseMeshAddress,
  pollRelayFrames,
  respondToRelayFrame,
  saveRelayNodeConfig,
  signRelayFrame,
  verifyRelaySignature,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 22: Cloud Relay & Universal Internet Agent Mesh — universal
 * `mesh://<node>/<agent>` addressing, peer federation & remote MCP tool
 * advertisement, NAT-traversing reverse-tunnel frame queueing & response,
 * 32-char HMAC-SHA256 frame authentication, SSH tunnel spec generation, and
 * cloud deployment manifests.
 */
export const cloudRelayFederatedAgentMeshScenario: Scenario = {
  name: "cloud-relay-federated-agent-mesh",
  title: "Cloud Relay universal internet agent mesh, reverse-tunnel RPC & SSH bridge",
  description:
    "Exercises universal mesh://<node>/<agent> addressing, federated peer registration with remote MCP tools, NAT-traversing reverse-tunnel frame poll/respond lifecycle, 32-char HMAC-SHA256 frame authentication, and SSH tunnel + Cloudflare Worker / Docker / Fly.io deployment manifest generation.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const repositoryId = "repo_sim_wave23";
    let tickMs = Date.parse("2026-11-10T08:00:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const sshPort = randInt(ctx.rng, 18788, 19999);
    const relaySecret = `relay_sim_secret_${randInt(ctx.rng, 10000, 99999)}`;

    // 1. Register local repository/agent and configure Relay hub
    ctx.storage.saveRepository({
      repository_id: repositoryId,
      namespace_id: "default",
      display_name: "relay-sim-repo",
      git_common_dir: "/tmp/relay-sim-repo/.git",
      default_branch: "main",
      created_at: ctx.storage.now(),
      metadata: {},
    });
    ctx.storage.saveAgent({
      agent_id: "agent_local_hub",
      namespace_id: "default",
      display_name: "Hub Coordinator",
      runtime: "antigravity",
      version: "0.2.0",
      capabilities: ["mesh", "relay", "code"],
      status: "online",
      access_mode: "full_access",
      last_heartbeat_at: ctx.storage.now(),
      metadata: {},
    });

    const hubCfg = saveRelayNodeConfig(ctx.storage, {
      node_id: "node_cloud_hub",
      display_name: "Cloud Relay Hub",
      role: "hybrid",
      region: "us-east",
      public_url: "https://relay.gitamesh.dev",
      ssh_host: "ssh.relay.gitamesh.dev",
      ssh_user: "gitamesh",
      remote_forward_port: sshPort,
      shared_secret: relaySecret,
      auto_expose_local_agents: true,
      exposed_tools: [
        {
          name: "gitamesh_status",
          description: "Inspect hub mesh status",
          node_id: "node_cloud_hub",
          agent_id: null,
          input_schema: { type: "object" },
        },
      ],
    });

    const peerOut = manageRelayPeers(ctx.storage, {
      operation: "upsert",
      node_id: "node_edge_laptop",
      display_name: "Developer Laptop Behind NAT",
      transport: "reverse-tunnel",
      status: "tunnel_active",
      ssh_host: "laptop.internal",
      ssh_user: "dev",
      ssh_port: 22,
      capabilities: ["claude-code", "mcp"],
      agents: [
        {
          agent_id: "agent_2_6",
          display_name: "Claude Code Edge Session",
          runtime: "claude-code",
          status: "online",
          capabilities: ["code", "mcp"],
        },
      ],
      tools: [
        {
          name: "edge_run_vitest",
          description: "Run Vitest on edge laptop worktree",
          input_schema: { type: "object", properties: { filter: { type: "string" } } },
        },
      ],
    });

    const cfgOk =
      hubCfg.node_id === "node_cloud_hub" &&
      hubCfg.remote_forward_port === sshPort &&
      peerOut.peers.length === 1 &&
      peerOut.peers[0]!.node_id === "node_edge_laptop";
    record({
      action: "configureRelayHubAndPeer",
      actorAgentId: "agent_local_hub",
      outcome: cfgOk ? "ok" : "error",
      detail: `hub=${hubCfg.node_id}, sshPort=${sshPort}, peers=${peerOut.peers.length}`,
    });

    // 2. Verify mesh:// URI parsing and 32-char HMAC-SHA256 frame signature verification
    const parsedUri = parseMeshAddress(
      undefined,
      "mesh://node_edge_laptop/agent_2_6",
      hubCfg.node_id,
    );
    const frameId = `rf_sim_${randInt(ctx.rng, 1000, 9999)}`;
    const sigValid = signRelayFrame(
      relaySecret,
      frameId,
      "mcp.call",
      "node_edge_laptop",
    );
    const sigInvalid = signRelayFrame(
      relaySecret,
      frameId,
      "agent.steer",
      "node_edge_laptop",
    );
    const cryptoAndUriOk =
      parsedUri.nodeId === "node_edge_laptop" &&
      parsedUri.agentId === "agent_2_6" &&
      sigValid.length === 32 &&
      verifyRelaySignature(sigValid, sigValid) &&
      !verifyRelaySignature(sigInvalid, sigValid);
    record({
      action: "verifyMeshUriAndRelayHmac",
      actorAgentId: "agent_local_hub",
      outcome: cryptoAndUriOk ? "ok" : "error",
      detail: `node=${parsedUri.nodeId}, agent=${parsedUri.agentId}, sigLen=${sigValid.length}, verified=${cryptoAndUriOk}`,
    });

    // 3. Enqueue a reverse-tunnel frame for node_edge_laptop, poll from edge, and respond
    const nowIso = ctx.storage.now();
    ctx.storage.appendEvent({
      schema_version: 1,
      event_type: "relay.frame_enqueued",
      occurred_at: nowIso,
      namespace_id: "default",
      repository_id: null,
      workflow_id: null,
      task_id: null,
      attempt_id: null,
      agent_id: "agent_2_6",
      workspace_session_id: null,
      correlation_id: frameId,
      causation_id: null,
      idempotency_key: null,
      payload: {
        frame: {
          frame_id: frameId,
          namespace_id: "default",
          source_node_id: "node_cloud_hub",
          source_agent: "agent_local_hub",
          target_node_id: "node_edge_laptop",
          target_agent: "agent_2_6",
          method: "mcp.call",
          tool_name: "edge_run_vitest",
          params: { filter: "relay.test.ts" },
          signature: sigValid,
          status: "queued",
          response: null,
          created_at: nowIso,
          expires_at: Math.floor(tickMs / 1000) + 120,
        },
      },
      metadata: {},
    });

    tickMs += 250;
    const polled = pollRelayFrames(ctx.storage, {
      node_id: "node_edge_laptop",
      limit: 10,
    });
    const responded = respondToRelayFrame(ctx.storage, {
      frame_id: frameId,
      ok: true,
      result: { passed: true, suite: "relay.test.ts" },
      responded_by_node: "node_edge_laptop",
      responded_by_agent: "agent_2_6",
      signature: sigValid,
    });

    // Confirm dispatchRelayRpc is exported and callable
    const hasDispatchFn = typeof dispatchRelayRpc === "function";

    const tunnelOk =
      hasDispatchFn &&
      polled.length === 1 &&
      polled[0]!.frame_id === frameId &&
      polled[0]!.status === "delivered" &&
      responded.status === "responded" &&
      (responded.response?.result as { passed?: boolean })?.passed === true;
    record({
      action: "pollAndRespondReverseTunnelFrame",
      actorAgentId: "agent_2_6",
      outcome: tunnelOk ? "ok" : "error",
      detail: `frameId=${frameId}, polled=${polled.length}, finalStatus=${responded.status}`,
    });

    // 4. Generate SSH tunnel commands, cloud deployment manifests, and inspect federated state snapshot
    const sshSpec = generateRelaySshSpec(ctx.storage, {
      node_id: "node_edge_laptop",
      target_agent: "agent_2_6",
      local_port: 8787,
      remote_forward_port: sshPort,
    });
    const manifests = generateRelayDeployManifests(ctx.storage);
    const snap = getRelayStateSnapshot(ctx.storage);

    const snapOk =
      sshSpec.ssh_reverse_tunnel_cmd.includes(`-R ${sshPort}:127.0.0.1:8787`) &&
      sshSpec.ssh_interactive_attach_cmd.includes("mesh://node_edge_laptop/agent_2_6") &&
      manifests.cloudflare_worker_ts.includes("GitameshRelayHubDO") &&
      snap.counts.peers_total === 1 &&
      snap.counts.federated_agents_total >= 2 &&
      snap.counts.federated_tools_total >= 2 &&
      snap.counts.responded_frames === 1;
    record({
      action: "generateSshSpecAndInspectRelaySnapshot",
      actorAgentId: "agent_local_hub",
      outcome: snapOk ? "ok" : "error",
      detail: `peers=${snap.counts.peers_total}, agents=${snap.counts.federated_agents_total}, tools=${snap.counts.federated_tools_total}, respondedFrames=${snap.counts.responded_frames}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allPassed =
      cfgOk && cryptoAndUriOk && tunnelOk && snapOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allPassed ? "pass" : "fail",
      reason: allPassed
        ? `Federated cloud hub (sshPort=${sshPort}) and NAT-traversed edge peer (mesh://node_edge_laptop/agent_2_6), verified 32-char HMAC-SHA256 frame signing, completed reverse-tunnel poll/respond RPC lifecycle, and generated SSH tunnel & Cloudflare DO manifests with 0 integrity violations.`
        : `Wave 23 Cloud Relay scenario failed (cfg=${cfgOk}, crypto=${cryptoAndUriOk}, tunnel=${tunnelOk}, snap=${snapOk}, integrity=${integrity.healthy}).`,
      timeline: entries,
    };
  },
};
