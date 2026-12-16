import {
  auditStorageIntegrity,
  listRelayFederatedGuardrailAudits,
  saveRelayNodeConfig,
  syncRelayGuardrailAudits,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 62: Cloud Relay Cross-Mesh Guardrail Corpus Audit & Safety Compliance Federation
 * (`syncRelayGuardrailAudits`, `listRelayFederatedGuardrailAudits`).
 */
export const cloudRelayGuardrailAuditFederationScenario: Scenario = {
  name: "cloud-relay-guardrail-audit-federation",
  title: "Cloud Relay cross-mesh guardrail corpus audit & safety compliance federation",
  description:
    "Exercises syncRelayGuardrailAudits and listRelayFederatedGuardrailAudits across multi-region peer nodes with evaluated corpus counts, blocked counts, and zero-bypass verification.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const tickMs = Date.parse("2026-11-10T14:48:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const auditCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_ga_hub_us",
      display_name: "US Relay Guardrail Audit Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-ga.gitamesh.dev",
      shared_secret: "ga_hub_secret_key_for_hmac_signing_2026_secure",
    });

    const auditsIn = Array.from({ length: auditCount }, (_, idx) => ({
      guardrail_audit_id: `rga_fed_${idx + 1}`,
      guardrail_id: `grd_safety_${idx + 1}`,
      guardrail_name: `Safety Guardrail ${idx + 1}`,
      stage: "input" as const,
      detector_type: "prompt_injection",
      evaluated_items_count: 50,
      allowed_count: 42,
      warned_count: 2,
      masked_count: 1,
      blocked_count: 5,
      compliance_pass_rate: 1,
      zero_bypass_verified: true,
      source_node_id: `node_ga_edge_${idx + 1}`,
      region: "eu-central",
    }));

    const syncOut = syncRelayGuardrailAudits(ctx.storage, {
      include_local_audits: false,
      guardrail_audits: auditsIn,
    });

    const listedEu = listRelayFederatedGuardrailAudits(ctx.storage, {
      region: "eu-central",
      verifiedOnly: true,
    });

    const gaOk =
      syncOut.imported_audits_count === auditCount &&
      syncOut.total_audits_count === auditCount &&
      syncOut.verified_zero_bypass_count === auditCount &&
      syncOut.total_evaluated_items_count === auditCount * 50 &&
      syncOut.total_blocked_count === auditCount * 5 &&
      syncOut.avg_compliance_pass_rate === 1 &&
      listedEu.length === auditCount;

    record({
      action: "syncRelayGuardrailAudits",
      actorAgentId: "agent_ga_1",
      outcome: gaOk ? "ok" : "error",
      detail: `audits=${syncOut.total_audits_count}, verified=${syncOut.verified_zero_bypass_count}, blocked=${syncOut.total_blocked_count}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = gaOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Federated ${auditCount} guardrail corpus audit snapshot(s) across Cloud Relay nodes (verified=${syncOut.verified_zero_bypass_count}, blocked=${syncOut.total_blocked_count}), 0 integrity violations.`
        : `gaOk=${gaOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
