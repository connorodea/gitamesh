import { z } from "zod";
import type { FastifyInstance } from "fastify";
import type { Message } from "@gitamesh/protocol";
import { GitameshError, MESSAGE_BROADCAST, taskNotFound } from "@gitamesh/protocol";
import { multicastMessage, type StorageAdapter } from "@gitamesh/core";
import { requireScope } from "../auth.js";
import { resolveRepoNamespace } from "../tenant.js";
import { sendError } from "../problem.js";
import { checkRepository, emitEvent, requireAgent, sendInvalidRequest, withWarnings } from "../collab.js";
import { getIdempotencyKey, withIdempotency } from "../idempotency.js";
import type { UnregisteredRepositoryPolicy } from "../collab.js";
import type { EventBroadcaster } from "../events-bus.js";
import type { RateLimiter } from "../rate-limit.js";
import type { AgentRunner } from "../agent-runner.js";

const SendMessageBody = z.object({
  from: z.string().min(1),
  /** An agent id, or "all". */
  to: z.string().min(1),
  repository_id: z.string().min(1).nullable().default(null),
  task_id: z.string().min(1).nullable().default(null),
  conversation_id: z.string().min(1).nullable().optional(),
  reply_to_id: z.string().min(1).nullable().optional(),
  source_ref: z.string().min(1).nullable().optional(),
  body: z.string().min(1).max(65_536),
  /** When true, dispatches the message prompt to the recipient agent runtime(s) via AgentRunner. */
  execute: z.boolean().optional(),
  cwd: z.string().min(1).optional(),
});

const AckBody = z.object({ agent_id: z.string().min(1) });

const AckAllBody = z.object({
  agent_id: z.string().min(1),
  repository_id: z.string().min(1).optional(),
  task_id: z.string().min(1).optional(),
});

const MulticastMessageBody = z
  .object({
    namespace_id: z.string().min(1).optional(),
    from: z.string().min(1),
    body: z.string().min(1).max(65_536),
    agent_ids: z.array(z.string().min(1)).max(500).optional(),
    runtime: z.string().min(1).optional(),
    capabilities: z.array(z.string().min(1)).max(50).optional(),
    online_only: z.boolean().optional(),
    repository_id: z.string().min(1).nullable().default(null),
    task_id: z.string().min(1).nullable().default(null),
    conversation_id: z.string().min(1).nullable().optional(),
    reply_to_id: z.string().min(1).nullable().optional(),
    source_ref: z.string().min(1).nullable().optional(),
    dry_run: z.boolean().optional(),
    execute: z.boolean().optional(),
    cwd: z.string().min(1).optional(),
  })
  .strict();

