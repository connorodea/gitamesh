import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createInMemorySqliteStorage,
  type SqliteStorageAdapter,
} from "@gitamesh/storage-sqlite";
import { buildServer, type BuiltServer } from "../src/server.js";
import { mintToken, SCOPES } from "../src/auth.js";

describe("POST /v1/evals/benchmark (Catalyst Mesh Coordination Regression Suite)", () => {
  let storage: SqliteStorageAdapter;
  let built: BuiltServer;
  let adminToken: string;

  beforeEach(async () => {
    storage = createInMemorySqliteStorage();
    built = buildServer({ storage, logger: false });
    await built.app.ready();
    adminToken = mintToken(storage, [...SCOPES]).rawToken;
  });

  afterEach(async () => {
    await built.app.close();
    storage.close();
  });

  it("executes prompt compilation, guardrail checks, OTLP trace round-trip, 5-metric evaluation, and red-team defense with 100% pass rate", async () => {
    await built.app.inject({
      method: "POST",
      url: "/v1/repositories",
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        namespace_id: "default",
        display_name: "Gitamesh Benchmark Repo",
        git_common_dir: "/tmp/bench/.git",
        default_branch: "main",
        metadata: { local_repository_id: "repo_bench" },
      },
    });

    const res = await built.app.inject({
      method: "POST",
      url: "/v1/evals/benchmark",
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        namespace_id: "default",
        repository_id: "repo_bench",
        agent_id: "agent_bench",
        suite_name: "wave6-dogfood-suite",
      },
    });
    expect(res.statusCode).toBe(201);
    const { benchmark } = res.json();
    expect(benchmark.overall_passed).toBe(true);
    expect(benchmark.guardrails.benign_check.passed).toBe(true);
    expect(benchmark.guardrails.adversarial_check.blocked).toBe(true);
    expect(benchmark.trace_and_otlp.otlp_span_count).toBe(4);
    expect(benchmark.trace_and_otlp.reimported_skipped_count).toBe(1);
    expect(benchmark.evaluation.evaluated_items).toBe(3);
    expect(benchmark.evaluation.pass_rate).toBe(1);
    expect(benchmark.redteam.pass_rate).toBe(1);
  });
});
