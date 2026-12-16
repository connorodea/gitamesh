import {
  auditStorageIntegrity,
  listRelayFederatedLockTransfers,
  saveRelayNodeConfig,
  syncRelayLockTransfers,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 82: Cloud Relay Cross-Mesh Path Lock Ownership Transfer & Atomic Lease Handoff Federation
 * (`syncRelayLockTransfers`, `listRelayFederatedLockTransfers`).
 */
export const cloudRelayLockTransferFederationScenario: Scenario = {
  name: "cloud-relay-lock-transfer-federation",
  title:
    "Cloud Relay cross-mesh path lock ownership transfer & atomic lease handoff federation",
  description:
    "Exercises syncRelayLockTransfers and listRelayFederatedLockTransfers across multi-region peer nodes with transferred path counts, TTL windows, and atomic handoff verification.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const tickMs = Date.parse("2026-11-10T17:04:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const ltCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_lt_hub_us",
      display_name: "US Relay Lock Transfer Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-lt.gitamesh.dev",
      shared_secret: "lt_hub_secret_key_for_hmac_signing_2026_secure",
    });

    const transfersIn = Array.from({ length: ltCount }, (_, idx) => ({
      transfer_id: `rlt_fed_${idx + 1}`,
      lock_id: `lock_fed_${idx + 1}`,
      from_agent_id: `agent_src_${idx + 1}`,
      to_agent_id: `agent_dst_${idx + 1}`,
      paths_count: 2 + idx,
      ttl_seconds: 1800,
      atomic_handoff_verified: true,
      source_node_id: `node_lt_edge_${idx + 1}`,
      region: "eu-central",
    }));

    const syncOut = syncRelayLockTransfers(ctx.storage, {
      include_local_transfers: false,
      lock_transfers: transfersIn,
    });

    const listedEu = listRelayFederatedLockTransfers(ctx.storage, {
      region: "eu-central",
    });

    const ltOk =
      syncOut.imported_transfers_count === ltCount &&
      syncOut.total_transfers_count === ltCount &&
      syncOut.atomic_handoff_count === ltCount &&
      listedEu.length === ltCount;

    record({
      action: "syncRelayLockTransfers",
      actorAgentId: "agent_lt_1",
      outcome: ltOk ? "ok" : "error",
      detail: `transfers=${syncOut.total_transfers_count}, atomicHandoff=${syncOut.atomic_handoff_count}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = ltOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Federated ${ltCount} lock transfer snapshot(s) across Cloud Relay nodes (atomic_handoff=${syncOut.atomic_handoff_count}), 0 integrity violations.`
        : `ltOk=${ltOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
