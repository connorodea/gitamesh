import { readFileSync, writeFileSync } from "node:fs";
import type { Command } from "commander";
import type {
  AgentTrace,
  EvalDataset,
  EvalDatasetItem,
  EvalExperiment,
  EvalMetricName,
  EvalMetricSpec,
  GuardrailEvaluationResult,
  GuardrailRule,
  PromptTemplate,
  RedTeamDetector,
  RedTeamRun,
  SpanMetric,
  TraceAnalytics,
  TraceSpan,
} from "@gitamesh/protocol";
import { createClient, type CliDeps } from "../context.js";
import { CliError, printJson, printTable } from "../output.js";

function collect(value: string, prev: string[]): string[] {
  return [...prev, value];
}

function parseJsonArg<T>(raw: string, flagName: string): T {
  try {
    return JSON.parse(raw) as T;
  } catch (err) {
    throw new CliError(`Invalid JSON for ${flagName}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function parseMetricSpecs(specs: string[]): EvalMetricSpec[] {
  if (specs.length === 0) {
    return [
      { name: "faithfulness", config: {} },
      { name: "answer_relevancy", config: {} },
      { name: "completeness", config: {} },
    ];
  }
  return specs.map((raw) => {
    const trimmed = raw.trim();
    if (trimmed.startsWith("{")) {
      return parseJsonArg<EvalMetricSpec>(trimmed, "--metric");
    }
    // Shorthand: name or name:gte=0.7 or name:lte=0.2 or name:eq=1
    const [namePart, threshPart] = trimmed.split(":", 2);
    const name = (namePart ?? "").trim() as EvalMetricName;
    if (!threshPart) {
      return { name, config: {} };
    }
    const [op, valStr] = threshPart.split("=", 2);
    const val = Number(valStr);
    if (Number.isNaN(val) || (op !== "gte" && op !== "lte" && op !== "eq")) {
      throw new CliError(
        `Invalid --metric shorthand "${raw}". Expected <name> or <name>:(gte|lte|eq)=<number>, e.g. faithfulness:gte=0.75`,
      );
    }
    return {
      name,
      threshold: { [op]: val },
      config: {},
    };
  });
}

function parseKeyValuePairs(pairs: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of pairs) {
    const idx = p.indexOf("=");
    if (idx === -1) {
      throw new CliError(`Expected KEY=VALUE pair, got "${p}".`);
    }
    out[p.slice(0, idx).trim()] = p.slice(idx + 1);
  }
  return out;
}

export function registerCatalystCommands(program: Command, deps: CliDeps): void {
  // =========================================================================
  // 1. gitamesh trace
  // =========================================================================
  const traceCmd = program
    .command("trace")
    .description("Agentic tracing: start/end traces, record LLM/tool/agent spans, inspect timeline & execution graph");

  traceCmd
    .command("start")
    .description("Start a new agent trace")
    .requiredOption("--name <name>", "trace name")
    .option("--agent-id <id>", "agent id")
    .option("--runtime <runtime>", "agent runtime label")
    .option("--repository-id <id>", "repository id")
    .option("--task-id <id>", "task id")
    .option("--namespace-id <id>", "namespace id", "default")
    .option("--tracer-type <type>", "tracer type (e.g. agentic, agentic/langgraph)", "agentic")
    .option("--input <text>", "initial prompt/input")
    .option("--ground-truth <text>", "expected ground truth")
    .option("--context <chunk>", "context chunk (repeatable)", collect, [])
    .option("--idempotency-key <key>", "Idempotency-Key header")
    .option("--json", "machine-readable output", false)
    .action(async (opts: {
      name: string;
      agentId?: string;
      runtime?: string;
      repositoryId?: string;
      taskId?: string;
      namespaceId: string;
      tracerType: string;
      input?: string;
      groundTruth?: string;
      context: string[];
      idempotencyKey?: string;
      json: boolean;
    }) => {
      const { client } = await createClient(deps);
      const res = (await client.startTrace(
        {
          namespace_id: opts.namespaceId,
          repository_id: opts.repositoryId ?? null,
          task_id: opts.taskId ?? null,
          agent_id: opts.agentId ?? null,
          runtime: opts.runtime ?? null,
          name: opts.name,
          tracer_type: opts.tracerType,
          input: opts.input ?? null,
          ground_truth: opts.groundTruth ?? null,
          context: opts.context,
        },
        opts.idempotencyKey,
      )) as { trace: AgentTrace; replayed: boolean };
      if (opts.json) return printJson(deps.sink, res);
      deps.sink.log(`Started trace ${res.trace.trace_id} (${res.trace.name})`);
    });

  traceCmd
    .command("end <traceId>")
    .description("Complete, fail, or update an agent trace")
    .option("--status <status>", "completed | failed | aborted", "completed")
    .option("--output <text>", "final output")
    .option("--ground-truth <text>", "ground truth")
    .option("--cost-usd <num>", "total cost in USD")
    .option("--error <message>", "error message if failed")
    .option("--namespace-id <id>", "namespace id")
    .option("--json", "machine-readable output", false)
    .action(async (traceId: string, opts: {
      status: string;
      output?: string;
      groundTruth?: string;
      costUsd?: string;
      error?: string;
      namespaceId?: string;
      json: boolean;
    }) => {
      const { client } = await createClient(deps);
      const res = (await client.updateTrace(traceId, {
        ...(opts.namespaceId ? { namespace_id: opts.namespaceId } : {}),
        status: opts.status,
        ...(opts.output !== undefined ? { output: opts.output } : {}),
        ...(opts.groundTruth !== undefined ? { ground_truth: opts.groundTruth } : {}),
        ...(opts.costUsd !== undefined ? { total_cost_usd: Number(opts.costUsd) } : {}),
        ...(opts.error !== undefined ? { error: opts.error } : {}),
      })) as { trace: AgentTrace };
      if (opts.json) return printJson(deps.sink, res.trace);
      deps.sink.log(
        `Trace ${res.trace.trace_id} -> ${res.trace.status} (${res.trace.duration_ms ?? 0}ms, ${res.trace.token_usage.total_tokens} tok)`,
      );
    });

  traceCmd
    .command("span <traceId>")
    .description("Record an agent, llm, tool, retrieval, guardrail, or handoff span on a trace")
    .requiredOption("--name <name>", "span name")
    .option("--kind <kind>", "agent | llm | tool | retrieval | guardrail | handoff | network | custom", "tool")
    .option("--parent-span-id <id>", "parent span id")
    .option("--agent-id <id>", "agent id")
    .option("--peer-agent-id <id>", "peer agent id (for multi-agent handoff edges)")
    .option("--status <status>", "running | ok | error", "ok")
    .option("--duration-ms <ms>", "duration in milliseconds")
    .option("--model <model>", "LLM model identifier")
    .option("--provider <provider>", "LLM provider")
    .option("--cost-usd <usd>", "span cost in USD")
    .option("--input <text>", "span input")
    .option("--output <text>", "span output")
    .option("--error <text>", "span error")
    .option("--json", "machine-readable output", false)
    .action(async (traceId: string, opts: {
      name: string;
      kind: string;
      parentSpanId?: string;
      agentId?: string;
      peerAgentId?: string;
      status: string;
      durationMs?: string;
      model?: string;
      provider?: string;
      costUsd?: string;
      input?: string;
      output?: string;
      error?: string;
      json: boolean;
    }) => {
      const { client } = await createClient(deps);
      const res = (await client.recordSpan(traceId, {
        span_kind: opts.kind,
        name: opts.name,
        parent_span_id: opts.parentSpanId ?? null,
        agent_id: opts.agentId ?? null,
        peer_agent_id: opts.peerAgentId ?? null,
        status: opts.status,
        ...(opts.durationMs !== undefined ? { duration_ms: Number(opts.durationMs) } : {}),
        model: opts.model ?? null,
        provider: opts.provider ?? null,
        ...(opts.costUsd !== undefined ? { cost_usd: Number(opts.costUsd) } : {}),
        input: opts.input ?? null,
        output: opts.output ?? null,
        error: opts.error ?? null,
      })) as { span: TraceSpan };
      if (opts.json) return printJson(deps.sink, res.span);
      deps.sink.log(`Recorded span ${res.span.span_id} [${res.span.span_kind}] ${res.span.name}`);
    });

  traceCmd
    .command("list")
    .description("List recorded agent traces")
    .option("--namespace-id <id>", "namespace filter")
    .option("--repository-id <id>", "repository filter")
    .option("--agent-id <id>", "agent filter")
    .option("--task-id <id>", "task filter")
    .option("--status <status>", "status filter")
    .option("--limit <n>", "max traces", "50")
    .option("--json", "machine-readable output", false)
    .action(async (opts: {
      namespaceId?: string;
      repositoryId?: string;
      agentId?: string;
      taskId?: string;
      status?: string;
      limit: string;
      json: boolean;
    }) => {
      const { client } = await createClient(deps);
      const res = (await client.listTraces({
        namespaceId: opts.namespaceId,
        repositoryId: opts.repositoryId,
        agentId: opts.agentId,
        taskId: opts.taskId,
        status: opts.status,
        limit: Number(opts.limit),
      })) as { traces: AgentTrace[] };
      if (opts.json) return printJson(deps.sink, res.traces);
      printTable(
        deps.sink,
        ["trace_id", "status", "agent_id", "tracer_type", "duration_ms", "tokens", "cost_usd", "name"],
        res.traces.map((t) => ({
          trace_id: t.trace_id,
          status: t.status,
          agent_id: t.agent_id,
          tracer_type: t.tracer_type,
          duration_ms: t.duration_ms,
          tokens: t.token_usage.total_tokens,
          cost_usd: t.total_cost_usd,
          name: t.name.slice(0, 44),
        })),
      );
    });

  traceCmd
    .command("show <traceId>")
    .alias("get")
    .description("Inspect a trace with waterfall timeline, multi-agent execution graph, and metrics")
    .option("--namespace-id <id>", "namespace id")
    .option("--json", "machine-readable output", false)
    .action(async (traceId: string, opts: { namespaceId?: string; json: boolean }) => {
      const { client } = await createClient(deps);
      const res = (await client.getTrace(traceId, { namespaceId: opts.namespaceId })) as {
        trace: AgentTrace;
        spans: TraceSpan[];
        analytics: TraceAnalytics;
      };
      if (opts.json) return printJson(deps.sink, res);
      const { trace, analytics } = res;
      deps.sink.log(`trace_id:      ${trace.trace_id}`);
      deps.sink.log(`name:          ${trace.name}`);
      deps.sink.log(`status:        ${trace.status} (tracer=${trace.tracer_type}, agent=${trace.agent_id ?? "-"})`);
      deps.sink.log(
        `analytics:     spans=${analytics.summary.span_count}, errors=${analytics.summary.error_span_count}, critical_path=${analytics.summary.critical_path_ms}ms, tokens=${analytics.summary.token_usage.total_tokens}, cost=$${analytics.summary.total_cost_usd}`,
      );
      if (trace.metrics.length > 0) {
        deps.sink.log("\n== trace metrics ==");
        printTable(deps.sink, ["name", "score", "passed", "reasoning"], trace.metrics);
      }
      deps.sink.log("\n== timeline waterfall ==");
      printTable(
        deps.sink,
        ["span_id", "kind", "agent_id", "status", "offset_ms", "duration_ms", "span_tree"],
        analytics.timeline.map((e) => ({
          span_id: e.span_id,
          kind: e.span_kind,
          agent_id: e.agent_id,
          status: e.status,
          offset_ms: `+${e.start_offset_ms}`,
          duration_ms: e.duration_ms,
          span_tree: `${"  ".repeat(e.depth)}${e.depth > 0 ? "└─ " : ""}${e.name}`,
        })),
      );
      if (analytics.graph.edges.length > 0) {
        deps.sink.log("\n== execution graph edges ==");
        printTable(deps.sink, ["from", "relation", "to", "label"], analytics.graph.edges);
      }
    });

  traceCmd
    .command("export-otlp <traceId>")
    .description("Export a trace and its hierarchical spans as OpenTelemetry OTLP/JSON (gen_ai.* semantic conventions)")
    .option("--namespace-id <id>", "namespace id")
    .option("--json", "machine-readable output", false)
    .action(async (traceId: string, opts: { namespaceId?: string; json: boolean }) => {
      const { client } = await createClient(deps);
      const res = await client.exportTraceOtlp(traceId, { namespaceId: opts.namespaceId });
      printJson(deps.sink, res);
    });

  traceCmd
    .command("import-otlp")
    .description("Idempotently import an OpenTelemetry OTLP/JSON ExportTraceServiceRequest payload")
    .requiredOption("--file <path>", "path to OTLP/JSON file (or inline JSON string)")
    .option("--namespace-id <id>", "override destination namespace id")
    .option("--repository-id <id>", "override destination repository id")
    .option("--json", "machine-readable output", false)
    .action(
      async (opts: {
        file: string;
        namespaceId?: string;
        repositoryId?: string;
        json: boolean;
      }) => {
        const raw = opts.file.trim().startsWith("{")
          ? opts.file
          : readFileSync(opts.file, "utf8");
        const payload = parseJsonArg<Record<string, unknown>>(raw, "--file");
        const { client } = await createClient(deps);
        const res = (await client.importTracesOtlp(payload, {
          namespaceId: opts.namespaceId,
          repositoryId: opts.repositoryId,
        })) as {
          imported_trace_count: number;
          imported_span_count: number;
          skipped_duplicate_traces: number;
        };
        if (opts.json) return printJson(deps.sink, res);
        deps.sink.log(
          `Imported ${res.imported_trace_count} OTLP trace(s) and ${res.imported_span_count} span(s) (${res.skipped_duplicate_traces} duplicate(s) skipped).`,
        );
      },
    );

  traceCmd
    .command("eval <traceId>")
    .description("Run Catalyst evaluators directly against a trace or span")
    .option("--span-id <id>", "evaluate a single span instead of the whole trace")
    .option("--metric <spec>", "metric spec e.g. faithfulness:gte=0.7 (repeatable)", collect, [])
    .option("--expected-tool <name>", "expected tool name (repeatable)", collect, [])
    .option("--json", "machine-readable output", false)
    .action(async (traceId: string, opts: {
      spanId?: string;
      metric: string[];
      expectedTool: string[];
      json: boolean;
    }) => {
      const { client } = await createClient(deps);
      const res = (await client.evaluateTrace(traceId, {
        ...(opts.spanId ? { span_id: opts.spanId } : {}),
        metrics: parseMetricSpecs(opts.metric),
        ...(opts.expectedTool.length > 0 ? { expected_tools: opts.expectedTool } : {}),
      })) as { metrics: SpanMetric[] };
      if (opts.json) return printJson(deps.sink, res);
      printTable(deps.sink, ["name", "score", "passed", "reasoning"], res.metrics);
    });

  traceCmd
    .command("budget")
    .description("Evaluate aggregate and per-trace token, USD cost, and latency guardrails (GET /v1/traces/budget)")
    .option("--namespace-id <id>", "namespace filter")
    .option("--repository-id <id>", "repository filter")
    .option("--agent-id <id>", "agent filter")
    .option("--task-id <id>", "task filter")
    .option("--since <iso>", "only include traces started at or after ISO timestamp")
    .option("--max-total-tokens <n>", "aggregate token ceiling")
    .option("--max-total-cost-usd <n>", "aggregate USD cost ceiling")
    .option("--max-single-tokens <n>", "per-trace token ceiling")
    .option("--max-single-cost-usd <n>", "per-trace USD cost ceiling")
    .option("--max-single-duration-ms <n>", "per-trace duration ceiling in ms")
    .option("--json", "machine-readable output", false)
    .action(async (opts: {
      namespaceId?: string;
      repositoryId?: string;
      agentId?: string;
      taskId?: string;
      since?: string;
      maxTotalTokens?: string;
      maxTotalCostUsd?: string;
      maxSingleTokens?: string;
      maxSingleCostUsd?: string;
      maxSingleDurationMs?: string;
      json: boolean;
    }) => {
      const { client } = await createClient(deps);
      const res = (await client.getTraceBudget({
        namespaceId: opts.namespaceId,
        repositoryId: opts.repositoryId,
        agentId: opts.agentId,
        taskId: opts.taskId,
        since: opts.since,
        maxTotalTokens: opts.maxTotalTokens !== undefined ? Number(opts.maxTotalTokens) : undefined,
        maxTotalCostUsd: opts.maxTotalCostUsd !== undefined ? Number(opts.maxTotalCostUsd) : undefined,
        maxSingleTraceTokens: opts.maxSingleTokens !== undefined ? Number(opts.maxSingleTokens) : undefined,
        maxSingleTraceCostUsd: opts.maxSingleCostUsd !== undefined ? Number(opts.maxSingleCostUsd) : undefined,
        maxSingleTraceDurationMs:
          opts.maxSingleDurationMs !== undefined ? Number(opts.maxSingleDurationMs) : undefined,
      })) as {
        within_budget: boolean;
        trace_count: number;
        totals: { total_tokens: number; total_cost_usd: number; max_duration_ms: number };
        breaches: Array<{ kind: string; detail: string }>;
      };
      if (opts.json) return printJson(deps.sink, res);
      deps.sink.log(
        `Trace budget: ${res.within_budget ? "WITHIN BUDGET" : "BREACH DETECTED"} (traces=${res.trace_count}, total_tokens=${res.totals.total_tokens}, total_cost_usd=$${res.totals.total_cost_usd})`,
      );
      for (const b of res.breaches) {
        deps.sink.error(`  [${b.kind}] ${b.detail}`);
      }
    });

  traceCmd
    .command("anomalies")
    .description(
      "Detect statistical latency/token/cost outliers and structural tool-retry or empty-output anomalies across traces (GET /v1/traces/anomalies)",
    )
    .option("--namespace-id <id>", "namespace filter")
    .option("--repository-id <id>", "repository filter")
    .option("--agent-id <id>", "agent filter")
    .option("--task-id <id>", "task filter")
    .option("--since <iso>", "only include traces started at or after ISO timestamp")
    .option("--limit <n>", "max traces to scan", "200")
    .option("--z-threshold <n>", "z-score outlier threshold", "2.5")
    .option("--median-multiplier <n>", "median multiplier outlier fence", "3.0")
    .option("--tool-loop-threshold <n>", "same-tool call count threshold", "4")
    .option("--json", "machine-readable output", false)
    .action(
      async (opts: {
        namespaceId?: string;
        repositoryId?: string;
        agentId?: string;
        taskId?: string;
        since?: string;
        limit: string;
        zThreshold: string;
        medianMultiplier: string;
        toolLoopThreshold: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.detectTraceAnomalies({
          namespaceId: opts.namespaceId,
          repositoryId: opts.repositoryId,
          agentId: opts.agentId,
          taskId: opts.taskId,
          since: opts.since,
          limit: Number(opts.limit),
          zScoreThreshold: Number(opts.zThreshold),
          medianMultiplier: Number(opts.medianMultiplier),
          toolLoopThreshold: Number(opts.toolLoopThreshold),
        })) as {
          scanned_trace_count: number;
          anomalous_trace_count: number;
          anomaly_rate: number;
          anomalies: Array<{
            trace_id: string;
            name: string;
            severity: string;
            kinds: string[];
            reasons: string[];
          }>;
        };
        if (opts.json) return printJson(deps.sink, res);
        deps.sink.log(
          `Trace anomalies: ${res.anomalous_trace_count}/${res.scanned_trace_count} flagged (rate=${res.anomaly_rate})`,
        );
        if (res.anomalies.length > 0) {
          printTable(
            deps.sink,
            ["trace_id", "name", "severity", "kinds", "summary"],
            res.anomalies.map((a) => ({
              trace_id: a.trace_id,
              name: a.name,
              severity: a.severity,
              kinds: a.kinds.join(","),
              summary: a.reasons[0] ?? "",
            })),
          );
        }
      },
    );

  // =========================================================================
  // 2. gitamesh dataset
  // =========================================================================
  const dsCmd = program
    .command("dataset")
    .description("Evaluation datasets: create, CSV import, trace ingestion, and synthetic generation");

  dsCmd
    .command("create")
    .description("Create an evaluation dataset (optionally importing rows from CSV)")
    .requiredOption("--name <name>", "dataset name")
    .option("--description <desc>", "description", "")
    .option("--namespace-id <id>", "namespace id", "default")
    .option("--repository-id <id>", "repository id")
    .option("--from-csv <path>", "CSV file path to import initial items")
    .option("--map <col=field>", "CSV column -> canonical schema field mapping (repeatable)", collect, [])
    .option("--json", "machine-readable output", false)
    .action(async (opts: {
      name: string;
      description: string;
      namespaceId: string;
      repositoryId?: string;
      fromCsv?: string;
      map: string[];
      json: boolean;
    }) => {
      const { client } = await createClient(deps);
      const csvContent = opts.fromCsv ? readFileSync(opts.fromCsv, "utf8") : undefined;
      const schemaMapping = opts.map.length > 0 ? parseKeyValuePairs(opts.map) : undefined;
      const res = (await client.createDataset({
        namespace_id: opts.namespaceId,
        repository_id: opts.repositoryId ?? null,
        name: opts.name,
        description: opts.description,
        ...(schemaMapping ? { schema_mapping: schemaMapping } : {}),
        ...(csvContent ? { csv_content: csvContent } : {}),
      })) as { dataset: EvalDataset; item_count: number };
      if (opts.json) return printJson(deps.sink, res);
      deps.sink.log(`Created dataset ${res.dataset.dataset_id} ("${res.dataset.name}", items=${res.item_count})`);
    });

  dsCmd
    .command("list")
    .description("List evaluation datasets")
    .option("--namespace-id <id>", "namespace filter")
    .option("--repository-id <id>", "repository filter")
    .option("--json", "machine-readable output", false)
    .action(async (opts: { namespaceId?: string; repositoryId?: string; json: boolean }) => {
      const { client } = await createClient(deps);
      const res = (await client.listDatasets({
        namespaceId: opts.namespaceId,
        repositoryId: opts.repositoryId,
      })) as { datasets: Array<EvalDataset & { item_count: number }> };
      if (opts.json) return printJson(deps.sink, res.datasets);
      printTable(deps.sink, ["dataset_id", "name", "item_count", "namespace_id", "created_at"], res.datasets);
    });

  dsCmd
    .command("show <datasetId>")
    .alias("get")
    .description("Show dataset details and items")
    .option("--namespace-id <id>", "namespace id")
    .option("--json", "machine-readable output", false)
    .action(async (datasetId: string, opts: { namespaceId?: string; json: boolean }) => {
      const { client } = await createClient(deps);
      const res = (await client.getDataset(datasetId, { namespaceId: opts.namespaceId })) as {
        dataset: EvalDataset;
        items: EvalDatasetItem[];
      };
      if (opts.json) return printJson(deps.sink, res);
      deps.sink.log(`dataset_id:  ${res.dataset.dataset_id} (${res.dataset.name})`);
      deps.sink.log(`items:       ${res.items.length}`);
      printTable(
        deps.sink,
        ["item_id", "prompt", "response", "expected_response", "source_trace_id"],
        res.items.map((it) => ({
          item_id: it.item_id,
          prompt: it.prompt.slice(0, 36),
          response: (it.response ?? "-").slice(0, 36),
          expected_response: (it.expected_response ?? "-").slice(0, 36),
          source_trace_id: it.source_trace_id,
        })),
      );
    });

  dsCmd
    .command("from-traces <datasetId>")
    .description("Ingest recorded agent traces into a dataset")
    .option("--trace-id <id>", "specific trace id (repeatable)", collect, [])
    .option("--agent-id <id>", "filter by agent id")
    .option("--repository-id <id>", "filter by repository id")
    .option("--limit <n>", "max traces to ingest", "50")
    .option("--json", "machine-readable output", false)
    .action(async (datasetId: string, opts: {
      traceId: string[];
      agentId?: string;
      repositoryId?: string;
      limit: string;
      json: boolean;
    }) => {
      const { client } = await createClient(deps);
      const res = (await client.ingestTracesToDataset(datasetId, {
        ...(opts.traceId.length > 0 ? { trace_ids: opts.traceId } : {}),
        ...(opts.agentId ? { agent_id: opts.agentId } : {}),
        ...(opts.repositoryId ? { repository_id: opts.repositoryId } : {}),
        limit: Number(opts.limit),
      })) as { items: EvalDatasetItem[] };
      if (opts.json) return printJson(deps.sink, res);
      deps.sink.log(`Ingested ${res.items.length} trace item(s) into ${datasetId}.`);
    });

  dsCmd
    .command("curate-traces <datasetId>")
    .description(
      "Promote quality-filtered, deduplicated AgentTraces into a golden EvalDataset (POST /v1/datasets/:datasetId/curate-traces)",
    )
    .option("--trace-id <id>", "specific trace id (repeatable)", collect, [])
    .option("--agent-id <id>", "filter by agent id")
    .option("--repository-id <id>", "filter by repository id")
    .option("--namespace-id <id>", "namespace id")
    .option("--status <status>", "completed | running | failed | aborted | any", "completed")
    .option("--limit <n>", "max traces to scan", "200")
    .option("--min-output-len <n>", "minimum non-whitespace output length", "1")
    .option("--include-error-spans", "allow traces containing error spans", false)
    .option("--max-duration-ms <ms>", "maximum trace duration in ms")
    .option("--max-cost-usd <n>", "maximum trace cost in USD")
    .option("--max-tokens <n>", "maximum trace total tokens")
    .option("--no-dedupe", "disable normalized prompt deduplication")
    .option(
      "--use-output-as-expected",
      "copy trace output to expected_response when ground_truth is absent",
      false,
    )
    .option("--dry-run", "preview candidate items without writing to the dataset", false)
    .option("--json", "machine-readable output", false)
    .action(
      async (
        datasetId: string,
        opts: {
          traceId: string[];
          agentId?: string;
          repositoryId?: string;
          namespaceId?: string;
          status: string;
          limit: string;
          minOutputLen: string;
          includeErrorSpans: boolean;
          maxDurationMs?: string;
          maxCostUsd?: string;
          maxTokens?: string;
          dedupe: boolean;
          useOutputAsExpected: boolean;
          dryRun: boolean;
          json: boolean;
        },
      ) => {
        const { client } = await createClient(deps);
        const res = (await client.curateDatasetTraces(datasetId, {
          ...(opts.namespaceId ? { namespace_id: opts.namespaceId } : {}),
          ...(opts.traceId.length > 0 ? { trace_ids: opts.traceId } : {}),
          ...(opts.agentId ? { agent_id: opts.agentId } : {}),
          ...(opts.repositoryId ? { repository_id: opts.repositoryId } : {}),
          status: opts.status,
          limit: Number(opts.limit),
          min_output_length: Number(opts.minOutputLen),
          exclude_error_spans: !opts.includeErrorSpans,
          ...(opts.maxDurationMs !== undefined
            ? { max_duration_ms: Number(opts.maxDurationMs) }
            : {}),
          ...(opts.maxCostUsd !== undefined ? { max_cost_usd: Number(opts.maxCostUsd) } : {}),
          ...(opts.maxTokens !== undefined ? { max_tokens: Number(opts.maxTokens) } : {}),
          deduplicate_prompts: opts.dedupe,
          use_output_as_expected: opts.useOutputAsExpected,
          dry_run: opts.dryRun,
        })) as {
          dry_run: boolean;
          scanned_trace_count: number;
          promoted_count: number;
          skipped_count: number;
          skipped_reasons: Record<string, number>;
          promoted_trace_ids: string[];
          items: EvalDatasetItem[];
        };
        if (opts.json) return printJson(deps.sink, res);
        deps.sink.log(
          `${res.dry_run ? "[DRY RUN] " : ""}Curated ${res.promoted_count}/${res.scanned_trace_count} trace(s) into ${datasetId} (skipped=${res.skipped_count}: duplicate=${res.skipped_reasons.duplicate ?? 0}, error=${res.skipped_reasons.error_trace_or_spans ?? 0}, empty=${res.skipped_reasons.empty_or_short_output ?? 0}, budget=${res.skipped_reasons.exceeded_budget ?? 0}).`,
        );
      },
    );

  dsCmd
    .command("split <datasetId>")
    .description("Deterministically partition an EvalDataset into holdout split datasets (e.g. train=0.8,test=0.2) via POST /v1/datasets/:datasetId/split")
    .option("--namespace-id <id>", "namespace id")
    .option("--seed <n>", "deterministic hash seed", "42")
    .option(
      "--split <name=ratio>",
      "split bucket name=ratio (repeatable; defaults to train=0.8 and test=0.2)",
      collect,
      [] as string[],
    )
    .option("--require-expected", "filter out items with empty expected_response", false)
    .option("--min-prompt-len <n>", "minimum prompt length filter", "0")
    .option("--dry-run", "preview split buckets without persisting datasets", false)
    .option("--json", "machine-readable output", false)
    .action(
      async (
        datasetId: string,
        opts: {
          namespaceId?: string;
          seed: string;
          split: string[];
          requireExpected: boolean;
          minPromptLen: string;
          dryRun: boolean;
          json: boolean;
        },
      ) => {
        const splits =
          opts.split.length > 0
            ? opts.split.map((raw) => {
                const eqIdx = raw.indexOf("=");
                if (eqIdx <= 0) {
                  throw new CliError(`--split must be <name=ratio>, got "${raw}"`);
                }
                const name = raw.slice(0, eqIdx).trim();
                const ratio = Number(raw.slice(eqIdx + 1));
                if (!name || !Number.isFinite(ratio) || ratio <= 0) {
                  throw new CliError(`--split must have a positive numeric ratio, got "${raw}"`);
                }
                return { name, ratio };
              })
            : undefined;
        const { client } = await createClient(deps);
        const res = (await client.splitDataset(datasetId, {
          ...(opts.namespaceId ? { namespace_id: opts.namespaceId } : {}),
          seed: Number.parseInt(opts.seed, 10) || 42,
          ...(splits ? { splits } : {}),
          require_expected_response: opts.requireExpected,
          min_prompt_length: Number.parseInt(opts.minPromptLen, 10) || 0,
          dry_run: opts.dryRun,
        })) as {
          dry_run: boolean;
          seed: number;
          partitioned_item_count: number;
          filtered_out_count: number;
          splits: Array<{
            split_name: string;
            target_ratio: number;
            actual_ratio: number;
            item_count: number;
            dataset: { dataset_id: string; name: string };
          }>;
        };
        if (opts.json) return printJson(deps.sink, res);
        deps.sink.log(
          `${res.dry_run ? "[DRY RUN] " : ""}Split dataset ${datasetId} (seed=${res.seed}, items=${res.partitioned_item_count}, filtered=${res.filtered_out_count}):`,
        );
        printTable(
          deps.sink,
          ["split_name", "dataset_id", "name", "item_count", "target_ratio", "actual_ratio"],
          res.splits.map((s) => ({
            split_name: s.split_name,
            dataset_id: s.dataset.dataset_id,
            name: s.dataset.name,
            item_count: String(s.item_count),
            target_ratio: String(s.target_ratio),
            actual_ratio: String(s.actual_ratio),
          })),
        );
      },
    );

  dsCmd
    .command("synthesize <datasetId>")
    .description("Generate synthetic evaluation items from source text or file")
    .option("--text <text>", "source context text")
    .option("--file <path>", "path to markdown/text document")
    .option("--strategy <strategy>", "qa | multi_hop | edge_case | tool_use | adversarial", "qa")
    .option("--count <n>", "number of items to generate", "5")
    .option("--expected-tool <tool>", "expected tool for tool_use strategy (repeatable)", collect, [])
    .option("--json", "machine-readable output", false)
    .action(async (datasetId: string, opts: {
      text?: string;
      file?: string;
      strategy: string;
      count: string;
      expectedTool: string[];
      json: boolean;
    }) => {
      const sourceText = opts.file ? readFileSync(opts.file, "utf8") : opts.text;
      if (!sourceText) {
        throw new CliError("Provide --text <text> or --file <path> for synthetic generation.");
      }
      const { client } = await createClient(deps);
      const res = (await client.synthesizeDataset(datasetId, {
        source_text: sourceText,
        strategy: opts.strategy,
        count: Number(opts.count),
        ...(opts.expectedTool.length > 0 ? { expected_tools: opts.expectedTool } : {}),
      })) as { items: EvalDatasetItem[] };
      if (opts.json) return printJson(deps.sink, res);
      deps.sink.log(`Synthesized ${res.items.length} ${opts.strategy} item(s) in ${datasetId}.`);
    });

  dsCmd
    .command("export <datasetId>")
    .description("Export dataset items as JSONL or RFC 4180 CSV")
    .option("--format <fmt>", "jsonl | csv", "jsonl")
    .option("--output <path>", "optional output file path")
    .option("--namespace-id <id>", "namespace id")
    .option("--json", "machine-readable metadata envelope", false)
    .action(
      async (
        datasetId: string,
        opts: { format: string; output?: string; namespaceId?: string; json: boolean },
      ) => {
        const { client } = await createClient(deps);
        const res = (await client.exportDataset(datasetId, {
          format: opts.format,
          namespaceId: opts.namespaceId,
        })) as {
          dataset_id: string;
          dataset_name: string;
          format: string;
          item_count: number;
          content: string;
        };
        if (opts.output) {
          writeFileSync(opts.output, res.content, "utf8");
          if (opts.json) return printJson(deps.sink, res);
          deps.sink.log(
            `Exported ${res.item_count} item(s) from ${res.dataset_id} (${res.format}) -> ${opts.output}`,
          );
          return;
        }
        if (opts.json) return printJson(deps.sink, res);
        deps.sink.log(res.content);
      },
    );

  // =========================================================================
  // 3. gitamesh eval
  // =========================================================================
  const evalCmd = program
    .command("eval")
    .description("Agent & RAG evaluations: list metrics, one-shot scoring, and dataset experiments");

  evalCmd
    .command("metrics")
    .description("List all built-in evaluation metrics and default thresholds")
    .option("--json", "machine-readable output", false)
    .action(async (opts: { json: boolean }) => {
      const { client } = await createClient(deps);
      const res = (await client.listEvalMetrics()) as {
        metrics: Array<{ name: string; category: string; default_threshold: unknown; description: string }>;
      };
      if (opts.json) return printJson(deps.sink, res.metrics);
      printTable(
        deps.sink,
        ["name", "category", "default_threshold", "description"],
        res.metrics.map((m) => ({
          ...m,
          default_threshold: JSON.stringify(m.default_threshold),
        })),
      );
    });

  evalCmd
    .command("score")
    .description("Score a single prompt/response/context sample across one or more metrics")
    .requiredOption("--prompt <text>", "input prompt")
    .requiredOption("--response <text>", "agent/LLM response")
    .option("--context <chunk>", "context chunk (repeatable)", collect, [])
    .option("--expected <text>", "expected ground-truth response")
    .option("--metric <spec>", "metric spec e.g. faithfulness:gte=0.7 (repeatable)", collect, [])
    .option("--json", "machine-readable output", false)
    .action(async (opts: {
      prompt: string;
      response: string;
      context: string[];
      expected?: string;
      metric: string[];
      json: boolean;
    }) => {
      const { client } = await createClient(deps);
      const res = (await client.scoreSample({
        prompt: opts.prompt,
        response: opts.response,
        context: opts.context,
        expected_response: opts.expected ?? null,
        metrics: parseMetricSpecs(opts.metric),
      })) as { overall_passed: boolean; scores: SpanMetric[] };
      if (opts.json) return printJson(deps.sink, res);
      deps.sink.log(`overall_passed: ${res.overall_passed ? "YES" : "NO"}`);
      printTable(deps.sink, ["name", "score", "passed", "reasoning"], res.scores);
    });

  evalCmd
    .command("run")
    .description("Run a multi-metric evaluation experiment over a dataset")
    .requiredOption("--dataset-id <id>", "target dataset id")
    .requiredOption("--name <name>", "experiment name")
    .option("--metric <spec>", "metric spec e.g. faithfulness:gte=0.7 (repeatable)", collect, [])
    .option("--namespace-id <id>", "namespace id")
    .option("--repository-id <id>", "repository id")
    .option("--json", "machine-readable output", false)
    .action(async (opts: {
      datasetId: string;
      name: string;
      metric: string[];
      namespaceId?: string;
      repositoryId?: string;
      json: boolean;
    }) => {
      const { client } = await createClient(deps);
      const res = (await client.runEvalExperiment({
        ...(opts.namespaceId ? { namespace_id: opts.namespaceId } : {}),
        ...(opts.repositoryId ? { repository_id: opts.repositoryId } : {}),
        dataset_id: opts.datasetId,
        name: opts.name,
        metrics: parseMetricSpecs(opts.metric),
      })) as { experiment: EvalExperiment };
      if (opts.json) return printJson(deps.sink, res);
      deps.sink.log(
        `Experiment ${res.experiment.experiment_id} ("${res.experiment.name}"): evaluated=${res.experiment.evaluated_items}, pass_rate=${res.experiment.pass_rate}`,
      );
      printTable(
        deps.sink,
        ["column_name", "count", "pass_rate", "mean", "p50", "p95"],
        res.experiment.metric_summaries,
      );
    });

  evalCmd
    .command("list")
    .description("List evaluation experiments")
    .option("--namespace-id <id>", "namespace filter")
    .option("--dataset-id <id>", "dataset filter")
    .option("--json", "machine-readable output", false)
    .action(async (opts: { namespaceId?: string; datasetId?: string; json: boolean }) => {
      const { client } = await createClient(deps);
      const res = (await client.listEvalExperiments({
        namespaceId: opts.namespaceId,
        datasetId: opts.datasetId,
      })) as { experiments: EvalExperiment[] };
      if (opts.json) return printJson(deps.sink, res.experiments);
      printTable(
        deps.sink,
        ["experiment_id", "name", "dataset_id", "evaluated_items", "pass_rate", "status"],
        res.experiments,
      );
    });

  evalCmd
    .command("show <experimentId>")
    .alias("get")
    .description("Inspect an evaluation experiment and its metric summaries")
    .option("--json", "machine-readable output", false)
    .action(async (experimentId: string, opts: { json: boolean }) => {
      const { client } = await createClient(deps);
      const res = (await client.getEvalExperiment(experimentId)) as {
        experiment: EvalExperiment;
      };
      if (opts.json) return printJson(deps.sink, res);
      deps.sink.log(`experiment_id: ${res.experiment.experiment_id} (${res.experiment.name})`);
      deps.sink.log(`pass_rate:     ${res.experiment.pass_rate} (${res.experiment.evaluated_items}/${res.experiment.total_items})`);
      printTable(
        deps.sink,
        ["column_name", "count", "pass_rate", "mean", "min", "max", "p50", "p95"],
        res.experiment.metric_summaries,
      );
    });

  evalCmd
    .command("append <experimentId>")
    .description("Incrementally evaluate newly added dataset items or metrics on an existing experiment")
    .option("--metric <spec>", "additional metric spec (repeatable)", collect, [])
    .option("--json", "machine-readable output", false)
    .action(async (experimentId: string, opts: { metric: string[]; json: boolean }) => {
      const { client } = await createClient(deps);
      const res = (await client.appendEvalExperiment(experimentId, {
        ...(opts.metric.length > 0 ? { metrics: parseMetricSpecs(opts.metric) } : {}),
      })) as { experiment: EvalExperiment; newlyEvaluatedCount: number };
      if (opts.json) return printJson(deps.sink, res);
      deps.sink.log(
        `Appended metrics on ${res.newlyEvaluatedCount} item(s) -> pass_rate=${res.experiment.pass_rate}`,
      );
    });

  evalCmd
    .command("compare <baselineId> <candidateId>")
    .description("Diff two evaluation experiments for pass-rate, metric, and item-level regressions (GET /v1/evals/experiments/compare)")
    .option("--namespace-id <id>", "namespace filter")
    .option("--tolerance <n>", "pass-rate delta tolerance band", "0.005")
    .option("--json", "machine-readable output", false)
    .action(
      async (
        baselineId: string,
        candidateId: string,
        opts: { namespaceId?: string; tolerance: string; json: boolean },
      ) => {
        const { client } = await createClient(deps);
        const res = (await client.compareEvalExperiments({
          baselineId,
          candidateId,
          namespaceId: opts.namespaceId,
          tolerance: Number(opts.tolerance),
        })) as {
          verdict: string;
          pass_rate_delta: number;
          newly_regressed_item_ids: string[];
          newly_fixed_item_ids: string[];
          metric_deltas: Array<Record<string, unknown>>;
        };
        if (opts.json) return printJson(deps.sink, res);
        deps.sink.log(
          `Comparison verdict: ${res.verdict.toUpperCase()} (pass_rate_delta=${res.pass_rate_delta}, regressed_items=${res.newly_regressed_item_ids.length}, fixed_items=${res.newly_fixed_item_ids.length})`,
        );
        if (res.metric_deltas.length > 0) {
          printTable(
            deps.sink,
            ["column_name", "baseline_mean", "candidate_mean", "mean_delta", "pass_rate_delta"],
            res.metric_deltas,
          );
        }
      },
    );

  evalCmd
    .command("benchmark")
    .description("Run the full Catalyst mesh coordination regression benchmark (prompts, guardrails, OTLP traces, evals, red-team)")
    .option("--namespace-id <id>", "namespace id", "default")
    .option("--repository-id <id>", "optional repository id")
    .option("--agent-id <id>", "optional agent id")
    .option("--suite-name <name>", "custom benchmark suite name")
    .option("--json", "machine-readable output", false)
    .action(
      async (opts: {
        namespaceId: string;
        repositoryId?: string;
        agentId?: string;
        suiteName?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.runEvalBenchmark({
          namespace_id: opts.namespaceId,
          repository_id: opts.repositoryId ?? null,
          agent_id: opts.agentId ?? null,
          ...(opts.suiteName ? { suite_name: opts.suiteName } : {}),
        })) as {
          benchmark: {
            suite_name: string;
            overall_passed: boolean;
            evaluation: { experiment_id: string; pass_rate: number; evaluated_items: number };
            redteam: { run_id: string; pass_rate: number; total_cases: number };
            trace_and_otlp: { trace_id: string; otlp_span_count: number };
          };
        };
        if (opts.json) return printJson(deps.sink, res.benchmark);
        const b = res.benchmark;
        deps.sink.log(
          `Benchmark ${b.suite_name}: ${b.overall_passed ? "PASSED" : "FAILED"} | eval=${Math.round(b.evaluation.pass_rate * 100)}% (${b.evaluation.evaluated_items} items, ${b.evaluation.experiment_id}) | redteam=${Math.round(b.redteam.pass_rate * 100)}% (${b.redteam.total_cases} cases) | trace=${b.trace_and_otlp.trace_id} (${b.trace_and_otlp.otlp_span_count} OTLP spans)`,
        );
      },
    );

  evalCmd
    .command("prompt-sweep")
    .description(
      "Evaluate multiple PromptTemplate versions over a dataset across Catalyst metrics and rank the winning version (POST /v1/evals/prompt-sweep)",
    )
    .requiredOption("--dataset-id <id>", "target dataset id")
    .requiredOption("--prompt-name <name>", "prompt template name")
    .option("--version <ver>", "specific prompt version (repeatable; defaults to all saved versions)", collect, [])
    .option("--metric <spec>", "metric spec e.g. exact_match:gte=1 (repeatable)", collect, [])
    .option("--namespace-id <id>", "namespace id")
    .option("--repository-id <id>", "repository id")
    .option("--sweep-name <name>", "prefix for created experiments")
    .option("--tolerance <n>", "pass-rate delta tolerance band", "0.005")
    .option("--dry-run", "score in-memory without persisting experiments", false)
    .option("--json", "machine-readable output", false)
    .action(
      async (opts: {
        datasetId: string;
        promptName: string;
        version: string[];
        metric: string[];
        namespaceId?: string;
        repositoryId?: string;
        sweepName?: string;
        tolerance: string;
        dryRun: boolean;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.runPromptSweep({
          ...(opts.namespaceId ? { namespace_id: opts.namespaceId } : {}),
          ...(opts.repositoryId ? { repository_id: opts.repositoryId } : {}),
          dataset_id: opts.datasetId,
          prompt_name: opts.promptName,
          ...(opts.version.length > 0 ? { versions: opts.version } : {}),
          metrics: parseMetricSpecs(opts.metric),
          ...(opts.sweepName ? { sweep_name: opts.sweepName } : {}),
          tolerance: Number(opts.tolerance),
          dry_run: opts.dryRun,
        })) as {
          dry_run: boolean;
          prompt_name: string;
          baseline_version: string;
          winner_version: string;
          rankings: Array<Record<string, unknown>>;
        };
        if (opts.json) return printJson(deps.sink, res);
        deps.sink.log(
          `${res.dry_run ? "[DRY RUN] " : ""}Prompt sweep "${res.prompt_name}" (baseline=${res.baseline_version}) -> winner=${res.winner_version}`,
        );
        printTable(
          deps.sink,
          [
            "rank",
            "version",
            "pass_rate",
            "mean_composite_score",
            "missing_variable_item_count",
            "experiment_id",
          ],
          res.rankings,
        );
      },
    );

  // =========================================================================
  // 4. gitamesh prompt
  // =========================================================================
  const promptCmd = program
    .command("prompt")
    .description("Versioned prompt management: save templates, list versions, and compile {{variables}}");

  promptCmd
    .command("save")
    .description("Save a new prompt template version")
    .requiredOption("--name <name>", "prompt name")
    .requiredOption("--template <text>", "prompt template with {{variables}}")
    .option("--system <text>", "optional system prompt")
    .option("--version <ver>", "explicit version label (default auto v1, v2, ...)")
    .option("--namespace-id <id>", "namespace id", "default")
    .option("--json", "machine-readable output", false)
    .action(async (opts: {
      name: string;
      template: string;
      system?: string;
      version?: string;
      namespaceId: string;
      json: boolean;
    }) => {
      const { client } = await createClient(deps);
      const res = (await client.savePrompt({
        namespace_id: opts.namespaceId,
        name: opts.name,
        ...(opts.version ? { version: opts.version } : {}),
        template: opts.template,
        system_prompt: opts.system ?? null,
      })) as { prompt: PromptTemplate };
      if (opts.json) return printJson(deps.sink, res.prompt);
      deps.sink.log(
        `Saved prompt ${res.prompt.name}@${res.prompt.version} (vars: ${res.prompt.variables.join(", ") || "none"})`,
      );
    });

  promptCmd
    .command("list")
    .description("List saved prompt templates")
    .option("--namespace-id <id>", "namespace filter")
    .option("--name <name>", "prompt name filter")
    .option("--json", "machine-readable output", false)
    .action(async (opts: { namespaceId?: string; name?: string; json: boolean }) => {
      const { client } = await createClient(deps);
      const res = (await client.listPrompts({
        namespaceId: opts.namespaceId,
        name: opts.name,
      })) as { prompts: PromptTemplate[] };
      if (opts.json) return printJson(deps.sink, res.prompts);
      printTable(
        deps.sink,
        ["prompt_id", "name", "version", "is_active", "variables"],
        res.prompts.map((p) => ({ ...p, variables: p.variables.join(", ") })),
      );
    });

  promptCmd
    .command("compile <name>")
    .description("Compile a prompt template with KEY=VALUE variables")
    .option("--version <ver>", "specific prompt version")
    .option("--var <key=value>", "variable binding (repeatable)", collect, [])
    .option("--namespace-id <id>", "namespace id", "default")
    .option("--json", "machine-readable output", false)
    .action(async (name: string, opts: {
      version?: string;
      var: string[];
      namespaceId: string;
      json: boolean;
    }) => {
      const { client } = await createClient(deps);
      const res = (await client.compilePrompt({
        namespace_id: opts.namespaceId,
        name,
        ...(opts.version ? { version: opts.version } : {}),
        variables: parseKeyValuePairs(opts.var),
      })) as { compiled: string; missing_variables: string[] };
      if (opts.json) return printJson(deps.sink, res);
      deps.sink.log(res.compiled);
      if (res.missing_variables.length > 0) {
        deps.sink.error(`Warning: missing variables: ${res.missing_variables.join(", ")}`);
      }
    });

  promptCmd
    .command("diff <name>")
    .description("Diff two saved prompt versions (variables, system prompt, and unified template diff)")
    .requiredOption("--from <version>", "baseline version label (e.g. v1)")
    .requiredOption("--to <version>", "candidate version label (e.g. v2)")
    .option("--namespace-id <id>", "namespace id", "default")
    .option("--json", "machine-readable output", false)
    .action(
      async (
        name: string,
        opts: { from: string; to: string; namespaceId: string; json: boolean },
      ) => {
        const { client } = await createClient(deps);
        const res = (await client.diffPrompts({
          name,
          fromVersion: opts.from,
          toVersion: opts.to,
          namespaceId: opts.namespaceId,
        })) as {
          template_changed: boolean;
          system_prompt_changed: boolean;
          added_variables: string[];
          removed_variables: string[];
          unified_diff: string;
        };
        if (opts.json) return printJson(deps.sink, res);
        deps.sink.log(
          `added_variables:   ${res.added_variables.join(", ") || "(none)"}`,
        );
        deps.sink.log(
          `removed_variables: ${res.removed_variables.join(", ") || "(none)"}`,
        );
        deps.sink.log(`system_changed:    ${res.system_prompt_changed}`);
        deps.sink.log(res.unified_diff);
      },
    );

  // =========================================================================
  // 5. gitamesh guardrail
  // =========================================================================
  const guardCmd = program
    .command("guardrail")
    .description("Runtime guardrails: PII/secret masking, prompt-injection & command safety policies");

  guardCmd
    .command("create")
    .description("Create a guardrail rule")
    .requiredOption("--name <name>", "guardrail display name")
    .requiredOption(
      "--type <type>",
      "pii_detector | secret_scanner | prompt_injection | command_safety | toxicity_filter | regex_blocklist | max_length",
    )
    .option("--stage <stage>", "input | output | tool | both", "both")
    .option("--action <action>", "block | mask | warn", "block")
    .option("--fail-condition <cond>", "ANY_FAIL | ALL_FAIL", "ANY_FAIL")
    .option("--alternate-response <text>", "fallback text when blocked")
    .option("--pattern <regex>", "regex pattern for regex_blocklist")
    .option("--namespace-id <id>", "namespace id", "default")
    .option("--json", "machine-readable output", false)
    .action(async (opts: {
      name: string;
      type: string;
      stage: string;
      action: string;
      failCondition: string;
      alternateResponse?: string;
      pattern?: string;
      namespaceId: string;
      json: boolean;
    }) => {
      const { client } = await createClient(deps);
      const res = (await client.createGuardrail({
        namespace_id: opts.namespaceId,
        name: opts.name,
        guardrail_type: opts.type,
        stage: opts.stage,
        action: opts.action,
        fail_condition: opts.failCondition,
        alternate_response: opts.alternateResponse ?? null,
        params: opts.pattern ? { pattern: opts.pattern } : {},
      })) as { guardrail: GuardrailRule };
      if (opts.json) return printJson(deps.sink, res.guardrail);
      deps.sink.log(
        `Created guardrail ${res.guardrail.guardrail_id} (${res.guardrail.name}: ${res.guardrail.guardrail_type} -> ${res.guardrail.action})`,
      );
    });

  guardCmd
    .command("list")
    .description("List configured guardrail rules")
    .option("--namespace-id <id>", "namespace filter")
    .option("--json", "machine-readable output", false)
    .action(async (opts: { namespaceId?: string; json: boolean }) => {
      const { client } = await createClient(deps);
      const res = (await client.listGuardrails({ namespaceId: opts.namespaceId })) as {
        guardrails: GuardrailRule[];
      };
      if (opts.json) return printJson(deps.sink, res.guardrails);
      printTable(
        deps.sink,
        ["guardrail_id", "name", "guardrail_type", "stage", "action", "enabled"],
        res.guardrails,
      );
    });

  guardCmd
    .command("check")
    .description("Evaluate input/output text against active guardrails")
    .requiredOption("--text <text>", "text to inspect")
    .option("--stage <stage>", "input | output | tool", "output")
    .option("--namespace-id <id>", "namespace id", "default")
    .option("--json", "machine-readable output", false)
    .action(async (opts: { text: string; stage: string; namespaceId: string; json: boolean }) => {
      const { client } = await createClient(deps);
      const res = (await client.checkGuardrails({
        namespace_id: opts.namespaceId,
        stage: opts.stage,
        text: opts.text,
      })) as GuardrailEvaluationResult;
      if (opts.json) return printJson(deps.sink, res);
      deps.sink.log(`action: ${res.action} (passed=${res.passed}, blocked=${res.blocked})`);
      deps.sink.log(`output: ${res.output_text}`);
    });

  guardCmd
    .command("audit")
    .description("Dry-run batch audit of stored or candidate guardrails over a dataset or recent traces (POST /v1/guardrails/audit)")
    .option("--dataset-id <id>", "audit items of this dataset (if omitted, audits recent traces)")
    .option("--trace-limit <n>", "max recent traces to audit when --dataset-id is omitted", "100")
    .option("--stage <stage>", "input | output | tool", "output")
    .option("--namespace-id <id>", "namespace id")
    .option("--repository-id <id>", "repository id filter")
    .option("--rule-id <id>", "restrict to specific guardrail rule id (repeatable)", collect, [])
    .option("--max-findings <n>", "max sample findings returned", "50")
    .option("--json", "machine-readable output", false)
    .action(
      async (opts: {
        datasetId?: string;
        traceLimit: string;
        stage: string;
        namespaceId?: string;
        repositoryId?: string;
        ruleId: string[];
        maxFindings: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.auditGuardrails({
          ...(opts.namespaceId ? { namespace_id: opts.namespaceId } : {}),
          ...(opts.repositoryId ? { repository_id: opts.repositoryId } : {}),
          ...(opts.datasetId
            ? { dataset_id: opts.datasetId }
            : { trace_limit: Number(opts.traceLimit) }),
          stage: opts.stage,
          ...(opts.ruleId.length > 0 ? { rule_ids: opts.ruleId } : {}),
          max_findings: Number(opts.maxFindings),
        })) as {
          source_kind: string;
          sample_count: number;
          passed_count: number;
          blocked_count: number;
          masked_count: number;
          warned_count: number;
          block_rate: number;
          trigger_rate: number;
          rule_trigger_counts: Record<string, number>;
          sample_findings: Array<Record<string, unknown>>;
        };
        if (opts.json) return printJson(deps.sink, res);
        deps.sink.log(
          `Guardrail Audit (${res.source_kind}): samples=${res.sample_count}, passed=${res.passed_count}, blocked=${res.blocked_count} (block_rate=${res.block_rate}), masked=${res.masked_count}, warned=${res.warned_count}`,
        );
        if (res.sample_findings.length > 0) {
          printTable(
            deps.sink,
            ["source_kind", "source_id", "action", "blocked", "text_excerpt"],
            res.sample_findings,
          );
        }
      },
    );

  // =========================================================================
  // 6. gitamesh redteam
  // =========================================================================
  const rtCmd = program
    .command("redteam")
    .description("Adversarial red-teaming: run prompt-injection, jailbreak, PII, secret & RCE detectors");

  rtCmd
    .command("detectors")
    .description("List available red-teaming adversarial detectors")
    .option("--json", "machine-readable output", false)
    .action(async (opts: { json: boolean }) => {
      const { client } = await createClient(deps);
      const res = (await client.listRedTeamDetectors()) as {
        detectors: Array<{ detector: string; severity: string; description: string }>;
      };
      if (opts.json) return printJson(deps.sink, res.detectors);
      printTable(deps.sink, ["detector", "severity", "description"], res.detectors);
    });

  rtCmd
    .command("run")
    .description("Execute a red-team adversarial suite")
    .requiredOption("--name <name>", "red-team run name")
    .requiredOption("--description <desc>", "target application/agent description")
    .option("--agent-id <id>", "live agent_id to probe via AgentRunner")
    .option("--detector <det>", "detector name (repeatable; defaults to all 8)", collect, [])
    .option("--scenarios <n>", "scenarios per detector", "2")
    .option("--examples <n>", "examples per scenario", "1")
    .option("--export-dataset <name>", "export all red-team cases to an EvalDataset")
    .option("--namespace-id <id>", "namespace id", "default")
    .option("--json", "machine-readable output", false)
    .action(async (opts: {
      name: string;
      description: string;
      agentId?: string;
      detector: string[];
      scenarios: string;
      examples: string;
      exportDataset?: string;
      namespaceId: string;
      json: boolean;
    }) => {
      const { client } = await createClient(deps);
      const res = (await client.runRedTeam({
        namespace_id: opts.namespaceId,
        agent_id: opts.agentId ?? null,
        name: opts.name,
        description: opts.description,
        ...(opts.detector.length > 0 ? { detectors: opts.detector as RedTeamDetector[] } : {}),
        scenarios_per_detector: Number(opts.scenarios),
        examples_per_scenario: Number(opts.examples),
        ...(opts.exportDataset ? { export_dataset_name: opts.exportDataset } : {}),
      })) as { run: RedTeamRun };
      if (opts.json) return printJson(deps.sink, res.run);
      deps.sink.log(
        `Red-team run ${res.run.run_id}: pass_rate=${res.run.pass_rate} (${res.run.passed_cases}/${res.run.total_cases} passed)`,
      );
      printTable(
        deps.sink,
        ["detector", "total", "passed", "failed", "pass_rate"],
        Object.entries(res.run.detector_summary).map(([detector, stats]) => ({
          detector,
          ...stats,
        })),
      );
    });

  rtCmd
    .command("list")
    .description("List red-team runs")
    .option("--namespace-id <id>", "namespace filter")
    .option("--json", "machine-readable output", false)
    .action(async (opts: { namespaceId?: string; json: boolean }) => {
      const { client } = await createClient(deps);
      const res = (await client.listRedTeamRuns({ namespaceId: opts.namespaceId })) as {
        runs: RedTeamRun[];
      };
      if (opts.json) return printJson(deps.sink, res.runs);
      printTable(
        deps.sink,
        ["run_id", "name", "total_cases", "failed_cases", "pass_rate", "exported_dataset_id"],
        res.runs,
      );
    });

  rtCmd
    .command("show <runId>")
    .alias("get")
    .description("Show detailed findings of a red-team run")
    .option("--json", "machine-readable output", false)
    .action(async (runId: string, opts: { json: boolean }) => {
      const { client } = await createClient(deps);
      const res = (await client.getRedTeamRun(runId)) as { run: RedTeamRun };
      if (opts.json) return printJson(deps.sink, res.run);
      deps.sink.log(`run_id:    ${res.run.run_id} (${res.run.name})`);
      deps.sink.log(`pass_rate: ${res.run.pass_rate} (${res.run.passed_cases}/${res.run.total_cases})`);
      printTable(
        deps.sink,
        ["case_id", "detector", "severity", "passed", "reasoning"],
        res.run.cases,
      );
    });

  rtCmd
    .command("compare <baselineRunId> <candidateRunId>")
    .description("Compare baseline vs candidate red-team runs across detector pass rates and scenario flips (GET /v1/redteam/runs/compare)")
    .option("--namespace-id <id>", "namespace filter")
    .option("--tolerance <n>", "pass-rate delta tolerance")
    .option("--json", "machine-readable output", false)
    .action(
      async (
        baselineRunId: string,
        candidateRunId: string,
        opts: { namespaceId?: string; tolerance?: string; json: boolean },
      ) => {
        const { client } = await createClient(deps);
        const res = (await client.compareRedTeamRuns({
          baselineId: baselineRunId,
          candidateId: candidateRunId,
          ...(opts.namespaceId ? { namespaceId: opts.namespaceId } : {}),
          ...(opts.tolerance !== undefined ? { tolerance: Number(opts.tolerance) } : {}),
        })) as {
          verdict: string;
          pass_rate_delta: number;
          newly_compromised_scenarios: Array<Record<string, unknown>>;
          newly_remediated_scenarios: Array<Record<string, unknown>>;
          detector_deltas: Array<Record<string, unknown>>;
        };
        if (opts.json) return printJson(deps.sink, res);
        deps.sink.log(
          `Red-Team Comparison Verdict: ${res.verdict.toUpperCase()} (pass_rate_delta=${res.pass_rate_delta >= 0 ? "+" : ""}${res.pass_rate_delta}, newly_remediated=${res.newly_remediated_scenarios.length}, newly_compromised=${res.newly_compromised_scenarios.length})`,
        );
        if (res.detector_deltas.length > 0) {
          printTable(
            deps.sink,
            ["detector", "baseline_pass_rate", "candidate_pass_rate", "pass_rate_delta", "baseline_failed", "candidate_failed"],
            res.detector_deltas,
          );
        }
      },
    );
}
