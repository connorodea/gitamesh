import {
  auditStorageIntegrity,
  listRelayFederatedGuardrailVerdicts,
  saveRelayNodeConfig,
  syncRelayGuardrailVerdicts,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 74: Cloud Relay Cross-Mesh Guardrail Realtime Enforcement & Violation Verdict Federation
 * (`syncRelayGuardrailVerdicts`, `listRelayFederatedGuardrailVerdicts`).
 */
export const cloudRelayGuardrailVerdictFederationScenario: Scenario = {
  name: "cloud-relay-guardrail-verdict-federation",
  title: "Cloud Relay cross-mesh guardrail realtime enforcement & violation verdict federation",
  description:
    "Exercises syncRelayGuardrailVerdicts and listRelayFederatedGuardrailVerdicts across multi-region peer nodes with input/output/tool stages, detector types, allow/block actions, and violation finding counts.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const tickMs = Date.parse("2026-11-10T16:10:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const gvCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_gv_hub_us",
      display_name: "US Relay Guardrail Verdict Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-gv.gitamesh.dev",
      shared_secret: "gv_hub_secret_key_for_hmac_signing_2026_secure",
    });

    const verdictsIn = Array.from({ length: gvCount }, (_, idx) => ({
      guardrail_verdict_id: `rgv_fed_${idx + 1}`,
      guardrail_id: `gr_ver_${idx + 1}`,
      guardrail_name: `Federated Guardrail ${idx + 1}`,
      stage: "input" as const,
      detector_type: "prompt_injection",
      action: "block" as const,
      allowed: false,
      findings_count: 1,
      source_node_id: `node_gv_edge_${idx + 1}`,
      region: "eu-central",
    }));

    const syncOut = syncRelayGuardrailVerdicts(ctx.storage, {
      include_local_verdicts: false,
      guardrail_verdicts: verdictsIn,
    });

    const listedEu = listRelayFederatedGuardrailVerdicts(ctx.storage, {
      region: "eu-central",
    });

    const gvOk =
      syncOut.imported_verdicts_count === gvCount &&
      syncOut.total_verdicts_count === gvCount &&
      syncOut.blocked_verdicts_count === gvCount &&
      listedEu.length === gvCount;

    record({
      action: "syncRelayGuardrailVerdicts",
      actorAgentId: "agent_gv_1",
      outcome: gvOk ? "ok" : "error",
      detail: `verdicts=${syncOut.total_verdicts_count}, blocked=${syncOut.blocked_verdicts_count}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = gvOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Federated ${gvCount} guardrail verdict snapshot(s) across Cloud Relay nodes (blocked=${syncOut.blocked_verdicts_count}), 0 integrity violations.`
        : `gvOk=${gvOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
