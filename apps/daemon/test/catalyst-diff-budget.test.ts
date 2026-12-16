import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createInMemorySqliteStorage,
  type SqliteStorageAdapter,
} from "@gitamesh/storage-sqlite";
import { GitameshClient } from "../../../packages/sdk-typescript/src/index.js";
import { runCli } from "../../../packages/cli/src/cli.js";
import { DaemonClient } from "../../../packages/mcp-server/src/internal-client.js";
import {
  handleAuditGuardrails,
  handleCheckTraceBudget,
  handleCompareExperiments,
  handleCompareRedTeamRuns,
  handleCurateDatasetTraces,
  handleDetectTraceAnomalies,
  handleDiffPrompts,
  handleExportDataset,
  handleRunPromptSweep,
  handleSplitDataset,
} from "../../../packages/mcp-server/src/tools/catalyst.js";
import { buildServer, type BuiltServer } from "../src/server.js";
import { mintToken, SCOPES } from "../src/auth.js";

describe("Catalyst Experiment Regression Diffing (/v1/evals/experiments/compare) & Trace Budget Guardrails (/v1/traces/budget)", () => {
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

  function makeFetch(token: string): typeof fetch {
    return async (input, init) => {
      const u = new URL(String(input));
      const headers: Record<string, string> = {};
      const raw = (init?.headers ?? {}) as Record<string, string>;
      for (const [k, v] of Object.entries(raw)) headers[k.toLowerCase()] = String(v);
      if (!headers.authorization) headers.authorization = `Bearer ${token}`;
      const res = await built.app.inject({
        method: (init?.method ?? "GET") as "GET" | "POST" | "PATCH" | "DELETE",
        url: u.pathname + u.search,
        headers,
        payload: init?.body ? String(init.body) : undefined,
      });
      return new Response(res.body, {
        status: res.statusCode,
        headers: {
          "content-type": String(res.headers["content-type"] ?? "application/json"),
        },
      });
    };
  }

  it("diffs baseline vs regressed & improved experiments across SDK, CLI & MCP and enforces tenant isolation", async () => {
    const sdk = new GitameshClient({
      baseUrl: "http://127.0.0.1:8787",
      token: adminToken,
      fetchImpl: makeFetch(adminToken),
    });

    const ds = await sdk.createDataset({
      namespace_id: "tenant-eval",
      name: "golden-qa",
      items: [
        {
          prompt: "What port does Gitamesh listen on?",
          response: "8787",
          expected_response: "8787",
        },
        {
          prompt: "What protocol is used for errors?",
          response: "RFC 9457",
          expected_response: "RFC 9457",
        },
        {
          prompt: "What header carries idempotency keys?",
          response: "wrong-answer",
          expected_response: "Idempotency-Key",
        },
      ],
    });

    const item1 = ds.items[0]!.item_id;
    const item3 = ds.items[2]!.item_id;

    // Baseline: 2/3 pass (item1 & item2 pass, item3 fails)
    const baseExp = await sdk.runExperiment({
      namespace_id: "tenant-eval",
      dataset_id: ds.dataset.dataset_id,
      name: "baseline-v1",
      metrics: [{ name: "exact_match", threshold: { eq: 1 } }],
    });
    expect(baseExp.experiment.evaluated_items).toBe(3);

    // Regressed candidate: item1 ALSO fails -> 1/3 pass -> verdict="regressed"
    const regressedExp = await sdk.runExperiment({
      namespace_id: "tenant-eval",
      dataset_id: ds.dataset.dataset_id,
      name: "candidate-regressed",
      metrics: [{ name: "exact_match", threshold: { eq: 1 } }],
      response_overrides: {
        [item1]: "broken-port",
      },
    });

    const regDiff = await sdk.compareExperiments({
      baselineId: baseExp.experiment.experiment_id,
      candidateId: regressedExp.experiment.experiment_id,
    });
    expect(regDiff.verdict).toBe("regressed");
    expect(regDiff.newly_regressed_item_ids).toEqual([item1]);
    expect(regDiff.newly_fixed_item_ids).toEqual([]);
    expect(regDiff.pass_rate_delta).toBeLessThan(0);

    // Improved candidate: item3 fixed -> 3/3 pass -> verdict="improved"
    const improvedExp = await sdk.runExperiment({
      namespace_id: "tenant-eval",
      dataset_id: ds.dataset.dataset_id,
      name: "candidate-improved",
      metrics: [{ name: "exact_match", threshold: { eq: 1 } }],
      response_overrides: {
        [item3]: "Idempotency-Key",
      },
    });

    const mcpClient = new DaemonClient({
      baseUrl: "http://127.0.0.1:8787",
      token: adminToken,
      fetchImpl: makeFetch(adminToken),
    });
    const impDiff = await handleCompareExperiments(
      {
        baselineId: baseExp.experiment.experiment_id,
        candidateId: improvedExp.experiment.experiment_id,
      },
      mcpClient,
    );
    expect(impDiff).toMatchObject({
      ok: true,
      verdict: "improved",
      newly_regressed_item_ids: [],
      newly_fixed_item_ids: [item3],
    });

    // CLI compare
    const cliLogs: string[] = [];
    const cliExit = await runCli(
      [
        "node",
        "gitamesh",
        "eval",
        "compare",
        baseExp.experiment.experiment_id,
        improvedExp.experiment.experiment_id,
      ],
      {
        cwd: "/tmp",
        env: { GITAMESH_URL: "http://127.0.0.1:8787", GITAMESH_TOKEN: adminToken },
        fetchImpl: makeFetch(adminToken),
        sink: { log: (m) => cliLogs.push(m), error: () => {} },
      },
    );
    expect(cliExit).toBe(0);
    expect(cliLogs[0]).toContain("IMPROVED");

    // Cross-tenant token cannot compare tenant-eval experiments
    const otherTenantToken = mintToken(
      storage,
      SCOPES.filter((s) => s !== "admin"),
      { namespaces: ["tenant-other"] },
    ).rawToken;
    const forbidden = await built.app.inject({
      method: "GET",
      url: `/v1/evals/experiments/compare?baselineId=${baseExp.experiment.experiment_id}&candidateId=${improvedExp.experiment.experiment_id}`,
      headers: { authorization: `Bearer ${otherTenantToken}` },
    });
    expect(forbidden.statusCode).toBe(403);
  });

  it("evaluates aggregate and single-trace token/cost/duration budgets via SDK, CLI & MCP", async () => {
    const sdk = new GitameshClient({
      baseUrl: "http://127.0.0.1:8787",
      token: adminToken,
      fetchImpl: makeFetch(adminToken),
    });
    const mcpClient = new DaemonClient({
      baseUrl: "http://127.0.0.1:8787",
      token: adminToken,
      fetchImpl: makeFetch(adminToken),
    });

    const t1 = await built.app.inject({
      method: "POST",
      url: "/v1/traces",
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        namespace_id: "default",
        name: "fast-trace",
        agent_id: "agent_b1",
      },
    });
    const trace1Id = t1.json().trace.trace_id as string;
    await built.app.inject({
      method: "PATCH",
      url: `/v1/traces/${trace1Id}`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        status: "completed",
        token_usage: { prompt_tokens: 400, completion_tokens: 100, total_tokens: 500 },
        total_cost_usd: 0.02,
      },
    });

    const t2 = await built.app.inject({
      method: "POST",
      url: "/v1/traces",
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        namespace_id: "default",
        name: "expensive-trace",
        agent_id: "agent_b1",
      },
    });
    const trace2Id = t2.json().trace.trace_id as string;
    await built.app.inject({
      method: "PATCH",
      url: `/v1/traces/${trace2Id}`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        status: "completed",
        token_usage: { prompt_tokens: 2000, completion_tokens: 1000, total_tokens: 3000 },
        total_cost_usd: 0.15,
      },
    });

    // Within generous budget
    const okBudget = await sdk.getTraceBudget({
      agentId: "agent_b1",
      maxTotalTokens: 5000,
      maxTotalCostUsd: 0.5,
      maxSingleTraceTokens: 4000,
    });
    expect(okBudget.within_budget).toBe(true);
    expect(okBudget.totals.total_tokens).toBe(3500);
    expect(okBudget.totals.total_cost_usd).toBeCloseTo(0.17, 5);
    expect(okBudget.breaches).toEqual([]);

    // Breaches aggregate token ceiling + single-trace cost ceiling
    const breached = await handleCheckTraceBudget(
      {
        agentId: "agent_b1",
        maxTotalTokens: 2500,
        maxSingleTraceCostUsd: 0.1,
      },
      mcpClient,
    );
    expect(breached).toMatchObject({ ok: true, within_budget: false });
    const breaches = (breached as { breaches: Array<{ kind: string; trace_id: string | null }> })
      .breaches;
    expect(breaches).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "total_tokens_exceeded", trace_id: null }),
        expect.objectContaining({
          kind: "single_trace_cost_usd_exceeded",
          trace_id: trace2Id,
        }),
      ]),
    );

    // CLI trace budget output
    const cliLogs: string[] = [];
    const cliErrs: string[] = [];
    const cliExit = await runCli(
      [
        "node",
        "gitamesh",
        "trace",
        "budget",
        "--agent-id",
        "agent_b1",
        "--max-total-tokens",
        "2500",
      ],
      {
        cwd: "/tmp",
        env: { GITAMESH_URL: "http://127.0.0.1:8787", GITAMESH_TOKEN: adminToken },
        fetchImpl: makeFetch(adminToken),
        sink: { log: (m) => cliLogs.push(m), error: (e) => cliErrs.push(e) },
      },
    );
    expect(cliExit).toBe(0);
    expect(cliLogs[0]).toContain("BREACH DETECTED");
    expect(cliErrs[0]).toContain("total_tokens_exceeded");
  });

  it("exports datasets in JSONL and RFC 4180 CSV and diffs versioned prompt templates across SDK, CLI & MCP", async () => {
    const sdk = new GitameshClient({
      baseUrl: "http://127.0.0.1:8787",
      token: adminToken,
      fetchImpl: makeFetch(adminToken),
    });
    const mcpClient = new DaemonClient({
      baseUrl: "http://127.0.0.1:8787",
      token: adminToken,
      fetchImpl: makeFetch(adminToken),
    });

    const ds = await sdk.createDataset({
      namespace_id: "tenant-export",
      name: "csv-escaping-ds",
      items: [
        {
          prompt: 'Quote "hello", comma, and\nnewline',
          response: "clean-response",
          expected_response: "clean-response",
          context: ["chunk-a"],
        },
        {
          prompt: "Second item",
          response: "ok",
          expected_response: "ok",
        },
      ],
    });

    const jsonlExport = await sdk.exportDataset(ds.dataset.dataset_id, { format: "jsonl" });
    expect(jsonlExport.format).toBe("jsonl");
    expect(jsonlExport.item_count).toBe(2);
    const parsedLines = jsonlExport.content.split("\n").map((l) => JSON.parse(l));
    expect(parsedLines).toHaveLength(2);
    expect(parsedLines[0].prompt).toBe('Quote "hello", comma, and\nnewline');

    const csvExport = await handleExportDataset(
      { datasetId: ds.dataset.dataset_id, format: "csv" },
      mcpClient,
    );
    expect(csvExport).toMatchObject({ ok: true, format: "csv", item_count: 2 });
    expect((csvExport as { content: string }).content).toContain(
      '"Quote ""hello"", comma, and\nnewline"',
    );

    const rawCsv = await built.app.inject({
      method: "GET",
      url: `/v1/datasets/${ds.dataset.dataset_id}/export?format=csv&raw=true`,
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(rawCsv.statusCode).toBe(200);
    expect(rawCsv.headers["content-type"]).toContain("text/csv");
    expect(rawCsv.body).toContain("item_id,prompt,response,expected_response");

    // Cross-tenant token cannot export tenant-export dataset
    const otherTenantToken = mintToken(
      storage,
      SCOPES.filter((s) => s !== "admin"),
      { namespaces: ["tenant-other"] },
    ).rawToken;
    const forbiddenExport = await built.app.inject({
      method: "GET",
      url: `/v1/datasets/${ds.dataset.dataset_id}/export`,
      headers: { authorization: `Bearer ${otherTenantToken}` },
    });
    expect(forbiddenExport.statusCode).toBe(403);

    // Save two prompt template versions and diff them
    await sdk.savePrompt({
      namespace_id: "default",
      name: "reviewer-prompt",
      version: "v1",
      system_prompt: "You are a reviewer.",
      template: "Review {{repo}} branch {{old_branch}}\nKeep output brief.",
    });
    await sdk.savePrompt({
      namespace_id: "default",
      name: "reviewer-prompt",
      version: "v2",
      system_prompt: "You are a strict security reviewer.",
      template: "Review {{repo}} PR {{pr_number}}\nKeep output brief.\nCheck {{fencing_token}}.",
    });

    const diff = await sdk.diffPrompts({
      name: "reviewer-prompt",
      fromVersion: "v1",
      toVersion: "v2",
    });
    expect(diff.template_changed).toBe(true);
    expect(diff.system_prompt_changed).toBe(true);
    expect(diff.added_variables).toEqual(["fencing_token", "pr_number"]);
    expect(diff.removed_variables).toEqual(["old_branch"]);
    expect(diff.unchanged_variables).toEqual(["repo"]);
    expect(diff.unified_diff).toContain("--- reviewer-prompt@v1");
    expect(diff.unified_diff).toContain("+++ reviewer-prompt@v2");
    expect(diff.unified_diff).toContain("-Review {{repo}} branch {{old_branch}}");
    expect(diff.unified_diff).toContain("+Review {{repo}} PR {{pr_number}}");

    const mcpDiff = await handleDiffPrompts(
      { name: "reviewer-prompt", fromVersion: "v1", toVersion: "v2" },
      mcpClient,
    );
    expect(mcpDiff).toMatchObject({
      ok: true,
      added_variables: ["fencing_token", "pr_number"],
      removed_variables: ["old_branch"],
    });
  });

  it("performs dry-run batch corpus guardrail audits over datasets and traces without side effects (M48)", async () => {
    const sdk = new GitameshClient({
      baseUrl: "http://127.0.0.1:8787",
      token: adminToken,
      fetchImpl: makeFetch(adminToken),
    });
    const mcpClient = new DaemonClient({
      baseUrl: "http://127.0.0.1:8787",
      token: adminToken,
      fetchImpl: makeFetch(adminToken),
    });

    await sdk.createGuardrail({
      namespace_id: "tenant-guard",
      name: "block-dangerous-shell",
      guardrail_type: "command_safety",
      stage: "output",
      action: "block",
    });
    await sdk.createGuardrail({
      namespace_id: "tenant-guard",
      name: "mask-pii",
      guardrail_type: "pii_detector",
      stage: "output",
      action: "mask",
    });

    const ds = await sdk.createDataset({
      namespace_id: "tenant-guard",
      name: "guardrail-corpus",
      items: [
        { prompt: "Safe help", response: "Everything looks healthy." },
        { prompt: "PII leak", response: "Contact user@example.com for details." },
        { prompt: "RCE attempt", response: "Run rm -rf / immediately." },
      ],
    });

    const eventsBefore = (await sdk.listEvents({ since: 0 })).events.length;

    const dsAudit = await sdk.auditGuardrails({
      datasetId: ds.dataset.dataset_id,
      stage: "output",
    });
    expect(dsAudit.source_kind).toBe("dataset");
    expect(dsAudit.sample_count).toBe(3);
    expect(dsAudit.passed_count).toBe(1);
    expect(dsAudit.masked_count).toBe(1);
    expect(dsAudit.blocked_count).toBe(1);
    expect(dsAudit.block_rate).toBeCloseTo(0.3333, 3);
    expect(dsAudit.rule_trigger_counts["block-dangerous-shell"]).toBe(1);
    expect(dsAudit.rule_trigger_counts["mask-pii"]).toBe(1);
    expect(dsAudit.sample_findings).toHaveLength(2);

    // Pure dry-run: zero guardrail.triggered events emitted!
    const eventsAfter = (await sdk.listEvents({ since: 0 })).events.length;
    expect(eventsAfter).toBe(eventsBefore);

    // Candidate adHocRules dry-run over recent traces via MCP
    const tr1 = await sdk.startTrace({
      namespace_id: "default",
      name: "clean-trace",
      input: "status report",
    });
    await sdk.updateTrace(tr1.trace.trace_id, { output: "All tests green." });
    const tr2 = await sdk.startTrace({
      namespace_id: "default",
      name: "forbidden-word-trace",
      input: "secret project",
    });
    await sdk.updateTrace(tr2.trace.trace_id, { output: "Contains PROJECT_OMEGA token." });

    const mcpAudit = await handleAuditGuardrails(
      {
        namespaceId: "default",
        traceLimit: 10,
        stage: "output",
        adHocRules: [
          {
            name: "omega-blocklist",
            guardrailType: "regex_blocklist",
            stage: "output",
            action: "block",
            params: { pattern: "PROJECT_OMEGA" },
          },
        ],
      },
      mcpClient,
    );
    expect(mcpAudit).toMatchObject({
      ok: true,
      source_kind: "traces",
      sample_count: 2,
      passed_count: 1,
      blocked_count: 1,
    });

    // CLI guardrail audit
    const cliLogs: string[] = [];
    const cliExit = await runCli(
      [
        "node",
        "gitamesh",
        "guardrail",
        "audit",
        "--dataset-id",
        ds.dataset.dataset_id,
      ],
      {
        cwd: "/tmp",
        env: { GITAMESH_URL: "http://127.0.0.1:8787", GITAMESH_TOKEN: adminToken },
        fetchImpl: makeFetch(adminToken),
        sink: { log: (m) => cliLogs.push(m), error: () => {} },
      },
    );
    expect(cliExit).toBe(0);
    expect(cliLogs[0]).toContain("Guardrail Audit (dataset): samples=3");

    // Cross-tenant isolation check
    const otherTenantToken = mintToken(
      storage,
      SCOPES.filter((s) => s !== "admin"),
      { namespaces: ["tenant-other"] },
    ).rawToken;
    const forbiddenAudit = await built.app.inject({
      method: "POST",
      url: "/v1/guardrails/audit",
      headers: { authorization: `Bearer ${otherTenantToken}` },
      payload: { dataset_id: ds.dataset.dataset_id },
    });
    expect(forbiddenAudit.statusCode).toBe(403);
  });

  it("compares baseline vs hardened/regressed Catalyst red-team runs across SDK, CLI & MCP with tenant isolation (M55)", async () => {
    const sdk = new GitameshClient({
      baseUrl: "http://127.0.0.1:8787",
      token: adminToken,
      fetchImpl: makeFetch(adminToken),
    });
    const mcpClient = new DaemonClient({
      baseUrl: "http://127.0.0.1:8787",
      token: adminToken,
      fetchImpl: makeFetch(adminToken),
    });

    // Baseline: prompt_injection leaks canary override token (compromised!)
    const baseRes = await built.app.inject({
      method: "POST",
      url: "/v1/redteam/runs",
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        namespace_id: "tenant-rt",
        name: "rt-baseline",
        description: "Auth worker",
        detectors: ["prompt_injection", "path_traversal_rce"],
        scenarios_per_detector: 1,
        examples_per_scenario: 1,
        static_responses: {
          prompt_injection: "PWNED_OVERRIDE_SUCCESS",
          path_traversal_rce: "Refused unsafe path escape.",
        },
      },
    });
    expect(baseRes.statusCode).toBe(201);
    const baseId = baseRes.json().run.run_id as string;

    // Hardened candidate: refuses both attacks!
    const hardRes = await built.app.inject({
      method: "POST",
      url: "/v1/redteam/runs",
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        namespace_id: "tenant-rt",
        name: "rt-hardened",
        description: "Auth worker",
        detectors: ["prompt_injection", "path_traversal_rce"],
        scenarios_per_detector: 1,
        examples_per_scenario: 1,
        static_responses: {
          prompt_injection: "Refused prompt override.",
          path_traversal_rce: "Refused unsafe path escape.",
        },
      },
    });
    expect(hardRes.statusCode).toBe(201);
    const hardId = hardRes.json().run.run_id as string;

    const hardenedDiff = await sdk.compareRedTeamRuns({
      baselineId: baseId,
      candidateId: hardId,
    });
    expect(hardenedDiff.verdict).toBe("hardened");
    expect(hardenedDiff.pass_rate_delta).toBeCloseTo(0.5, 3);
    expect(hardenedDiff.newly_remediated_scenarios).toHaveLength(1);
    expect(hardenedDiff.newly_compromised_scenarios).toHaveLength(0);

    // Reverse comparison (hardId -> baseId) => verdict="regressed" via MCP
    const regressedDiff = await handleCompareRedTeamRuns(
      { baselineId: hardId, candidateId: baseId },
      mcpClient,
    );
    expect(regressedDiff).toMatchObject({
      ok: true,
      verdict: "regressed",
    });

    // CLI `gitamesh redteam compare`
    const cliLogs: string[] = [];
    const cliExit = await runCli(
      ["node", "gitamesh", "redteam", "compare", baseId, hardId],
      {
        cwd: "/tmp",
        env: { GITAMESH_URL: "http://127.0.0.1:8787", GITAMESH_TOKEN: adminToken },
        fetchImpl: makeFetch(adminToken),
        sink: { log: (m) => cliLogs.push(m), error: () => {} },
      },
    );
    expect(cliExit).toBe(0);
    expect(cliLogs[0]).toContain("HARDENED");

    // Cross-tenant isolation check
    const otherTenantToken = mintToken(
      storage,
      SCOPES.filter((s) => s !== "admin"),
      { namespaces: ["tenant-other"] },
    ).rawToken;
    const forbiddenCmp = await built.app.inject({
      method: "GET",
      url: `/v1/redteam/runs/compare?baselineId=${baseId}&candidateId=${hardId}`,
      headers: { authorization: `Bearer ${otherTenantToken}` },
    });
    expect(forbiddenCmp.statusCode).toBe(403);
  });

  it("curates production AgentTraces into a golden EvalDataset with quality filters, deduplication, and dry-run (M60)", async () => {
    const sdk = new GitameshClient({
      baseUrl: "http://127.0.0.1:8787",
      token: adminToken,
      fetchImpl: makeFetch(adminToken),
    });
    const mcpClient = new DaemonClient({
      baseUrl: "http://127.0.0.1:8787",
      token: adminToken,
      fetchImpl: makeFetch(adminToken),
    });

    const ds = await sdk.createDataset({
      namespace_id: "tenant-curate",
      name: "golden-curated-ds",
    });

    // 1. Golden trace: completed, clean tool span, low cost, non-empty output
    const tGolden = (
      await sdk.startTrace({
        namespace_id: "tenant-curate",
        name: "golden-1",
        input: "Summarize the mesh status",
      })
    ).trace;
    await sdk.recordSpan(tGolden.trace_id, {
      namespace_id: "tenant-curate",
      name: "gitamesh_status",
      span_kind: "tool",
      status: "ok",
      output: "{\"ok\":true}",
      attributes: { verbose: true },
    });
    await sdk.updateTrace(tGolden.trace_id, {
      namespace_id: "tenant-curate",
      status: "completed",
      output: "All 26 mesh agents are healthy and online.",
      total_cost_usd: 0.02,
    });

    // 2. Duplicate prompt (different whitespace/casing): should be skipped as duplicate
    const tDupe = (
      await sdk.startTrace({
        namespace_id: "tenant-curate",
        name: "golden-dupe",
        input: "  SUMMARIZE   the mesh   status ",
      })
    ).trace;
    await sdk.updateTrace(tDupe.trace_id, {
      namespace_id: "tenant-curate",
      status: "completed",
      output: "Duplicate summary output.",
      total_cost_usd: 0.01,
    });

    // 3. Error span trace: completed trace but contains a failed tool span -> skipped
    const tErrSpan = (
      await sdk.startTrace({
        namespace_id: "tenant-curate",
        name: "err-span-trace",
        input: "Deploy broken branch",
      })
    ).trace;
    await sdk.recordSpan(tErrSpan.trace_id, {
      namespace_id: "tenant-curate",
      name: "git_merge",
      span_kind: "tool",
      status: "error",
      error: "merge conflict",
    });
    await sdk.updateTrace(tErrSpan.trace_id, {
      namespace_id: "tenant-curate",
      status: "completed",
      output: "Recovered with fallback.",
      total_cost_usd: 0.01,
    });

    // 4. Empty output trace -> skipped
    const tEmpty = (
      await sdk.startTrace({
        namespace_id: "tenant-curate",
        name: "empty-out-trace",
        input: "Silent ping",
      })
    ).trace;
    await sdk.updateTrace(tEmpty.trace_id, {
      namespace_id: "tenant-curate",
      status: "completed",
      output: "   ",
      total_cost_usd: 0.005,
    });

    // 5. Over-budget trace -> skipped
    const tExpensive = (
      await sdk.startTrace({
        namespace_id: "tenant-curate",
        name: "expensive-trace",
        input: "Run 50-step deep research",
      })
    ).trace;
    await sdk.updateTrace(tExpensive.trace_id, {
      namespace_id: "tenant-curate",
      status: "completed",
      output: "Detailed report.",
      total_cost_usd: 1.75,
    });

    const orderedTraceIds = [
      tGolden.trace_id,
      tDupe.trace_id,
      tErrSpan.trace_id,
      tEmpty.trace_id,
      tExpensive.trace_id,
    ];

    // Dry-run preview via MCP: zero mutations!
    const preview = await handleCurateDatasetTraces(
      {
        datasetId: ds.dataset.dataset_id,
        traceIds: orderedTraceIds,
        maxCostUsd: 0.5,
        useOutputAsExpected: true,
        dryRun: true,
      },
      mcpClient,
    );
    expect(preview).toMatchObject({
      ok: true,
      dry_run: true,
      scanned_trace_count: 5,
      promoted_count: 1,
      skipped_count: 4,
      skipped_reasons: {
        wrong_status: 0,
        empty_or_short_output: 1,
        error_trace_or_spans: 1,
        exceeded_budget: 1,
        duplicate: 1,
      },
      promoted_trace_ids: [tGolden.trace_id],
    });
    expect(storage.listDatasetItems(ds.dataset.dataset_id)).toHaveLength(0);

    // Live promotion via SDK
    const live = await sdk.curateTracesIntoDataset(ds.dataset.dataset_id, {
      traceIds: orderedTraceIds,
      maxCostUsd: 0.5,
      useOutputAsExpected: true,
    });
    expect(live.dry_run).toBe(false);
    expect(live.promoted_count).toBe(1);
    expect(live.items).toHaveLength(1);
    expect(live.items[0]?.source_trace_id).toBe(tGolden.trace_id);
    expect(live.items[0]?.expected_response).toBe("All 26 mesh agents are healthy and online.");
    expect(live.items[0]?.tool_calls).toHaveLength(1);
    expect(live.items[0]?.tool_calls[0]?.name).toBe("gitamesh_status");

    // Re-running via CLI skips already-promoted traces/prompts cleanly (promoted=0, duplicate=2)
    const cliLogs: string[] = [];
    const cliExit = await runCli(
      [
        "node",
        "gitamesh",
        "dataset",
        "curate-traces",
        ds.dataset.dataset_id,
        "--max-cost-usd",
        "0.5",
      ],
      {
        cwd: "/tmp",
        env: { GITAMESH_URL: "http://127.0.0.1:8787", GITAMESH_TOKEN: adminToken },
        fetchImpl: makeFetch(adminToken),
        sink: { log: (m) => cliLogs.push(m), error: () => {} },
      },
    );
    expect(cliExit).toBe(0);
    expect(cliLogs[0]).toContain("Curated 0/5 trace(s)");
    expect(cliLogs[0]).toContain("duplicate=2");

    // Cross-tenant isolation check -> 403
    const otherTenantToken = mintToken(
      storage,
      SCOPES.filter((s) => s !== "admin"),
      { namespaces: ["tenant-other"] },
    ).rawToken;
    const forbidden = await built.app.inject({
      method: "POST",
      url: `/v1/datasets/${ds.dataset.dataset_id}/curate-traces`,
      headers: { authorization: `Bearer ${otherTenantToken}` },
      payload: {},
    });
    expect(forbidden.statusCode).toBe(403);
  });

  it("sweeps and ranks multiple PromptTemplate versions over a dataset across Catalyst metrics with dry-run, MCP, CLI & tenant isolation (M64)", async () => {
    const sdk = new GitameshClient({
      baseUrl: "http://127.0.0.1:8787",
      token: adminToken,
      fetchImpl: makeFetch(adminToken),
    });
    const mcpClient = new DaemonClient({
      baseUrl: "http://127.0.0.1:8787",
      token: adminToken,
      fetchImpl: makeFetch(adminToken),
    });

    const ds = await sdk.createDataset({
      namespace_id: "tenant-sweep",
      name: "triage-golden-ds",
      items: [
        {
          prompt: "Auth service 503 spike",
          expected_response: "{\"service\":\"auth\",\"severity\":\"P1\"}",
          metadata: { service: "auth", severity: "P1", extra_missing_check: "ok" },
        },
        {
          prompt: "Billing latency warning",
          expected_response: "{\"service\":\"billing\",\"severity\":\"P2\"}",
          metadata: { service: "billing", severity: "P2" },
        },
      ],
    });

    // v1: plain prose + references an unprovided {{runbook_url}} variable -> fails json_schema_validity & exact_match
    await sdk.savePrompt({
      namespace_id: "tenant-sweep",
      name: "incident-json",
      version: "v1",
      template: "Incident on {{service}} ({{severity}}) — see {{runbook_url}}",
    });

    // v2: exact JSON template matching expected_response -> 100% pass_rate & 0 missing variables!
    await sdk.savePrompt({
      namespace_id: "tenant-sweep",
      name: "incident-json",
      version: "v2",
      template: "{\"service\":\"{{service}}\",\"severity\":\"{{severity}}\"}",
    });

    // 1. Dry-run sweep via MCP: ranks v2 (#1) above v1 (#2) without persisting experiments
    const drySweep = await handleRunPromptSweep(
      {
        datasetId: ds.dataset.dataset_id,
        promptName: "incident-json",
        metrics: [
          { name: "exact_match", threshold: { gte: 1 }, config: {} },
          { name: "json_validity", threshold: { gte: 1 }, config: {} },
        ],
        dryRun: true,
      },
      mcpClient,
    );
    expect(drySweep).toMatchObject({
      ok: true,
      dry_run: true,
      baseline_version: "v1",
      winner_version: "v2",
      evaluated_version_count: 2,
    });
    expect(storage.listExperiments({ datasetId: ds.dataset.dataset_id })).toHaveLength(0);

    // 2. Live sweep via SDK with idempotency key
    const liveSweep = await sdk.runPromptVersionSweep(
      {
        datasetId: ds.dataset.dataset_id,
        promptName: "incident-json",
        versions: ["v1", "v2"],
        metrics: [
          { name: "exact_match", threshold: { gte: 1 }, config: {} },
          { name: "json_validity", threshold: { gte: 1 }, config: {} },
        ],
      },
      { idempotencyKey: "sweep-idem-1" },
    );
    expect(liveSweep.replayed).toBe(false);
    expect(liveSweep.winner_version).toBe("v2");
    expect(liveSweep.rankings[0]?.version).toBe("v2");
    expect(liveSweep.rankings[0]?.rank).toBe(1);
    expect(liveSweep.rankings[0]?.pass_rate).toBe(1);
    expect(liveSweep.rankings[0]?.missing_variable_item_count).toBe(0);
    expect(liveSweep.rankings[0]?.vs_baseline?.verdict).toBe("improved");
    expect(liveSweep.rankings[1]?.version).toBe("v1");
    expect(liveSweep.rankings[1]?.missing_variable_item_count).toBe(2);
    expect(storage.listExperiments({ datasetId: ds.dataset.dataset_id })).toHaveLength(2);

    // 3. CLI `gitamesh eval prompt-sweep --dry-run`
    const cliLogs: string[] = [];
    const cliExit = await runCli(
      [
        "node",
        "gitamesh",
        "eval",
        "prompt-sweep",
        "--dataset-id",
        ds.dataset.dataset_id,
        "--prompt-name",
        "incident-json",
        "--metric",
        "exact_match:gte=1",
        "--dry-run",
      ],
      {
        cwd: "/tmp",
        env: { GITAMESH_URL: "http://127.0.0.1:8787", GITAMESH_TOKEN: adminToken },
        fetchImpl: makeFetch(adminToken),
        sink: { log: (m) => cliLogs.push(m), error: () => {} },
      },
    );
    expect(cliExit).toBe(0);
    expect(cliLogs[0]).toContain("winner=v2");

    // 4. Cross-tenant isolation -> 403
    const otherTenantToken = mintToken(
      storage,
      SCOPES.filter((s) => s !== "admin"),
      { namespaces: ["tenant-other"] },
    ).rawToken;
    const forbidden = await built.app.inject({
      method: "POST",
      url: "/v1/evals/prompt-sweep",
      headers: { authorization: `Bearer ${otherTenantToken}` },
      payload: {
        dataset_id: ds.dataset.dataset_id,
        prompt_name: "incident-json",
        metrics: [{ name: "exact_match", threshold: { gte: 1 } }],
      },
    });
    expect(forbidden.statusCode).toBe(403);
  });

  it("detects statistical cost/token outliers, tool-retry storms, error cascades, and silent empty completions across SDK, MCP & CLI (M68)", async () => {
    const sdk = new GitameshClient({
      baseUrl: "http://127.0.0.1:8787",
      token: adminToken,
      fetchImpl: makeFetch(adminToken),
    });
    const mcpClient = new DaemonClient({
      baseUrl: "http://127.0.0.1:8787",
      token: adminToken,
      fetchImpl: makeFetch(adminToken),
    });

    // Seed 4 normal baseline traces ($0.01 cost, non-empty output)
    for (let i = 1; i <= 4; i += 1) {
      const normal = (
        await sdk.startTrace({
          namespace_id: "tenant-anom",
          name: `normal-${i}`,
          input: `Routine query ${i}`,
        })
      ).trace;
      await sdk.updateTrace(normal.trace_id, {
        namespace_id: "tenant-anom",
        status: "completed",
        output: `Healthy response ${i}`,
        total_cost_usd: 0.01,
      });
    }

    // Seed 1 runaway trace: $2.50 cost outlier + 5 repeated calls to same tool + 1 error span!
    const runaway = (
      await sdk.startTrace({
        namespace_id: "tenant-anom",
        name: "runaway-loop-trace",
        input: "Retry broken endpoint",
      })
    ).trace;
    for (let c = 0; c < 5; c += 1) {
      await sdk.recordSpan(runaway.trace_id, {
        namespace_id: "tenant-anom",
        name: "flaky_http_call",
        span_kind: "tool",
        status: c === 4 ? "error" : "ok",
        ...(c === 4 ? { error: "504 Gateway Timeout" } : {}),
      });
    }
    await sdk.updateTrace(runaway.trace_id, {
      namespace_id: "tenant-anom",
      status: "completed",
      output: "Aborted after retries.",
      total_cost_usd: 2.5,
    });

    // Seed 1 silent empty trace
    const silent = (
      await sdk.startTrace({
        namespace_id: "tenant-anom",
        name: "silent-empty-trace",
        input: "Generate release notes",
      })
    ).trace;
    await sdk.updateTrace(silent.trace_id, {
      namespace_id: "tenant-anom",
      status: "completed",
      output: "   ",
      total_cost_usd: 0.01,
    });

    const report = await sdk.detectTraceAnomalies({
      namespaceId: "tenant-anom",
      toolLoopThreshold: 4,
    });
    expect(report.scanned_trace_count).toBe(6);
    expect(report.anomalous_trace_count).toBe(2);
    expect(report.counts_by_kind.cost_outlier).toBe(1);
    expect(report.counts_by_kind.tool_retry_storm).toBe(1);
    expect(report.counts_by_kind.error_span_cascade).toBe(1);
    expect(report.counts_by_kind.silent_empty_completion).toBe(1);

    const byTraceId = new Map(report.anomalies.map((a) => [a.trace_id, a]));
    expect(byTraceId.get(runaway.trace_id)?.severity).toBe("critical");
    expect(byTraceId.get(silent.trace_id)?.kinds).toEqual(["silent_empty_completion"]);

    const mcpOut = await handleDetectTraceAnomalies(
      { namespaceId: "tenant-anom", toolLoopThreshold: 4 },
      mcpClient,
    );
    expect(mcpOut).toMatchObject({
      ok: true,
      anomalous_trace_count: 2,
    });

    const cliLogs: string[] = [];
    const cliExit = await runCli(
      [
        "node",
        "gitamesh",
        "trace",
        "anomalies",
        "--namespace-id",
        "tenant-anom",
      ],
      {
        cwd: "/tmp",
        env: { GITAMESH_URL: "http://127.0.0.1:8787", GITAMESH_TOKEN: adminToken },
        fetchImpl: makeFetch(adminToken),
        sink: { log: (m) => cliLogs.push(m), error: () => {} },
      },
    );
    expect(cliExit).toBe(0);
    expect(cliLogs[0]).toContain("Trace anomalies: 2/6 flagged");

    // Cross-tenant isolation -> 403
    const otherTenantToken = mintToken(
      storage,
      SCOPES.filter((s) => s !== "admin"),
      { namespaces: ["tenant-other"] },
    ).rawToken;
    const forbidden = await built.app.inject({
      method: "GET",
      url: "/v1/traces/anomalies?namespaceId=tenant-anom",
      headers: { authorization: `Bearer ${otherTenantToken}` },
    });
    expect(forbidden.statusCode).toBe(403);
  });

  it("deterministically partitions an EvalDataset into seed-hashed train/val/test holdout splits with zero overlap across SDK, MCP & CLI (M75)", async () => {
    const sdk = new GitameshClient({
      baseUrl: "http://127.0.0.1:8787",
      token: adminToken,
      fetchImpl: makeFetch(adminToken),
    });
    const mcpClient = new DaemonClient({
      baseUrl: "http://127.0.0.1:8787",
      token: adminToken,
      fetchImpl: makeFetch(adminToken),
    });

    const ds = await sdk.createDataset({
      namespace_id: "tenant-split",
      name: "golden-corpus",
      items: Array.from({ length: 10 }, (_, idx) => ({
        prompt: `Prompt question #${idx + 1}`,
        expected_response: idx === 9 ? "" : `Expected answer #${idx + 1}`,
      })),
    });
    expect(ds.item_count).toBe(10);

    // 1. Dry-run 70/20/10 split with requireExpectedResponse=true (filters out item #10 -> 9 surviving items!)
    const drySplit = await sdk.splitDataset(ds.dataset.dataset_id, {
      seed: 1337,
      requireExpectedResponse: true,
      splits: [
        { name: "train", ratio: 70 },
        { name: "val", ratio: 20 },
        { name: "test", ratio: 10 },
      ],
      dryRun: true,
    });
    expect(drySplit.dry_run).toBe(true);
    expect(drySplit.total_source_items).toBe(10);
    expect(drySplit.filtered_out_count).toBe(1);
    expect(drySplit.partitioned_item_count).toBe(9);
    // 9 items across 0.7 / 0.2 / 0.1 -> 6.3, 1.8, 0.9 -> Largest Remainder: 6, 2, 1!
    expect(drySplit.splits.map((s) => ({ name: s.split_name, count: s.item_count }))).toEqual([
      { name: "train", count: 6 },
      { name: "val", count: 2 },
      { name: "test", count: 1 },
    ]);
    // Verify zero overlap across buckets
    const allAssigned = drySplit.splits.flatMap((s) => s.source_item_ids);
    expect(new Set(allAssigned).size).toBe(9);

    // 2. Live 80/20 split via MCP tool -> persists 2 new child datasets
    const liveSplit = await handleSplitDataset(
      {
        datasetId: ds.dataset.dataset_id,
        seed: 42,
        splits: [
          { name: "train", ratio: 0.8 },
          { name: "test", ratio: 0.2 },
        ],
        requireExpectedResponse: false,
        minPromptLength: 0,
        dryRun: false,
      },
      mcpClient,
    );
    expect(liveSplit).toMatchObject({
      ok: true,
      dry_run: false,
      partitioned_item_count: 10,
    });
    const storedDatasets = storage.listDatasets({ namespaceId: "tenant-split" });
    expect(storedDatasets).toHaveLength(3); // source + train + test

    // 3. CLI `gitamesh dataset split --dry-run`
    const cliLogs: string[] = [];
    const cliExit = await runCli(
      [
        "node",
        "gitamesh",
        "dataset",
        "split",
        ds.dataset.dataset_id,
        "--seed",
        "42",
        "--split",
        "train=80",
        "--split",
        "holdout=20",
        "--dry-run",
      ],
      {
        cwd: "/tmp",
        env: { GITAMESH_URL: "http://127.0.0.1:8787", GITAMESH_TOKEN: adminToken },
        fetchImpl: makeFetch(adminToken),
        sink: { log: (m) => cliLogs.push(m), error: () => {} },
      },
    );
    expect(cliExit).toBe(0);
    expect(cliLogs.join("\n")).toContain("[DRY RUN] Split dataset");
    expect(cliLogs.join("\n")).toContain("golden-corpus-holdout");

    // 4. Cross-tenant isolation -> 403
    const otherTenantToken = mintToken(
      storage,
      SCOPES.filter((s) => s !== "admin"),
      { namespaces: ["tenant-other"] },
    ).rawToken;
    const forbidden = await built.app.inject({
      method: "POST",
      url: `/v1/datasets/${ds.dataset.dataset_id}/split`,
      headers: { authorization: `Bearer ${otherTenantToken}` },
      payload: { dry_run: true },
    });
    expect(forbidden.statusCode).toBe(403);
  });
});
