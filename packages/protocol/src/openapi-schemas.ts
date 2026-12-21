import { zodToJsonSchema } from "zod-to-json-schema";
import { z } from "zod";
import {
  EventEnvelopeSchema,
  TaskSchema,
  AgentSchema,
  DeviceSchema,
  RepositorySchema,
  WorktreeSchema,
  WorkspaceSessionSchema,
  WorkflowSchema,
  IntegrationCandidateSchema,
  ResourceClaimSchema,
} from "./entities.js";
import {
  AgentTraceSchema,
  TraceSpanSchema,
  EvalDatasetSchema,
  EvalExperimentSchema,
  PromptTemplateSchema,
  GuardrailRuleSchema,
  RedTeamRunSchema,
} from "./catalyst.js";
import {
  GraphNodeSchema,
  GraphEdgeSchema,
  GraphCheckpointSchema,
  GraphFreshnessSchema,
} from "./analytics.js";
import {
  WebhookSubscriptionSchema,
  WebhookDeliverySchema,
} from "./webhooks.js";
import {
  PushgateConfigSchema,
  PushgatePolicyRuleSchema,
  PushgatePendingRequestSchema,
  PushgateAuditEntrySchema,
  PushgatePolicyEvaluationSchema,
  PushgateAnalyticsSchema,
} from "./pushgate.js";
import {
  RelayNodeConfigSchema,
  RelayPeerNodeSchema,
  RelayFederatedAgentSchema,
  RelayExposedToolSchema,
  RelayFrameSchema,
  RelaySshSpecSchema,
} from "./relay.js";

const ProblemDetailsZodSchema = z.object({
  type: z.string(),
  title: z.string(),
  status: z.number().int(),
  detail: z.string().optional(),
  instance: z.string().optional(),
  extensions: z.record(z.string(), z.unknown()).optional(),
});

let cachedComponentSchemas: Record<string, Record<string, unknown>> | null = null;

/**
 * Returns OpenAPI 3.1 `components.schemas` objects derived directly from
 * `@gitamesh/protocol`'s canonical Zod schemas (cached after first generation).
 */
export function getProtocolJsonSchemas(): Record<string, Record<string, unknown>> {
  if (cachedComponentSchemas) {
    return cachedComponentSchemas;
  }

  const targets: Array<[string, unknown]> = [
    ["ProblemDetails", ProblemDetailsZodSchema],
    ["EventEnvelope", EventEnvelopeSchema],
    ["Task", TaskSchema],
    ["Agent", AgentSchema],
    ["Device", DeviceSchema],
    ["Repository", RepositorySchema],
    ["Worktree", WorktreeSchema],
    ["WorkspaceSession", WorkspaceSessionSchema],
    ["Workflow", WorkflowSchema],
    ["IntegrationCandidate", IntegrationCandidateSchema],
    ["ResourceClaim", ResourceClaimSchema],
    ["AgentTrace", AgentTraceSchema],
    ["TraceSpan", TraceSpanSchema],
    ["EvalDataset", EvalDatasetSchema],
    ["EvalExperiment", EvalExperimentSchema],
    ["PromptTemplate", PromptTemplateSchema],
    ["GuardrailRule", GuardrailRuleSchema],
    ["RedTeamRun", RedTeamRunSchema],
    ["GraphNode", GraphNodeSchema],
    ["GraphEdge", GraphEdgeSchema],
    ["GraphCheckpoint", GraphCheckpointSchema],
    ["GraphFreshness", GraphFreshnessSchema],
    ["WebhookSubscription", WebhookSubscriptionSchema],
    ["WebhookDelivery", WebhookDeliverySchema],
    ["PushgateConfig", PushgateConfigSchema],
    ["PushgatePolicyRule", PushgatePolicyRuleSchema],
    ["PushgatePendingRequest", PushgatePendingRequestSchema],
    ["PushgateAuditEntry", PushgateAuditEntrySchema],
    ["PushgatePolicyEvaluation", PushgatePolicyEvaluationSchema],
    ["PushgateAnalytics", PushgateAnalyticsSchema],
    ["RelayNodeConfig", RelayNodeConfigSchema],
    ["RelayPeerNode", RelayPeerNodeSchema],
    ["RelayFederatedAgent", RelayFederatedAgentSchema],
    ["RelayExposedTool", RelayExposedToolSchema],
    ["RelayFrame", RelayFrameSchema],
    ["RelaySshSpec", RelaySshSpecSchema],
  ];

  const out: Record<string, Record<string, unknown>> = {};
  for (const [name, zodSchema] of targets) {
    const raw = zodToJsonSchema(zodSchema as never, {
      name,
      $refStrategy: "none",
    }) as Record<string, unknown>;
    const defs = raw.definitions as Record<string, Record<string, unknown>> | undefined;
    const unwrapped = defs?.[name] ?? raw;
    const cleaned = { ...unwrapped };
    delete cleaned.$schema;
    out[name] = cleaned;
  }

  cachedComponentSchemas = out;
  return out;
}
