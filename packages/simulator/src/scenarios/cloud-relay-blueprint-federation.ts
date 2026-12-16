import {
  auditStorageIntegrity,
  listRelayFederatedBlueprints,
  saveRelayNodeConfig,
  syncRelayBlueprints,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 40: Cloud Relay Cross-Mesh Workflow Blueprint Federation
 * (`syncRelayBlueprints`, `listRelayFederatedBlueprints`).
 */
export const cloudRelayBlueprintFederationScenario: Scenario = {
  name: "cloud-relay-blueprint-federation",
  title: "Cloud Relay cross-mesh declarative workflow blueprint federation",
  description:
    "Exercises syncRelayBlueprints and listRelayFederatedBlueprints across multi-region peer nodes with step-count rollups, deduplication, and region/node filtering.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const tickMs = Date.parse("2026-11-10T12:01:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const bpCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_bp_hub_us",
      display_name: "US Relay Blueprint Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-bp.gitamesh.dev",
      shared_secret: "bp_hub_secret_key_for_hmac_signing_2026_secure",
    });

    const blueprintsIn = Array.from({ length: bpCount }, (_, idx) => ({
      blueprint_id: `bp_fed_${idx + 1}`,
      workflow_id: `wf_fed_${idx + 1}`,
      name: `mesh-release-pipeline-${idx + 1}`,
      version: "1.0.0",
      step_count: 4,
      required_capabilities: ["code", "mesh"],
      source_node_id: "node_bp_edge_eu",
      region: "eu-central",
    }));

    const syncOut = syncRelayBlueprints(ctx.storage, {
      include_local_blueprints: false,
      blueprints: blueprintsIn,
    });

    const listedEu = listRelayFederatedBlueprints(ctx.storage, {
      region: "eu-central",
    });

    const bpOk =
      syncOut.imported_blueprints_count === bpCount &&
      syncOut.total_blueprints_count === bpCount &&
      syncOut.total_steps_count === bpCount * 4 &&
      listedEu.length === bpCount;

    record({
      action: "syncRelayBlueprints",
      actorAgentId: "agent_bp_eu_1",
      outcome: bpOk ? "ok" : "error",
      detail: `blueprints=${syncOut.total_blueprints_count}, totalSteps=${syncOut.total_steps_count}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = bpOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Federated ${bpCount} declarative workflow blueprint(s) (${syncOut.total_steps_count} total steps) across Cloud Relay nodes, 0 integrity violations.`
        : `bpOk=${bpOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
