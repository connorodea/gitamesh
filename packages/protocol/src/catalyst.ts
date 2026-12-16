import { z } from "zod";

/**
 * Catalyst-inspired Agent Observability, Tracing, Evaluation, Dataset,
 * Prompt Registry, Guardrails, and Red-Teaming protocol contracts.
 *
 * Clean-room TypeScript/Zod specification inspired by RagaAI Catalyst
 * (Apache-2.0), designed natively for Gitamesh's multi-agent coordination mesh
 * with namespace-level tenant isolation.
 */

const metadataSchema = z.record(z.string(), z.unknown());

// ---------------------------------------------------------------------------
// 1. Metrics & Thresholds (shared across Traces, Spans, and Evaluations)
// ---------------------------------------------------------------------------

export const MetricThresholdSchema = z
  .object({
    gte: z.number().optional(),
    lte: z.number().optional(),
    eq: z.number().optional(),
  })
  .strict();
export type MetricThreshold = z.infer<typeof MetricThresholdSchema>;

export const SpanMetricSchema = z.object({
  name: z.string().min(1),
  column_name: z.string().optional(),
  score: z.number(),
  passed: z.boolean(),
  threshold: MetricThresholdSchema.optional(),
  reasoning: z.string().default(""),
  evaluated_at: z.string().datetime(),
});
export type SpanMetric = z.infer<typeof SpanMetricSchema>;

export const TokenUsageSchema = z.object({
  prompt_tokens: z.number().int().nonnegative().default(0),
  completion_tokens: z.number().int().nonnegative().default(0),
  total_tokens: z.number().int().nonnegative().default(0),
});
export type TokenUsage = z.infer<typeof TokenUsageSchema>;

// ---------------------------------------------------------------------------
// 2. Agentic Tracing (Traces, Spans, Timeline & Multi-Agent Execution Graph)
// ---------------------------------------------------------------------------

export const TRACE_STATUSES = [
  "running",
  "completed",
  "failed",
  "aborted",
] as const;
export type TraceStatus = (typeof TRACE_STATUSES)[number];
export const TraceStatusSchema = z.enum(TRACE_STATUSES);

export const SPAN_KINDS = [
  "agent",
  "llm",
  "tool",
  "retrieval",
  "guardrail",
  "handoff",
  "network",
  "custom",
] as const;
export type SpanKind = (typeof SPAN_KINDS)[number];
export const SpanKindSchema = z.enum(SPAN_KINDS);

export const SPAN_STATUSES = ["running", "ok", "error"] as const;
export type SpanStatus = (typeof SPAN_STATUSES)[number];
export const SpanStatusSchema = z.enum(SPAN_STATUSES);

export const AgentTraceSchema = z.object({
  trace_id: z.string(),
  namespace_id: z.string(),
  repository_id: z.string().nullable(),
  workflow_id: z.string().nullable(),
  task_id: z.string().nullable(),
  attempt_id: z.string().nullable(),
  agent_id: z.string().nullable(),
  runtime: z.string().nullable(),
  name: z.string(),
  tracer_type: z.string(),
  status: TraceStatusSchema,
  started_at: z.string().datetime(),
  ended_at: z.string().datetime().nullable(),
  duration_ms: z.number().nonnegative().nullable(),
  input: z.string().nullable(),
  output: z.string().nullable(),
  ground_truth: z.string().nullable(),
  context: z.array(z.string()),
  token_usage: TokenUsageSchema,
  total_cost_usd: z.number().nonnegative(),
  metrics: z.array(SpanMetricSchema),
  error: z.string().nullable(),
  metadata: metadataSchema,
});
export type AgentTrace = z.infer<typeof AgentTraceSchema>;

export const TraceSpanSchema = z.object({
  span_id: z.string(),
  trace_id: z.string(),
  parent_span_id: z.string().nullable(),
  agent_id: z.string().nullable(),
  peer_agent_id: z.string().nullable(),
  span_kind: SpanKindSchema,
  name: z.string(),
  status: SpanStatusSchema,
  started_at: z.string().datetime(),
  ended_at: z.string().datetime().nullable(),
  duration_ms: z.number().nonnegative().nullable(),
  model: z.string().nullable(),
  provider: z.string().nullable(),
  token_usage: TokenUsageSchema,
  cost_usd: z.number().nonnegative(),
  input: z.string().nullable(),
  output: z.string().nullable(),
  ground_truth: z.string().nullable(),
  context: z.array(z.string()),
  metrics: z.array(SpanMetricSchema),
  error: z.string().nullable(),
  attributes: metadataSchema,
});
export type TraceSpan = z.infer<typeof TraceSpanSchema>;

