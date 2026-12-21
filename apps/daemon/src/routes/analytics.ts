import { z } from "zod";
import type { FastifyInstance } from "fastify";
import {
  GraphAnalyticsEngine,
  computeFleetScorecard,
  type StorageAdapter,
} from "@gitamesh/core";
import { GitameshError } from "@gitamesh/protocol";
import { requireScope } from "../auth.js";
import { getAuthorizedRepositoryIds } from "../tenant.js";
import { sendError } from "../problem.js";
import { sendInvalidRequest } from "../collab.js";
import type { EventBroadcaster } from "../events-bus.js";
import type { RateLimiter } from "../rate-limit.js";

const ProjectBody = z
  .object({
    rebuild: z.boolean().default(false),
  })
  .strict();

const IngestItemBody = z
  .object({
    source_ref: z.string().min(1),
    from: z.string().min(1),
    to: z.string().min(1),
    body: z.string().min(1).max(65_536),
    created_at: z.string().datetime().optional(),
    repository_id: z.string().min(1).nullable().optional(),
    task_id: z.string().min(1).nullable().optional(),
    conversation_id: z.string().min(1).nullable().optional(),
    reply_to_id: z.string().min(1).nullable().optional(),
    source_kind: z.enum(["native", "imported"]).default("imported"),
  })
  .strict();

const IngestBody = z
  .object({
    messages: z.array(IngestItemBody).min(1).max(1_000),
  })
  .strict();

const RedactBody = z
  .object({
    reason: z.string().optional(),
  })
  .strict();

const WindowQuery = z.object({
  namespaceId: z.string().min(1).optional(),
  repositoryId: z.string().min(1).optional(),
  since: z.string().datetime().optional(),
  until: z.string().datetime().optional(),
});

const GraphQuery = WindowQuery.extend({
  rootNodeId: z.string().min(1).optional(),
  maxDepth: z.coerce.number().int().min(0).max(10).optional(),
  limit: z.coerce.number().int().min(1).max(5_000).optional(),
  autoSync: z.enum(["true", "false"]).optional(),
});

const ScorecardQuery = z.object({
  namespaceId: z.string().min(1).optional(),
  repositoryId: z.string().min(1).optional(),
  runtime: z.string().min(1).optional(),
  agentId: z.string().min(1).optional(),
  since: z.string().datetime().optional(),
});

export function registerAnalyticsRoutes(
  app: FastifyInstance,
  storage: StorageAdapter,
  broadcaster: EventBroadcaster,
  rateLimiter: RateLimiter,
): void {
  const analytics = new GraphAnalyticsEngine(storage);
  const readAnalyticsPreHandler = requireScope(storage, "task:read", {
    additionalAcceptedScopes: ["repository:read", "events:read", "trace:read"],
  });

  app.get(
    "/v1/analytics/freshness",
    { preHandler: readAnalyticsPreHandler },
    async () => {
      return { freshness: analytics.getFreshness() };
    },
  );

  app.post(
    "/v1/analytics/project",
    {
      config: { autoTenantNamespace: false },
      preHandler: requireScope(storage, "task:create", { rateLimiter, additionalAcceptedScopes: ["repository:write", "trace:write"] }),
    },
    async (request, reply) => {
      const parsed = ProjectBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        const result = parsed.data.rebuild
          ? analytics.rebuildGraph()
          : storage.transaction(() => analytics.syncProjection());
        return result;
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    "/v1/analytics/ingest",
    { preHandler: requireScope(storage, "task:claim", { rateLimiter, additionalAcceptedScopes: ["repository:write", "trace:write"] }) },
    async (request, reply) => {
      const parsed = IngestBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        const result = analytics.ingestMessages(parsed.data.messages);
        if (result.ingested_count > 0) broadcaster.notifyNew();
        reply.code(result.ingested_count > 0 ? 201 : 200);
        return result;
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    "/v1/messages/:messageId/redact",
    { preHandler: requireScope(storage, "admin", { rateLimiter }) },
    async (request, reply) => {
      const { messageId } = request.params as { messageId: string };
      const parsed = RedactBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        const ok = analytics.redactMessage(messageId, parsed.data.reason);
        if (!ok) {
          return sendError(
            reply,
            new GitameshError({
              type: "https://gitamesh.dev/problems/message-not-found",
              title: "Message not found",
              status: 404,
              detail: `No message exists with id ${messageId}.`,
              extensions: { message_id: messageId },
            }),
          );
        }
        broadcaster.notifyNew();
        return { message_id: messageId, redacted: true };
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.get(
    "/v1/analytics/summary",
    { preHandler: readAnalyticsPreHandler },
    async (request, reply) => {
      const parsed = WindowQuery.safeParse(request.query ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        const authorizedRepositoryIds =
          request.authNamespaces && !parsed.data.repositoryId
            ? getAuthorizedRepositoryIds(storage, request.authNamespaces)
            : undefined;
        return analytics.computeSummary({
          ...parsed.data,
          ...(authorizedRepositoryIds ? { authorizedRepositoryIds } : {}),
        });
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.get(
    "/v1/analytics/graph",
    { preHandler: readAnalyticsPreHandler },
    async (request, reply) => {
      const parsed = GraphQuery.safeParse(request.query ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        const authorizedRepositoryIds =
          request.authNamespaces && !parsed.data.repositoryId
            ? getAuthorizedRepositoryIds(storage, request.authNamespaces)
            : undefined;
        return analytics.queryGraph({
          namespaceId: parsed.data.namespaceId,
          repositoryId: parsed.data.repositoryId,
          ...(authorizedRepositoryIds ? { authorizedRepositoryIds } : {}),
          since: parsed.data.since,
          until: parsed.data.until,
          rootNodeId: parsed.data.rootNodeId,
          maxDepth: parsed.data.maxDepth,
          limit: parsed.data.limit,
          autoSync: parsed.data.autoSync !== "false",
        });
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.get(
    "/v1/analytics/patterns",
    { preHandler: readAnalyticsPreHandler },
    async (request, reply) => {
      const parsed = WindowQuery.safeParse(request.query ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        const authorizedRepositoryIds =
          request.authNamespaces && !parsed.data.repositoryId
            ? getAuthorizedRepositoryIds(storage, request.authNamespaces)
            : undefined;
        return analytics.analyzePatterns({
          ...parsed.data,
          ...(authorizedRepositoryIds ? { authorizedRepositoryIds } : {}),
        });
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.get(
    "/v1/analytics/scorecard",
    { preHandler: readAnalyticsPreHandler },
    async (request, reply) => {
      const parsed = ScorecardQuery.safeParse(request.query ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        const authorizedRepositoryIds =
          request.authNamespaces && !parsed.data.repositoryId
            ? getAuthorizedRepositoryIds(storage, request.authNamespaces)
            : undefined;
        return computeFleetScorecard(storage, {
          namespaceId: parsed.data.namespaceId,
          repositoryId: parsed.data.repositoryId,
          ...(authorizedRepositoryIds ? { authorizedRepositoryIds } : {}),
          allowedNamespaces: request.authNamespaces ?? undefined,
          runtime: parsed.data.runtime,
          agentId: parsed.data.agentId,
          sinceIso: parsed.data.since,
        });
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );
}
