import { z } from "zod";
import type { FastifyInstance } from "fastify";
import type { StorageAdapter } from "@gitamesh/core";
import type { WebhookSubscription } from "@gitamesh/protocol";
import { requireScope } from "../auth.js";
import { sendInvalidRequest } from "../collab.js";
import { sendError } from "../problem.js";
import type { RateLimiter } from "../rate-limit.js";
import { resolveRepoNamespace } from "../tenant.js";
import {
  WebhookDispatcher,
  assertSafeWebhookUrl,
  generateWebhookSecret,
  redactWebhook,
  webhookNotFound,
} from "../webhooks.js";

const CreateWebhookBody = z
  .object({
    namespace_id: z.string().min(1).optional(),
    repository_id: z.string().min(1).nullable().optional(),
    url: z.string().url(),
    secret: z.string().min(8).max(256).optional(),
    event_types: z.array(z.string().min(1)).max(100).default([]),
    enabled: z.boolean().default(true),
    description: z.string().max(512).default(""),
    max_attempts: z.number().int().min(1).max(10).default(3),
  })
  .strict();

const UpdateWebhookBody = z
  .object({
    url: z.string().url().optional(),
    event_types: z.array(z.string().min(1)).max(100).optional(),
    enabled: z.boolean().optional(),
    description: z.string().max(512).optional(),
    max_attempts: z.number().int().min(1).max(10).optional(),
    rotate_secret: z.boolean().optional(),
  })
  .strict();

const ListWebhooksQuery = z.object({
  namespaceId: z.string().min(1).optional(),
  repositoryId: z.string().min(1).optional(),
  enabledOnly: z.enum(["true", "false"]).optional(),
});

