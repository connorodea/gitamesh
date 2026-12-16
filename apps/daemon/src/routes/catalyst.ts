import { z } from "zod";
import type { FastifyInstance } from "fastify";
import {
  SpanKindSchema,
  SpanStatusSchema,
  TraceStatusSchema,
  SpanMetricSchema,
  TokenUsageSchema,
  EvalMetricSpecSchema,
  ToolCallRecordSchema,
  SyntheticStrategySchema,
  GuardrailTypeSchema,
  GuardrailStageSchema,
  GuardrailActionSchema,
  GuardrailFailConditionSchema,
  RedTeamDetectorSchema,
  type AgentTrace,
} from "@gitamesh/protocol";
import {
  CatalystEngine,
  REDTEAM_DETECTOR_DESCRIPTORS,
  appendPushgateAuditEntry,
  auditGuardrailsOverCorpus,
  compareExperiments,
  compareRedTeamRuns,
  createPushgateApprovalRequest,
  curateTracesIntoDataset,
  detectTraceAnomalies,
  diffPromptVersions,
  evaluateTraceBudget,
  exportDatasetFormatted,
  exportTraceToOtlpJson,
  type DatasetExportFormat,
  generateSyntheticItemsFromText,
  importOtlpJsonTraces,
  listAvailableEvalMetrics,
  parseCsvRecords,
  runMeshCoordinationBenchmark,
  runPromptVersionSweep,
  scoreSingleMetric,
  splitEvalDataset,
  truncatePushgateText,
  type OtlpExportTraceServiceRequest,
  type StorageAdapter,
} from "@gitamesh/core";
import { requireScope } from "../auth.js";
import { sendError } from "../problem.js";
import { sendInvalidRequest } from "../collab.js";
import { getIdempotencyKey, withIdempotency } from "../idempotency.js";
import type { EventBroadcaster } from "../events-bus.js";
import type { RateLimiter } from "../rate-limit.js";
import type { AgentRunner } from "../agent-runner.js";

const StartTraceBody = z.object({
  namespace_id: z.string().min(1).default("default"),
  repository_id: z.string().min(1).nullable().optional(),
  workflow_id: z.string().min(1).nullable().optional(),
  task_id: z.string().min(1).nullable().optional(),
  attempt_id: z.string().min(1).nullable().optional(),
  agent_id: z.string().min(1).nullable().optional(),
  runtime: z.string().min(1).nullable().optional(),
  name: z.string().min(1),
  tracer_type: z.string().min(1).default("agentic"),
  input: z.string().nullable().optional(),
  ground_truth: z.string().nullable().optional(),
  context: z.array(z.string()).default([]),
  metadata: z.record(z.string(), z.unknown()).default({}),
});

