import {
  auditStorageIntegrity,
  listRelayFederatedIntegrityAudits,
  saveRelayNodeConfig,
  syncRelayIntegrityAudits,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 52: Cloud Relay Cross-Mesh Storage Integrity & Invariant Audit Federation
 * (`syncRelayIntegrityAudits`, `listRelayFederatedIntegrityAudits`).
 */
export const cloudRelayIntegrityAuditFederationScenario: Scenario = {
  name: "cloud-relay-integrity-audit-federation",
  title: "Cloud Relay cross-mesh storage integrity & invariant audit federation",
  description:
    "Exercises syncRelayIntegrityAudits and listRelayFederatedIntegrityAudits across multi-region peer nodes with healthy/unhealthy filtering and invariant violation aggregation.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const tickMs = Date.parse("2026-11-10T13:31:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const iaCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_ia_hub_us",
      display_name: "US Relay Integrity Audit Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-ia.gitamesh.dev",
      shared_secret: "ia_hub_secret_key_for_hmac_signing_2026_secure",
    });

    const auditsIn = Array.from({ length: iaCount }, (_, idx) => ({
      audit_id: `ria_fed_${idx + 1}`,
      healthy: idx === 0 ? false : true,
      violation_count: idx === 0 ? 2 : 0,
      violation_kinds:
        idx === 0
          ? ["dangling_task_dependency", "duplicate_active_attempt_for_task"]
          : [],
      source_node_id: `node_ia_edge_${idx + 1}`,
      region: "eu-central",
    }));

    const syncOut = syncRelayIntegrityAudits(ctx.storage, {
      include_local_audits: false,
      audits: auditsIn,
    });

    const listedUnhealthy = listRelayFederatedIntegrityAudits(ctx.storage, {
      region: "eu-central",
      healthy: false,
    });

    const iaOk =
      syncOut.imported_audits_count === iaCount &&
      syncOut.total_audits_count === iaCount &&
      syncOut.unhealthy_nodes_count === 1 &&
      syncOut.healthy_nodes_count === iaCount - 1 &&
      syncOut.total_violations_count === 2 &&
      listedUnhealthy.length === 1;

    record({
      action: "syncRelayIntegrityAudits",
      actorAgentId: "agent_ia_1",
      outcome: iaOk ? "ok" : "error",
      detail: `audits=${syncOut.total_audits_count}, unhealthy=${syncOut.unhealthy_nodes_count}, violations=${syncOut.total_violations_count}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = iaOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Federated ${iaCount} integrity audit snapshot(s) across Cloud Relay nodes (unhealthy=1, violations=${syncOut.total_violations_count}), 0 integrity violations.`
        : `iaOk=${iaOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
