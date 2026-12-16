import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { zodToJsonSchema } from "zod-to-json-schema";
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
} from "./analytics.js";
import {
  WebhookSubscriptionSchema,
  WebhookDeliverySchema,
} from "./webhooks.js";

/**
 * Generates JSON Schema files from the zod source-of-truth schemas.
 * These are the canonical wire-contract artifacts that non-TypeScript
 * consumers (other languages, external tooling) read.
 *
 * Run via `pnpm --filter @gitamesh/protocol generate-schemas`.
 */

const __dirname = dirname(fileURLToPath(import.meta.url));
const outDir = join(__dirname, "..", "schemas");

mkdirSync(outDir, { recursive: true });

const targets: Array<[string, unknown]> = [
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
  ["WebhookSubscription", WebhookSubscriptionSchema],
  ["WebhookDelivery", WebhookDeliverySchema],
];

for (const [name, schema] of targets) {
  const jsonSchema = zodToJsonSchema(schema as never, name);
  const outPath = join(outDir, `${name}.schema.json`);
  writeFileSync(outPath, `${JSON.stringify(jsonSchema, null, 2)}\n`, "utf-8");
  // eslint-disable-next-line no-console
  console.log(`wrote ${outPath}`);
}
