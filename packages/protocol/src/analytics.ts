import { z } from "zod";

/**
 * Property-graph projection and conversation/coordination analytics contracts
 * (implementing docs/conversation-analytics-proposal.md).
 */

const propsSchema = z.record(z.string(), z.unknown());

export const GRAPH_NODE_LABELS = [
  "Agent",
  "Message",
  "Conversation",
  "Task",
  "Attempt",
  "Outcome",
] as const;
export type GraphNodeLabel = (typeof GRAPH_NODE_LABELS)[number];
export const GraphNodeLabelSchema = z.enum(GRAPH_NODE_LABELS);

export const GRAPH_EDGE_TYPES = [
  "SENT",
  "TO",
  "REPLIES_TO",
  "ABOUT",
  "IN",
  "CONTAINS",
  "DEPENDS_ON",
  "PERFORMED",
  "HAS_ATTEMPT",
  "HAS_OUTCOME",
  "SUPPORTED_BY",
] as const;
export type GraphEdgeType = (typeof GRAPH_EDGE_TYPES)[number];
export const GraphEdgeTypeSchema = z.enum(GRAPH_EDGE_TYPES);

export const GraphNodeSchema = z.object({
  node_id: z.string(),
  label: GraphNodeLabelSchema,
  namespace_id: z.string(),
  repository_id: z.string().nullable(),
  source_id: z.string(),
  occurred_at: z.string().datetime().nullable(),
  redacted_at: z.string().datetime().nullable(),
  properties: propsSchema,
});
export type GraphNode = z.infer<typeof GraphNodeSchema>;

export const GraphEdgeSchema = z.object({
  edge_id: z.string(),
  edge_type: GraphEdgeTypeSchema,
  from_node_id: z.string(),
  to_node_id: z.string(),
  namespace_id: z.string(),
  repository_id: z.string().nullable(),
  source_ref: z.string(),
  occurred_at: z.string().datetime().nullable(),
  redacted_at: z.string().datetime().nullable(),
  properties: propsSchema,
});
export type GraphEdge = z.infer<typeof GraphEdgeSchema>;

export const GraphCheckpointSchema = z.object({
  projector_id: z.string(),
  projection_version: z.number().int().positive(),
  last_applied_cursor: z.number().int().nonnegative(),
  updated_at: z.string().datetime(),
});
export type GraphCheckpoint = z.infer<typeof GraphCheckpointSchema>;

/** Existing global projector metadata, available to unrestricted callers. */
export const UnrestrictedGraphFreshnessSchema = z.object({
  projector_id: z.string(),
  projection_version: z.number().int().positive(),
  metadata_visibility: z.literal("global").optional(),
  last_applied_cursor: z.number().int().nonnegative(),
  latest_source_cursor: z.number().int().nonnegative(),
  lag_events: z.number().int().nonnegative(),
  is_current: z.boolean(),
  updated_at: z.string().datetime().nullable(),
});

/** Null means withheld, not zero lag or a current namespace-local projection. */
export const RedactedGraphFreshnessSchema = z.object({
  projector_id: z.string(),
  projection_version: z.number().int().positive(),
  metadata_visibility: z.literal("redacted"),
  last_applied_cursor: z.null(),
  latest_source_cursor: z.null(),
  lag_events: z.null(),
  is_current: z.null(),
  updated_at: z.null(),
}).strict();

export const GraphFreshnessSchema = z.union([
  UnrestrictedGraphFreshnessSchema,
  RedactedGraphFreshnessSchema,
]);
export type GraphFreshness = z.infer<typeof GraphFreshnessSchema>;
