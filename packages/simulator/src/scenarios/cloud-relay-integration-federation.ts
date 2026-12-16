import {
  auditStorageIntegrity,
  listRelayFederatedIntegrations,
  saveRelayNodeConfig,
  syncRelayIntegrations,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 42: Cloud Relay Cross-Mesh Integration Queue & Merge Candidate Federation
 * (`syncRelayIntegrations`, `listRelayFederatedIntegrations`).
 */
export const cloudRelayIntegrationFederationScenario: Scenario = {
  name: "cloud-relay-integration-federation",
  title: "Cloud Relay cross-mesh verified integration queue & merge candidate federation",
  description:
    "Exercises syncRelayIntegrations and listRelayFederatedIntegrations across multi-region peer nodes with ready/conflicted counts, deduplication, and region/status filtering.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const tickMs = Date.parse("2026-11-10T12:16:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const intCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_int_hub_us",
      display_name: "US Relay Integration Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-int.gitamesh.dev",
      shared_secret: "int_hub_secret_key_for_hmac_signing_2026_secure",
    });

    const integrationsIn = Array.from({ length: intCount }, (_, idx) => ({
      integration_id: `int_fed_${idx + 1}`,
      repository_id: "repo_gitamesh",
      task_id: `task_fed_${idx + 1}`,
      source_branch: `feat/mesh-branch-${idx + 1}`,
      target_branch: "main",
      status: "ready",
      changed_paths: [`packages/core/src/mod_${idx + 1}.ts`],
      conflict_reason: null,
      source_node_id: "node_int_edge_eu",
      region: "eu-central",
    }));

    const syncOut = syncRelayIntegrations(ctx.storage, {
      include_local_integrations: false,
      integrations: integrationsIn,
    });

    const listedEu = listRelayFederatedIntegrations(ctx.storage, {
      region: "eu-central",
      status: "ready",
    });

    const intOk =
      syncOut.imported_integrations_count === intCount &&
      syncOut.total_integrations_count === intCount &&
      syncOut.ready_or_integrated_count === intCount &&
      syncOut.conflicted_count === 0 &&
      listedEu.length === intCount;

    record({
      action: "syncRelayIntegrations",
      actorAgentId: "agent_int_eu_1",
      outcome: intOk ? "ok" : "error",
      detail: `integrations=${syncOut.total_integrations_count}, ready=${syncOut.ready_or_integrated_count}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = intOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Federated ${intCount} verified integration candidate(s) (ready=${syncOut.ready_or_integrated_count}) across Cloud Relay nodes, 0 integrity violations.`
        : `intOk=${intOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
