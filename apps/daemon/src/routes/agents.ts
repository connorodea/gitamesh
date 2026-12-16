import { z } from "zod";
import type { FastifyInstance } from "fastify";
import {
  AccessModeSchema,
  AgentStateSchema,
  MESSAGE_BROADCAST,
  type Agent,
} from "@gitamesh/protocol";
import {
  batchHeartbeatAgents,
  canTransitionAgent,
  CoordinationEngine,
  evaluateFleetReadiness,
  pulseAgentSession,
  sweepStaleAgentPresence,
  type StorageAdapter,
} from "@gitamesh/core";
import { forbidden, requireScope } from "../auth.js";
import { resolveRepoNamespace } from "../tenant.js";
import { sendError } from "../problem.js";
import { getIdempotencyKey, withIdempotency } from "../idempotency.js";
import type { EventBroadcaster } from "../events-bus.js";
import type { RateLimiter } from "../rate-limit.js";
import { discoverRuntimes, type AgentRunner } from "../agent-runner.js";

const ExecuteAgentBody = z.object({
  prompt: z.string().trim().min(1).max(32_000),
  cwd: z.string().min(1).optional(),
  repository_id: z.string().min(1).nullable().optional(),
  task_id: z.string().min(1).nullable().optional(),
  reply_to: z.string().min(1).optional(),
  wait: z.boolean().default(false),
});

const AbortAgentBody = z.object({
  reason: z.string().min(1).optional(),
});

const RegisterAgentBody = z.object({
  namespace_id: z.string().default("default"),
  display_name: z.string().min(1),
  runtime: z.string().min(1),
  version: z.string().default("0.0.0"),
  capabilities: z.array(z.string()).default([]),
  access_mode: AccessModeSchema.optional(),
  metadata: z.record(z.string(), z.unknown()).default({}),
});