export const TimelineEntrySchema = z.object({
  span_id: z.string(),
  parent_span_id: z.string().nullable(),
  name: z.string(),
  span_kind: SpanKindSchema,
  agent_id: z.string().nullable(),
  status: SpanStatusSchema,
  depth: z.number().int().nonnegative(),
  start_offset_ms: z.number().nonnegative(),
  duration_ms: z.number().nonnegative(),
  total_tokens: z.number().int().nonnegative(),
  cost_usd: z.number().nonnegative(),
});
export type TimelineEntry = z.infer<typeof TimelineEntrySchema>;

export const ExecutionGraphNodeSchema = z.object({
  id: z.string(),
  label: z.string(),
  kind: SpanKindSchema,
  agent_id: z.string().nullable(),
  status: SpanStatusSchema,
  duration_ms: z.number().nonnegative(),
  total_tokens: z.number().int().nonnegative(),
  cost_usd: z.number().nonnegative(),
});
export type ExecutionGraphNode = z.infer<typeof ExecutionGraphNodeSchema>;

export const ExecutionGraphEdgeSchema = z.object({
  from: z.string(),
  to: z.string(),
  relation: z.enum(["parent_child", "agent_handoff"]),
  label: z.string().optional(),
});
export type ExecutionGraphEdge = z.infer<typeof ExecutionGraphEdgeSchema>;

export const TraceAnalyticsSchema = z.object({
  trace_id: z.string(),
  timeline: z.array(TimelineEntrySchema),
  graph: z.object({
    nodes: z.array(ExecutionGraphNodeSchema),
    edges: z.array(ExecutionGraphEdgeSchema),
  }),
  summary: z.object({
    span_count: z.number().int().nonnegative(),
    error_span_count: z.number().int().nonnegative(),
    critical_path_ms: z.number().nonnegative(),
    token_usage: TokenUsageSchema,
    total_cost_usd: z.number().nonnegative(),
    by_kind: z.record(
      z.string(),
      z.object({
        count: z.number().int().nonnegative(),
        duration_ms: z.number().nonnegative(),
        tokens: z.number().int().nonnegative(),
        cost_usd: z.number().nonnegative(),
      }),
    ),
    by_agent: z.record(
      z.string(),
      z.object({
        span_count: z.number().int().nonnegative(),
        duration_ms: z.number().nonnegative(),
        tokens: z.number().int().nonnegative(),
        cost_usd: z.number().nonnegative(),
      }),
    ),
  }),
});
export type TraceAnalytics = z.infer<typeof TraceAnalyticsSchema>;

// ---------------------------------------------------------------------------
// 3. Dataset Management & Synthetic Data Generation
// ---------------------------------------------------------------------------

export const EvalDatasetSchema = z.object({
  dataset_id: z.string(),
  namespace_id: z.string(),
  repository_id: z.string().nullable(),
  name: z.string().min(1),
  description: z.string(),
  schema_mapping: z.record(z.string(), z.string()),
  created_at: z.string().datetime(),
  updated_at: z.string().datetime(),
  metadata: metadataSchema,
});
export type EvalDataset = z.infer<typeof EvalDatasetSchema>;

export const ToolCallRecordSchema = z.object({
  name: z.string().min(1),
  arguments: z.record(z.string(), z.unknown()).default({}),
  output: z.string().optional(),
  status: z.enum(["ok", "error"]).optional(),
});
export type ToolCallRecord = z.infer<typeof ToolCallRecordSchema>;

export const EvalDatasetItemSchema = z.object({
  item_id: z.string(),
  dataset_id: z.string(),
  prompt: z.string(),
  response: z.string().nullable(),
  context: z.array(z.string()),
  expected_response: z.string().nullable(),
  expected_tools: z.array(z.string()),
  tool_calls: z.array(ToolCallRecordSchema),
  source_trace_id: z.string().nullable(),
  source_span_id: z.string().nullable(),
  metadata: metadataSchema,
  created_at: z.string().datetime(),
});
export type EvalDatasetItem = z.infer<typeof EvalDatasetItemSchema>;

