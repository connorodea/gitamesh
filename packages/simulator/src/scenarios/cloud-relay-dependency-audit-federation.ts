import {
  auditStorageIntegrity,
  listRelayFederatedDependencyAudits,
  saveRelayNodeConfig,
  syncRelayDependencyAudits,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 51: Cloud Relay Cross-Mesh Dependency Graph Audit & Stranded-Task Federation
 * (`syncRelayDependencyAudits`, `listRelayFederatedDependencyAudits`).
 */
export const cloudRelayDependencyAuditFederationScenario: Scenario = {
  name: "cloud-relay-dependency-audit-federation",
  title: "Cloud Relay cross-mesh dependency graph audit & stranded-task federation",
  description:
    "Exercises syncRelayDependencyAudits and listRelayFederatedDependencyAudits across multi-region peer nodes with healthy/unhealthy filtering and cycle/stranded aggregation.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const tickMs = Date.parse("2026-11-10T13:26:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const daCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_da_hub_us",
      display_name: "US Relay Dependency Audit Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-da.gitamesh.dev",
      shared_secret: "da_hub_secret_key_for_hmac_signing_2026_secure",
    });

    const auditsIn = Array.from({ length: daCount }, (_, idx) => ({
      audit_id: `rda_fed_${idx + 1}`,
      healthy: idx === 0 ? false : true,
      scanned_task_count: 20 + idx * 5,
      issue_count: idx === 0 ? 2 : 0,
      cycle_count: idx === 0 ? 1 : 0,
      stranded_count: idx === 0 ? 1 : 0,
      issue_kinds: idx === 0 ? ["circular_dependency", "stranded_ready_blocked"] : [],
      source_node_id: `node_da_edge_${idx + 1}`,
      region: "eu-central",
    }));

    const syncOut = syncRelayDependencyAudits(ctx.storage, {
      include_local_audits: false,
      audits: auditsIn,
    });

    const listedUnhealthy = listRelayFederatedDependencyAudits(ctx.storage, {
      region: "eu-central",
      healthy: false,
    });

    const daOk =
      syncOut.imported_audits_count === daCount &&
      syncOut.total_audits_count === daCount &&
      syncOut.unhealthy_nodes_count === 1 &&
      syncOut.healthy_nodes_count === daCount - 1 &&
      syncOut.total_issues_count === 2 &&
      syncOut.total_cycles_count === 1 &&
      listedUnhealthy.length === 1;

    record({
      action: "syncRelayDependencyAudits",
      actorAgentId: "agent_da_1",
      outcome: daOk ? "ok" : "error",
      detail: `audits=${syncOut.total_audits_count}, unhealthy=${syncOut.unhealthy_nodes_count}, cycles=${syncOut.total_cycles_count}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = daOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Federated ${daCount} dependency audit snapshot(s) across Cloud Relay nodes (unhealthy=1, cycles=${syncOut.total_cycles_count}), 0 integrity violations.`
        : `daOk=${daOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
