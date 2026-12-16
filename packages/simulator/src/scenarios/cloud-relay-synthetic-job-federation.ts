import {
  auditStorageIntegrity,
  listRelayFederatedSyntheticJobs,
  saveRelayNodeConfig,
  syncRelaySyntheticJobs,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 63: Cloud Relay Cross-Mesh Synthetic Dataset Generation & Lineage Federation
 * (`syncRelaySyntheticJobs`, `listRelayFederatedSyntheticJobs`).
 */
export const cloudRelaySyntheticJobFederationScenario: Scenario = {
  name: "cloud-relay-synthetic-job-federation",
  title: "Cloud Relay cross-mesh synthetic dataset generation & lineage federation",
  description:
    "Exercises syncRelaySyntheticJobs and listRelayFederatedSyntheticJobs across multi-region peer nodes with generation styles, item counts, diversity scores, and lineage verification.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const tickMs = Date.parse("2026-11-10T14:53:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const jobCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_sj_hub_us",
      display_name: "US Relay Synthetic Job Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-sj.gitamesh.dev",
      shared_secret: "sj_hub_secret_key_for_hmac_signing_2026_secure",
    });

    const jobsIn = Array.from({ length: jobCount }, (_, idx) => ({
      synthetic_job_id: `rsj_fed_${idx + 1}`,
      dataset_id: `ds_synth_${idx + 1}`,
      dataset_name: `Synthetic Corpus ${idx + 1}`,
      generation_style: "multi_hop" as const,
      generated_items_count: 25,
      deduplicated_items_count: 25,
      avg_diversity_score: 0.95,
      lineage_verified: true,
      source_node_id: `node_sj_edge_${idx + 1}`,
      region: "eu-central",
    }));

    const syncOut = syncRelaySyntheticJobs(ctx.storage, {
      include_local_jobs: false,
      synthetic_jobs: jobsIn,
    });

    const listedEu = listRelayFederatedSyntheticJobs(ctx.storage, {
      region: "eu-central",
      generationStyle: "multi_hop",
      verifiedOnly: true,
    });

    const sjOk =
      syncOut.imported_jobs_count === jobCount &&
      syncOut.total_jobs_count === jobCount &&
      syncOut.verified_lineage_count === jobCount &&
      syncOut.total_generated_items_count === jobCount * 25 &&
      syncOut.avg_diversity_score === 0.95 &&
      listedEu.length === jobCount;

    record({
      action: "syncRelaySyntheticJobs",
      actorAgentId: "agent_sj_1",
      outcome: sjOk ? "ok" : "error",
      detail: `jobs=${syncOut.total_jobs_count}, verified=${syncOut.verified_lineage_count}, generated=${syncOut.total_generated_items_count}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = sjOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Federated ${jobCount} synthetic dataset job snapshot(s) across Cloud Relay nodes (verified=${syncOut.verified_lineage_count}, generated=${syncOut.total_generated_items_count}), 0 integrity violations.`
        : `sjOk=${sjOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
