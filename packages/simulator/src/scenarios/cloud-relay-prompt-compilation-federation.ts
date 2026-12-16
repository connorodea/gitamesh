import {
  auditStorageIntegrity,
  listRelayFederatedPromptCompilations,
  saveRelayNodeConfig,
  syncRelayPromptCompilations,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 75: Cloud Relay Cross-Mesh Prompt Compilation & Variable Binding Federation
 * (`syncRelayPromptCompilations`, `listRelayFederatedPromptCompilations`).
 */
export const cloudRelayPromptCompilationFederationScenario: Scenario = {
  name: "cloud-relay-prompt-compilation-federation",
  title:
    "Cloud Relay cross-mesh prompt compilation & variable binding federation",
  description:
    "Exercises syncRelayPromptCompilations and listRelayFederatedPromptCompilations across multi-region peer nodes with template variable bindings, compiled character counts, and full-binding verification.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const tickMs = Date.parse("2026-11-10T16:22:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const pcCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_pc_hub_us",
      display_name: "US Relay Prompt Compilation Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-pc.gitamesh.dev",
      shared_secret: "pc_hub_secret_key_for_hmac_signing_2026_secure",
    });

    const compilationsIn = Array.from({ length: pcCount }, (_, idx) => ({
      prompt_compilation_id: `rpc_fed_${idx + 1}`,
      prompt_id: `prm_comp_${idx + 1}`,
      prompt_name: `Federated Prompt ${idx + 1}`,
      version: `v${idx + 1}`,
      variables_count: 3,
      bound_variables_count: 3,
      compiled_length: 180 + idx * 40,
      all_variables_bound: true,
      source_node_id: `node_pc_edge_${idx + 1}`,
      region: "eu-central",
    }));

    const syncOut = syncRelayPromptCompilations(ctx.storage, {
      include_local_compilations: false,
      prompt_compilations: compilationsIn,
    });

    const listedEu = listRelayFederatedPromptCompilations(ctx.storage, {
      region: "eu-central",
    });

    const pcOk =
      syncOut.imported_compilations_count === pcCount &&
      syncOut.total_compilations_count === pcCount &&
      syncOut.fully_bound_count === pcCount &&
      listedEu.length === pcCount;

    record({
      action: "syncRelayPromptCompilations",
      actorAgentId: "agent_pc_1",
      outcome: pcOk ? "ok" : "error",
      detail: `compilations=${syncOut.total_compilations_count}, bound=${syncOut.fully_bound_count}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = pcOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Federated ${pcCount} prompt compilation snapshot(s) across Cloud Relay nodes (fully_bound=${syncOut.fully_bound_count}), 0 integrity violations.`
        : `pcOk=${pcOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
