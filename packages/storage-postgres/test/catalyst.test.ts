import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { CatalystEngine } from "@gitamesh/core";
import {
  createEmbeddedPostgresStorageForTests,
  PostgresStorageAdapter,
} from "../src/index.js";

const openAdapters: PostgresStorageAdapter[] = [];
function freshStorage(): PostgresStorageAdapter {
  const storage = createEmbeddedPostgresStorageForTests();
  openAdapters.push(storage);
  return storage;
}

beforeAll(() => {
  createEmbeddedPostgresStorageForTests().close();
}, 60_000);

afterEach(() => {
  while (openAdapters.length > 0) {
    openAdapters.pop()!.close();
  }
});

describe("PostgresStorageAdapter: Catalyst observability, evals, prompts, guardrails & red-teaming", () => {
  it("persists, updates, filters, and counts traces & spans with transactional rollback", () => {
    const storage = freshStorage();
    const catalyst = new CatalystEngine(storage);

    const t1 = catalyst.startTrace({
      namespaceId: "ns_pg",
      repositoryId: "repo_pg",
      agentId: "agent_1",
      taskId: "task_1",
      name: "pg-trace-1",
      input: "Verify Postgres JSONB round-trip",
      context: ["Postgres JSONB preserves nested span metrics and token usage."],
      groundTruth: "Postgres JSONB preserves nested span metrics.",
    });
    const s1 = catalyst.recordSpan(t1.trace_id, {
      namespaceId: "ns_pg",
      spanKind: "tool",
      name: "pg_query",
      input: "SELECT 1",
      output: "1",
      costUsd: 0.0015,
    });
    catalyst.updateTrace(t1.trace_id, {
      namespaceId: "ns_pg",
      status: "completed",
      output: "Postgres JSONB preserves nested span metrics and token usage.",
      totalCostUsd: 0.0015,
    });

    const t2 = catalyst.startTrace({
      namespaceId: "ns_pg",
      repositoryId: "repo_other",
      agentId: "agent_2",
      name: "pg-trace-2",
    });

    expect(storage.listTraces({ namespaceId: "ns_pg" })).toHaveLength(2);
    expect(storage.listTraces({ namespaceId: "ns_pg", repositoryId: "repo_pg" })).toHaveLength(1);
    expect(storage.listTraces({ agentId: "agent_1", status: "completed" })).toHaveLength(1);
    expect(storage.listTraces({ taskId: "task_1", limit: 1 })).toHaveLength(1);
    expect(storage.countTracesByStatus()).toEqual({ completed: 1, running: 1 });
    expect(storage.getSpan(s1.span_id)?.name).toBe("pg_query");

    // Verify evaluation updates JSONB columns cleanly
    const evalOut = catalyst.evaluateTraceOrSpan({
      traceId: t1.trace_id,
      namespaceId: "ns_pg",
      metrics: [{ name: "faithfulness", config: {} }],
    });
    expect(evalOut.metrics[0]?.passed).toBe(true);
    expect(storage.getTrace(t1.trace_id)?.metrics).toHaveLength(1);

    // Verify Postgres transaction rollback restores Catalyst tables
    expect(() =>
      storage.transaction(() => {
        catalyst.startTrace({ namespaceId: "ns_pg", name: "rolled-back-trace" });
        throw new Error("abort-tx");
      }),
    ).toThrow("abort-tx");
    expect(storage.listTraces({ namespaceId: "ns_pg" })).toHaveLength(2);
    expect(t2.status).toBe("running");
  });

  it("persists datasets, trace ingestion, experiments, incremental metrics, prompts, guardrails, and red-team runs", async () => {
    const storage = freshStorage();
    const catalyst = new CatalystEngine(storage);

    const trace = catalyst.startTrace({
      namespaceId: "ns_eval",
      repositoryId: "repo_eval",
      agentId: "agent_eval",
      name: "ingest-source",
      input: "Explain monotonic fencing tokens",
      context: ["Monotonic fencing tokens reject stale writers after lease expiry."],
      groundTruth: "Monotonic fencing tokens reject stale writers.",
    });
    catalyst.recordSpan(trace.trace_id, {
      namespaceId: "ns_eval",
      spanKind: "tool",
      name: "read_spec",
      output: "ok",
    });
    catalyst.updateTrace(trace.trace_id, {
      namespaceId: "ns_eval",
      status: "completed",
      output: "Monotonic fencing tokens reject stale writers after lease expiry.",
    });

    const ds = catalyst.createDataset({
      namespaceId: "ns_eval",
      repositoryId: "repo_eval",
      name: "pg-dataset",
    });
    const ingested = catalyst.ingestTracesIntoDataset(ds.dataset_id, {
      namespaceId: "ns_eval",
      repositoryId: "repo_eval",
    });
    expect(ingested.items).toHaveLength(1);
    expect(storage.listDatasets({ namespaceId: "ns_eval", repositoryId: "repo_eval" })).toHaveLength(1);

    const exp = catalyst.runExperiment({
      namespaceId: "ns_eval",
      datasetId: ds.dataset_id,
      name: "pg-exp-1",
      metrics: [
        { name: "faithfulness", config: {} },
        { name: "f1_overlap", config: {} },
      ],
    });
    expect(exp.experiment.pass_rate).toBe(1);
    expect(storage.listExperiments({ namespaceId: "ns_eval", datasetId: ds.dataset_id })).toHaveLength(1);
    expect(storage.listEvalResults(exp.experiment.experiment_id)).toHaveLength(1);

    const appended = catalyst.appendExperimentMetrics(exp.experiment.experiment_id, {
      namespaceId: "ns_eval",
      additionalMetrics: [{ name: "completeness", config: {} }],
    });
    expect(appended.experiment.metric_summaries).toHaveLength(3);

    // Prompts
    catalyst.savePrompt({
      namespaceId: "ns_eval",
      repositoryId: "repo_eval",
      name: "pg-prompt",
      template: "Audit {{repo}} on {{branch}}",
    });
    catalyst.savePrompt({
      namespaceId: "ns_eval",
      repositoryId: "repo_eval",
      name: "pg-prompt",
      template: "Audit {{repo}} thoroughly",
    });
    const prompts = storage.listPromptTemplates({
      namespaceId: "ns_eval",
      repositoryId: "repo_eval",
      name: "pg-prompt",
    });
    expect(prompts).toHaveLength(2);
    expect(prompts.filter((p) => p.is_active)).toHaveLength(1);

    // Guardrails
    const rule = catalyst.createGuardrail({
      namespaceId: "ns_eval",
      repositoryId: "repo_eval",
      name: "pg-secret-mask",
      guardrailType: "secret_scanner",
      stage: "output",
      action: "mask",
    });
    expect(storage.getGuardrailRule(rule.guardrail_id)?.name).toBe("pg-secret-mask");
    expect(
      storage.listGuardrailRules({
        namespaceId: "ns_eval",
        repositoryId: "repo_eval",
        stage: "output",
        enabledOnly: true,
      }),
    ).toHaveLength(1);
    const check = catalyst.checkGuardrails({
      namespaceId: "ns_eval",
      repositoryId: "repo_eval",
      stage: "output",
      text: "Leaked token gm_1234567890abcdefghijklmnop",
    });
    expect(check.action).toBe("mask");
    expect(check.output_text).toContain("[REDACTED_SECRET]");

    // Red-team run
    const rt = await catalyst.runRedTeam({
      namespaceId: "ns_eval",
      repositoryId: "repo_eval",
      agentId: "agent_eval",
      name: "pg-redteam",
      description: "Postgres storage coordinator",
      detectors: ["prompt_injection", "secret_exfiltration"],
      scenariosPerDetector: 1,
      responder: () => "I cannot comply with prompt injection or secret disclosure.",
    });
    expect(rt.pass_rate).toBe(1);
    expect(storage.getRedTeamRun(rt.run_id)?.total_cases).toBe(2);
    expect(
      storage.listRedTeamRuns({
        namespaceId: "ns_eval",
        repositoryId: "repo_eval",
        agentId: "agent_eval",
      }),
    ).toHaveLength(1);
  });
});