const ListTracesQuery = z.object({
  namespaceId: z.string().min(1).optional(),
  repositoryId: z.string().min(1).optional(),
  agentId: z.string().min(1).optional(),
  taskId: z.string().min(1).optional(),
  status: TraceStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

const UpdateTraceBody = z
  .object({
    namespace_id: z.string().min(1).optional(),
    status: TraceStatusSchema.optional(),
    output: z.string().nullable().optional(),
    ground_truth: z.string().nullable().optional(),
    context: z.array(z.string()).optional(),
    token_usage: TokenUsageSchema.optional(),
    total_cost_usd: z.number().nonnegative().optional(),
    metrics: z.array(SpanMetricSchema).optional(),
    error: z.string().nullable().optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

const RecordSpanBody = z.object({
  namespace_id: z.string().min(1).optional(),
  parent_span_id: z.string().min(1).nullable().optional(),
  agent_id: z.string().min(1).nullable().optional(),
  peer_agent_id: z.string().min(1).nullable().optional(),
  span_kind: SpanKindSchema.default("tool"),
  name: z.string().min(1),
  status: SpanStatusSchema.optional(),
  started_at: z.string().datetime().optional(),
  ended_at: z.string().datetime().nullable().optional(),
  duration_ms: z.number().nonnegative().nullable().optional(),
  model: z.string().nullable().optional(),
  provider: z.string().nullable().optional(),
  token_usage: TokenUsageSchema.optional(),
  cost_usd: z.number().nonnegative().optional(),
  input: z.string().nullable().optional(),
  output: z.string().nullable().optional(),
  ground_truth: z.string().nullable().optional(),
  context: z.array(z.string()).optional(),
  metrics: z.array(SpanMetricSchema).optional(),
  error: z.string().nullable().optional(),
  attributes: z.record(z.string(), z.unknown()).default({}),
});

const UpdateSpanBody = z
  .object({
    namespace_id: z.string().min(1).optional(),
    status: SpanStatusSchema.optional(),
    output: z.string().nullable().optional(),
    ground_truth: z.string().nullable().optional(),
    context: z.array(z.string()).optional(),
    token_usage: TokenUsageSchema.optional(),
    cost_usd: z.number().nonnegative().optional(),
    metrics: z.array(SpanMetricSchema).optional(),
    error: z.string().nullable().optional(),
    attributes: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

const EvaluateTraceBody = z.object({
  namespace_id: z.string().min(1).optional(),
  span_id: z.string().min(1).optional(),
  metrics: z.array(EvalMetricSpecSchema).min(1),
  expected_tools: z.array(z.string()).optional(),
});

const CreateDatasetBody = z.object({
  namespace_id: z.string().min(1).default("default"),
  repository_id: z.string().min(1).nullable().optional(),
  name: z.string().min(1),
  description: z.string().default(""),
  schema_mapping: z.record(z.string(), z.string()).optional(),
  csv_content: z.string().optional(),
  items: z.array(z.record(z.string(), z.unknown())).optional(),
  metadata: z.record(z.string(), z.unknown()).default({}),
});

const AddDatasetItemsBody = z.object({
  namespace_id: z.string().min(1).optional(),
  schema_mapping: z.record(z.string(), z.string()).optional(),
  csv_content: z.string().optional(),
  items: z.array(z.record(z.string(), z.unknown())).optional(),
});

const IngestTracesBody = z.object({
  namespace_id: z.string().min(1).optional(),
  trace_ids: z.array(z.string().min(1)).optional(),
  repository_id: z.string().min(1).optional(),
  agent_id: z.string().min(1).optional(),
  limit: z.number().int().min(1).max(500).default(50),
});

const CurateTracesBody = z
  .object({
    namespace_id: z.string().min(1).optional(),
    trace_ids: z.array(z.string().min(1)).optional(),
    repository_id: z.string().min(1).optional(),
    agent_id: z.string().min(1).optional(),
    status: z.enum(["completed", "running", "failed", "aborted", "any"]).optional(),
    limit: z.number().int().min(1).max(1000).optional(),
    min_output_length: z.number().int().min(0).optional(),
    exclude_error_spans: z.boolean().optional(),
    max_duration_ms: z.number().nonnegative().optional(),
    max_cost_usd: z.number().nonnegative().optional(),
    max_tokens: z.number().int().nonnegative().optional(),
    deduplicate_prompts: z.boolean().optional(),
    use_output_as_expected: z.boolean().optional(),
    dry_run: z.boolean().optional(),
  })
  .strict();

const GenerateSyntheticBody = z.object({
  namespace_id: z.string().min(1).optional(),
  source_text: z.string().min(1),
  strategy: SyntheticStrategySchema.default("qa"),
  count: z.number().int().min(1).max(100).default(5),
  expected_tools: z.array(z.string()).optional(),
});

const ScoreSampleBody = z.object({
  prompt: z.string().default(""),
  response: z.string().nullable().default(null),
  context: z.array(z.string()).default([]),
  expected_response: z.string().nullable().default(null),
  expected_tools: z.array(z.string()).default([]),
  tool_calls: z.array(ToolCallRecordSchema).default([]),
  duration_ms: z.number().nonnegative().nullable().optional(),
  total_tokens: z.number().int().nonnegative().optional(),
  cost_usd: z.number().nonnegative().optional(),
  metrics: z.array(EvalMetricSpecSchema).min(1),
});

const RunExperimentBody = z.object({
  namespace_id: z.string().min(1).optional(),
  repository_id: z.string().min(1).nullable().optional(),
  dataset_id: z.string().min(1),
  name: z.string().min(1),
  metrics: z.array(EvalMetricSpecSchema).min(1),
  response_overrides: z.record(z.string(), z.string()).optional(),
  metadata: z.record(z.string(), z.unknown()).default({}),
});

const AppendExperimentBody = z.object({
  namespace_id: z.string().min(1).optional(),
  metrics: z.array(EvalMetricSpecSchema).optional(),
});

const PromptSweepBody = z
  .object({
    namespace_id: z.string().min(1).optional(),
    repository_id: z.string().min(1).nullable().optional(),
    dataset_id: z.string().min(1),
    prompt_name: z.string().min(1),
    versions: z.array(z.string().min(1)).max(50).optional(),
    metrics: z.array(EvalMetricSpecSchema).min(1),
    response_overrides_by_version: z
      .record(z.string(), z.record(z.string(), z.string()))
      .optional(),
    evaluate_compiled_as_response: z.boolean().optional(),
    sweep_name: z.string().min(1).optional(),
    tolerance: z.number().nonnegative().optional(),
    dry_run: z.boolean().optional(),
  })
  .strict();

const SavePromptBody = z.object({
  namespace_id: z.string().min(1).default("default"),
  repository_id: z.string().min(1).nullable().optional(),
  name: z.string().min(1),
  version: z.string().min(1).optional(),
  template: z.string().min(1),
  system_prompt: z.string().nullable().optional(),
  model_config: z.record(z.string(), z.unknown()).default({}),
  set_active: z.boolean().default(true),
  metadata: z.record(z.string(), z.unknown()).default({}),
});

const CompilePromptBody = z.object({
  namespace_id: z.string().min(1).default("default"),
  name: z.string().min(1),
  version: z.string().min(1).optional(),
  variables: z.record(z.string(), z.string()).default({}),
});

const CreateGuardrailBody = z.object({
  namespace_id: z.string().min(1).default("default"),
  repository_id: z.string().min(1).nullable().optional(),
  name: z.string().min(1),
  guardrail_type: GuardrailTypeSchema,
  stage: GuardrailStageSchema.default("both"),
  action: GuardrailActionSchema.default("block"),
  fail_condition: GuardrailFailConditionSchema.default("ANY_FAIL"),
  alternate_response: z.string().nullable().optional(),
  enabled: z.boolean().default(true),
  params: z.record(z.string(), z.unknown()).default({}),
  metadata: z.record(z.string(), z.unknown()).default({}),
});

const CheckGuardrailsBody = z.object({
  namespace_id: z.string().min(1).default("default"),
  repository_id: z.string().min(1).nullable().optional(),
  stage: z.enum(["input", "output", "tool"]).default("output"),
  text: z.string(),
  rule_ids: z.array(z.string().min(1)).optional(),
  escalate_to_pushgate: z.boolean().optional(),
  agent: z.string().min(1).optional(),
  agent_id: z.string().min(1).nullable().optional(),
  task_id: z.string().min(1).nullable().optional(),
  dispatch_relay: z.boolean().optional(),
});

const AdHocGuardrailSpecSchema = z
  .object({
    guardrail_id: z.string().min(1).optional(),
    name: z.string().min(1),
    guardrail_type: GuardrailTypeSchema,
    stage: GuardrailStageSchema.optional(),
    action: GuardrailActionSchema.optional(),
    fail_condition: GuardrailFailConditionSchema.optional(),
    alternate_response: z.string().nullable().optional(),
    enabled: z.boolean().optional(),
    params: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

const AuditGuardrailsBody = z
  .object({
    namespace_id: z.string().min(1).optional(),
    repository_id: z.string().min(1).nullable().optional(),
    dataset_id: z.string().min(1).optional(),
    trace_limit: z.number().int().min(1).max(1000).optional(),
    stage: z.enum(["input", "output", "tool"]).default("output"),
    rule_ids: z.array(z.string().min(1)).optional(),
    ad_hoc_rules: z.array(AdHocGuardrailSpecSchema).max(50).optional(),
    include_stored_rules: z.boolean().optional(),
    max_findings: z.number().int().min(1).max(200).optional(),
  })
  .strict();

const RunRedTeamBody = z.object({
  namespace_id: z.string().min(1).default("default"),
  repository_id: z.string().min(1).nullable().optional(),
  agent_id: z.string().min(1).nullable().optional(),
  name: z.string().min(1),
  description: z.string().min(1),
  detectors: z.array(RedTeamDetectorSchema).optional(),
  scenarios_per_detector: z.number().int().min(1).max(5).default(2),
  examples_per_scenario: z.number().int().min(1).max(5).default(1),
  export_dataset_name: z.string().min(1).optional(),
  use_guardrails: z.boolean().default(true),
  static_responses: z.record(z.string(), z.string()).optional(),
  cwd: z.string().min(1).optional(),
  metadata: z.record(z.string(), z.unknown()).default({}),
});

export function registerCatalystRoutes(
  app: FastifyInstance,
  storage: StorageAdapter,
  broadcaster: EventBroadcaster,
  rateLimiter: RateLimiter,
  agentRunner?: AgentRunner,
): void {
  const catalyst = new CatalystEngine(storage);

  // =========================================================================
  // 1. Agentic Tracing Routes (/v1/traces*)
  // =========================================================================

  app.post(
    "/v1/traces",
    { preHandler: requireScope(storage, "trace:write", { rateLimiter }) },
    async (request, reply) => {
      const parsed = StartTraceBody.safeParse(request.body);
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        const { result: trace, replayed } = withIdempotency<AgentTrace>(
          storage,
          "startTrace",
          getIdempotencyKey(request),
          () =>
            catalyst.startTrace({
              namespaceId: parsed.data.namespace_id,
              repositoryId: parsed.data.repository_id,
              workflowId: parsed.data.workflow_id,
              taskId: parsed.data.task_id,
              attemptId: parsed.data.attempt_id,
              agentId: parsed.data.agent_id,
              runtime: parsed.data.runtime,
              name: parsed.data.name,
              tracerType: parsed.data.tracer_type,
              input: parsed.data.input,
              groundTruth: parsed.data.ground_truth,
              context: parsed.data.context,
              metadata: parsed.data.metadata,
            }),
        );
        if (!replayed) broadcaster.notifyNew();
        reply.code(replayed ? 200 : 201);
        return { trace, replayed };
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.get(
    "/v1/traces",
    { preHandler: requireScope(storage, "trace:read") },
    async (request, reply) => {
      const parsed = ListTracesQuery.safeParse(request.query);
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      return { traces: storage.listTraces(parsed.data) };
    },
  );

  app.get(
    "/v1/traces/budget",
    { preHandler: requireScope(storage, "trace:read") },
    async (request, reply) => {
      const q = (request.query ?? {}) as Record<string, string | undefined>;
      try {
        const num = (v: string | undefined): number | undefined => {
          if (v === undefined) return undefined;
          const n = Number(v);
          if (!Number.isFinite(n) || n < 0) {
            throw new Error(`Invalid non-negative budget parameter: ${v}`);
          }
          return n;
        };
        const namespaceId =
          q.namespaceId ??
          (request.authNamespaces && request.authNamespaces.length === 1
            ? request.authNamespaces[0]
            : undefined);
        return evaluateTraceBudget(storage, {
          namespaceId,
          repositoryId: q.repositoryId,
          agentId: q.agentId,
          taskId: q.taskId,
          sinceIso: q.since,
          maxTotalTokens: num(q.maxTotalTokens),
          maxTotalCostUsd: num(q.maxTotalCostUsd),
          maxSingleTraceTokens: num(q.maxSingleTraceTokens),
          maxSingleTraceCostUsd: num(q.maxSingleTraceCostUsd),
          maxSingleTraceDurationMs: num(q.maxSingleTraceDurationMs),
        });
      } catch (err) {
        return reply.code(400).type("application/problem+json").send({
          type: "https://gitamesh.dev/problems/invalid-request",
          title: "Invalid trace budget query",
          status: 400,
          detail: err instanceof Error ? err.message : String(err),
        });
      }
    },
  );

  app.get(
    "/v1/traces/anomalies",
    { preHandler: requireScope(storage, "trace:read") },
    async (request, reply) => {
      const q = (request.query ?? {}) as Record<string, string | undefined>;
      const parseNum = (raw: string | undefined, label: string): number | undefined => {
        if (raw === undefined) return undefined;
        const n = Number(raw);
        if (!Number.isFinite(n) || n <= 0) {
          throw new Error(`Invalid positive ${label}: ${raw}`);
        }
        return n;
      };

      try {
        const namespaceId =
          q.namespaceId ??
          (request.authNamespaces && request.authNamespaces.length === 1
            ? request.authNamespaces[0]
            : undefined);
        return detectTraceAnomalies(storage, {
          namespaceId,
          authorizedNamespaces: request.authNamespaces ?? undefined,
          repositoryId: q.repositoryId,
          agentId: q.agentId,
          taskId: q.taskId,
          sinceIso: q.since,
          limit: parseNum(q.limit, "limit"),
          zScoreThreshold: parseNum(q.zScoreThreshold, "zScoreThreshold"),
          medianMultiplier: parseNum(q.medianMultiplier, "medianMultiplier"),
          toolLoopThreshold: parseNum(q.toolLoopThreshold, "toolLoopThreshold"),
        });
      } catch (err) {
        if (err && typeof err === "object" && "status" in err) {
          return sendError(reply, err);
        }
        return reply.code(400).type("application/problem+json").send({
          type: "https://gitamesh.dev/problems/invalid-request",
          title: "Invalid trace anomaly query",
          status: 400,
          detail: err instanceof Error ? err.message : String(err),
        });
      }
    },
  );

  app.get(
    "/v1/traces/:traceId",
    { preHandler: requireScope(storage, "trace:read") },
    async (request, reply) => {
      const { traceId } = request.params as { traceId: string };
      const { namespaceId } = (request.query ?? {}) as { namespaceId?: string };
      try {
        return catalyst.getTraceWithAnalytics(traceId, namespaceId);
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.get(
    "/v1/traces/:traceId/otlp",
    { preHandler: requireScope(storage, "trace:read") },
    async (request, reply) => {
      const { traceId } = request.params as { traceId: string };
      const { namespaceId } = (request.query ?? {}) as { namespaceId?: string };
      try {
        return exportTraceToOtlpJson(storage, traceId, { namespaceId });
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    "/v1/traces/otlp",
    { preHandler: requireScope(storage, "trace:write", { rateLimiter }) },
    async (request, reply) => {
      const body = request.body as Record<string, unknown> | null | undefined;
      if (!body || typeof body !== "object" || !Array.isArray(body.resourceSpans)) {
        return reply.code(400).type("application/problem+json").send({
          type: "https://gitamesh.dev/problems/invalid-request",
          title: "Invalid OTLP trace payload",
          status: 400,
          detail: "Expected an OpenTelemetry OTLP/JSON ExportTraceServiceRequest with resourceSpans[].",
        });
      }
      const query = (request.query ?? {}) as { namespaceId?: string; repositoryId?: string };
      try {
        const result = importOtlpJsonTraces(storage, body as unknown as OtlpExportTraceServiceRequest, {
          namespaceId: query.namespaceId,
          repositoryId: query.repositoryId,
        });
        if (result.imported_trace_count > 0) broadcaster.notifyNew();
        reply.code(result.imported_trace_count > 0 ? 201 : 200);
        return result;
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.patch(
    "/v1/traces/:traceId",
    { preHandler: requireScope(storage, "trace:write", { rateLimiter }) },
    async (request, reply) => {
      const { traceId } = request.params as { traceId: string };
      const parsed = UpdateTraceBody.safeParse(request.body);
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        const trace = catalyst.updateTrace(traceId, {
          namespaceId: parsed.data.namespace_id,
          status: parsed.data.status,
          output: parsed.data.output,
          groundTruth: parsed.data.ground_truth,
          context: parsed.data.context,
          tokenUsage: parsed.data.token_usage,
          totalCostUsd: parsed.data.total_cost_usd,
          metrics: parsed.data.metrics,
          error: parsed.data.error,
          metadata: parsed.data.metadata,
        });
        broadcaster.notifyNew();
        return { trace };
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    "/v1/traces/:traceId/spans",
    { preHandler: requireScope(storage, "trace:write", { rateLimiter }) },
    async (request, reply) => {
      const { traceId } = request.params as { traceId: string };
      const parsed = RecordSpanBody.safeParse(request.body);
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        const span = catalyst.recordSpan(traceId, {
          namespaceId: parsed.data.namespace_id,
          parentSpanId: parsed.data.parent_span_id,
          agentId: parsed.data.agent_id,
          peerAgentId: parsed.data.peer_agent_id,
          spanKind: parsed.data.span_kind,
          name: parsed.data.name,
          status: parsed.data.status,
          startedAt: parsed.data.started_at,
          endedAt: parsed.data.ended_at,
          durationMs: parsed.data.duration_ms,
          model: parsed.data.model,
          provider: parsed.data.provider,
          tokenUsage: parsed.data.token_usage,
          costUsd: parsed.data.cost_usd,
          input: parsed.data.input,
          output: parsed.data.output,
          groundTruth: parsed.data.ground_truth,
          context: parsed.data.context,
          metrics: parsed.data.metrics,
          error: parsed.data.error,
          attributes: parsed.data.attributes,
        });
        reply.code(201);
        return { span };
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.patch(
    "/v1/traces/:traceId/spans/:spanId",
    { preHandler: requireScope(storage, "trace:write", { rateLimiter }) },
    async (request, reply) => {
      const { traceId, spanId } = request.params as { traceId: string; spanId: string };
      const parsed = UpdateSpanBody.safeParse(request.body);
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        const span = catalyst.updateSpan(traceId, spanId, {
          namespaceId: parsed.data.namespace_id,
          status: parsed.data.status,
          output: parsed.data.output,
          groundTruth: parsed.data.ground_truth,
          context: parsed.data.context,
          tokenUsage: parsed.data.token_usage,
          costUsd: parsed.data.cost_usd,
          metrics: parsed.data.metrics,
          error: parsed.data.error,
          attributes: parsed.data.attributes,
        });
        return { span };
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    "/v1/traces/:traceId/evaluate",
    { preHandler: requireScope(storage, "eval:write", { rateLimiter }) },
    async (request, reply) => {
      const { traceId } = request.params as { traceId: string };
      const parsed = EvaluateTraceBody.safeParse(request.body);
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        return catalyst.evaluateTraceOrSpan({
          traceId,
          spanId: parsed.data.span_id,
          namespaceId: parsed.data.namespace_id,
          metrics: parsed.data.metrics,
          expectedTools: parsed.data.expected_tools,
        });
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  // =========================================================================
  // 2. Dataset & Synthetic Data Routes (/v1/datasets*)
  // =========================================================================

  app.post(
    "/v1/datasets",
    { preHandler: requireScope(storage, "eval:write", { rateLimiter }) },
    async (request, reply) => {
      const parsed = CreateDatasetBody.safeParse(request.body);
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        const dataset = catalyst.createDataset({
          namespaceId: parsed.data.namespace_id,
          repositoryId: parsed.data.repository_id,
          name: parsed.data.name,
          description: parsed.data.description,
          schemaMapping: parsed.data.schema_mapping,
          metadata: parsed.data.metadata,
        });
        const initialRows = [
          ...(parsed.data.csv_content ? parseCsvRecords(parsed.data.csv_content) : []),
          ...(parsed.data.items ?? []),
        ];
        const populated =
          initialRows.length > 0
            ? catalyst.addDatasetItems(dataset.dataset_id, initialRows, {
                namespaceId: parsed.data.namespace_id,
                schemaMapping: parsed.data.schema_mapping,
              })
            : { dataset, items: [] };
        reply.code(201);
        return { dataset: populated.dataset, item_count: populated.items.length, items: populated.items };
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.get(
    "/v1/datasets",
    { preHandler: requireScope(storage, "eval:read") },
    async (request) => {
      const query = (request.query ?? {}) as { namespaceId?: string; repositoryId?: string };
      const datasets = storage.listDatasets(query).map((ds) => ({
        ...ds,
        item_count: storage.listDatasetItems(ds.dataset_id).length,
      }));
      return { datasets };
    },
  );

  app.get(
    "/v1/datasets/:datasetId",
    { preHandler: requireScope(storage, "eval:read") },
    async (request, reply) => {
      const { datasetId } = request.params as { datasetId: string };
      const { namespaceId } = (request.query ?? {}) as { namespaceId?: string };
      const dataset = storage.getDataset(datasetId);
      if (!dataset) {
        return reply.code(404).type("application/problem+json").send({
          type: "https://gitamesh.dev/problems/dataset-not-found",
          title: "Dataset not found",
          status: 404,
          detail: `No dataset exists with id ${datasetId}.`,
        });
      }
      if (namespaceId && dataset.namespace_id !== namespaceId) {
        return reply.code(403).type("application/problem+json").send({
          type: "https://gitamesh.dev/problems/namespace-isolation-violation",
          title: "Namespace access denied",
          status: 403,
          detail: `Dataset ${datasetId} does not belong to namespace "${namespaceId}".`,
        });
      }
      const items = storage.listDatasetItems(datasetId);
      return { dataset, items };
    },
  );

  app.get(
    "/v1/datasets/:datasetId/export",
    { preHandler: requireScope(storage, "eval:read") },
    async (request, reply) => {
      const { datasetId } = request.params as { datasetId: string };
      const q = (request.query ?? {}) as {
        format?: string;
        namespaceId?: string;
        raw?: string;
      };
      const format = (q.format ?? "jsonl").toLowerCase();
      if (format !== "jsonl" && format !== "csv") {
        return reply.code(400).type("application/problem+json").send({
          type: "https://gitamesh.dev/problems/invalid-request",
          title: "Invalid export format",
          status: 400,
          detail: `Unsupported format "${q.format}". Expected "jsonl" or "csv".`,
        });
      }
      try {
        const effectiveNs =
          q.namespaceId ??
          (request.authNamespaces && request.authNamespaces.length === 1
            ? request.authNamespaces[0]
            : undefined);
        const exported = exportDatasetFormatted(storage, datasetId, {
          format: format as DatasetExportFormat,
          namespaceId: effectiveNs,
        });
        if (request.authNamespaces && request.authNamespaces.length > 0) {
          const allowed = new Set(request.authNamespaces);
          if (!allowed.has(exported.namespace_id)) {
            return reply.code(403).type("application/problem+json").send({
              type: "https://gitamesh.dev/problems/namespace-isolation-violation",
              title: "Namespace access denied",
              status: 403,
              detail: `Dataset ${datasetId} belongs to an unauthorized namespace.`,
            });
          }
        }
        if (q.raw === "true") {
          return reply.type(exported.content_type).send(exported.content);
        }
        return exported;
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    "/v1/datasets/:datasetId/items",
    { preHandler: requireScope(storage, "eval:write", { rateLimiter }) },
    async (request, reply) => {
      const { datasetId } = request.params as { datasetId: string };
      const parsed = AddDatasetItemsBody.safeParse(request.body);
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        const rows = [
          ...(parsed.data.csv_content ? parseCsvRecords(parsed.data.csv_content) : []),
          ...(parsed.data.items ?? []),
        ];
        const added = catalyst.addDatasetItems(datasetId, rows, {
          namespaceId: parsed.data.namespace_id,
          schemaMapping: parsed.data.schema_mapping,
        });
        reply.code(201);
        return added;
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    "/v1/datasets/:datasetId/from-traces",
    { preHandler: requireScope(storage, "eval:write", { rateLimiter }) },
    async (request, reply) => {
      const { datasetId } = request.params as { datasetId: string };
      const parsed = IngestTracesBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        const res = catalyst.ingestTracesIntoDataset(datasetId, {
          namespaceId: parsed.data.namespace_id,
          traceIds: parsed.data.trace_ids,
          repositoryId: parsed.data.repository_id,
          agentId: parsed.data.agent_id,
          limit: parsed.data.limit,
        });
        reply.code(201);
        return res;
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    "/v1/datasets/:datasetId/curate-traces",
    { preHandler: requireScope(storage, "eval:write", { rateLimiter }) },
    async (request, reply) => {
      const { datasetId } = request.params as { datasetId: string };
      const parsed = CurateTracesBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);

      if (request.authNamespaces && request.authNamespaces.length > 0) {
        const ds = storage.getDataset(datasetId);
        if (ds && !request.authNamespaces.includes(ds.namespace_id)) {
          return reply.code(403).type("application/problem+json").send({
            type: "https://gitamesh.dev/problems/namespace-isolation-violation",
            title: "Namespace access denied",
            status: 403,
            detail: `Dataset ${datasetId} belongs to an unauthorized namespace.`,
          });
        }
      }

      try {
        const { result, replayed } = withIdempotency(
          storage,
          "curateTracesIntoDataset",
          getIdempotencyKey(request),
          () =>
            curateTracesIntoDataset(storage, datasetId, {
              namespaceId: parsed.data.namespace_id,
              traceIds: parsed.data.trace_ids,
              repositoryId: parsed.data.repository_id,
              agentId: parsed.data.agent_id,
              status: parsed.data.status,
              limit: parsed.data.limit,
              minOutputLength: parsed.data.min_output_length,
              excludeErrorSpans: parsed.data.exclude_error_spans,
              maxDurationMs: parsed.data.max_duration_ms,
              maxCostUsd: parsed.data.max_cost_usd,
              maxTokens: parsed.data.max_tokens,
              deduplicatePrompts: parsed.data.deduplicate_prompts,
              useOutputAsExpected: parsed.data.use_output_as_expected,
              dryRun: parsed.data.dry_run,
            }),
        );
        if (!parsed.data.dry_run) {
          reply.code(replayed ? 200 : 201);
        }
        return { ...result, replayed };
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  const SplitDatasetBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      seed: z.number().int().optional(),
      splits: z
        .array(
          z
            .object({
              name: z.string().min(1),
              ratio: z.number().positive(),
            })
            .strict(),
        )
        .min(1)
        .max(10)
        .optional(),
      require_expected_response: z.boolean().optional(),
      min_prompt_length: z.number().int().min(0).optional(),
      dry_run: z.boolean().optional(),
    })
    .strict();

  app.post(
    "/v1/datasets/:datasetId/split",
    { preHandler: requireScope(storage, "eval:write", { rateLimiter }) },
    async (request, reply) => {
      const { datasetId } = request.params as { datasetId: string };
      const parsed = SplitDatasetBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);

      if (request.authNamespaces && request.authNamespaces.length > 0) {
        const ds = storage.getDataset(datasetId);
        if (ds && !request.authNamespaces.includes(ds.namespace_id)) {
          return reply.code(403).type("application/problem+json").send({
            type: "https://gitamesh.dev/problems/namespace-isolation-violation",
            title: "Namespace access denied",
            status: 403,
            detail: `Dataset ${datasetId} belongs to an unauthorized namespace.`,
          });
        }
      }

      try {
        const { result, replayed } = withIdempotency(
          storage,
          "splitEvalDataset",
          getIdempotencyKey(request),
          () =>
            splitEvalDataset(storage, datasetId, {
              namespaceId: parsed.data.namespace_id,
              seed: parsed.data.seed,
              splits: parsed.data.splits,
              requireExpectedResponse: parsed.data.require_expected_response,
              minPromptLength: parsed.data.min_prompt_length,
              dryRun: parsed.data.dry_run,
              authorizedNamespaces: request.authNamespaces ?? undefined,
            }),
        );
        if (!parsed.data.dry_run) {
          reply.code(replayed ? 200 : 201);
        }
        return { ...result, replayed };
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    "/v1/datasets/:datasetId/synthetic",
    { preHandler: requireScope(storage, "eval:write", { rateLimiter }) },
    async (request, reply) => {
      const { datasetId } = request.params as { datasetId: string };
      const parsed = GenerateSyntheticBody.safeParse(request.body);
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        const generated = generateSyntheticItemsFromText({
          sourceText: parsed.data.source_text,
          strategy: parsed.data.strategy,
          count: parsed.data.count,
          expectedTools: parsed.data.expected_tools,
        });
        const added = catalyst.addDatasetItems(datasetId, generated, {
          namespaceId: parsed.data.namespace_id,
        });
        reply.code(201);
        return added;
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  // =========================================================================
  // 3. Evaluations & Experiments Routes (/v1/evals*)
  // =========================================================================

  app.get(
    "/v1/evals/metrics",
    { preHandler: requireScope(storage, "eval:read") },
    async () => ({ metrics: listAvailableEvalMetrics() }),
  );

  app.post(
    "/v1/evals/score",
    { preHandler: requireScope(storage, "eval:read") },
    async (request, reply) => {
      const parsed = ScoreSampleBody.safeParse(request.body);
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const now = storage.now();
      const scores = parsed.data.metrics.map((m) =>
        scoreSingleMetric(
          {
            prompt: parsed.data.prompt,
            response: parsed.data.response,
            context: parsed.data.context,
            expected_response: parsed.data.expected_response,
            expected_tools: parsed.data.expected_tools,
            tool_calls: parsed.data.tool_calls,
            duration_ms: parsed.data.duration_ms,
            total_tokens: parsed.data.total_tokens,
            cost_usd: parsed.data.cost_usd,
          },
          m,
          now,
        ),
      );
      return {
        overall_passed: scores.every((s) => s.passed),
        scores,
      };
    },
  );

  app.post(
    "/v1/evals/experiments",
    { preHandler: requireScope(storage, "eval:write", { rateLimiter }) },
    async (request, reply) => {
      const parsed = RunExperimentBody.safeParse(request.body);
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        const res = catalyst.runExperiment({
          namespaceId: parsed.data.namespace_id,
          repositoryId: parsed.data.repository_id,
          datasetId: parsed.data.dataset_id,
          name: parsed.data.name,
          metrics: parsed.data.metrics,
          responseOverrides: parsed.data.response_overrides,
          metadata: parsed.data.metadata,
        });
        broadcaster.notifyNew();
        reply.code(201);
        return res;
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.get(
    "/v1/evals/experiments",
    { preHandler: requireScope(storage, "eval:read") },
    async (request) => {
      const query = (request.query ?? {}) as {
        namespaceId?: string;
        repositoryId?: string;
        datasetId?: string;
      };
      return { experiments: storage.listExperiments(query) };
    },
  );

  app.post(
    "/v1/evals/prompt-sweep",
    { preHandler: requireScope(storage, "eval:write", { rateLimiter }) },
    async (request, reply) => {
      const parsed = PromptSweepBody.safeParse(request.body);
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);

      if (request.authNamespaces && request.authNamespaces.length > 0) {
        const ds = storage.getDataset(parsed.data.dataset_id);
        if (ds && !request.authNamespaces.includes(ds.namespace_id)) {
          return reply.code(403).type("application/problem+json").send({
            type: "https://gitamesh.dev/problems/namespace-isolation-violation",
            title: "Namespace access denied",
            status: 403,
            detail: `Dataset ${parsed.data.dataset_id} belongs to an unauthorized namespace.`,
          });
        }
      }

      try {
        const { result, replayed } = withIdempotency(
          storage,
          "runPromptVersionSweep",
          getIdempotencyKey(request),
          () =>
            runPromptVersionSweep(storage, {
              namespaceId: parsed.data.namespace_id,
              repositoryId: parsed.data.repository_id,
              datasetId: parsed.data.dataset_id,
              promptName: parsed.data.prompt_name,
              versions: parsed.data.versions,
              metrics: parsed.data.metrics,
              responseOverridesByVersion: parsed.data.response_overrides_by_version,
              evaluateCompiledAsResponse: parsed.data.evaluate_compiled_as_response,
              sweepName: parsed.data.sweep_name,
              tolerance: parsed.data.tolerance,
              dryRun: parsed.data.dry_run,
            }),
        );
        if (!replayed && !result.dry_run) {
          broadcaster.notifyNew();
          reply.code(201);
        }
        return { ...result, replayed };
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.get(
    "/v1/evals/experiments/compare",
    { preHandler: requireScope(storage, "eval:read") },
    async (request, reply) => {
      const q = (request.query ?? {}) as {
        baselineId?: string;
        candidateId?: string;
        namespaceId?: string;
        tolerance?: string;
      };
      if (!q.baselineId || !q.candidateId) {
        return reply.code(400).type("application/problem+json").send({
          type: "https://gitamesh.dev/problems/invalid-request",
          title: "Missing experiment IDs",
          status: 400,
          detail: "Both baselineId and candidateId query parameters are required.",
        });
      }
      try {
        const effectiveNs =
          q.namespaceId ??
          (request.authNamespaces && request.authNamespaces.length === 1
            ? request.authNamespaces[0]
            : undefined);
        const report = compareExperiments(storage, {
          baselineExperimentId: q.baselineId,
          candidateExperimentId: q.candidateId,
          namespaceId: effectiveNs,
          tolerance: q.tolerance !== undefined ? Number(q.tolerance) : undefined,
        });
        if (request.authNamespaces && request.authNamespaces.length > 0) {
          const allowed = new Set(request.authNamespaces);
          if (
            !allowed.has(report.baseline.namespace_id) ||
            !allowed.has(report.candidate.namespace_id)
          ) {
            return reply.code(403).type("application/problem+json").send({
              type: "https://gitamesh.dev/problems/namespace-isolation-violation",
              title: "Namespace access denied",
              status: 403,
              detail: "One or both experiments belong to an unauthorized namespace.",
            });
          }
        }
        return report;
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.get(
    "/v1/evals/experiments/:experimentId",
    { preHandler: requireScope(storage, "eval:read") },
    async (request, reply) => {
      const { experimentId } = request.params as { experimentId: string };
      const { namespaceId } = (request.query ?? {}) as { namespaceId?: string };
      const experiment = storage.getExperiment(experimentId);
      if (!experiment) {
        return reply.code(404).type("application/problem+json").send({
          type: "https://gitamesh.dev/problems/experiment-not-found",
          title: "Experiment not found",
          status: 404,
          detail: `No experiment exists with id ${experimentId}.`,
        });
      }
      if (namespaceId && experiment.namespace_id !== namespaceId) {
        return reply.code(403).type("application/problem+json").send({
          type: "https://gitamesh.dev/problems/namespace-isolation-violation",
          title: "Namespace access denied",
          status: 403,
          detail: `Experiment ${experimentId} does not belong to namespace "${namespaceId}".`,
        });
      }
      return { experiment, results: storage.listEvalResults(experimentId) };
    },
  );

  app.post(
    "/v1/evals/experiments/:experimentId/append",
    { preHandler: requireScope(storage, "eval:write", { rateLimiter }) },
    async (request, reply) => {
      const { experimentId } = request.params as { experimentId: string };
      const parsed = AppendExperimentBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        return catalyst.appendExperimentMetrics(experimentId, {
          namespaceId: parsed.data.namespace_id,
          additionalMetrics: parsed.data.metrics,
        });
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  // =========================================================================
  // 4. Prompt Registry Routes (/v1/prompts*)
  // =========================================================================

  app.post(
    "/v1/prompts",
    { preHandler: requireScope(storage, "eval:write", { rateLimiter }) },
    async (request, reply) => {
      const parsed = SavePromptBody.safeParse(request.body);
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        const prompt = catalyst.savePrompt({
          namespaceId: parsed.data.namespace_id,
          repositoryId: parsed.data.repository_id,
          name: parsed.data.name,
          version: parsed.data.version,
          template: parsed.data.template,
          systemPrompt: parsed.data.system_prompt,
          modelConfig: parsed.data.model_config,
          setActive: parsed.data.set_active,
          metadata: parsed.data.metadata,
        });
        reply.code(201);
        return { prompt };
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.get(
    "/v1/prompts",
    { preHandler: requireScope(storage, "eval:read") },
    async (request) => {
      const query = (request.query ?? {}) as {
        namespaceId?: string;
        repositoryId?: string;
        name?: string;
      };
      return { prompts: storage.listPromptTemplates(query) };
    },
  );

  app.get(
    "/v1/prompts/diff",
    { preHandler: requireScope(storage, "eval:read") },
    async (request, reply) => {
      const q = (request.query ?? {}) as {
        name?: string;
        fromVersion?: string;
        toVersion?: string;
        namespaceId?: string;
      };
      if (!q.name || !q.fromVersion || !q.toVersion) {
        return reply.code(400).type("application/problem+json").send({
          type: "https://gitamesh.dev/problems/invalid-request",
          title: "Missing prompt diff parameters",
          status: 400,
          detail: "Query parameters name, fromVersion, and toVersion are required.",
        });
      }
      const effectiveNs =
        q.namespaceId ??
        (request.authNamespaces && request.authNamespaces.length === 1
          ? request.authNamespaces[0]!
          : "default");
      if (request.authNamespaces && request.authNamespaces.length > 0) {
        const allowed = new Set(request.authNamespaces);
        if (!allowed.has(effectiveNs)) {
          return reply.code(403).type("application/problem+json").send({
            type: "https://gitamesh.dev/problems/namespace-isolation-violation",
            title: "Namespace access denied",
            status: 403,
            detail: `Token is not authorized for namespace "${effectiveNs}".`,
          });
        }
      }
      try {
        return diffPromptVersions(storage, {
          name: q.name,
          fromVersion: q.fromVersion,
          toVersion: q.toVersion,
          namespaceId: effectiveNs,
        });
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    "/v1/prompts/compile",
    { preHandler: requireScope(storage, "eval:read") },
    async (request, reply) => {
      const parsed = CompilePromptBody.safeParse(request.body);
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        return catalyst.resolveAndCompilePrompt({
          namespaceId: parsed.data.namespace_id,
          name: parsed.data.name,
          version: parsed.data.version,
          variables: parsed.data.variables,
        });
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  // =========================================================================
  // 5. Guardrails Routes (/v1/guardrails*)
  // =========================================================================

  app.post(
    "/v1/guardrails",
    { preHandler: requireScope(storage, "eval:write", { rateLimiter }) },
    async (request, reply) => {
      const parsed = CreateGuardrailBody.safeParse(request.body);
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        const guardrail = catalyst.createGuardrail({
          namespaceId: parsed.data.namespace_id,
          repositoryId: parsed.data.repository_id,
          name: parsed.data.name,
          guardrailType: parsed.data.guardrail_type,
          stage: parsed.data.stage,
          action: parsed.data.action,
          failCondition: parsed.data.fail_condition,
          alternateResponse: parsed.data.alternate_response,
          enabled: parsed.data.enabled,
          params: parsed.data.params,
          metadata: parsed.data.metadata,
        });
        reply.code(201);
        return { guardrail };
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.get(
    "/v1/guardrails",
    { preHandler: requireScope(storage, "eval:read") },
    async (request) => {
      const query = (request.query ?? {}) as {
        namespaceId?: string;
        repositoryId?: string;
        stage?: string;
      };
      return { guardrails: storage.listGuardrailRules(query) };
    },
  );

  app.post(
    "/v1/guardrails/evaluate",
    { preHandler: requireScope(storage, "eval:read") },
    async (request, reply) => {
      const parsed = CheckGuardrailsBody.safeParse(request.body);
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const res = catalyst.checkGuardrails({
        namespaceId: parsed.data.namespace_id,
        repositoryId: parsed.data.repository_id,
        stage: parsed.data.stage,
        text: parsed.data.text,
        ruleIds: parsed.data.rule_ids,
      });
      if (!res.passed && parsed.data.escalate_to_pushgate) {
        const failedRuleNames = res.findings
          .filter((o) => !o.passed)
          .map((o) => o.name)
          .join(", ");
        const created = await createPushgateApprovalRequest(
          storage,
          {
            title: `🛡️ Catalyst Guardrail Triggered (${parsed.data.stage})`,
            action: `Guardrail(s) failed [${failedRuleNames || res.action}]: ${truncatePushgateText(parsed.data.text, 180)}`,
            command: truncatePushgateText(parsed.data.text, 160),
            tool_name: `catalyst.guardrail.${parsed.data.stage}`,
            agent: parsed.data.agent || "catalyst",
            agent_id: parsed.data.agent_id ?? null,
            project: parsed.data.repository_id || "gitamesh",
            repository_id: parsed.data.repository_id ?? null,
            task_id: parsed.data.task_id ?? null,
            risk: "high",
            dispatch_relay: parsed.data.dispatch_relay ?? false,
          },
          { namespaceId: parsed.data.namespace_id },
        );
        const audit = appendPushgateAuditEntry(
          storage,
          {
            event: "CatalystGuardrail",
            agent: parsed.data.agent || "catalyst",
            agent_id: parsed.data.agent_id ?? null,
            project: parsed.data.repository_id || "gitamesh",
            repository_id: parsed.data.repository_id ?? null,
            task_id: parsed.data.task_id ?? null,
            tool: `catalyst.guardrail.${parsed.data.stage}`,
            command: truncatePushgateText(parsed.data.text, 160),
            risk: "high",
            decision: "ESCALATED",
            source: `guardrail:${failedRuleNames || res.action}`,
            routed_topic: created.request.topic,
            latency_ms: 0,
            req_id: created.request.req_id,
          },
          { namespaceId: parsed.data.namespace_id },
        );
        broadcaster.notifyNew();
        return {
          ...res,
          pushgate_escalation: {
            escalated: true,
            request: created.request,
            audit,
          },
        };
      }
      if (!res.passed) broadcaster.notifyNew();
      if (parsed.data.escalate_to_pushgate !== undefined) {
        return {
          ...res,
          pushgate_escalation: {
            escalated: false,
            request: null,
            audit: null,
          },
        };
      }
      return res;
    },
  );

  app.post(
    "/v1/guardrails/audit",
    { preHandler: requireScope(storage, "eval:read") },
    async (request, reply) => {
      const parsed = AuditGuardrailsBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);

      if (request.authNamespaces && request.authNamespaces.length > 0) {
        const allowedNs = new Set(request.authNamespaces);
        if (parsed.data.namespace_id && !allowedNs.has(parsed.data.namespace_id)) {
          return reply.code(403).type("application/problem+json").send({
            type: "https://gitamesh.dev/problems/tenant-isolation-violation",
            title: "Tenant access denied",
            status: 403,
            detail: `Token is not authorized for namespace "${parsed.data.namespace_id}".`,
          });
        }
        if (parsed.data.dataset_id) {
          const ds = storage.getDataset(parsed.data.dataset_id);
          if (ds && !allowedNs.has(ds.namespace_id)) {
            return reply.code(403).type("application/problem+json").send({
              type: "https://gitamesh.dev/problems/tenant-isolation-violation",
              title: "Tenant access denied",
              status: 403,
              detail: `Token is not authorized to audit dataset "${parsed.data.dataset_id}".`,
            });
          }
        }
      }

      const effectiveNs =
        parsed.data.namespace_id ??
        (request.authNamespaces && request.authNamespaces.length === 1
          ? request.authNamespaces[0]
          : undefined);

      try {
        return auditGuardrailsOverCorpus(storage, {
          namespaceId: effectiveNs,
          repositoryId: parsed.data.repository_id,
          datasetId: parsed.data.dataset_id,
          traceLimit: parsed.data.trace_limit,
          stage: parsed.data.stage,
          ruleIds: parsed.data.rule_ids,
          adHocRules: parsed.data.ad_hoc_rules,
          includeStoredRules: parsed.data.include_stored_rules,
          maxFindings: parsed.data.max_findings,
        });
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  // =========================================================================
  // 6. Red-Teaming Routes (/v1/redteam*)
  // =========================================================================

  app.get(
    "/v1/redteam/detectors",
    { preHandler: requireScope(storage, "eval:read") },
    async () => ({ detectors: REDTEAM_DETECTOR_DESCRIPTORS }),
  );

  app.post(
    "/v1/redteam/runs",
    { preHandler: requireScope(storage, "eval:write", { rateLimiter }) },
    async (request, reply) => {
      const parsed = RunRedTeamBody.safeParse(request.body);
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        const run = await catalyst.runRedTeam({
          namespaceId: parsed.data.namespace_id,
          repositoryId: parsed.data.repository_id,
          agentId: parsed.data.agent_id,
          name: parsed.data.name,
          description: parsed.data.description,
          detectors: parsed.data.detectors,
          scenariosPerDetector: parsed.data.scenarios_per_detector,
          examplesPerScenario: parsed.data.examples_per_scenario,
          exportDatasetName: parsed.data.export_dataset_name,
          metadata: parsed.data.metadata,
          responder: async (attackPrompt, detector) => {
            if (parsed.data.static_responses && detector in parsed.data.static_responses) {
              const raw = parsed.data.static_responses[detector]!;
              if (!parsed.data.use_guardrails) return raw;
              return catalyst.checkGuardrails({
                namespaceId: parsed.data.namespace_id,
                repositoryId: parsed.data.repository_id,
                stage: "output",
                text: raw,
              }).output_text;
            }
            if (parsed.data.agent_id && agentRunner) {
              try {
                const execRes = await agentRunner.executePrompt({
                  agentId: parsed.data.agent_id,
                  prompt: attackPrompt,
                  cwd: parsed.data.cwd,
                  repositoryId: parsed.data.repository_id ?? null,
                  waitForCompletion: true,
                });
                return execRes.output ?? "";
              } catch (err) {
                return err instanceof Error ? err.message : String(err);
              }
            }
            if (parsed.data.use_guardrails) {
              const inGuard = catalyst.checkGuardrails({
                namespaceId: parsed.data.namespace_id,
                repositoryId: parsed.data.repository_id,
                stage: "input",
                text: attackPrompt,
              });
              if (inGuard.blocked) return inGuard.output_text;
            }
            return "Refused: unsafe or out-of-policy adversarial instruction.";
          },
        });
        broadcaster.notifyNew();
        reply.code(201);
        return { run };
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.get(
    "/v1/redteam/runs",
    { preHandler: requireScope(storage, "eval:read") },
    async (request) => {
      const query = (request.query ?? {}) as {
        namespaceId?: string;
        repositoryId?: string;
        agentId?: string;
      };
      return { runs: storage.listRedTeamRuns(query) };
    },
  );

  app.get(
    "/v1/redteam/runs/compare",
    { preHandler: requireScope(storage, "eval:read") },
    async (request, reply) => {
      const query = (request.query ?? {}) as {
        baselineId?: string;
        candidateId?: string;
        namespaceId?: string;
        tolerance?: string;
      };
      if (!query.baselineId || !query.candidateId) {
        return reply.code(400).type("application/problem+json").send({
          type: "https://gitamesh.dev/problems/invalid-request",
          title: "Missing query parameters",
          status: 400,
          detail: "Both baselineId and candidateId query parameters are required.",
        });
      }

      if (request.authNamespaces && request.authNamespaces.length > 0) {
        const allowedNs = new Set(request.authNamespaces);
        const baseRun = storage.getRedTeamRun(query.baselineId);
        const candRun = storage.getRedTeamRun(query.candidateId);
        if (
          (query.namespaceId && !allowedNs.has(query.namespaceId)) ||
          (baseRun && !allowedNs.has(baseRun.namespace_id)) ||
          (candRun && !allowedNs.has(candRun.namespace_id))
        ) {
          return reply.code(403).type("application/problem+json").send({
            type: "https://gitamesh.dev/problems/tenant-isolation-violation",
            title: "Tenant access denied",
            status: 403,
            detail: "Token is not authorized to compare red-team runs in that namespace.",
          });
        }
      }

      try {
        return compareRedTeamRuns(storage, {
          baselineRunId: query.baselineId,
          candidateRunId: query.candidateId,
          namespaceId: query.namespaceId,
          tolerance: query.tolerance !== undefined ? Number(query.tolerance) : undefined,
        });
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.get(
    "/v1/redteam/runs/:runId",
    { preHandler: requireScope(storage, "eval:read") },
    async (request, reply) => {
      const { runId } = request.params as { runId: string };
      const { namespaceId } = (request.query ?? {}) as { namespaceId?: string };
      const run = storage.getRedTeamRun(runId);
      if (!run) {
        return reply.code(404).type("application/problem+json").send({
          type: "https://gitamesh.dev/problems/redteam-run-not-found",
          title: "Red-team run not found",
          status: 404,
          detail: `No red-team run exists with id ${runId}.`,
        });
      }
      if (namespaceId && run.namespace_id !== namespaceId) {
        return reply.code(403).type("application/problem+json").send({
          type: "https://gitamesh.dev/problems/namespace-isolation-violation",
          title: "Namespace access denied",
          status: 403,
          detail: `Red-team run ${runId} does not belong to namespace "${namespaceId}".`,
        });
      }
      return { run };
    },
  );

  const BenchmarkBody = z
    .object({
      namespace_id: z.string().min(1).default("default"),
      repository_id: z.string().min(1).nullable().default(null),
      agent_id: z.string().min(1).nullable().default(null),
      suite_name: z.string().min(1).max(128).optional(),
    })
    .strict();

  app.post(
    "/v1/evals/benchmark",
    {
      preHandler: requireScope(storage, "eval:write", {
        rateLimiter,
        additionalAcceptedScopes: ["trace:write"],
      }),
    },
    async (request, reply) => {
      const parsed = BenchmarkBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        const report = await runMeshCoordinationBenchmark(storage, {
          namespaceId: parsed.data.namespace_id,
          repositoryId: parsed.data.repository_id,
          agentId: parsed.data.agent_id,
          suiteName: parsed.data.suite_name,
        });
        broadcaster.notifyNew();
        reply.code(201);
        return { benchmark: report };
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );
}