const UpdateAgentBody = z
  .object({
    display_name: z.string().min(1).optional(),
    capabilities: z.array(z.string()).optional(),
    access_mode: AccessModeSchema.optional(),
    status: AgentStateSchema.optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

const SweepStaleAgentsBody = z
  .object({
    stale_threshold_ms: z.number().int().min(1_000).max(86_400_000 * 30).optional(),
    target_status: z.enum(["stale", "offline"]).optional().default("offline"),
    release_locks: z.boolean().optional().default(true),
    expire_leases: z.boolean().optional().default(true),
    dry_run: z.boolean().optional().default(false),
    namespace_id: z.string().min(1).optional(),
  })
  .strict();

const PulseAgentBody = z
  .object({
    namespace_id: z.string().min(1).optional(),
    lease_duration_ms: z.number().int().min(1_000).max(86_400_000).optional(),
    lock_ttl_seconds: z.number().int().min(1).max(86_400).optional(),
    repository_id: z.string().min(1).optional(),
  })
  .strict();

const BatchHeartbeatBody = z
  .object({
    namespace_id: z.string().min(1).optional(),
    agent_ids: z.array(z.string().min(1)).max(500).optional(),
    entries: z
      .array(
        z
          .object({
            agent_id: z.string().min(1),
            metadata: z.record(z.string(), z.unknown()).optional(),
          })
          .strict(),
      )
      .max(500)
      .optional(),
  })
  .strict();

export function registerAgentRoutes(
  app: FastifyInstance,
  storage: StorageAdapter,
  broadcaster: EventBroadcaster,
  rateLimiter: RateLimiter,
  agentRunner?: AgentRunner,
  engine?: CoordinationEngine,
): void {
  app.get(
    "/v1/runtimes",
    { preHandler: requireScope(storage, "repository:read") },
    async () => {
      return {
        runtimes: discoverRuntimes(),
        active_executions: agentRunner ? agentRunner.listActiveExecutions() : [],
      };
    },
  );
  app.post(
    "/v1/agents",
    { preHandler: requireScope(storage, "agent:register", { rateLimiter }) },
    async (request, reply) => {
      const parsed = RegisterAgentBody.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).type("application/problem+json").send({
          type: "https://gitamesh.dev/problems/invalid-request",
          title: "Invalid request body",
          status: 400,
          detail: parsed.error.message,
        });
      }
      if (
        (parsed.data.metadata.binary_path !== undefined ||
          parsed.data.metadata.command !== undefined) &&
        !request.authScopes?.includes("admin")
      ) {
        return sendError(
          reply,
          forbidden("Custom binary_path or command metadata requires admin scope.", "admin"),
        );
      }
      const idempotencyKey = getIdempotencyKey(request);
      try {
        const { result: agent, replayed } = withIdempotency<Agent>(
          storage,
          "createAgent",
          idempotencyKey,
          () => {
            const now = storage.now();
            const created: Agent = {
              agent_id: storage.generateId("agent"),
              namespace_id: parsed.data.namespace_id,
              display_name: parsed.data.display_name,
              runtime: parsed.data.runtime,
              version: parsed.data.version,
              capabilities: parsed.data.capabilities,
              status: "registered",
              ...(parsed.data.access_mode ? { access_mode: parsed.data.access_mode } : {}),
              last_heartbeat_at: null,
              metadata: parsed.data.metadata,
            };
            storage.saveAgent(created);
            storage.appendEvent({
              schema_version: 1,
              event_type: "agent.registered",
              occurred_at: now,
              namespace_id: created.namespace_id,
              repository_id: null,
              workflow_id: null,
              task_id: null,
              attempt_id: null,
              agent_id: created.agent_id,
              workspace_session_id: null,
              correlation_id: null,
              causation_id: null,
              idempotency_key: idempotencyKey ?? null,
              payload: { runtime: created.runtime, version: created.version },
              metadata: {},
            });
            return created;
          },
        );
        if (!replayed) broadcaster.notifyNew();
        reply.code(201);
        return { agent, replayed };
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.get(
    "/v1/agents",
    { preHandler: requireScope(storage, "repository:read") },
    async () => {
      return { agents: storage.listAgents() };
    },
  );

  app.get(
    "/v1/agents/readiness",
    {
      preHandler: requireScope(storage, "repository:read", {
        additionalAcceptedScopes: ["task:read", "agent:register"],
      }),
    },
    async (request, reply) => {
      const query = (request.query ?? {}) as {
        namespaceId?: string;
        repositoryId?: string;
        workflowId?: string;
      };
      if (
        request.authNamespaces &&
        request.authNamespaces.length > 0 &&
        query.namespaceId &&
        !request.authNamespaces.includes(query.namespaceId)
      ) {
        return reply.code(403).type("application/problem+json").send({
          type: "https://gitamesh.dev/problems/tenant-forbidden",
          title: "Forbidden for tenant namespace",
          status: 403,
          detail: `Token is not authorized for namespace "${query.namespaceId}".`,
        });
      }
      try {
        return evaluateFleetReadiness(storage, {
          namespaceId: query.namespaceId,
          repositoryId: query.repositoryId,
          workflowId: query.workflowId,
          authorizedNamespaces: request.authNamespaces ?? undefined,
        });
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    "/v1/agents/sweep-stale",
    { preHandler: requireScope(storage, "agent:register", { rateLimiter }) },
    async (request, reply) => {
      const parsed = SweepStaleAgentsBody.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).type("application/problem+json").send({
          type: "https://gitamesh.dev/problems/invalid-request",
          title: "Invalid request body",
          status: 400,
          detail: parsed.error.message,
        });
      }

      if (
        request.authNamespaces &&
        request.authNamespaces.length > 0 &&
        parsed.data.namespace_id &&
        !request.authNamespaces.includes(parsed.data.namespace_id)
      ) {
        return reply.code(403).type("application/problem+json").send({
          type: "https://gitamesh.dev/problems/tenant-forbidden",
          title: "Forbidden for tenant namespace",
          status: 403,
          detail: `Token is not authorized for namespace "${parsed.data.namespace_id}".`,
        });
      }

      const activeExecIds = agentRunner
        ? agentRunner.listActiveExecutions().map((e) => e.agent_id)
        : [];
      const effectiveEngine = engine ?? new CoordinationEngine(storage);
      const report = sweepStaleAgentPresence(storage, effectiveEngine, {
        staleThresholdMs: parsed.data.stale_threshold_ms,
        targetStatus: parsed.data.target_status,
        releaseLocks: parsed.data.release_locks,
        expireLeases: parsed.data.expire_leases,
        dryRun: parsed.data.dry_run,
        namespaceId: parsed.data.namespace_id,
        authorizedNamespaces: request.authNamespaces ?? undefined,
        activeExecutionAgentIds: activeExecIds,
      });

      if (
        !report.dry_run &&
        (report.swept_agent_count > 0 ||
          report.released_lock_count > 0 ||
          report.expired_attempt_count > 0)
      ) {
        broadcaster.notifyNew();
      }
      return report;
    },
  );

  app.post(
    "/v1/agents/batch-heartbeat",
    { preHandler: requireScope(storage, "agent:heartbeat", { rateLimiter }) },
    async (request, reply) => {
      const parsed = BatchHeartbeatBody.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).type("application/problem+json").send({
          type: "https://gitamesh.dev/problems/invalid-request",
          title: "Invalid request body",
          status: 400,
          detail: parsed.error.message,
        });
      }

      const combinedEntries: Array<
        string | { agent_id: string; metadata?: Record<string, unknown> }
      > = [
        ...(parsed.data.agent_ids ?? []),
        ...(parsed.data.entries ?? []),
      ];

      if (combinedEntries.length === 0) {
        return reply.code(400).type("application/problem+json").send({
          type: "https://gitamesh.dev/problems/invalid-request",
          title: "Invalid request body",
          status: 400,
          detail: "Provide at least one item in agent_ids or entries.",
        });
      }

      const hasCustomBinaryOrCmd = (parsed.data.entries ?? []).some(
        (e) =>
          e.metadata !== undefined &&
          (e.metadata.binary_path !== undefined || e.metadata.command !== undefined),
      );
      if (hasCustomBinaryOrCmd && !request.authScopes?.includes("admin")) {
        return sendError(
          reply,
          forbidden("Custom binary_path or command metadata requires admin scope.", "admin"),
        );
      }

      try {
        const { result, replayed } = withIdempotency(
          storage,
          "batchHeartbeatAgents",
          getIdempotencyKey(request),
          () =>
            batchHeartbeatAgents(storage, {
              entries: combinedEntries,
              authorizedNamespaces: request.authNamespaces ?? undefined,
            }),
        );
        if (!replayed && result.updated_count > 0) {
          broadcaster.notifyNew();
        }
        return { ...result, replayed };
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    "/v1/agents/:agentId/heartbeat",
    { preHandler: requireScope(storage, "agent:heartbeat", { rateLimiter }) },
    async (request, reply) => {
      const { agentId } = request.params as { agentId: string };
      const agent = storage.getAgent(agentId);
      if (!agent) {
        return reply.code(404).type("application/problem+json").send({
          type: "https://gitamesh.dev/problems/agent-not-found",
          title: "Agent not found",
          status: 404,
          detail: `No agent exists with id ${agentId}.`,
        });
      }
      const now = storage.now();
      const targetStatus = agent.status === "online" ? "online" : "online";
      if (agent.status !== "online" && !canTransitionAgent(agent.status, "online")) {
        return reply.code(409).type("application/problem+json").send({
          type: "https://gitamesh.dev/problems/invalid-state-transition",
          title: "Invalid state transition",
          status: 409,
          detail: `Agent ${agentId} cannot transition from "${agent.status}" to "online".`,
        });
      }
      const updated: Agent = {
        ...agent,
        status: targetStatus,
        last_heartbeat_at: now,
      };
      storage.saveAgent(updated);
      storage.appendEvent({
        schema_version: 1,
        event_type: "agent.heartbeat",
        occurred_at: now,
        namespace_id: agent.namespace_id,
        repository_id: null,
        workflow_id: null,
        task_id: null,
        attempt_id: null,
        agent_id: agent.agent_id,
        workspace_session_id: null,
        correlation_id: null,
        causation_id: null,
        idempotency_key: null,
        payload: {},
        metadata: {},
      });
      broadcaster.notifyNew();
      return { agent: updated };
    },
  );

  app.post(
    "/v1/agents/:agentId/pulse",
    {
      preHandler: requireScope(storage, "agent:heartbeat", {
        rateLimiter,
        additionalAcceptedScopes: ["task:claim"],
      }),
    },
    async (request, reply) => {
      const { agentId } = request.params as { agentId: string };
      const parsed = PulseAgentBody.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).type("application/problem+json").send({
          type: "https://gitamesh.dev/problems/invalid-request",
          title: "Invalid request body",
          status: 400,
          detail: parsed.error.message,
        });
      }

      try {
        const effectiveEngine = engine ?? new CoordinationEngine(storage);
        const report = pulseAgentSession(storage, effectiveEngine, {
          agentIdOrName: agentId,
          leaseDurationMs: parsed.data.lease_duration_ms,
          lockTtlSeconds: parsed.data.lock_ttl_seconds,
          repositoryId: parsed.data.repository_id,
          authorizedNamespaces: request.authNamespaces ?? undefined,
        });
        broadcaster.notifyNew();
        return report;
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.patch(
    "/v1/agents/:agentId",
    { preHandler: requireScope(storage, "agent:register", { rateLimiter }) },
    async (request, reply) => {
      const { agentId } = request.params as { agentId: string };
      const parsed = UpdateAgentBody.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).type("application/problem+json").send({
          type: "https://gitamesh.dev/problems/invalid-request",
          title: "Invalid request body",
          status: 400,
          detail: parsed.error.message,
        });
      }
      const agent = storage.getAgent(agentId);
      if (!agent) {
        return reply.code(404).type("application/problem+json").send({
          type: "https://gitamesh.dev/problems/agent-not-found",
          title: "Agent not found",
          status: 404,
          detail: `No agent exists with id ${agentId}.`,
        });
      }
      if (
        parsed.data.metadata !== undefined &&
        ((parsed.data.metadata.binary_path !== undefined &&
          parsed.data.metadata.binary_path !== agent.metadata?.binary_path) ||
          (parsed.data.metadata.command !== undefined &&
            parsed.data.metadata.command !== agent.metadata?.command)) &&
        !request.authScopes?.includes("admin")
      ) {
        return sendError(
          reply,
          forbidden("Custom binary_path or command metadata requires admin scope.", "admin"),
        );
      }
      if (
        parsed.data.status !== undefined &&
        parsed.data.status !== agent.status &&
        !canTransitionAgent(agent.status, parsed.data.status)
      ) {
        return reply.code(409).type("application/problem+json").send({
          type: "https://gitamesh.dev/problems/invalid-state-transition",
          title: "Invalid state transition",
          status: 409,
          detail: `Agent ${agentId} cannot transition from "${agent.status}" to "${parsed.data.status}".`,
        });
      }
      const now = storage.now();
      const updated: Agent = {
        ...agent,
        ...(parsed.data.display_name !== undefined ? { display_name: parsed.data.display_name } : {}),
        ...(parsed.data.capabilities !== undefined ? { capabilities: parsed.data.capabilities } : {}),
        ...(parsed.data.access_mode !== undefined ? { access_mode: parsed.data.access_mode } : {}),
        ...(parsed.data.status !== undefined ? { status: parsed.data.status } : {}),
        ...(parsed.data.metadata !== undefined ? { metadata: parsed.data.metadata } : {}),
        ...(parsed.data.status === "online" ? { last_heartbeat_at: now } : {}),
      };
      storage.saveAgent(updated);
      if (
        agentRunner &&
        parsed.data.status &&
        (parsed.data.status === "draining" ||
          parsed.data.status === "offline" ||
          parsed.data.status === "revoked")
      ) {
        agentRunner.abortExecution(
          updated.agent_id,
          `Agent transitioned to ${parsed.data.status}`,
        );
      }
      storage.appendEvent({
        schema_version: 1,
        event_type: "agent.updated",
        occurred_at: now,
        namespace_id: updated.namespace_id,
        repository_id: null,
        workflow_id: null,
        task_id: null,
        attempt_id: null,
        agent_id: updated.agent_id,
        workspace_session_id: null,
        correlation_id: null,
        causation_id: null,
        idempotency_key: null,
        payload: {
          status: updated.status,
          ...(updated.access_mode ? { access_mode: updated.access_mode } : {}),
        },
        metadata: {},
      });
      broadcaster.notifyNew();
      return { agent: updated };
    },
  );

  app.post(
    "/v1/agents/:agentId/execute",
    { preHandler: requireScope(storage, "task:claim", { rateLimiter }) },
    async (request, reply) => {
      if (!agentRunner) {
        return reply.code(501).type("application/problem+json").send({
          type: "https://gitamesh.dev/problems/not-implemented",
          title: "Agent runner unavailable",
          status: 501,
          detail: "AgentRunner is not enabled on this server instance.",
        });
      }
      const { agentId } = request.params as { agentId: string };
      if (!storage.getAgent(agentId)) {
        return reply.code(404).type("application/problem+json").send({
          type: "https://gitamesh.dev/problems/agent-not-found",
          title: "Agent not found",
          status: 404,
          detail: `No agent exists with id ${agentId}.`,
        });
      }
      const parsed = ExecuteAgentBody.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).type("application/problem+json").send({
          type: "https://gitamesh.dev/problems/invalid-request",
          title: "Invalid request body",
          status: 400,
          detail: parsed.error.message,
        });
      }
      try {
        const execution = await agentRunner.executePrompt({
          agentId,
          prompt: parsed.data.prompt,
          cwd: parsed.data.cwd,
          repositoryId: parsed.data.repository_id ?? null,
          taskId: parsed.data.task_id ?? null,
          replyTo: parsed.data.reply_to ?? "all",
          waitForCompletion: parsed.data.wait,
        });
        reply.code(parsed.data.wait ? 200 : 202);
        return { execution };
      } catch (err) {
        return reply.code(409).type("application/problem+json").send({
          type: "https://gitamesh.dev/problems/execution-failed",
          title: "Agent execution failed",
          status: 409,
          detail: err instanceof Error ? err.message : String(err),
        });
      }
    },
  );

  app.post(
    "/v1/agents/:agentId/abort",
    { preHandler: requireScope(storage, "agent:register", { rateLimiter }) },
    async (request, reply) => {
      const { agentId } = request.params as { agentId: string };
      const parsed = AbortAgentBody.safeParse(request.body ?? {});
      const reason = parsed.success ? parsed.data.reason : undefined;
      const aborted = agentRunner ? agentRunner.abortExecution(agentId, reason) : false;
      return reply.code(200).send({ aborted, agent_id: agentId });
    },
  );

  app.get(
    "/v1/agents/:agentId/digest",
    {
      preHandler: requireScope(storage, "repository:read", {
        additionalAcceptedScopes: ["task:read", "agent:read"],
      }),
    },
    async (request, reply) => {
      const { agentId } = request.params as { agentId: string };
      const query = (request.query ?? {}) as { repositoryId?: string };
      const allAgents = storage.listAgents();
      const agent =
        storage.getAgent(agentId) ??
        allAgents.find((a) => a.display_name.toLowerCase() === agentId.toLowerCase());
      if (!agent) {
        return reply.code(404).type("application/problem+json").send({
          type: "https://gitamesh.dev/problems/agent-not-found",
          title: "Agent not found",
          status: 404,
          detail: `No agent exists with id or display_name "${agentId}".`,
        });
      }

      const allowedNs = request.authNamespaces ? new Set(request.authNamespaces) : null;
      if (allowedNs && !allowedNs.has(agent.namespace_id)) {
        return reply.code(403).type("application/problem+json").send({
          type: "https://gitamesh.dev/problems/tenant-forbidden",
          title: "Forbidden for tenant namespace",
          status: 403,
          detail: `Token is not authorized for agent namespace "${agent.namespace_id}".`,
        });
      }

      const repoAllowed = (repoId: string | null): boolean => {
        if (query.repositoryId && repoId !== query.repositoryId) return false;
        if (!allowedNs) return true;
        if (!repoId) return allowedNs.has(agent.namespace_id);
        return allowedNs.has(resolveRepoNamespace(storage, repoId));
      };

      const now = storage.now();

      const unreadMessages = storage
        .listMessages({ repositoryId: query.repositoryId })
        .filter((m) => {
          if (!repoAllowed(m.repository_id)) return false;
          if (m.to !== agent.agent_id && m.to !== MESSAGE_BROADCAST) return false;
          if (m.from === agent.agent_id) return false;
          if (m.acked_by.some((ack) => ack.agent_id === agent.agent_id)) return false;
          return true;
        });

      const activeAttempts = storage
        .listActiveAttempts()
        .filter((att) => att.agent_id === agent.agent_id && att.expires_at > now);
      const activeTasks = activeAttempts
        .map((attempt) => {
          const task = storage.getTask(attempt.task_id);
          return task && repoAllowed(task.repository_id) ? { task, attempt } : null;
        })
        .filter((entry): entry is NonNullable<typeof entry> => entry !== null);

      const allScopedTasks = storage
        .listTasks({ repositoryId: query.repositoryId })
        .filter((t) => repoAllowed(t.repository_id));

      const awaitingApprovalTasks = allScopedTasks.filter(
        (t) => t.status === "awaiting_approval",
      );

      const terminalStatuses = new Set(["completed", "failed", "cancelled"]);
      const overdueTasks = allScopedTasks.filter(
        (t) =>
          !terminalStatuses.has(t.status) &&
          typeof t.deadline_at === "string" &&
          t.deadline_at <= now,
      );

      const heldLocks = storage
        .listUnreleasedPathLocks(query.repositoryId)
        .filter(
          (l) =>
            l.agent_id === agent.agent_id &&
            l.released_at === null &&
            l.expires_at > now &&
            repoAllowed(l.repository_id),
        );

      return {
        generated_at: now,
        agent,
        counts: {
          unread_messages: unreadMessages.length,
          active_tasks: activeTasks.length,
          awaiting_approval_tasks: awaitingApprovalTasks.length,
          held_locks: heldLocks.length,
          overdue_tasks: overdueTasks.length,
        },
        unread_messages: unreadMessages,
        active_tasks: activeTasks,
        awaiting_approval_tasks: awaitingApprovalTasks,
        held_locks: heldLocks,
        overdue_tasks: overdueTasks,
      };
    },
  );
}
