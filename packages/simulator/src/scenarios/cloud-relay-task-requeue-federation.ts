import {
  auditStorageIntegrity,
  listRelayFederatedTaskRequeues,
  saveRelayNodeConfig,
  syncRelayTaskRequeues,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 83: Cloud Relay Cross-Mesh Failed & Cancelled Task Requeue & Dead-Letter Revival Federation
 * (`syncRelayTaskRequeues`, `listRelayFederatedTaskRequeues`).
 */
export const cloudRelayTaskRequeueFederationScenario: Scenario = {
  name: "cloud-relay-task-requeue-federation",
  title:
    "Cloud Relay cross-mesh failed & cancelled task requeue & dead-letter revival federation",
  description:
    "Exercises syncRelayTaskRequeues and listRelayFederatedTaskRequeues across multi-region peer nodes with revived dependent task counts, reset attempt counters, and revival verification.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const tickMs = Date.parse("2026-11-10T17:13:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const trqCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_trq_hub_us",
      display_name: "US Relay Task Requeue Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-trq.gitamesh.dev",
      shared_secret: "trq_hub_secret_key_for_hmac_signing_2026_secure",
    });

    const requeuesIn = Array.from({ length: trqCount }, (_, idx) => ({
      requeue_id: `rtrq_fed_${idx + 1}`,
      task_id: `task_fed_${idx + 1}`,
      previous_status: "failed" as const,
      revived_dependents_count: 2 + idx,
      reset_attempts_count: 1,
      revival_verified: true,
      source_node_id: `node_trq_edge_${idx + 1}`,
      region: "eu-central",
    }));

    const syncOut = syncRelayTaskRequeues(ctx.storage, {
      include_local_requeues: false,
      task_requeues: requeuesIn,
    });

    const listedEu = listRelayFederatedTaskRequeues(ctx.storage, {
      region: "eu-central",
    });

    const trqOk =
      syncOut.imported_requeues_count === trqCount &&
      syncOut.total_requeues_count === trqCount &&
      syncOut.revival_verified_count === trqCount &&
      listedEu.length === trqCount;

    record({
      action: "syncRelayTaskRequeues",
      actorAgentId: "agent_trq_1",
      outcome: trqOk ? "ok" : "error",
      detail: `requeues=${syncOut.total_requeues_count}, revivalVerified=${syncOut.revival_verified_count}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = trqOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Federated ${trqCount} task requeue snapshot(s) across Cloud Relay nodes (revival_verified=${syncOut.revival_verified_count}), 0 integrity violations.`
        : `trqOk=${trqOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
