import {
  auditStorageIntegrity,
  listRelayFederatedApprovals,
  manageRelayPeers,
  resolveRelayApprovalSync,
  saveRelayNodeConfig,
  syncRelayApprovals,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 31: Cloud Relay Cross-Mesh Pushgate Approval Federation & Remote Operator Resolution
 * (`syncRelayApprovals`, `resolveRelayApprovalSync`, `listRelayFederatedApprovals`).
 */
export const cloudRelayApprovalFederationScenario: Scenario = {
  name: "cloud-relay-approval-federation",
  title: "Cloud Relay cross-mesh Pushgate approval federation and remote operator resolution across reverse-tunnel peers",
  description:
    "Exercises syncRelayApprovals, listRelayFederatedApprovals, and resolveRelayApprovalSync across multi-region peer nodes.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    let tickMs = Date.parse("2026-11-10T10:55:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const approvalCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_ap_hub_us",
      display_name: "US Relay Approval Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-ap.gitamesh.dev",
      shared_secret: "ap_hub_secret_key_for_hmac_signing_2026_secure",
    });

    manageRelayPeers(ctx.storage, {
      operation: "upsert",
      node_id: "node_ap_edge_eu",
      display_name: "EU Edge Approval Node",
      role: "edge",
      region: "eu-central",
      transport: "reverse-tunnel",
      status: "tunnel_active",
      capabilities: ["code", "pushgate"],
      agents: [
        {
          agent_id: "agent_ap_eu_1",
          display_name: "EU Approval Agent",
          runtime: "claude-code",
          status: "online",
          capabilities: ["code", "pushgate"],
        },
      ],
    });

    const batch = [];
    for (let i = 0; i < approvalCount; i += 1) {
      batch.push({
        req_id: `req_ap_sim_${i + 1}`,
        kind: (i % 2 === 0 ? "approval" : "question") as "approval" | "question",
        status: "pending" as const,
        title: `Production deploy gate #${i + 1}`,
        body: `Approve production rollout step #${i + 1}`,
        risk: (i === 0 ? "high" : "medium") as "high" | "medium",
        source_node_id: i === 0 ? "node_ap_hub_us" : "node_ap_edge_eu",
        region: i === 0 ? "us-west" : "eu-central",
        agent_id: "agent_ap_eu_1",
        repository_id: "repo_ap_sim",
        task_id: `task_ap_sim_${i + 1}`,
      });
    }

    const synced = syncRelayApprovals(ctx.storage, {
      include_local_approvals: false,
      approvals: batch,
    });

    const syncOk =
      synced.imported_approvals_count === approvalCount &&
      synced.pending_approvals_count === approvalCount;

    record({
      action: "syncRelayApprovals",
      actorAgentId: "agent_ap_eu_1",
      outcome: syncOk ? "ok" : "error",
      detail: `imported=${synced.imported_approvals_count}, pending=${synced.pending_approvals_count}`,
    });

    tickMs += 100;
    const localResolved = resolveRelayApprovalSync(ctx.storage, {
      req_id: "req_ap_sim_1",
      source_node_id: "node_ap_hub_us",
      decision: "ALLOW",
      resolved_by: "operator_mobile",
    });

    tickMs += 100;
    const remoteResolved = resolveRelayApprovalSync(ctx.storage, {
      req_id: "req_ap_sim_2",
      source_node_id: "node_ap_edge_eu",
      decision: "DENY",
      resolved_by: "operator_mobile",
    });

    const remainingPending = listRelayFederatedApprovals(ctx.storage, {
      includeResolved: false,
    });
    const allWithResolved = listRelayFederatedApprovals(ctx.storage, {
      includeResolved: true,
    });

    const resolveOk =
      localResolved.routed_via === "local" &&
      localResolved.approval.decision === "ALLOW" &&
      remoteResolved.routed_via === "reverse-tunnel" &&
      Boolean(remoteResolved.frame_id) &&
      remoteResolved.approval.decision === "DENY" &&
      remainingPending.length === approvalCount - 2 &&
      allWithResolved.length === approvalCount;

    record({
      action: "resolveRelayApprovalSync",
      actorAgentId: "agent_ap_eu_1",
      outcome: resolveOk ? "ok" : "error",
      detail: `localVia=${localResolved.routed_via}, remoteVia=${remoteResolved.routed_via}, remainingPending=${remainingPending.length}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = syncOk && resolveOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Federated ${approvalCount} Pushgate approvals across 2 regions, resolved 1 local (ALLOW) + 1 remote via reverse-tunnel (DENY, remainingPending=${remainingPending.length}), 0 integrity violations.`
        : `syncOk=${syncOk}, resolveOk=${resolveOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
