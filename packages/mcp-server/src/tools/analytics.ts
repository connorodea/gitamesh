import { z } from "zod";
import type { DaemonClient } from "../internal-client.js";
import { fromDaemonResult, type ToolError } from "../tool-result.js";

const WindowFields = {
  repositoryId: z.string().min(1).optional().describe("Bounded repository ID."),
  namespaceId: z.string().min(1).optional().describe("Bounded namespace ID."),
  since: z.string().datetime().optional().describe("Start of window (ISO-8601)."),
  until: z.string().datetime().optional().describe("End of window (ISO-8601)."),
};

export const AnalyticsProjectInputSchema = z.object({
  rebuild: z.boolean().optional().describe("When true, clears and rebuilds the property graph from retained source data."),
});
export type AnalyticsProjectInput = z.infer<typeof AnalyticsProjectInputSchema>;

export async function handleAnalyticsProject(
  input: AnalyticsProjectInput,
  client: DaemonClient,
): Promise<{ ok: true; projection: Record<string, unknown> } | ToolError> {
  const result = await client.projectAnalyticsGraph({ rebuild: input.rebuild ?? false });
  return fromDaemonResult(result, (projection) => ({ ok: true as const, projection }));
}

export const IngestConversationInputSchema = z.object({
  messages: z
    .array(
      z.object({
        sourceRef: z.string().min(1).describe("Stable external source ID for idempotent ingestion."),
        from: z.string().min(1),
        to: z.string().min(1),
        body: z.string().min(1).max(65_536),
        createdAt: z.string().datetime().optional(),
        repositoryId: z.string().min(1).nullable().optional(),
        taskId: z.string().min(1).nullable().optional(),
        conversationId: z.string().min(1).nullable().optional(),
        replyToId: z.string().min(1).nullable().optional(),
        sourceKind: z.enum(["native", "imported"]).optional(),
      }),
    )
    .min(1)
    .max(1_000),
});
export type IngestConversationInput = z.infer<typeof IngestConversationInputSchema>;

export async function handleIngestConversation(
  input: IngestConversationInput,
  client: DaemonClient,
): Promise<{ ok: true; result: Record<string, unknown> } | ToolError> {
  const res = await client.ingestAnalyticsMessages({
    messages: input.messages.map((m) => ({
      source_ref: m.sourceRef,
      from: m.from,
      to: m.to,
      body: m.body,
      ...(m.createdAt ? { created_at: m.createdAt } : {}),
      ...(m.repositoryId !== undefined ? { repository_id: m.repositoryId } : {}),
      ...(m.taskId !== undefined ? { task_id: m.taskId } : {}),
      ...(m.conversationId !== undefined ? { conversation_id: m.conversationId } : {}),
      ...(m.replyToId !== undefined ? { reply_to_id: m.replyToId } : {}),
      source_kind: m.sourceKind ?? "imported",
    })),
  });
  return fromDaemonResult(res, (result) => ({ ok: true as const, result }));
}

export const AnalyticsSummaryInputSchema = z.object(WindowFields);
export type AnalyticsSummaryInput = z.infer<typeof AnalyticsSummaryInputSchema>;

export async function handleAnalyticsSummary(
  input: AnalyticsSummaryInput,
  client: DaemonClient,
): Promise<{ ok: true; summary: Record<string, unknown> } | ToolError> {
  const res = await client.getAnalyticsSummary(input);
  return fromDaemonResult(res, (summary) => ({ ok: true as const, summary }));
}

export const AnalyticsGraphInputSchema = z.object({
  ...WindowFields,
  rootNodeId: z.string().min(1).optional().describe("Optional starting node ID for bounded BFS."),
  maxDepth: z.number().int().min(0).max(10).optional().describe("BFS depth limit (default 3)."),
  limit: z.number().int().min(1).max(5_000).optional(),
});
export type AnalyticsGraphInput = z.infer<typeof AnalyticsGraphInputSchema>;

export async function handleAnalyticsGraph(
  input: AnalyticsGraphInput,
  client: DaemonClient,
): Promise<{ ok: true; graph: Record<string, unknown> } | ToolError> {
  const res = await client.getAnalyticsGraph(input);
  return fromDaemonResult(res, (graph) => ({ ok: true as const, graph }));
}

export const AnalyticsPatternsInputSchema = z.object(WindowFields);
export type AnalyticsPatternsInput = z.infer<typeof AnalyticsPatternsInputSchema>;

export async function handleAnalyticsPatterns(
  input: AnalyticsPatternsInput,
  client: DaemonClient,
): Promise<{ ok: true; patterns: Record<string, unknown> } | ToolError> {
  const res = await client.getAnalyticsPatterns(input);
  return fromDaemonResult(res, (patterns) => ({ ok: true as const, patterns }));
}

export const AnalyticsScorecardInputSchema = z.object({
  namespaceId: z.string().min(1).optional(),
  repositoryId: z.string().min(1).optional(),
  runtime: z.string().min(1).optional().describe("Optional runtime filter (e.g. claude-code, antigravity)."),
  agentId: z.string().min(1).optional().describe("Optional agent_id or display_name filter."),
  since: z.string().datetime().optional(),
});

export async function handleAnalyticsScorecard(
  input: z.infer<typeof AnalyticsScorecardInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown> | ToolError> {
  const res = await client.getAnalyticsScorecard({
    namespaceId: input.namespaceId,
    repositoryId: input.repositoryId,
    runtime: input.runtime,
    agentId: input.agentId,
    since: input.since,
  });
  return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
}