const ListQuery = z.object({
  to: z.string().min(1).optional(),
  from: z.string().min(1).optional(),
  unread: z.enum(["true", "false"]).optional(),
  since: z.string().datetime().optional(),
  repositoryId: z.string().min(1).optional(),
  taskId: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(1000).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

function messageNotFound(messageId: string): GitameshError {
  return new GitameshError({
    type: "https://gitamesh.dev/problems/message-not-found",
    title: "Message not found",
    status: 404,
    detail: `No message exists with id ${messageId}.`,
    extensions: { message_id: messageId },
  });
}

/**
 * Agent-to-agent messages. There is deliberately NO update and NO delete
 * route: a message is written once, and the only later change is an agent
 * adding its own ack.
 */
export function registerMessageRoutes(
  app: FastifyInstance,
  storage: StorageAdapter,
  broadcaster: EventBroadcaster,
  rateLimiter: RateLimiter,
  repositoryPolicy: UnregisteredRepositoryPolicy = "warn",
  agentRunner?: AgentRunner,
): void {
  app.post(
    "/v1/messages",
    { preHandler: requireScope(storage, "task:claim", { rateLimiter }) },
    async (request, reply) => {
      const parsed = SendMessageBody.safeParse(request.body);
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        let warnings: ReturnType<typeof checkRepository> = [];
        const message = storage.transaction(() => {
          const sender = requireAgent(storage, parsed.data.from);
          if (parsed.data.to !== MESSAGE_BROADCAST) requireAgent(storage, parsed.data.to);
          warnings = checkRepository(storage, parsed.data.repository_id, repositoryPolicy);
          if (parsed.data.task_id && !storage.getTask(parsed.data.task_id)) {
            throw taskNotFound(parsed.data.task_id);
          }
          const created: Message = {
            message_id: storage.generateId("msg"),
            from: parsed.data.from,
            to: parsed.data.to,
            repository_id: parsed.data.repository_id,
            task_id: parsed.data.task_id,
            ...(parsed.data.conversation_id !== undefined
              ? { conversation_id: parsed.data.conversation_id }
              : {}),
            ...(parsed.data.reply_to_id !== undefined
              ? { reply_to_id: parsed.data.reply_to_id }
              : {}),
            ...(parsed.data.source_ref !== undefined
              ? { source_ref: parsed.data.source_ref }
              : {}),
            body: parsed.data.body,
            created_at: storage.now(),
            acked_by: [],
          };
          storage.appendMessage(created);
          emitEvent(storage, {
            event_type: "message.sent",
            namespace_id: created.repository_id
              ? resolveRepoNamespace(storage, created.repository_id)
              : sender.namespace_id,
            repository_id: created.repository_id,
            task_id: created.task_id,
            agent_id: created.from,
            payload: { message_id: created.message_id, to: created.to },
          });
          return created;
        });
        broadcaster.notifyNew();
        if (parsed.data.execute && agentRunner) {
          const targets =
            parsed.data.to === MESSAGE_BROADCAST
              ? storage
                  .listAgents()
                  .filter(
                    (a) =>
                      a.agent_id !== parsed.data.from &&
                      a.runtime !== "macos-hud" &&
                      a.display_name !== "operator-hud" &&
                      (a.status === "online" || a.status === "registered"),
                  )
              : [storage.getAgent(parsed.data.to)].filter(
                  (a): a is NonNullable<typeof a> =>
                    Boolean(a && (a.status === "online" || a.status === "registered")),
                );

          for (const target of targets) {
            void agentRunner
              .executePrompt({
                agentId: target.agent_id,
                prompt: parsed.data.body,
                cwd: parsed.data.cwd,
                repositoryId: parsed.data.repository_id,
                taskId: parsed.data.task_id,
                replyTo: parsed.data.from,
                triggerMessageId: message.message_id,
                waitForCompletion: false,
              })
              .catch((err) => {
                request.log.warn(
                  { err: err instanceof Error ? err.message : String(err), agentId: target.agent_id },
                  "background agent execution failed",
                );
              });
          }
        }
        for (const warning of warnings) request.log.warn(warning, "write names an unregistered repository");
        reply.code(201);
        return withWarnings({ message }, warnings);
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    "/v1/messages/multicast",
    { preHandler: requireScope(storage, "task:claim", { rateLimiter }) },
    async (request, reply) => {
      const parsed = MulticastMessageBody.safeParse(request.body);
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        const warnings = checkRepository(
          storage,
          parsed.data.repository_id,
          repositoryPolicy,
        );
        const { result, replayed } = withIdempotency(
          storage,
          "multicastMessage",
          getIdempotencyKey(request),
          () =>
            multicastMessage(storage, {
              from: parsed.data.from,
              body: parsed.data.body,
              agentIds: parsed.data.agent_ids,
              runtime: parsed.data.runtime,
              capabilities: parsed.data.capabilities,
              onlineOnly: parsed.data.online_only,
              repositoryId: parsed.data.repository_id,
              taskId: parsed.data.task_id,
              conversationId: parsed.data.conversation_id,
              replyToId: parsed.data.reply_to_id,
              sourceRef: parsed.data.source_ref,
              authorizedNamespaces: request.authNamespaces ?? undefined,
              dryRun: parsed.data.dry_run,
            }),
        );

        if (!replayed && !result.dry_run && result.matched_count > 0) {
          broadcaster.notifyNew();
          if (parsed.data.execute && agentRunner) {
            for (const msg of result.messages) {
              void agentRunner
                .executePrompt({
                  agentId: msg.to,
                  prompt: parsed.data.body,
                  cwd: parsed.data.cwd,
                  repositoryId: parsed.data.repository_id,
                  taskId: parsed.data.task_id,
                  replyTo: result.from,
                  triggerMessageId: msg.message_id,
                  waitForCompletion: false,
                })
                .catch((err) => {
                  request.log.warn(
                    {
                      err: err instanceof Error ? err.message : String(err),
                      agentId: msg.to,
                    },
                    "background agent execution failed",
                  );
                });
            }
          }
        }

        for (const warning of warnings) {
          request.log.warn(warning, "write names an unregistered repository");
        }
        if (!parsed.data.dry_run) {
          reply.code(replayed ? 200 : 201);
        }
        return withWarnings({ ...result, replayed }, warnings);
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.get(
    "/v1/messages",
    { preHandler: requireScope(storage, "task:read") },
    async (request, reply) => {
      const parsed = ListQuery.safeParse(request.query);
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const query = parsed.data;
      if (query.unread === "true" && !query.to) {
        return sendError(
          reply,
          new GitameshError({
            type: "https://gitamesh.dev/problems/invalid-request",
            title: "Invalid request",
            status: 400,
            detail: "unread=true needs to=<agentId>: unread is per agent.",
          }),
        );
      }
      const allowedNs = request.authNamespaces ? new Set(request.authNamespaces) : null;
      const messages = storage
        .listMessages({ repositoryId: query.repositoryId, since: query.since })
        .filter((m) => {
          if (allowedNs) {
            const msgNs = m.repository_id
              ? resolveRepoNamespace(storage, m.repository_id)
              : (storage.getAgent(m.from)?.namespace_id ?? "default");
            if (!allowedNs.has(msgNs)) return false;
          }
          if (query.to && m.to !== query.to && m.to !== MESSAGE_BROADCAST) return false;
          if (query.from && m.from !== query.from) return false;
          if (query.taskId && m.task_id !== query.taskId) return false;
          if (query.unread === "true") {
            // An agent's own broadcast is never unread for that agent.
            if (m.from === query.to) return false;
            if (m.acked_by.some((ack) => ack.agent_id === query.to)) return false;
          }
          return true;
        });

      if (query.limit !== undefined) {
        const offset = query.offset ?? 0;
        const sliced = messages.slice(offset, offset + query.limit);
        const nextOffset = offset + sliced.length < messages.length ? offset + sliced.length : null;
        return { messages: sliced, total: messages.length, nextOffset };
      }
      return { messages };
    },
  );

  app.post(
    "/v1/messages/:messageId/ack",
    { preHandler: requireScope(storage, "task:claim", { rateLimiter }) },
    async (request, reply) => {
      const { messageId } = request.params as { messageId: string };
      const parsed = AckBody.safeParse(request.body);
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        const result = storage.transaction(() => {
          const message = storage.getMessage(messageId);
          if (!message) throw messageNotFound(messageId);
          const agent = requireAgent(storage, parsed.data.agent_id);
          if (message.to !== MESSAGE_BROADCAST && message.to !== agent.agent_id) {
            throw new GitameshError({
              type: "https://gitamesh.dev/problems/not-message-recipient",
              title: "Not the recipient",
              status: 403,
              detail: `Message ${messageId} is addressed to ${message.to}; ${agent.agent_id} cannot ack it.`,
              extensions: { message_id: messageId, to: message.to },
            });
          }
          const acked = storage.ackMessage(messageId, agent.agent_id, storage.now());
          if (acked) {
            emitEvent(storage, {
              event_type: "message.acked",
              namespace_id: message.repository_id ?? agent.namespace_id,
              repository_id: message.repository_id,
              task_id: message.task_id,
              agent_id: agent.agent_id,
              payload: { message_id: messageId },
            });
          }
          return { message: storage.getMessage(messageId)!, already_acked: !acked };
        });
        if (!result.already_acked) broadcaster.notifyNew();
        return result;
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    "/v1/messages/ack-all",
    { preHandler: requireScope(storage, "task:claim", { rateLimiter }) },
    async (request, reply) => {
      const parsed = AckAllBody.safeParse(request.body);
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        const result = storage.transaction(() => {
          const agent = requireAgent(storage, parsed.data.agent_id);
          const now = storage.now();
          const candidates = storage
            .listMessages({ repositoryId: parsed.data.repository_id })
            .filter((m) => {
              if (m.to !== agent.agent_id && m.to !== MESSAGE_BROADCAST) return false;
              if (m.from === agent.agent_id) return false;
              if (parsed.data.task_id && m.task_id !== parsed.data.task_id) return false;
              if (m.acked_by.some((ack) => ack.agent_id === agent.agent_id)) return false;
              return true;
            });

          const ackedIds: string[] = [];
          for (const msg of candidates) {
            if (storage.ackMessage(msg.message_id, agent.agent_id, now)) {
              ackedIds.push(msg.message_id);
              emitEvent(storage, {
                event_type: "message.acked",
                namespace_id: msg.repository_id ?? agent.namespace_id,
                repository_id: msg.repository_id,
                task_id: msg.task_id,
                agent_id: agent.agent_id,
                payload: { message_id: msg.message_id },
              });
            }
          }
          return { acked_count: ackedIds.length, message_ids: ackedIds };
        });
        if (result.acked_count > 0) broadcaster.notifyNew();
        return result;
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.get(
    "/v1/conversations/:conversationId",
    {
      preHandler: requireScope(storage, "task:read", {
        additionalAcceptedScopes: ["repository:read"],
      }),
    },
    async (request, reply) => {
      const { conversationId } = request.params as { conversationId: string };
      const query = (request.query ?? {}) as { repositoryId?: string };
      const allowedNs = request.authNamespaces ? new Set(request.authNamespaces) : null;

      const visibleMessages = storage
        .listMessages({ repositoryId: query.repositoryId })
        .filter((m) => {
          if (!allowedNs) return true;
          const msgNs = m.repository_id
            ? resolveRepoNamespace(storage, m.repository_id)
            : (storage.getAgent(m.from)?.namespace_id ?? "default");
          return allowedNs.has(msgNs);
        });

      const includedIds = new Set<string>();
      for (const m of visibleMessages) {
        if (m.conversation_id === conversationId || m.message_id === conversationId) {
          includedIds.add(m.message_id);
        }
      }

      // Transitively pull in replies whose reply_to_id chains into the thread.
      let added = true;
      while (added) {
        added = false;
        for (const m of visibleMessages) {
          if (includedIds.has(m.message_id)) continue;
          if (m.reply_to_id && includedIds.has(m.reply_to_id)) {
            includedIds.add(m.message_id);
            added = true;
          }
        }
      }

      const threadMessages = visibleMessages.filter((m) => includedIds.has(m.message_id));
      if (threadMessages.length === 0) {
        return sendError(
          reply,
          new GitameshError({
            type: "https://gitamesh.dev/problems/conversation-not-found",
            title: "Conversation not found",
            status: 404,
            detail: `No messages found for conversation or root message "${conversationId}".`,
            extensions: { conversation_id: conversationId },
          }),
        );
      }

      const participantSet = new Set<string>();
      const rootIds: string[] = [];
      const childrenByMessageId: Record<string, string[]> = {};
      for (const m of threadMessages) {
        childrenByMessageId[m.message_id] = [];
      }
      for (const m of threadMessages) {
        participantSet.add(m.from);
        if (m.to !== MESSAGE_BROADCAST) participantSet.add(m.to);
        if (m.reply_to_id && includedIds.has(m.reply_to_id)) {
          childrenByMessageId[m.reply_to_id]!.push(m.message_id);
        } else {
          rootIds.push(m.message_id);
        }
      }

      return {
        conversation_id: conversationId,
        message_count: threadMessages.length,
        participants: [...participantSet].sort(),
        root_ids: rootIds,
        children_by_message_id: childrenByMessageId,
        messages: threadMessages,
      };
    },
  );
}
