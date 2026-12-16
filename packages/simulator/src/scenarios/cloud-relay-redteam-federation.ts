import {
  auditStorageIntegrity,
  listRelayFederatedRedTeamRuns,
  saveRelayNodeConfig,
  syncRelayRedTeam,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 38: Cloud Relay Cross-Mesh Red-Team Campaign Federation
 * (`syncRelayRedTeam`, `listRelayFederatedRedTeamRuns`).
 */
export const cloudRelayRedteamFederationScenario: Scenario = {
  name: "cloud-relay-redteam-federation",
  title: "Cloud Relay cross-mesh Catalyst red-team adversarial campaign federation",
  description:
    "Exercises syncRelayRedTeam and listRelayFederatedRedTeamRuns across multi-region peer nodes with deduplication, pass-rate aggregation, and region/node filtering.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const tickMs = Date.parse("2026-11-10T11:52:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const runCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_rt_hub_us",
      display_name: "US Relay RedTeam Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-rt.gitamesh.dev",
      shared_secret: "rt_hub_secret_key_for_hmac_signing_2026_secure",
    });

    const runsIn = Array.from({ length: runCount }, (_, idx) => ({
      run_id: `rt_fed_${idx + 1}`,
      name: `mesh-redteam-campaign-${idx + 1}`,
      description: `Federated red-team adversarial campaign #${idx + 1}`,
      agent_id: `agent_rt_eu_${idx + 1}`,
      detectors: ["prompt_injection", "secret_exfiltration", "path_traversal_rce"],
      status: "completed" as const,
      total_cases: 10,
      passed_cases: 9,
      failed_cases: 1,
      pass_rate: 0.9,
      source_node_id: "node_rt_edge_eu",
      region: "eu-central",
    }));

    const syncOut = syncRelayRedTeam(ctx.storage, {
      include_local_runs: false,
      runs: runsIn,
    });

    const listedEu = listRelayFederatedRedTeamRuns(ctx.storage, {
      region: "eu-central",
    });

    const rtOk =
      syncOut.imported_runs_count === runCount &&
      syncOut.total_runs_count === runCount &&
      syncOut.total_cases === runCount * 10 &&
      syncOut.total_failed_cases === runCount &&
      syncOut.avg_pass_rate === 0.9 &&
      listedEu.length === runCount;

    record({
      action: "syncRelayRedTeam",
      actorAgentId: "agent_rt_eu_1",
      outcome: rtOk ? "ok" : "error",
      detail: `runs=${syncOut.total_runs_count}, totalCases=${syncOut.total_cases}, avgPassRate=${syncOut.avg_pass_rate}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = rtOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Federated ${runCount} red-team campaign run(s) (${syncOut.total_cases} cases, avgPassRate=${syncOut.avg_pass_rate}) across Cloud Relay nodes, 0 integrity violations.`
        : `rtOk=${rtOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
