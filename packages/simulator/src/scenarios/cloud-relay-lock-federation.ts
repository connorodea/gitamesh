import {
  auditStorageIntegrity,
  probeRelayLockConflicts,
  saveRelayNodeConfig,
  syncRelayLocks,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 29: Cloud Relay Cross-Mesh Path Lock Federation & Conflict Probe
 * (`syncRelayLocks`, `probeRelayLockConflicts`).
 */
export const cloudRelayLockFederationScenario: Scenario = {
  name: "cloud-relay-lock-federation",
  title: "Cloud Relay cross-mesh advisory path lock federation, release propagation, and conflict probing",
  description:
    "Exercises cross-mesh advisory path lock replication (syncRelayLocks), glob/prefix conflict probing (probeRelayLockConflicts), and lock release clearing.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    let tickMs = Date.parse("2026-11-10T10:35:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const remoteLockCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_lk_hub_us",
      display_name: "US Relay Lock Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-lk.gitamesh.dev",
      shared_secret: "lk_hub_secret_key_for_hmac_signing_2026",
    });

    const remoteLocks = Array.from({ length: remoteLockCount }, (_, idx) => ({
      lock_id: `lock_rem_${idx + 1}`,
      repository_id: "repo_lk_sim",
      paths: [`packages/mod-${idx + 1}/**`],
      source_node_id: idx % 2 === 0 ? "node_lk_edge_eu" : "node_lk_edge_ap",
      region: idx % 2 === 0 ? "eu-central" : "ap-northeast",
      agent_id: `agent_rem_${idx + 1}`,
      holder_display_name: `Remote Worker #${idx + 1}`,
    }));

    tickMs += 50;
    const syncOut = syncRelayLocks(ctx.storage, {
      repository_id: "repo_lk_sim",
      include_local_locks: true,
      locks: remoteLocks,
    });

    const syncOk =
      syncOut.imported_locks_count === remoteLockCount &&
      syncOut.active_federated_locks_count === remoteLockCount;

    record({
      action: "syncRelayLocks",
      actorAgentId: "agent_i_4d",
      outcome: syncOk ? "ok" : "error",
      detail: `imported=${syncOut.imported_locks_count}, active=${syncOut.active_federated_locks_count}`,
    });

    // Probe overlapping path vs safe path
    const conflictProbe = probeRelayLockConflicts(ctx.storage, {
      repository_id: "repo_lk_sim",
      paths: ["packages/mod-1/src/index.ts"],
    });
    const safeProbe = probeRelayLockConflicts(ctx.storage, {
      repository_id: "repo_lk_sim",
      paths: ["apps/site/index.tsx"],
    });
    const selfExcludedProbe = probeRelayLockConflicts(ctx.storage, {
      repository_id: "repo_lk_sim",
      paths: ["packages/mod-1/src/index.ts"],
      exclude_agent_id: "agent_rem_1",
    });

    // Release lock_rem_1 and verify probe becomes safe
    tickMs += 50;
    syncRelayLocks(ctx.storage, {
      repository_id: "repo_lk_sim",
      include_local_locks: false,
      locks: [
        {
          lock_id: "lock_rem_1",
          repository_id: "repo_lk_sim",
          paths: ["packages/mod-1/**"],
          source_node_id: "node_lk_edge_eu",
          agent_id: "agent_rem_1",
          released: true,
        },
      ],
    });
    const afterReleaseProbe = probeRelayLockConflicts(ctx.storage, {
      repository_id: "repo_lk_sim",
      paths: ["packages/mod-1/src/index.ts"],
    });

    const probeOk =
      !conflictProbe.safe_to_edit &&
      conflictProbe.conflict_count === 1 &&
      safeProbe.safe_to_edit &&
      selfExcludedProbe.safe_to_edit &&
      afterReleaseProbe.safe_to_edit;

    record({
      action: "probeAndReleaseRelayLocks",
      actorAgentId: "agent_i_4d",
      outcome: probeOk ? "ok" : "error",
      detail: `conflicts=${conflictProbe.conflict_count}, safeAfterRelease=${afterReleaseProbe.safe_to_edit}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = syncOk && probeOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Federated ${remoteLockCount} remote path lock(s), detected glob overlap conflict on packages/mod-1/src/index.ts, verified self-exclusion & release clearing, 0 integrity violations.`
        : `syncOk=${syncOk}, probeOk=${probeOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