const ListDeliveriesQuery = z.object({
  status: z.enum(["pending", "delivered", "retrying", "dead_letter"]).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

const RedriveWebhookBody = z
  .object({
    namespace_id: z.string().min(1).optional(),
    delivery_ids: z.array(z.string().min(1)).max(500).optional(),
    include_retrying: z.boolean().default(false),
    limit: z.number().int().min(1).max(500).optional(),
    flush_now: z.boolean().default(true),
  })
  .strict();

const RedriveAllWebhooksBody = z
  .object({
    namespace_id: z.string().min(1).optional(),
    repository_id: z.string().min(1).optional(),
    include_retrying: z.boolean().default(false),
    limit_per_webhook: z.number().int().min(1).max(500).default(100),
    flush_now: z.boolean().default(true),
    dry_run: z.boolean().default(false),
  })
  .strict();

export function registerWebhookRoutes(
  app: FastifyInstance,
  storage: StorageAdapter,
  rateLimiter: RateLimiter,
  dispatcher: WebhookDispatcher,
  options?: { allowLoopback?: boolean },
): void {
  const allowLoopback =
    options?.allowLoopback ?? process.env.GITAMESH_ALLOW_LOOPBACK_WEBHOOKS === "true";

  const readPreHandler = requireScope(storage, "repository:read", {
    additionalAcceptedScopes: ["events:read"],
  });
  const writePreHandler = requireScope(storage, "repository:write", { rateLimiter });

  app.post(
    "/v1/webhooks",
    { preHandler: writePreHandler },
    async (request, reply) => {
      const parsed = CreateWebhookBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        assertSafeWebhookUrl(parsed.data.url, { allowLoopback });
        const now = storage.now();
        const currentCursor = dispatcher.getHeadEventCursor();
        const namespaceId =
          parsed.data.namespace_id ??
          (parsed.data.repository_id
            ? resolveRepoNamespace(storage, parsed.data.repository_id)
            : "default");
        const signingSecret = parsed.data.secret ?? generateWebhookSecret();

        const webhook: WebhookSubscription = {
          webhook_id: storage.generateId("wh"),
          namespace_id: namespaceId,
          repository_id: parsed.data.repository_id ?? null,
          url: parsed.data.url,
          secret: signingSecret,
          event_types: parsed.data.event_types,
          enabled: parsed.data.enabled,
          description: parsed.data.description,
          max_attempts: parsed.data.max_attempts,
          last_dispatched_cursor: currentCursor,
          created_at: now,
          updated_at: now,
        };
        storage.saveWebhook(webhook);
        reply.code(201);
        return {
          webhook: redactWebhook(webhook),
          signing_secret: signingSecret,
        };
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.get(
    "/v1/webhooks",
    { preHandler: readPreHandler },
    async (request, reply) => {
      const parsed = ListWebhooksQuery.safeParse(request.query ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const hooks = storage
        .listWebhooks({
          namespaceId: parsed.data.namespaceId,
          repositoryId: parsed.data.repositoryId,
          enabledOnly: parsed.data.enabledOnly === "true",
        })
        .map(redactWebhook);
      return { webhooks: hooks };
    },
  );

  app.get(
    "/v1/webhooks/health",
    { preHandler: readPreHandler },
    async (request, reply) => {
      const parsed = ListWebhooksQuery.safeParse(request.query ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        return dispatcher.summarizeFleetHealth({
          namespaceId: parsed.data.namespaceId,
          repositoryId: parsed.data.repositoryId,
          enabledOnly: parsed.data.enabledOnly === "true",
          authorizedNamespaces: request.authNamespaces ?? undefined,
        });
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    "/v1/webhooks/redrive-all",
    { preHandler: writePreHandler },
    async (request, reply) => {
      const parsed = RedriveAllWebhooksBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        return await dispatcher.redriveAllDeliveries({
          namespaceId: parsed.data.namespace_id,
          repositoryId: parsed.data.repository_id,
          includeRetrying: parsed.data.include_retrying,
          limitPerWebhook: parsed.data.limit_per_webhook,
          flushNow: parsed.data.flush_now,
          dryRun: parsed.data.dry_run,
          authorizedNamespaces: request.authNamespaces ?? undefined,
        });
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.get(
    "/v1/webhooks/:webhookId",
    { preHandler: readPreHandler },
    async (request, reply) => {
      const { webhookId } = request.params as { webhookId: string };
      const parsed = ListDeliveriesQuery.safeParse(request.query ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const hook = storage.getWebhook(webhookId);
      if (!hook) return sendError(reply, webhookNotFound(webhookId));
      const deliveries = storage.listWebhookDeliveries({
        webhookId,
        status: parsed.data.status,
        limit: parsed.data.limit ?? 50,
      });
      return {
        webhook: redactWebhook(hook),
        deliveries,
      };
    },
  );

  app.patch(
    "/v1/webhooks/:webhookId",
    { preHandler: writePreHandler },
    async (request, reply) => {
      const { webhookId } = request.params as { webhookId: string };
      const parsed = UpdateWebhookBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        const existing = storage.getWebhook(webhookId);
        if (!existing) return sendError(reply, webhookNotFound(webhookId));
        if (parsed.data.url !== undefined) {
          assertSafeWebhookUrl(parsed.data.url, { allowLoopback });
        }
        const rotatedSecret = parsed.data.rotate_secret ? generateWebhookSecret() : undefined;
        const updated: WebhookSubscription = {
          ...existing,
          ...(parsed.data.url !== undefined ? { url: parsed.data.url } : {}),
          ...(parsed.data.event_types !== undefined ? { event_types: parsed.data.event_types } : {}),
          ...(parsed.data.enabled !== undefined ? { enabled: parsed.data.enabled } : {}),
          ...(parsed.data.description !== undefined ? { description: parsed.data.description } : {}),
          ...(parsed.data.max_attempts !== undefined ? { max_attempts: parsed.data.max_attempts } : {}),
          ...(rotatedSecret ? { secret: rotatedSecret } : {}),
          updated_at: storage.now(),
        };
        storage.saveWebhook(updated);
        return {
          webhook: redactWebhook(updated),
          ...(rotatedSecret ? { signing_secret: rotatedSecret } : {}),
        };
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.delete(
    "/v1/webhooks/:webhookId",
    { preHandler: writePreHandler },
    async (request, reply) => {
      const { webhookId } = request.params as { webhookId: string };
      const deleted = storage.deleteWebhook(webhookId);
      if (!deleted) return sendError(reply, webhookNotFound(webhookId));
      return { webhook_id: webhookId, deleted: true };
    },
  );

  app.post(
    "/v1/webhooks/:webhookId/test",
    { preHandler: writePreHandler },
    async (request, reply) => {
      const { webhookId } = request.params as { webhookId: string };
      try {
        const delivery = await dispatcher.sendTestPing(webhookId);
        return { delivery };
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    "/v1/webhooks/dispatch",
    { preHandler: writePreHandler },
    async (_request, reply) => {
      try {
        return await dispatcher.flush();
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    "/v1/webhooks/:webhookId/redrive",
    { preHandler: writePreHandler },
    async (request, reply) => {
      const { webhookId } = request.params as { webhookId: string };
      const parsed = RedriveWebhookBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        const hook = storage.getWebhook(webhookId);
        if (!hook) return sendError(reply, webhookNotFound(webhookId));
        if (request.authNamespaces && request.authNamespaces.length > 0) {
          if (!request.authNamespaces.includes(hook.namespace_id)) {
            return reply.code(403).type("application/problem+json").send({
              type: "https://gitamesh.dev/problems/tenant-forbidden",
              title: "Forbidden for tenant namespace",
              status: 403,
              detail: `Token is not authorized for webhook namespace "${hook.namespace_id}".`,
            });
          }
        }
        return await dispatcher.redriveDeliveries(webhookId, {
          deliveryIds: parsed.data.delivery_ids,
          includeRetrying: parsed.data.include_retrying,
          limit: parsed.data.limit,
          flushNow: parsed.data.flush_now,
        });
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );
}
