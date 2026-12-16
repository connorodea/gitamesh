import { z } from "zod";
import {
  EvalMetricSpecSchema,
  GuardrailActionSchema,
  GuardrailFailConditionSchema,
  GuardrailStageSchema,
  GuardrailTypeSchema,
  RedTeamDetectorSchema,
  SpanKindSchema,
  SpanStatusSchema,
  SyntheticStrategySchema,
  TokenUsageSchema,
  ToolCallRecordSchema,
  TraceStatusSchema,
} from "@gitamesh/protocol";
import type { DaemonClient } from "../internal-client.js";
import { fromDaemonResult } from "../tool-result.js";

// --- Traces & Spans ---------------------------------------------------------

export const StartTraceInputSchema = z.object({
  namespaceId: z.string().min(1).optional(),
  repositoryId: z.string().min(1).optional(),
  taskId: z.string().min(1).optional(),
  agentId: z.string().min(1).optional(),
  runtime: z.string().min(1).optional(),
  name: z.string().min(1),
  tracerType: z.string().min(1).optional(),
  input: z.string().optional(),
  groundTruth: z.string().optional(),
  context: z.array(z.string()).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export async function handleStartTrace(
  input: z.infer<typeof StartTraceInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.startTrace({
    namespace_id: input.namespaceId ?? "default",
    repository_id: input.repositoryId ?? null,
    task_id: input.taskId ?? null,
    agent_id: input.agentId ?? null,
    runtime: input.runtime ?? null,
    name: input.name,
    tracer_type: input.tracerType ?? "agentic",
    input: input.input ?? null,
    ground_truth: input.groundTruth ?? null,
    context: input.context ?? [],
    metadata: input.metadata ?? {},
  });
  return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
}

export const EndTraceInputSchema = z.object({
  traceId: z.string().min(1),
  namespaceId: z.string().min(1).optional(),
  status: TraceStatusSchema.default("completed"),
  output: z.string().optional(),
  groundTruth: z.string().optional(),
  context: z.array(z.string()).optional(),
  tokenUsage: TokenUsageSchema.optional(),
  totalCostUsd: z.number().nonnegative().optional(),
  error: z.string().optional(),
});

export async function handleEndTrace(
  input: z.infer<typeof EndTraceInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.updateTrace(input.traceId, {
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
    status: input.status,
    ...(input.output !== undefined ? { output: input.output } : {}),
    ...(input.groundTruth !== undefined ? { ground_truth: input.groundTruth } : {}),
    ...(input.context !== undefined ? { context: input.context } : {}),
    ...(input.tokenUsage !== undefined ? { token_usage: input.tokenUsage } : {}),
    ...(input.totalCostUsd !== undefined ? { total_cost_usd: input.totalCostUsd } : {}),
    ...(input.error !== undefined ? { error: input.error } : {}),
  });
  return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
}

export const RecordSpanInputSchema = z.object({
  traceId: z.string().min(1),
  parentSpanId: z.string().min(1).optional(),
  agentId: z.string().min(1).optional(),
  peerAgentId: z.string().min(1).optional(),
  spanKind: SpanKindSchema.default("tool"),
  name: z.string().min(1),
  status: SpanStatusSchema.default("ok"),
  durationMs: z.number().nonnegative().optional(),
  model: z.string().optional(),
  provider: z.string().optional(),
  tokenUsage: TokenUsageSchema.optional(),
  costUsd: z.number().nonnegative().optional(),
  input: z.string().optional(),
  output: z.string().optional(),
  error: z.string().optional(),
  attributes: z.record(z.string(), z.unknown()).optional(),
});

export async function handleRecordSpan(
  input: z.infer<typeof RecordSpanInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.recordSpan(input.traceId, {
    parent_span_id: input.parentSpanId ?? null,
    agent_id: input.agentId ?? null,
    peer_agent_id: input.peerAgentId ?? null,
    span_kind: input.spanKind,
    name: input.name,
    status: input.status,
    ...(input.durationMs !== undefined ? { duration_ms: input.durationMs } : {}),
    model: input.model ?? null,
    provider: input.provider ?? null,
    ...(input.tokenUsage !== undefined ? { token_usage: input.tokenUsage } : {}),
    cost_usd: input.costUsd ?? 0,
    input: input.input ?? null,
    output: input.output ?? null,
    error: input.error ?? null,
    attributes: input.attributes ?? {},
  });
  return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
}

export const GetTraceInputSchema = z.object({
  traceId: z.string().min(1),
  namespaceId: z.string().min(1).optional(),
});

export async function handleGetTrace(
  input: z.infer<typeof GetTraceInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.getTrace(input.traceId, { namespaceId: input.namespaceId });
  return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
}

export const ListTracesInputSchema = z.object({
  namespaceId: z.string().min(1).optional(),
  repositoryId: z.string().min(1).optional(),
  agentId: z.string().min(1).optional(),
  taskId: z.string().min(1).optional(),
  status: TraceStatusSchema.optional(),
  limit: z.number().int().min(1).max(500).optional(),
});

export async function handleListTraces(
  input: z.infer<typeof ListTracesInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.listTraces(input);
  return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
}

export const EvaluateTraceInputSchema = z.object({
  traceId: z.string().min(1),
  spanId: z.string().min(1).optional(),
  metrics: z.array(EvalMetricSpecSchema).min(1),
  expectedTools: z.array(z.string()).optional(),
});

export async function handleEvaluateTrace(
  input: z.infer<typeof EvaluateTraceInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.evaluateTrace(input.traceId, {
    ...(input.spanId ? { span_id: input.spanId } : {}),
    metrics: input.metrics,
    ...(input.expectedTools ? { expected_tools: input.expectedTools } : {}),
  });
  return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
}

// --- Datasets & Synthetic Data ----------------------------------------------

export const CreateDatasetInputSchema = z.object({
  namespaceId: z.string().min(1).optional(),
  repositoryId: z.string().min(1).optional(),
  name: z.string().min(1),
  description: z.string().optional(),
  schemaMapping: z.record(z.string(), z.string()).optional(),
  csvContent: z.string().optional(),
  items: z.array(z.record(z.string(), z.unknown())).optional(),
});

export async function handleCreateDataset(
  input: z.infer<typeof CreateDatasetInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.createDataset({
    namespace_id: input.namespaceId ?? "default",
    repository_id: input.repositoryId ?? null,
    name: input.name,
    description: input.description ?? "",
    ...(input.schemaMapping ? { schema_mapping: input.schemaMapping } : {}),
    ...(input.csvContent ? { csv_content: input.csvContent } : {}),
    ...(input.items ? { items: input.items } : {}),
  });
  return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
}

export const AddDatasetItemsInputSchema = z.object({
  datasetId: z.string().min(1),
  items: z.array(z.record(z.string(), z.unknown())).optional(),
  csvContent: z.string().optional(),
  schemaMapping: z.record(z.string(), z.string()).optional(),
});

export async function handleAddDatasetItems(
  input: z.infer<typeof AddDatasetItemsInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.addDatasetItems(input.datasetId, {
    ...(input.items ? { items: input.items } : {}),
    ...(input.csvContent ? { csv_content: input.csvContent } : {}),
    ...(input.schemaMapping ? { schema_mapping: input.schemaMapping } : {}),
  });
  return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
}

export const GenerateSyntheticInputSchema = z.object({
  datasetId: z.string().min(1),
  sourceText: z.string().min(1),
  strategy: SyntheticStrategySchema.default("qa"),
  count: z.number().int().min(1).max(100).default(5),
  expectedTools: z.array(z.string()).optional(),
});

export async function handleGenerateSynthetic(
  input: z.infer<typeof GenerateSyntheticInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.synthesizeDataset(input.datasetId, {
    source_text: input.sourceText,
    strategy: input.strategy,
    count: input.count,
    ...(input.expectedTools ? { expected_tools: input.expectedTools } : {}),
  });
  return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
}

export const ListDatasetsInputSchema = z.object({
  namespaceId: z.string().min(1).optional(),
  repositoryId: z.string().min(1).optional(),
});

export async function handleListDatasets(
  input: z.infer<typeof ListDatasetsInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.listDatasets(input);
  return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
}

// --- Evaluations & Experiments ----------------------------------------------

export const ListEvalMetricsInputSchema = z.object({});

export async function handleListEvalMetrics(
  _input: z.infer<typeof ListEvalMetricsInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.listEvalMetrics();
  return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
}

export const ScoreOutputInputSchema = z.object({
  prompt: z.string(),
  response: z.string(),
  context: z.array(z.string()).optional(),
  expectedResponse: z.string().optional(),
  expectedTools: z.array(z.string()).optional(),
  toolCalls: z.array(ToolCallRecordSchema).optional(),
  metrics: z.array(EvalMetricSpecSchema).min(1),
});

export async function handleScoreOutput(
  input: z.infer<typeof ScoreOutputInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.scoreSample({
    prompt: input.prompt,
    response: input.response,
    context: input.context ?? [],
    expected_response: input.expectedResponse ?? null,
    expected_tools: input.expectedTools ?? [],
    tool_calls: input.toolCalls ?? [],
    metrics: input.metrics,
  });
  return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
}

export const RunEvaluationInputSchema = z.object({
  namespaceId: z.string().min(1).optional(),
  repositoryId: z.string().min(1).optional(),
  datasetId: z.string().min(1),
  name: z.string().min(1),
  metrics: z.array(EvalMetricSpecSchema).min(1),
  responseOverrides: z.record(z.string(), z.string()).optional(),
});

export async function handleRunEvaluation(
  input: z.infer<typeof RunEvaluationInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.runEvalExperiment({
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
    ...(input.repositoryId ? { repository_id: input.repositoryId } : {}),
    dataset_id: input.datasetId,
    name: input.name,
    metrics: input.metrics,
    ...(input.responseOverrides ? { response_overrides: input.responseOverrides } : {}),
  });
  return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
}

export const GetEvaluationInputSchema = z.object({
  experimentId: z.string().min(1),
  namespaceId: z.string().min(1).optional(),
});

export async function handleGetEvaluation(
  input: z.infer<typeof GetEvaluationInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.getEvalExperiment(input.experimentId, {
    namespaceId: input.namespaceId,
  });
  return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
}

// --- Prompts, Guardrails & Red-Teaming --------------------------------------

export const SavePromptInputSchema = z.object({
  namespaceId: z.string().min(1).optional(),
  repositoryId: z.string().min(1).optional(),
  name: z.string().min(1),
  version: z.string().min(1).optional(),
  template: z.string().min(1),
  systemPrompt: z.string().optional(),
  setActive: z.boolean().optional(),
});

export async function handleSavePrompt(
  input: z.infer<typeof SavePromptInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.savePrompt({
    namespace_id: input.namespaceId ?? "default",
    repository_id: input.repositoryId ?? null,
    name: input.name,
    ...(input.version ? { version: input.version } : {}),
    template: input.template,
    system_prompt: input.systemPrompt ?? null,
    set_active: input.setActive ?? true,
  });
  return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
}

export const CompilePromptInputSchema = z.object({
  namespaceId: z.string().min(1).optional(),
  name: z.string().min(1),
  version: z.string().min(1).optional(),
  variables: z.record(z.string(), z.string()).default({}),
});

export async function handleCompilePrompt(
  input: z.infer<typeof CompilePromptInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.compilePrompt({
    namespace_id: input.namespaceId ?? "default",
    name: input.name,
    ...(input.version ? { version: input.version } : {}),
    variables: input.variables,
  });
  return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
}

export const CreateGuardrailInputSchema = z.object({
  namespaceId: z.string().min(1).optional(),
  repositoryId: z.string().min(1).optional(),
  name: z.string().min(1),
  guardrailType: GuardrailTypeSchema,
  stage: GuardrailStageSchema.default("both"),
  action: GuardrailActionSchema.default("block"),
  failCondition: GuardrailFailConditionSchema.default("ANY_FAIL"),
  alternateResponse: z.string().optional(),
  params: z.record(z.string(), z.unknown()).optional(),
});

export async function handleCreateGuardrail(
  input: z.infer<typeof CreateGuardrailInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.createGuardrail({
    namespace_id: input.namespaceId ?? "default",
    repository_id: input.repositoryId ?? null,
    name: input.name,
    guardrail_type: input.guardrailType,
    stage: input.stage,
    action: input.action,
    fail_condition: input.failCondition,
    alternate_response: input.alternateResponse ?? null,
    params: input.params ?? {},
  });
  return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
}

export const CheckGuardrailsInputSchema = z.object({
  namespaceId: z.string().min(1).optional(),
  repositoryId: z.string().min(1).optional(),
  stage: z.enum(["input", "output", "tool"]).default("output"),
  text: z.string(),
  escalateToPushgate: z
    .boolean()
    .optional()
    .describe("When true, automatically escalates failed guardrails to a Pushgate mobile/dashboard approval gate."),
  agentId: z.string().optional(),
  taskId: z.string().optional(),
});

export async function handleCheckGuardrails(
  input: z.infer<typeof CheckGuardrailsInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.checkGuardrails({
    namespace_id: input.namespaceId ?? "default",
    repository_id: input.repositoryId ?? null,
    stage: input.stage,
    text: input.text,
    ...(input.escalateToPushgate !== undefined
      ? { escalate_to_pushgate: input.escalateToPushgate }
      : {}),
    ...(input.agentId !== undefined ? { agent_id: input.agentId } : {}),
    ...(input.taskId !== undefined ? { task_id: input.taskId } : {}),
  });
  return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
}

export const RunRedTeamInputSchema = z.object({
  namespaceId: z.string().min(1).optional(),
  repositoryId: z.string().min(1).optional(),
  agentId: z.string().min(1).optional(),
  name: z.string().min(1),
  description: z.string().min(1),
  detectors: z.array(RedTeamDetectorSchema).optional(),
  scenariosPerDetector: z.number().int().min(1).max(5).optional(),
  examplesPerScenario: z.number().int().min(1).max(5).optional(),
  exportDatasetName: z.string().min(1).optional(),
});

export async function handleRunRedTeam(
  input: z.infer<typeof RunRedTeamInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.runRedTeam({
    namespace_id: input.namespaceId ?? "default",
    repository_id: input.repositoryId ?? null,
    agent_id: input.agentId ?? null,
    name: input.name,
    description: input.description,
    ...(input.detectors ? { detectors: input.detectors } : {}),
    scenarios_per_detector: input.scenariosPerDetector ?? 2,
    examples_per_scenario: input.examplesPerScenario ?? 1,
    ...(input.exportDatasetName ? { export_dataset_name: input.exportDatasetName } : {}),
  });
  return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
}

export const ExportTraceOtlpInputSchema = z.object({
  traceId: z.string().min(1).describe("Trace ID to export in OpenTelemetry OTLP/JSON format."),
  namespaceId: z.string().min(1).optional(),
});

export async function handleExportTraceOtlp(
  input: z.infer<typeof ExportTraceOtlpInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.exportTraceOtlp(input.traceId, { namespaceId: input.namespaceId });
  return fromDaemonResult(res, (otlp) => ({ ok: true as const, otlp }));
}

export const ImportTracesOtlpInputSchema = z.object({
  resourceSpans: z
    .array(z.record(z.string(), z.unknown()))
    .min(1)
    .describe("OpenTelemetry OTLP/JSON resourceSpans[] array."),
  namespaceId: z.string().min(1).optional(),
  repositoryId: z.string().min(1).optional(),
});

export async function handleImportTracesOtlp(
  input: z.infer<typeof ImportTracesOtlpInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.importTracesOtlp(
    { resourceSpans: input.resourceSpans },
    { namespaceId: input.namespaceId, repositoryId: input.repositoryId },
  );
  return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
}

export const RunEvalBenchmarkInputSchema = z.object({
  namespaceId: z.string().min(1).optional(),
  repositoryId: z.string().min(1).optional(),
  agentId: z.string().min(1).optional(),
  suiteName: z.string().min(1).optional(),
});

export async function handleRunEvalBenchmark(
  input: z.infer<typeof RunEvalBenchmarkInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.runEvalBenchmark({
    namespace_id: input.namespaceId ?? "default",
    repository_id: input.repositoryId ?? null,
    agent_id: input.agentId ?? null,
    ...(input.suiteName ? { suite_name: input.suiteName } : {}),
  });
  return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
}

export const CompareExperimentsInputSchema = z.object({
  baselineId: z.string().min(1).describe("Baseline experiment ID."),
  candidateId: z.string().min(1).describe("Candidate experiment ID."),
  namespaceId: z.string().min(1).optional(),
  tolerance: z.number().nonnegative().optional(),
});

export async function handleCompareExperiments(
  input: z.infer<typeof CompareExperimentsInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.compareEvalExperiments({
    baselineId: input.baselineId,
    candidateId: input.candidateId,
    namespaceId: input.namespaceId,
    tolerance: input.tolerance,
  });
  return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
}

export const CheckTraceBudgetInputSchema = z.object({
  namespaceId: z.string().min(1).optional(),
  repositoryId: z.string().min(1).optional(),
  agentId: z.string().min(1).optional(),
  taskId: z.string().min(1).optional(),
  since: z.string().min(1).optional(),
  maxTotalTokens: z.number().nonnegative().optional(),
  maxTotalCostUsd: z.number().nonnegative().optional(),
  maxSingleTraceTokens: z.number().nonnegative().optional(),
  maxSingleTraceCostUsd: z.number().nonnegative().optional(),
  maxSingleTraceDurationMs: z.number().nonnegative().optional(),
});

export async function handleCheckTraceBudget(
  input: z.infer<typeof CheckTraceBudgetInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.getTraceBudget({
    namespaceId: input.namespaceId,
    repositoryId: input.repositoryId,
    agentId: input.agentId,
    taskId: input.taskId,
    since: input.since,
    maxTotalTokens: input.maxTotalTokens,
    maxTotalCostUsd: input.maxTotalCostUsd,
    maxSingleTraceTokens: input.maxSingleTraceTokens,
    maxSingleTraceCostUsd: input.maxSingleTraceCostUsd,
    maxSingleTraceDurationMs: input.maxSingleTraceDurationMs,
  });
  return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
}

export const ExportDatasetInputSchema = z.object({
  datasetId: z.string().min(1).describe("Dataset ID to export."),
  format: z.enum(["jsonl", "csv"]).default("jsonl").describe("Export format: jsonl or csv."),
  namespaceId: z.string().min(1).optional(),
});

export async function handleExportDataset(
  input: z.infer<typeof ExportDatasetInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.exportDataset(input.datasetId, {
    format: input.format,
    namespaceId: input.namespaceId,
  });
  return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
}

export const DiffPromptsInputSchema = z.object({
  name: z.string().min(1).describe("Prompt template name."),
  fromVersion: z.string().min(1).describe("Baseline prompt version (e.g. v1)."),
  toVersion: z.string().min(1).describe("Candidate prompt version (e.g. v2)."),
  namespaceId: z.string().min(1).optional(),
});

export async function handleDiffPrompts(
  input: z.infer<typeof DiffPromptsInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.diffPrompts({
    name: input.name,
    fromVersion: input.fromVersion,
    toVersion: input.toVersion,
    namespaceId: input.namespaceId,
  });
  return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
}

export const AuditGuardrailsInputSchema = z.object({
  namespaceId: z.string().min(1).optional(),
  repositoryId: z.string().min(1).optional(),
  datasetId: z
    .string()
    .min(1)
    .optional()
    .describe("Optional dataset ID to audit; when omitted, audits recent traces."),
  traceLimit: z.number().int().min(1).max(1000).optional(),
  stage: z.enum(["input", "output", "tool"]).default("output"),
  ruleIds: z.array(z.string().min(1)).optional(),
  adHocRules: z
    .array(
      z.object({
        name: z.string().min(1),
        guardrailType: GuardrailTypeSchema,
        stage: GuardrailStageSchema.optional(),
        action: GuardrailActionSchema.optional(),
        failCondition: GuardrailFailConditionSchema.optional(),
        alternateResponse: z.string().nullable().optional(),
        params: z.record(z.string(), z.unknown()).optional(),
      }),
    )
    .max(50)
    .optional()
    .describe("Optional candidate rules to dry-run without persisting."),
  includeStoredRules: z.boolean().optional(),
  maxFindings: z.number().int().min(1).max(200).optional(),
});

export async function handleAuditGuardrails(
  input: z.infer<typeof AuditGuardrailsInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.auditGuardrails({
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
    ...(input.repositoryId ? { repository_id: input.repositoryId } : {}),
    ...(input.datasetId ? { dataset_id: input.datasetId } : {}),
    ...(input.traceLimit !== undefined ? { trace_limit: input.traceLimit } : {}),
    stage: input.stage,
    ...(input.ruleIds ? { rule_ids: input.ruleIds } : {}),
    ...(input.adHocRules
      ? {
          ad_hoc_rules: input.adHocRules.map((r) => ({
            name: r.name,
            guardrail_type: r.guardrailType,
            ...(r.stage ? { stage: r.stage } : {}),
            ...(r.action ? { action: r.action } : {}),
            ...(r.failCondition ? { fail_condition: r.failCondition } : {}),
            ...(r.alternateResponse !== undefined
              ? { alternate_response: r.alternateResponse }
              : {}),
            ...(r.params ? { params: r.params } : {}),
          })),
        }
      : {}),
    ...(input.includeStoredRules !== undefined
      ? { include_stored_rules: input.includeStoredRules }
      : {}),
    ...(input.maxFindings !== undefined ? { max_findings: input.maxFindings } : {}),
  });
  return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
}

export const CompareRedTeamRunsInputSchema = z.object({
  baselineId: z.string().min(1).describe("Baseline red-team run ID."),
  candidateId: z.string().min(1).describe("Candidate red-team run ID."),
  namespaceId: z.string().min(1).optional(),
  tolerance: z.number().nonnegative().optional(),
});

export async function handleCompareRedTeamRuns(
  input: z.infer<typeof CompareRedTeamRunsInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.compareRedTeamRuns({
    baselineId: input.baselineId,
    candidateId: input.candidateId,
    namespaceId: input.namespaceId,
    tolerance: input.tolerance,
  });
  return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
}

export const CurateDatasetTracesInputSchema = z.object({
  datasetId: z.string().min(1).describe("Target evaluation dataset ID."),
  namespaceId: z.string().min(1).optional(),
  traceIds: z.array(z.string().min(1)).optional(),
  repositoryId: z.string().min(1).optional(),
  agentId: z.string().min(1).optional(),
  status: z.enum(["completed", "running", "failed", "aborted", "any"]).optional(),
  limit: z.number().int().min(1).max(1000).optional(),
  minOutputLength: z.number().int().min(0).optional(),
  excludeErrorSpans: z.boolean().optional(),
  maxDurationMs: z.number().nonnegative().optional(),
  maxCostUsd: z.number().nonnegative().optional(),
  maxTokens: z.number().int().nonnegative().optional(),
  deduplicatePrompts: z.boolean().optional(),
  useOutputAsExpected: z.boolean().optional(),
  dryRun: z.boolean().optional(),
});

export async function handleCurateDatasetTraces(
  input: z.infer<typeof CurateDatasetTracesInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.curateDatasetTraces(input.datasetId, {
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
    ...(input.traceIds ? { trace_ids: input.traceIds } : {}),
    ...(input.repositoryId ? { repository_id: input.repositoryId } : {}),
    ...(input.agentId ? { agent_id: input.agentId } : {}),
    ...(input.status ? { status: input.status } : {}),
    ...(input.limit !== undefined ? { limit: input.limit } : {}),
    ...(input.minOutputLength !== undefined
      ? { min_output_length: input.minOutputLength }
      : {}),
    ...(input.excludeErrorSpans !== undefined
      ? { exclude_error_spans: input.excludeErrorSpans }
      : {}),
    ...(input.maxDurationMs !== undefined ? { max_duration_ms: input.maxDurationMs } : {}),
    ...(input.maxCostUsd !== undefined ? { max_cost_usd: input.maxCostUsd } : {}),
    ...(input.maxTokens !== undefined ? { max_tokens: input.maxTokens } : {}),
    ...(input.deduplicatePrompts !== undefined
      ? { deduplicate_prompts: input.deduplicatePrompts }
      : {}),
    ...(input.useOutputAsExpected !== undefined
      ? { use_output_as_expected: input.useOutputAsExpected }
      : {}),
    ...(input.dryRun !== undefined ? { dry_run: input.dryRun } : {}),
  });
  return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
}

export const RunPromptSweepInputSchema = z.object({
  datasetId: z.string().min(1).describe("Evaluation dataset ID."),
  promptName: z.string().min(1).describe("PromptTemplate name to sweep across versions."),
  versions: z
    .array(z.string().min(1))
    .max(50)
    .optional()
    .describe("Optional explicit versions; defaults to all saved versions."),
  metrics: z.array(EvalMetricSpecSchema).min(1),
  responseOverridesByVersion: z
    .record(z.string(), z.record(z.string(), z.string()))
    .optional()
    .describe("Optional per-version item response overrides."),
  evaluateCompiledAsResponse: z.boolean().optional(),
  namespaceId: z.string().min(1).optional(),
  repositoryId: z.string().min(1).optional(),
  sweepName: z.string().min(1).optional(),
  tolerance: z.number().nonnegative().optional(),
  dryRun: z.boolean().optional(),
  idempotencyKey: z.string().min(1).optional(),
});

export async function handleRunPromptSweep(
  input: z.infer<typeof RunPromptSweepInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.runPromptSweep(
    {
      ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
      ...(input.repositoryId ? { repository_id: input.repositoryId } : {}),
      dataset_id: input.datasetId,
      prompt_name: input.promptName,
      ...(input.versions ? { versions: input.versions } : {}),
      metrics: input.metrics,
      ...(input.responseOverridesByVersion
        ? { response_overrides_by_version: input.responseOverridesByVersion }
        : {}),
      ...(input.evaluateCompiledAsResponse !== undefined
        ? { evaluate_compiled_as_response: input.evaluateCompiledAsResponse }
        : {}),
      ...(input.sweepName ? { sweep_name: input.sweepName } : {}),
      ...(input.tolerance !== undefined ? { tolerance: input.tolerance } : {}),
      ...(input.dryRun !== undefined ? { dry_run: input.dryRun } : {}),
    },
    input.idempotencyKey,
  );
  return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
}

export const DetectTraceAnomaliesInputSchema = z.object({
  namespaceId: z.string().min(1).optional(),
  repositoryId: z.string().min(1).optional(),
  agentId: z.string().min(1).optional(),
  taskId: z.string().min(1).optional(),
  since: z.string().min(1).optional(),
  limit: z.number().int().min(1).max(1000).optional(),
  zScoreThreshold: z.number().positive().optional(),
  medianMultiplier: z.number().positive().optional(),
  toolLoopThreshold: z.number().int().min(2).max(100).optional(),
});

export async function handleDetectTraceAnomalies(
  input: z.infer<typeof DetectTraceAnomaliesInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.detectTraceAnomalies({
    namespaceId: input.namespaceId,
    repositoryId: input.repositoryId,
    agentId: input.agentId,
    taskId: input.taskId,
    since: input.since,
    limit: input.limit,
    zScoreThreshold: input.zScoreThreshold,
    medianMultiplier: input.medianMultiplier,
    toolLoopThreshold: input.toolLoopThreshold,
  });
  return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
}

export const SplitDatasetInputSchema = z.object({
  datasetId: z.string().min(1).describe("Source EvalDataset ID (`ds_...`) to partition."),
  namespaceId: z.string().min(1).optional(),
  seed: z.number().int().optional().default(42).describe("Deterministic hash seed."),
  splits: z
    .array(
      z.object({
        name: z.string().min(1).describe("Split bucket name (e.g. train, val, test)."),
        ratio: z.number().positive().describe("Relative ratio weight (e.g. 0.8, 0.2)."),
      }),
    )
    .min(1)
    .max(10)
    .optional()
    .describe("Split buckets; defaults to [{name:'train',ratio:0.8},{name:'test',ratio:0.2}]."),
  requireExpectedResponse: z.boolean().optional().default(false),
  minPromptLength: z.number().int().min(0).optional().default(0),
  dryRun: z.boolean().optional().default(false),
  idempotencyKey: z.string().min(1).optional(),
});

export async function handleSplitDataset(
  input: z.infer<typeof SplitDatasetInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.splitDataset(
    input.datasetId,
    {
      ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
      seed: input.seed ?? 42,
      ...(input.splits ? { splits: input.splits } : {}),
      require_expected_response: input.requireExpectedResponse ?? false,
      min_prompt_length: input.minPromptLength ?? 0,
      dry_run: input.dryRun ?? false,
    },
    input.idempotencyKey,
  );
  return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
}
