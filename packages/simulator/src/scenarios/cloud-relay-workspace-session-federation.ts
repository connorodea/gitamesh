import {
  auditStorageIntegrity,
  listRelayFederatedWorkspaceSessions,
  saveRelayNodeConfig,
  syncRelayWorkspaceSessions,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 44: Cloud Relay Cross-Mesh Workspace Session & Active Execution Federation
 * (`syncRelayWorkspaceSessions`, `listRelayFederatedWorkspaceSessions`).
 */
export const cloudRelayWorkspaceSessionFederationScenario: Scenario = {
  name: "cloud-relay-workspace-session-federation",
  title: "Cloud Relay cross-mesh workspace session & active task execution federation",
  description:
    "Exercises syncRelayWorkspaceSessions and listRelayFederatedWorkspaceSessions across multi-region peer nodes with active session filtering and running task attempt deduplication.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const tickMs = Date.parse("2026-11-10T12:30:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const sessCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_ws_hub_us",
      display_name: "US Relay Session Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-ws.gitamesh.dev",
      shared_secret: "ws_hub_secret_key_for_hmac_signing_2026_secure",
    });

    const sessionsIn = Array.from({ length: sessCount }, (_, idx) => ({
      workspace_session_id: `ws_fed_${idx + 1}`,
      repository_id: "repo_gitamesh",
      worktree_id: `wt_fed_${idx + 1}`,
      agent_id: `agent_eu_${idx + 1}`,
      branch: `feat/ws-${idx + 1}`,
      head_sha: `cafebabe0${idx + 1}`,
      status: "active",
      source_node_id: "node_ws_edge_eu",
      region: "eu-central",
    }));

    const attemptsIn = Array.from({ length: sessCount }, (_, idx) => ({
      attempt_id: `att_fed_${idx + 1}`,
      task_id: `task_fed_${idx + 1}`,
      agent_id: `agent_eu_${idx + 1}`,
      workspace_session_id: `ws_fed_${idx + 1}`,
      status: "running",
      fencing_token: idx + 1,
      source_node_id: "node_ws_edge_eu",
      region: "eu-central",
    }));

    const syncOut = syncRelayWorkspaceSessions(ctx.storage, {
      include_local_sessions: false,
      workspace_sessions: sessionsIn,
      active_attempts: attemptsIn,
    });

    const listedEu = listRelayFederatedWorkspaceSessions(ctx.storage, {
      region: "eu-central",
      status: "active",
    });

    const wsOk =
      syncOut.imported_sessions_count === sessCount &&
      syncOut.imported_attempts_count === sessCount &&
      syncOut.total_sessions_count === sessCount &&
      syncOut.active_sessions_count === sessCount &&
      syncOut.total_active_attempts_count === sessCount &&
      listedEu.workspace_sessions.length === sessCount &&
      listedEu.active_attempts.length === sessCount;

    record({
      action: "syncRelayWorkspaceSessions",
      actorAgentId: "agent_eu_1",
      outcome: wsOk ? "ok" : "error",
      detail: `sessions=${syncOut.total_sessions_count}, attempts=${syncOut.total_active_attempts_count}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = wsOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Federated ${sessCount} workspace session(s) and ${sessCount} active task attempt(s) across Cloud Relay nodes, 0 integrity violations.`
        : `wsOk=${wsOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
