import { z } from "zod";
import type { FastifyInstance } from "fastify";
import {
  queryEntityAuditTrail,
  type EventWithCursor,
  type StorageAdapter,
} from "@gitamesh/core";
import { requireScope } from "../auth.js";
import { sendInvalidRequest } from "../collab.js";
import type { EventBroadcaster } from "../events-bus.js";

const EventsQuery = z.object({
  since: z.coerce.number().int().min(0).default(0),
  repositoryId: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(200),
});

const AuditTrailQuery = z.object({
  since: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(1000).default(200),
  namespaceId: z.string().min(1).optional(),
  repositoryId: z.string().min(1).optional(),
  workflowId: z.string().min(1).optional(),
  taskId: z.string().min(1).optional(),
  attemptId: z.string().min(1).optional(),
  agentId: z.string().min(1).optional(),
  correlationId: z.string().min(1).optional(),
  eventType: z.string().min(1).optional(),
  eventTypePrefix: z.string().min(1).optional(),
});

export function registerEventRoutes(
  app: FastifyInstance,
  storage: StorageAdapter,
  broadcaster: EventBroadcaster,
): void {
  app.get(
    "/v1/events",
    { preHandler: requireScope(storage, "events:read") },
    async (request, reply) => {
      const parsed = EventsQuery.safeParse(request.query);
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const { events, nextCursor } = storage.listEventsSince(parsed.data.since, {
        repositoryId: parsed.data.repositoryId,
        limit: parsed.data.limit,
      });
      return { events, nextCursor };
    },
  );

  app.get(
    "/v1/events/audit-trail",
    {
      preHandler: requireScope(storage, "events:read", {
        additionalAcceptedScopes: ["task:read", "repository:read"],
      }),
    },
    async (request, reply) => {
      const parsed = AuditTrailQuery.safeParse(request.query ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);

      if (
        request.authNamespaces &&
        request.authNamespaces.length > 0 &&
        parsed.data.namespaceId &&
        !request.authNamespaces.includes(parsed.data.namespaceId)
      ) {
        return reply.code(403).type("application/problem+json").send({
          type: "https://gitamesh.dev/problems/tenant-forbidden",
          title: "Forbidden for tenant namespace",
          status: 403,
          detail: `Token is not authorized for namespace "${parsed.data.namespaceId}".`,
        });
      }

      return queryEntityAuditTrail(storage, {
        since: parsed.data.since,
        limit: parsed.data.limit,
        namespaceId: parsed.data.namespaceId,
        authorizedNamespaces: request.authNamespaces ?? undefined,
        repositoryId: parsed.data.repositoryId,
        workflowId: parsed.data.workflowId,
        taskId: parsed.data.taskId,
        attemptId: parsed.data.attemptId,
        agentId: parsed.data.agentId,
        correlationId: parsed.data.correlationId,
        eventType: parsed.data.eventType,
        eventTypePrefix: parsed.data.eventTypePrefix,
      });
    },
  );

  // WebSocket stream. Auth + scope check runs as a normal preHandler
  // before the upgrade completes (see auth.ts — Authorization header or
  // ?token= query param, the latter because browser WebSocket clients
  // cannot set custom headers on the upgrade request).
  //
  // Reconnect semantics: pass `?since=<cursor>` (the `cursor` field from
  // the last event you received) to resume with no gaps. Re-delivery of
  // the boundary event is possible (at-least-once) — see events-bus.ts.
  app.get(
    "/v1/events/stream",
    { websocket: true, preHandler: requireScope(storage, "events:read") },
    (socket, request) => {
      const query = (request.query ?? {}) as { since?: string; repositoryId?: string };
      const since = query.since ? Number(query.since) : 0;

      const unsubscribe = broadcaster.subscribe(
        {
          send: (events: EventWithCursor[]) => {
            for (const event of events) {
              socket.send(JSON.stringify(event));
            }
          },
          repositoryId: query.repositoryId,
          allowedNamespaces: request.authNamespaces ?? null,
        },
        since,
      );

      socket.on("close", () => unsubscribe());
      socket.on("error", () => unsubscribe());
    },
  );
}
