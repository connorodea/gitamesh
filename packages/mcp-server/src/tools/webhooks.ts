import { z } from "zod";
import type { DaemonClient } from "../internal-client.js";
import { fromDaemonResult, type ToolError } from "../tool-result.js";

const id = z.string().min(1);

export const CreateWebhookInputSchema = z.object({
  url: z.string().url().describe("HTTPS/HTTP target URL (validated against SSRF policy)."),
  namespaceId: z.string().min(1).optional().describe("Tenant namespace ID."),
  repositoryId: z.string().min(1).optional().describe("Optional repository ID filter."),
  eventTypes: z.array(z.string().min(1)).optional().describe("Event types to subscribe to (omit for all)."),
  description: z.string().optional(),
  maxAttempts: z.number().int().min(1).max(10).optional(),
});
export type CreateWebhookInput = z.infer<typeof CreateWebhookInputSchema>;

export async function handleCreateWebhook(
  input: CreateWebhookInput,
  client: DaemonClient,
): Promise<{ ok: true; webhook: unknown; signingSecret: unknown } | ToolError> {
  const result = await client.createWebhook({
    url: input.url,
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
    ...(input.repositoryId ? { repository_id: input.repositoryId } : {}),
    ...(input.eventTypes ? { event_types: input.eventTypes } : {}),
    ...(input.description !== undefined ? { description: input.description } : {}),
    ...(input.maxAttempts !== undefined ? { max_attempts: input.maxAttempts } : {}),
  });
  return fromDaemonResult(result, (data) => ({
    ok: true as const,
    webhook: data.webhook,
    signingSecret: data.signing_secret,
  }));
}

export const ListWebhooksInputSchema = z.object({
  namespaceId: z.string().min(1).optional(),
  repositoryId: z.string().min(1).optional(),
  enabledOnly: z.boolean().optional(),
});
export type ListWebhooksInput = z.infer<typeof ListWebhooksInputSchema>;

export async function handleListWebhooks(
  input: ListWebhooksInput,
  client: DaemonClient,
): Promise<{ ok: true; webhooks: unknown[] } | ToolError> {
  const result = await client.listWebhooks({
    namespaceId: input.namespaceId,
    repositoryId: input.repositoryId,
    enabledOnly: input.enabledOnly === undefined ? undefined : String(input.enabledOnly),
  });
  return fromDaemonResult(result, (data) => ({
    ok: true as const,
    webhooks: data.webhooks,
  }));
}

export const GetWebhookInputSchema = z.object({
  webhookId: id.describe("Webhook subscription ID."),
  status: z.enum(["pending", "delivered", "retrying", "dead_letter"]).optional(),
  limit: z.number().int().min(1).max(500).optional(),
});
export type GetWebhookInput = z.infer<typeof GetWebhookInputSchema>;

export async function handleGetWebhook(
  input: GetWebhookInput,
  client: DaemonClient,
): Promise<{ ok: true; webhook: unknown; deliveries: unknown } | ToolError> {
  const result = await client.getWebhook(input.webhookId, {
    status: input.status,
    limit: input.limit,
  });
  return fromDaemonResult(result, (data) => ({
    ok: true as const,
    webhook: data.webhook,
    deliveries: data.deliveries,
  }));
}

export const DeleteWebhookInputSchema = z.object({
  webhookId: id.describe("Webhook subscription ID to delete."),
});
export type DeleteWebhookInput = z.infer<typeof DeleteWebhookInputSchema>;

export async function handleDeleteWebhook(
  input: DeleteWebhookInput,
  client: DaemonClient,
): Promise<{ ok: true; webhookId: unknown; deleted: unknown } | ToolError> {
  const result = await client.deleteWebhook(input.webhookId);
  return fromDaemonResult(result, (data) => ({
    ok: true as const,
    webhookId: data.webhook_id,
    deleted: data.deleted,
  }));
}

export const TestWebhookInputSchema = z.object({
  webhookId: id.describe("Webhook subscription ID to ping."),
});
export type TestWebhookInput = z.infer<typeof TestWebhookInputSchema>;

export async function handleTestWebhook(
  input: TestWebhookInput,
  client: DaemonClient,
): Promise<{ ok: true; delivery: unknown } | ToolError> {
  const result = await client.testWebhook(input.webhookId);
  return fromDaemonResult(result, (data) => ({
    ok: true as const,
    delivery: data.delivery,
  }));
}

export const RedriveWebhookInputSchema = z.object({
  webhookId: id.describe("Webhook subscription ID whose dead-letter deliveries should be replayed."),
  deliveryIds: z.array(id).optional().describe("Optional specific delivery IDs to redrive."),
  includeRetrying: z.boolean().optional(),
  limit: z.number().int().min(1).max(500).optional(),
  flushNow: z.boolean().optional().default(true),
});

export async function handleRedriveWebhook(
  input: z.infer<typeof RedriveWebhookInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown> | ToolError> {
  const result = await client.redriveWebhook(input.webhookId, {
    ...(input.deliveryIds ? { delivery_ids: input.deliveryIds } : {}),
    include_retrying: input.includeRetrying ?? false,
    ...(input.limit !== undefined ? { limit: input.limit } : {}),
    flush_now: input.flushNow ?? true,
  });
  return fromDaemonResult(result, (data) => ({
    ok: true as const,
    ...data,
  }));
}

export const GetWebhookHealthInputSchema = z.object({
  namespaceId: z.string().min(1).optional().describe("Optional namespace ID filter."),
  repositoryId: z.string().min(1).optional().describe("Optional repository ID filter."),
  enabledOnly: z.boolean().optional().describe("When true, only evaluate enabled subscriptions."),
});
export type GetWebhookHealthInput = z.infer<typeof GetWebhookHealthInputSchema>;

export async function handleGetWebhookHealth(
  input: GetWebhookHealthInput,
  client: DaemonClient,
): Promise<Record<string, unknown> | ToolError> {
  const result = await client.getWebhookHealth({
    ...(input.namespaceId ? { namespaceId: input.namespaceId } : {}),
    ...(input.repositoryId ? { repositoryId: input.repositoryId } : {}),
    ...(input.enabledOnly !== undefined ? { enabledOnly: String(input.enabledOnly) } : {}),
  });
  return fromDaemonResult(result, (data) => ({
    ok: true as const,
    ...data,
  }));
}

export const RedriveAllWebhooksInputSchema = z.object({
  namespaceId: z.string().min(1).optional().describe("Optional namespace ID filter."),
  repositoryId: z.string().min(1).optional().describe("Optional repository ID filter."),
  includeRetrying: z.boolean().optional().default(false),
  limitPerWebhook: z.number().int().min(1).max(500).optional().default(100),
  flushNow: z.boolean().optional().default(true),
  dryRun: z.boolean().optional().default(false),
  idempotencyKey: z.string().min(1).optional(),
});
export type RedriveAllWebhooksInput = z.infer<typeof RedriveAllWebhooksInputSchema>;

export async function handleRedriveAllWebhooks(
  input: RedriveAllWebhooksInput,
  client: DaemonClient,
): Promise<Record<string, unknown> | ToolError> {
  const result = await client.redriveAllWebhooks(
    {
      ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
      ...(input.repositoryId ? { repository_id: input.repositoryId } : {}),
      include_retrying: input.includeRetrying ?? false,
      limit_per_webhook: input.limitPerWebhook ?? 100,
      flush_now: input.flushNow ?? true,
      dry_run: input.dryRun ?? false,
    },
    input.idempotencyKey,
  );
  return fromDaemonResult(result, (data) => ({
    ok: true as const,
    ...data,
  }));
}
