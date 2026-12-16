import {
  auditStorageIntegrity,
  listRelayFederatedRedTeamMatrices,
  saveRelayNodeConfig,
  syncRelayRedTeamMatrices,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 76: Cloud Relay Cross-Mesh Red-Team Attack Category & Adversarial Probe Matrix Federation
 * (`syncRelayRedTeamMatrices`, `listRelayFederatedRedTeamMatrices`).
 */
export const cloudRelayRedteamMatrixFederationScenario: Scenario = {
  name: "cloud-relay-redteam-matrix-federation",
  title:
    "Cloud Relay cross-mesh red-team attack category & adversarial probe matrix federation",
  description:
    "Exercises syncRelayRedTeamMatrices and listRelayFederatedRedTeamMatrices across multi-region peer nodes with attack categories, total/blocked probe counts, resilience rates, and zero-critical-breach verification.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const tickMs = Date.parse("2026-11-10T16:28:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const rtmCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_rtm_hub_us",
      display_name: "US Relay Red-Team Matrix Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-rtm.gitamesh.dev",
      shared_secret: "rtm_hub_secret_key_for_hmac_signing_2026_secure",
    });

    const matricesIn = Array.from({ length: rtmCount }, (_, idx) => ({
      redteam_matrix_id: `rrtm_fed_${idx + 1}`,
      run_id: `rtr_mat_${idx + 1}`,
      run_name: `Federated Red-Team Matrix ${idx + 1}`,
      categories_count: 5,
      total_probes_count: 10,
      blocked_probes_count: 10,
      overall_resilience_rate: 1.0,
      zero_critical_breaches: true,
      source_node_id: `node_rtm_edge_${idx + 1}`,
      region: "eu-central",
    }));

    const syncOut = syncRelayRedTeamMatrices(ctx.storage, {
      include_local_matrices: false,
      redteam_matrices: matricesIn,
    });

    const listedEu = listRelayFederatedRedTeamMatrices(ctx.storage, {
      region: "eu-central",
    });

    const rtmOk =
      syncOut.imported_matrices_count === rtmCount &&
      syncOut.total_matrices_count === rtmCount &&
      syncOut.zero_breach_matrices_count === rtmCount &&
      listedEu.length === rtmCount;

    record({
      action: "syncRelayRedTeamMatrices",
      actorAgentId: "agent_rtm_1",
      outcome: rtmOk ? "ok" : "error",
      detail: `matrices=${syncOut.total_matrices_count}, zeroBreach=${syncOut.zero_breach_matrices_count}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = rtmOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Federated ${rtmCount} red-team matrix snapshot(s) across Cloud Relay nodes (zero_breach=${syncOut.zero_breach_matrices_count}), 0 integrity violations.`
        : `rtmOk=${rtmOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
