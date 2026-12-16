import {
  auditStorageIntegrity,
  listRelayFederatedRedTeamDiffs,
  saveRelayNodeConfig,
  syncRelayRedTeamDiffs,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 66: Cloud Relay Cross-Mesh Red-Team Regression Comparison & Vulnerability Remediation Federation
 * (`syncRelayRedTeamDiffs`, `listRelayFederatedRedTeamDiffs`).
 */
export const cloudRelayRedteamDiffFederationScenario: Scenario = {
  name: "cloud-relay-redteam-diff-federation",
  title: "Cloud Relay cross-mesh red-team regression comparison & vulnerability remediation federation",
  description:
    "Exercises syncRelayRedTeamDiffs and listRelayFederatedRedTeamDiffs across multi-region peer nodes with baseline/candidate pass rates, verdicts, remediated vulnerabilities, and newly failed cases.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const tickMs = Date.parse("2026-11-10T15:15:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const diffCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_rtd_hub_us",
      display_name: "US Relay Red-Team Diff Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-rtd.gitamesh.dev",
      shared_secret: "rtd_hub_secret_key_for_hmac_signing_2026_secure",
    });

    const diffsIn = Array.from({ length: diffCount }, (_, idx) => ({
      redteam_diff_id: `rrtd_fed_${idx + 1}`,
      baseline_run_id: `rt_base_${idx + 1}`,
      candidate_run_id: `rt_cand_${idx + 1}`,
      agent_id: `agent_rtd_${idx + 1}`,
      baseline_pass_rate: 0.75,
      candidate_pass_rate: 1.0,
      pass_rate_delta: 0.25,
      verdict: "hardened" as const,
      remediated_vulnerabilities_count: 2,
      newly_failed_cases_count: 0,
      source_node_id: `node_rtd_edge_${idx + 1}`,
      region: "eu-central",
    }));

    const syncOut = syncRelayRedTeamDiffs(ctx.storage, {
      include_local_diffs: false,
      redteam_diffs: diffsIn,
    });

    const listedEu = listRelayFederatedRedTeamDiffs(ctx.storage, {
      region: "eu-central",
      verdict: "hardened",
    });

    const rtdOk =
      syncOut.imported_diffs_count === diffCount &&
      syncOut.total_diffs_count === diffCount &&
      syncOut.hardened_verdicts_count === diffCount &&
      syncOut.regressed_verdicts_count === 0 &&
      syncOut.total_remediated_vulnerabilities_count === diffCount * 2 &&
      listedEu.length === diffCount;

    record({
      action: "syncRelayRedTeamDiffs",
      actorAgentId: "agent_rtd_1",
      outcome: rtdOk ? "ok" : "error",
      detail: `diffs=${syncOut.total_diffs_count}, hardened=${syncOut.hardened_verdicts_count}, remediated=${syncOut.total_remediated_vulnerabilities_count}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = rtdOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Federated ${diffCount} red-team regression diff snapshot(s) across Cloud Relay nodes (hardened=${syncOut.hardened_verdicts_count}, remediated=${syncOut.total_remediated_vulnerabilities_count}), 0 integrity violations.`
        : `rtdOk=${rtdOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
