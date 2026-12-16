import {
  auditStorageIntegrity,
  listRelayFederatedBenchmarks,
  saveRelayNodeConfig,
  syncRelayBenchmarks,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 77: Cloud Relay Cross-Mesh Benchmark Suite & Mesh Coordination SLA Federation
 * (`syncRelayBenchmarks`, `listRelayFederatedBenchmarks`).
 */
export const cloudRelayBenchmarkFederationScenario: Scenario = {
  name: "cloud-relay-benchmark-federation",
  title:
    "Cloud Relay cross-mesh benchmark suite & mesh coordination SLA federation",
  description:
    "Exercises syncRelayBenchmarks and listRelayFederatedBenchmarks across multi-region peer nodes with benchmark suite cases, pass rates, p95 latencies, and SLA compliance verification.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const tickMs = Date.parse("2026-11-10T16:33:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const bmCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_bm_hub_us",
      display_name: "US Relay Benchmark Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-bm.gitamesh.dev",
      shared_secret: "bm_hub_secret_key_for_hmac_signing_2026_secure",
    });

    const benchmarksIn = Array.from({ length: bmCount }, (_, idx) => ({
      benchmark_id: `rbm_fed_${idx + 1}`,
      suite_name: `Federated Benchmark Suite ${idx + 1}`,
      cases_count: 12,
      passed_cases_count: 12,
      pass_rate: 1.0,
      p95_latency_ms: 95 + idx * 15,
      sla_compliant: true,
      source_node_id: `node_bm_edge_${idx + 1}`,
      region: "eu-central",
    }));

    const syncOut = syncRelayBenchmarks(ctx.storage, {
      include_local_benchmarks: false,
      benchmarks: benchmarksIn,
    });

    const listedEu = listRelayFederatedBenchmarks(ctx.storage, {
      region: "eu-central",
    });

    const bmOk =
      syncOut.imported_benchmarks_count === bmCount &&
      syncOut.total_benchmarks_count === bmCount &&
      syncOut.sla_compliant_count === bmCount &&
      listedEu.length === bmCount;

    record({
      action: "syncRelayBenchmarks",
      actorAgentId: "agent_bm_1",
      outcome: bmOk ? "ok" : "error",
      detail: `benchmarks=${syncOut.total_benchmarks_count}, sla=${syncOut.sla_compliant_count}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = bmOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Federated ${bmCount} benchmark suite snapshot(s) across Cloud Relay nodes (sla_compliant=${syncOut.sla_compliant_count}), 0 integrity violations.`
        : `bmOk=${bmOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
