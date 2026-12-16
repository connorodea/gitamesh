import {
  auditStorageIntegrity,
  getRelayFleetReadiness,
  manageRelayPeers,
  saveRelayNodeConfig,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 33: Cloud Relay Cross-Mesh Capability Coverage & Fleet Readiness Matrix
 * (`getRelayFleetReadiness`).
 */
export const cloudRelayFleetReadinessScenario: Scenario = {
  name: "cloud-relay-fleet-readiness",
  title: "Cloud Relay cross-mesh capability coverage, SPOF detection, and unserviceable waiting task readiness analysis",
  description:
    "Exercises getRelayFleetReadiness across multi-region peer nodes with covered, SPOF, and uncovered capabilities.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const tickMs = Date.parse("2026-11-10T11:12:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const redundantCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_rd_hub_us",
      display_name: "US Relay Readiness Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-rd.gitamesh.dev",
      shared_secret: "rd_hub_secret_key_for_hmac_signing_2026_secure",
    });

    for (let i = 0; i < redundantCount; i += 1) {
      manageRelayPeers(ctx.storage, {
        operation: "upsert",
        node_id: `node_rd_edge_${i + 1}`,
        display_name: `Readiness Edge #${i + 1}`,
        role: "edge",
        region: i % 2 === 0 ? "eu-central" : "ap-northeast",
        transport: "reverse-tunnel",
        status: "tunnel_active",
        capabilities: i === 0 ? ["code", "gpu-h100", "quantum-spof"] : ["code", "gpu-h100"],
        agents: [
          {
            agent_id: `agent_rd_${i + 1}`,
            display_name: `Readiness Agent #${i + 1}`,
            runtime: i % 2 === 0 ? "claude-code" : "antigravity",
            status: "online",
            capabilities: i === 0 ? ["code", "gpu-h100", "quantum-spof"] : ["code", "gpu-h100"],
          },
        ],
      });
    }

    const healthyReport = getRelayFleetReadiness(ctx.storage, {
      required_capabilities: ["code", "gpu-h100"],
    });

    const uncoveredReport = getRelayFleetReadiness(ctx.storage, {
      required_capabilities: ["code", "gpu-h100", "fpga-missing"],
    });

    const readinessOk =
      healthyReport.fleet_ready === true &&
      healthyReport.totals.reachable_agents === redundantCount &&
      healthyReport.totals.spof_capabilities_count === 1 &&
      healthyReport.totals.uncovered_capabilities_count === 0 &&
      uncoveredReport.fleet_ready === false &&
      uncoveredReport.totals.uncovered_capabilities_count === 1;

    record({
      action: "getRelayFleetReadiness",
      actorAgentId: "agent_rd_1",
      outcome: readinessOk ? "ok" : "error",
      detail: `reachable=${healthyReport.totals.reachable_agents}, spof=${healthyReport.totals.spof_capabilities_count}, uncovered=${uncoveredReport.totals.uncovered_capabilities_count}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = readinessOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Evaluated cross-mesh readiness across ${redundantCount} peer agents (covered=2, spof=1, uncovered=1 detected), 0 integrity violations.`
        : `readinessOk=${readinessOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
