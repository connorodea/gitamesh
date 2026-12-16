import {
  auditStorageIntegrity,
  listRelayFederatedPolicies,
  saveRelayNodeConfig,
  syncRelayPolicies,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 36: Cloud Relay Cross-Mesh Prompt & Guardrail Policy Federation
 * (`syncRelayPolicies`, `listRelayFederatedPolicies`).
 */
export const cloudRelayPolicyFederationScenario: Scenario = {
  name: "cloud-relay-policy-federation",
  title: "Cloud Relay cross-mesh Catalyst prompt template and guardrail rule federation",
  description:
    "Exercises syncRelayPolicies and listRelayFederatedPolicies across multi-region peer nodes with deduplication and region/node filtering.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const tickMs = Date.parse("2026-11-10T11:36:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const promptCount = randInt(ctx.rng, 2, 4);
    const guardrailCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_pol_hub_us",
      display_name: "US Relay Policy Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-pol.gitamesh.dev",
      shared_secret: "pol_hub_secret_key_for_hmac_signing_2026_secure",
    });

    const promptsIn = Array.from({ length: promptCount }, (_, idx) => ({
      prompt_id: `prm_fed_${idx + 1}`,
      name: `mesh-agent-system-${idx + 1}`,
      version: "1.0.0",
      template: `You are Federated Mesh Agent #${idx + 1} operating in {{region}}.`,
      variables: ["region"],
      source_node_id: "node_pol_edge_eu",
      region: "eu-central",
    }));

    const guardrailsIn = Array.from({ length: guardrailCount }, (_, idx) => ({
      guardrail_id: `grd_fed_${idx + 1}`,
      name: `mesh-safety-rule-${idx + 1}`,
      stage: (idx % 2 === 0 ? "input" : "tool") as "input" | "tool",
      detector_type: "secret_scanner",
      action: "block" as const,
      enabled: true,
      source_node_id: "node_pol_edge_eu",
      region: "eu-central",
    }));

    const syncOut = syncRelayPolicies(ctx.storage, {
      include_local_policies: false,
      prompts: promptsIn,
      guardrails: guardrailsIn,
    });

    const listedEu = listRelayFederatedPolicies(ctx.storage, {
      region: "eu-central",
    });

    const policyOk =
      syncOut.imported_prompts_count === promptCount &&
      syncOut.imported_guardrails_count === guardrailCount &&
      syncOut.total_prompts_count === promptCount &&
      syncOut.total_guardrails_count === guardrailCount &&
      listedEu.prompts.length === promptCount &&
      listedEu.guardrails.length === guardrailCount;

    record({
      action: "syncRelayPolicies",
      actorAgentId: "agent_pol_eu_1",
      outcome: policyOk ? "ok" : "error",
      detail: `prompts=${syncOut.total_prompts_count}, guardrails=${syncOut.total_guardrails_count}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = policyOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Federated ${promptCount} prompt template(s) and ${guardrailCount} guardrail rule(s) across Cloud Relay nodes, 0 integrity violations.`
        : `policyOk=${policyOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