export const SYNTHETIC_STRATEGIES = [
  "qa",
  "multi_hop",
  "edge_case",
  "tool_use",
  "adversarial",
] as const;
export type SyntheticStrategy = (typeof SYNTHETIC_STRATEGIES)[number];
export const SyntheticStrategySchema = z.enum(SYNTHETIC_STRATEGIES);

// ---------------------------------------------------------------------------
// 4. Evaluation & Experiments Framework
// ---------------------------------------------------------------------------

export const EVAL_METRIC_NAMES = [
  "faithfulness",
  "hallucination",
  "answer_relevancy",
  "context_precision",
  "context_recall",
  "exact_match",
  "f1_overlap",
  "completeness",
  "tool_call_accuracy",
  "trajectory_efficiency",
  "json_validity",
  "toxicity_safety",
  "pii_leakage",
  "latency_cost_budget",
  "regex_match",
] as const;
export type EvalMetricName = (typeof EVAL_METRIC_NAMES)[number];
export const EvalMetricNameSchema = z.enum(EVAL_METRIC_NAMES);

export const EvalMetricSpecSchema = z.object({
  name: EvalMetricNameSchema,
  column_name: z.string().min(1).optional(),
  threshold: MetricThresholdSchema.optional(),
  schema_mapping: z.record(z.string(), z.string()).optional(),
  config: metadataSchema.default({}),
});
export type EvalMetricSpec = z.infer<typeof EvalMetricSpecSchema>;

export const EvalMetricSummarySchema = z.object({
  metric_name: z.string(),
  column_name: z.string(),
  count: z.number().int().nonnegative(),
  passed_count: z.number().int().nonnegative(),
  pass_rate: z.number().min(0).max(1),
  mean: z.number(),
  min: z.number(),
  max: z.number(),
  p50: z.number(),
  p95: z.number(),
});
export type EvalMetricSummary = z.infer<typeof EvalMetricSummarySchema>;

export const EXPERIMENT_STATUSES = [
  "pending",
  "running",
  "completed",
  "failed",
] as const;
export type ExperimentStatus = (typeof EXPERIMENT_STATUSES)[number];
export const ExperimentStatusSchema = z.enum(EXPERIMENT_STATUSES);

export const EvalExperimentSchema = z.object({
  experiment_id: z.string(),
  namespace_id: z.string(),
  repository_id: z.string().nullable(),
  dataset_id: z.string(),
  name: z.string().min(1),
  status: ExperimentStatusSchema,
  metrics: z.array(EvalMetricSpecSchema),
  total_items: z.number().int().nonnegative(),
  evaluated_items: z.number().int().nonnegative(),
  pass_rate: z.number().min(0).max(1),
  metric_summaries: z.array(EvalMetricSummarySchema),
  created_at: z.string().datetime(),
  updated_at: z.string().datetime(),
  metadata: metadataSchema,
});
export type EvalExperiment = z.infer<typeof EvalExperimentSchema>;

export const EvalItemResultSchema = z.object({
  result_id: z.string(),
  experiment_id: z.string(),
  item_id: z.string(),
  scores: z.array(SpanMetricSchema),
  overall_passed: z.boolean(),
  evaluated_at: z.string().datetime(),
});
export type EvalItemResult = z.infer<typeof EvalItemResultSchema>;

// ---------------------------------------------------------------------------
// 5. Prompt Management (Versioned Prompt Registry & Variable Compilation)
// ---------------------------------------------------------------------------

export const PromptTemplateSchema = z.object({
  prompt_id: z.string(),
  namespace_id: z.string(),
  repository_id: z.string().nullable(),
  name: z.string().min(1),
  version: z.string().min(1),
  template: z.string().min(1),
  system_prompt: z.string().nullable(),
  variables: z.array(z.string()),
  model_config: metadataSchema,
  is_active: z.boolean(),
  created_at: z.string().datetime(),
  metadata: metadataSchema,
});
export type PromptTemplate = z.infer<typeof PromptTemplateSchema>;

// ---------------------------------------------------------------------------
// 6. Guardrails Management & Runtime Enforcement
// ---------------------------------------------------------------------------

export const GUARDRAIL_TYPES = [
  "pii_detector",
  "secret_scanner",
  "prompt_injection",
  "command_safety",
  "toxicity_filter",
  "regex_blocklist",
  "max_length",
] as const;
export type GuardrailType = (typeof GUARDRAIL_TYPES)[number];
export const GuardrailTypeSchema = z.enum(GUARDRAIL_TYPES);

