import {
  auditStorageIntegrity,
  listRelayFederatedDevices,
  saveRelayNodeConfig,
  syncRelayDevices,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 43: Cloud Relay Cross-Mesh Worker Device & Worktree Topology Federation
 * (`syncRelayDevices`, `listRelayFederatedDevices`).
 */
export const cloudRelayDeviceFederationScenario: Scenario = {
  name: "cloud-relay-device-federation",
  title: "Cloud Relay cross-mesh worker device & Git worktree topology federation",
  description:
    "Exercises syncRelayDevices and listRelayFederatedDevices across multi-region peer nodes with capability filtering, online device counts, and worktree topology deduplication.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const tickMs = Date.parse("2026-11-10T12:22:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const devCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_dev_hub_us",
      display_name: "US Relay Device Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-dev.gitamesh.dev",
      shared_secret: "dev_hub_secret_key_for_hmac_signing_2026_secure",
    });

    const devicesIn = Array.from({ length: devCount }, (_, idx) => ({
      device_id: `dev_fed_${idx + 1}`,
      hostname: `eu-gpu-worker-${idx + 1}.mesh.internal`,
      display_name: `EU GPU Worker #${idx + 1}`,
      capabilities: ["gpu", "code"],
      status: "online",
      agent_id: `agent_eu_${idx + 1}`,
      source_node_id: "node_dev_edge_eu",
      region: "eu-central",
    }));

    const worktreesIn = Array.from({ length: devCount }, (_, idx) => ({
      worktree_id: `wt_fed_${idx + 1}`,
      repository_id: "repo_gitamesh",
      canonical_path: `/srv/worktrees/wt_${idx + 1}`,
      head_sha: `deadbeef0${idx + 1}`,
      branch: `feat/wt-${idx + 1}`,
      dirty: false,
      source_node_id: "node_dev_edge_eu",
      region: "eu-central",
    }));

    const syncOut = syncRelayDevices(ctx.storage, {
      include_local_devices: false,
      devices: devicesIn,
      worktrees: worktreesIn,
    });

    const listedEu = listRelayFederatedDevices(ctx.storage, {
      region: "eu-central",
      capability: "gpu",
    });

    const devOk =
      syncOut.imported_devices_count === devCount &&
      syncOut.imported_worktrees_count === devCount &&
      syncOut.total_devices_count === devCount &&
      syncOut.online_devices_count === devCount &&
      syncOut.total_worktrees_count === devCount &&
      listedEu.devices.length === devCount &&
      listedEu.worktrees.length === devCount;

    record({
      action: "syncRelayDevices",
      actorAgentId: "agent_eu_1",
      outcome: devOk ? "ok" : "error",
      detail: `devices=${syncOut.total_devices_count}, worktrees=${syncOut.total_worktrees_count}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = devOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Federated ${devCount} worker device(s) and ${devCount} Git worktree(s) across Cloud Relay nodes, 0 integrity violations.`
        : `devOk=${devOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
