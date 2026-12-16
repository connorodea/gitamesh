import {
  auditStorageIntegrity,
  listRelayFederatedFleetSweeps,
  saveRelayNodeConfig,
  syncRelayFleetSweeps,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 80: Cloud Relay Cross-Mesh Agent Batch Heartbeat & Stale Lease Sweep Federation
 * (`syncRelayFleetSweeps`, `listRelayFederatedFleetSweeps`).
 */
export const cloudRelayFleetSweepFederationScenario: Scenario = {
  name: "cloud-relay-fleet-sweep-federation",
  title:
    "Cloud Relay cross-mesh agent batch heartbeat & stale lease sweep federation",
  description:
    "Exercises syncRelayFleetSweeps and listRelayFederatedFleetSweeps across multi-region peer nodes with online agent counts, reclaimed leases, and zero-stale-lease verification.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const tickMs = Date.parse("2026-11-10T16:52:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const fsCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_fs_hub_us",
      display_name: "US Relay Fleet Sweep Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-fs.gitamesh.dev",
      shared_secret: "fs_hub_secret_key_for_hmac_signing_2026_secure",
    });

    const sweepsIn = Array.from({ length: fsCount }, (_, idx) => ({
      sweep_id: `rfs_fed_${idx + 1}`,
      scanned_agents_count: 6 + idx,
      online_agents_count: 6 + idx,
      swept_stale_agents_count: 0,
      reclaimed_leases_count: 0,
      zero_stale_leases: true,
      source_node_id: `node_fs_edge_${idx + 1}`,
      region: "eu-central",
    }));

    const syncOut = syncRelayFleetSweeps(ctx.storage, {
      include_local_sweeps: false,
      fleet_sweeps: sweepsIn,
    });

    const listedEu = listRelayFederatedFleetSweeps(ctx.storage, {
      region: "eu-central",
    });

    const fsOk =
      syncOut.imported_sweeps_count === fsCount &&
      syncOut.total_sweeps_count === fsCount &&
      syncOut.zero_stale_sweeps_count === fsCount &&
      listedEu.length === fsCount;

    record({
      action: "syncRelayFleetSweeps",
      actorAgentId: "agent_fs_1",
      outcome: fsOk ? "ok" : "error",
      detail: `sweeps=${syncOut.total_sweeps_count}, zeroStale=${syncOut.zero_stale_sweeps_count}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = fsOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Federated ${fsCount} fleet sweep snapshot(s) across Cloud Relay nodes (zero_stale=${syncOut.zero_stale_sweeps_count}), 0 integrity violations.`
        : `fsOk=${fsOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