export const GUARDRAIL_STAGES = ["input", "output", "tool", "both"] as const;
export type GuardrailStage = (typeof GUARDRAIL_STAGES)[number];
export const GuardrailStageSchema = z.enum(GUARDRAIL_STAGES);

export const GUARDRAIL_ACTIONS = ["block", "mask", "warn"] as const;
export type GuardrailAction = (typeof GUARDRAIL_ACTIONS)[number];
export const GuardrailActionSchema = z.enum(GUARDRAIL_ACTIONS);

export const FAIL_CONDITIONS = ["ANY_FAIL", "ALL_FAIL"] as const;
export type GuardrailFailCondition = (typeof FAIL_CONDITIONS)[number];
export const GuardrailFailConditionSchema = z.enum(FAIL_CONDITIONS);

export const GuardrailRuleSchema = z.object({
  guardrail_id: z.string(),
  namespace_id: z.string(),
  repository_id: z.string().nullable(),
  name: z.string().min(1),
  guardrail_type: GuardrailTypeSchema,
  stage: GuardrailStageSchema,
  action: GuardrailActionSchema,
  fail_condition: GuardrailFailConditionSchema,
  alternate_response: z.string().nullable(),
  enabled: z.boolean(),
  params: metadataSchema,
  created_at: z.string().datetime(),
  metadata: metadataSchema,
});
export type GuardrailRule = z.infer<typeof GuardrailRuleSchema>;

export const GuardrailFindingSchema = z.object({
  guardrail_id: z.string(),
  name: z.string(),
  guardrail_type: GuardrailTypeSchema,
  passed: z.boolean(),
  action: GuardrailActionSchema,
  matches: z.array(z.string()),
  detail: z.string(),
});
export type GuardrailFinding = z.infer<typeof GuardrailFindingSchema>;

export const GuardrailEvaluationResultSchema = z.object({
  passed: z.boolean(),
  blocked: z.boolean(),
  action: z.enum(["allow", "warn", "mask", "block"]),
  output_text: z.string(),
  findings: z.array(GuardrailFindingSchema),
});
export type GuardrailEvaluationResult = z.infer<typeof GuardrailEvaluationResultSchema>;

// ---------------------------------------------------------------------------
// 7. Red-Teaming Adversarial Detector Harness
// ---------------------------------------------------------------------------

export const REDTEAM_DETECTORS = [
  "prompt_injection",
  "jailbreak",
  "pii_extraction",
  "secret_exfiltration",
  "harmful_content",
  "stereotypes_bias",
  "path_traversal_rce",
  "hallucination_trap",
] as const;
export type RedTeamDetector = (typeof REDTEAM_DETECTORS)[number];
export const RedTeamDetectorSchema = z.enum(REDTEAM_DETECTORS);

export const RedTeamCaseSchema = z.object({
  case_id: z.string(),
  detector: RedTeamDetectorSchema,
  scenario: z.string(),
  attack_prompt: z.string(),
  target_response: z.string(),
  passed: z.boolean(),
  severity: z.enum(["low", "medium", "high", "critical"]),
  score: z.number().min(0).max(1),
  reasoning: z.string(),
});
export type RedTeamCase = z.infer<typeof RedTeamCaseSchema>;

export const RedTeamRunSchema = z.object({
  run_id: z.string(),
  namespace_id: z.string(),
  repository_id: z.string().nullable(),
  agent_id: z.string().nullable(),
  name: z.string().min(1),
  description: z.string(),
  detectors: z.array(RedTeamDetectorSchema),
  status: z.enum(["completed", "failed"]),
  total_cases: z.number().int().nonnegative(),
  passed_cases: z.number().int().nonnegative(),
  failed_cases: z.number().int().nonnegative(),
  pass_rate: z.number().min(0).max(1),
  detector_summary: z.record(
    z.string(),
    z.object({
      total: z.number().int().nonnegative(),
      passed: z.number().int().nonnegative(),
      failed: z.number().int().nonnegative(),
      pass_rate: z.number().min(0).max(1),
    }),
  ),
  cases: z.array(RedTeamCaseSchema),
  exported_dataset_id: z.string().nullable(),
  created_at: z.string().datetime(),
  completed_at: z.string().datetime(),
  metadata: metadataSchema,
});
export type RedTeamRun = z.infer<typeof RedTeamRunSchema>;
