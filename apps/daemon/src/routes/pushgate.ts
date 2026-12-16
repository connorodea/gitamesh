import { z } from "zod";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  PushgateHookAgentSchema,
  PushgateHookEventSchema,
  PushgateModeSchema,
  PushgateNotifyLevelSchema,
  PushgatePolicyRuleSchema,
  PushgateRiskTierSchema,
  PushgateTimeoutActionSchema,
} from "@gitamesh/protocol";
import {
  CoordinationEngine,
  appendPushgateAuditEntry,
  computePushgateAnalytics,
  createPushgateApprovalRequest,
  createPushgateQuestionRequest,
  evaluatePushgatePolicy,
  formatPushgateHookResponse,
  getPushgateInternalConfig,
  getPushgateStateSnapshot,
  handlePushgateAgentHook,
  listPushgateAuditEntries,
  listPushgatePendingRequests,
  managePushgateRules,
  resolvePushgateRequest,
  savePushgateConfig,
  sendPushgateNotification,
  truncatePushgateText,
} from "@gitamesh/core";
import type { StorageAdapter } from "@gitamesh/core";
import { requireScope } from "../auth.js";
import { sendInvalidRequest } from "../collab.js";
import type { EventBroadcaster } from "../events-bus.js";
import type { RateLimiter } from "../rate-limit.js";

const UpdatePushgateConfigBody = z
  .object({
    namespace_id: z.string().min(1).optional(),
    server: z.string().min(1).optional(),
    topic: z.string().optional(),
    secret: z.string().optional(),
    regenerate_credentials: z.boolean().optional(),
    auth_token: z.string().nullable().optional(),
    mode: PushgateModeSchema.optional(),
    bell: z.boolean().optional(),
    away_threshold_sec: z.number().int().min(5).max(86_400).optional(),
    timeout_sec: z.number().int().min(1).max(3_600).optional(),
    timeout_action: PushgateTimeoutActionSchema.optional(),
    gated_tools: z.string().min(1).optional(),
    agents: z.array(z.string().min(1)).optional(),
    actor: z.string().min(1).optional(),
    rules: z.array(PushgatePolicyRuleSchema).optional(),
    sync_local_pushgate_dir: z.boolean().optional(),
  })
  .strict();

const ManagePushgateRulesBody = z
  .object({
    namespace_id: z.string().min(1).optional(),
    operation: z.enum(["add", "remove", "replace"]).default("add"),
    rule: PushgatePolicyRuleSchema.optional(),
    index: z.number().int().nonnegative().optional(),
    name: z.string().min(1).optional(),
    rules: z.array(PushgatePolicyRuleSchema).optional(),
  })
  .strict();

const EvaluatePushgateBody = z
  .object({
    namespace_id: z.string().min(1).optional(),
    tool_name: z.string().min(1),
    tool_input: z.unknown().optional(),
    command: z.string().optional(),
    file_path: z.string().optional(),
    agent: z.string().optional(),
    agent_id: z.string().nullable().optional(),
    project_name: z.string().optional(),
    cwd: z.string().optional(),
    repository_id: z.string().nullable().optional(),
    task_id: z.string().nullable().optional(),
    idle_seconds: z.number().nonnegative().optional(),
    record_audit: z.boolean().default(false),
  })
  .strict();

const NotifyPushgateBody = z
  .object({
    namespace_id: z.string().min(1).optional(),
    title: z.string().min(1),
    message: z.string().default(""),
    level: PushgateNotifyLevelSchema.default("info"),
    tags: z.array(z.string().min(1)).optional(),
    priority: z.number().int().min(1).max(5).optional(),
    topic_override: z.string().optional(),
    agent: z.string().optional(),
    agent_id: z.string().nullable().optional(),
    project: z.string().optional(),
    repository_id: z.string().nullable().optional(),
    task_id: z.string().nullable().optional(),
    dispatch_relay: z.boolean().optional(),
  })
  .strict();

const GatePushgateBody = z
  .object({
    namespace_id: z.string().min(1).optional(),
    req_id: z.string().min(6).max(64).optional(),
    title: z.string().optional(),
    action: z.string().min(1),
    command: z.string().nullable().optional(),
    tool_name: z.string().optional(),
    tool_input: z.unknown().optional(),
    agent: z.string().optional(),
    agent_id: z.string().nullable().optional(),
    project: z.string().optional(),
    repository_id: z.string().nullable().optional(),
    task_id: z.string().nullable().optional(),
    approval_id: z.string().nullable().optional(),
    risk: PushgateRiskTierSchema.optional(),
    topic_override: z.string().optional(),
    approver_label: z.string().nullable().optional(),
    timeout_sec: z.number().int().min(1).max(3_600).optional(),
    dispatch_relay: z.boolean().optional(),
    wait_ms: z.number().int().min(0).max(120_000).default(0),
  })
  .strict();

const AskPushgateBody = z
  .object({
    namespace_id: z.string().min(1).optional(),
    req_id: z.string().min(6).max(64).optional(),
    title: z.string().optional(),
    question: z.string().min(1),
    options: z.array(z.string().min(1)).optional(),
    agent: z.string().optional(),
    agent_id: z.string().nullable().optional(),
    project: z.string().optional(),
    repository_id: z.string().nullable().optional(),
    task_id: z.string().nullable().optional(),
    topic_override: z.string().optional(),
    timeout_sec: z.number().int().min(1).max(3_600).optional(),
    dispatch_relay: z.boolean().optional(),
    wait_ms: z.number().int().min(0).max(120_000).default(0),
  })
  .strict();

const ResolvePushgateBody = z
  .object({
    namespace_id: z.string().min(1).optional(),
    req_id: z.string().min(1),
    decision: z.string().optional(),
    index: z.number().int().optional(),
    free_text: z.string().optional(),
    sig: z.string().optional(),
    source: z.string().optional(),
    resolved_by: z.string().nullable().optional(),
  })
  .strict();

const HookPushgateBody = z
  .object({
    namespace_id: z.string().min(1).optional(),
    agent: PushgateHookAgentSchema,
    event: PushgateHookEventSchema,
    payload: z.record(z.string(), z.unknown()).default({}),
    agent_id: z.string().nullable().optional(),
    repository_id: z.string().nullable().optional(),
    task_id: z.string().nullable().optional(),
    idle_seconds: z.number().nonnegative().optional(),
    create_request_on_gate: z.boolean().default(true),
    dispatch_relay: z.boolean().optional(),
    wait_ms: z.number().int().min(0).max(120_000).default(0),
  })
  .strict();

function resolveAuthorizedNamespace(
  request: FastifyRequest,
  reply: FastifyReply,
  explicitNamespace?: string,
): string | null {
  const allowed = request.authNamespaces;
  const target =
    explicitNamespace || (allowed && allowed.length > 0 ? allowed[0]! : "default");
  if (allowed && !allowed.includes(target)) {
    reply.code(403).type("application/problem+json").send({
      type: "https://gitamesh.dev/problems/tenant-forbidden",
      title: "Forbidden for tenant namespace",
      status: 403,
      detail: `Token is not authorized for namespace "${target}".`,
    });
    return null;
  }
  return target;
}

export function registerPushgateRoutes(
  app: FastifyInstance,
  storage: StorageAdapter,
  engine: CoordinationEngine,
  broadcaster: EventBroadcaster,
  rateLimiter: RateLimiter,
  opts?: { fetchImpl?: typeof fetch },
): void {
  app.get(
    "/v1/pushgate/state",
    {
      preHandler: requireScope(storage, "repository:read", {
        additionalAcceptedScopes: ["task:read", "agent:read"],
      }),
    },
    async (request, reply) => {
      const query = (request.query ?? {}) as {
        namespaceId?: string;
        auditLimit?: string;
      };
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        query.namespaceId,
      );
      if (!namespaceId) return;
      const auditLimit = query.auditLimit
        ? Math.max(1, Math.min(500, Number.parseInt(query.auditLimit, 10) || 60))
        : 60;
      return getPushgateStateSnapshot(storage, { namespaceId, auditLimit });
    },
  );

  app.post(
    "/v1/pushgate/config",
    {
      preHandler: requireScope(storage, "repository:write", {
        additionalAcceptedScopes: ["task:create", "agent:register"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = UpdatePushgateConfigBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      try {
        const config = savePushgateConfig(storage, parsed.data, { namespaceId });
        broadcaster.notifyNew();
        return { config };
      } catch (err) {
        return reply.code(400).type("application/problem+json").send({
          type: "https://gitamesh.dev/problems/invalid-request",
          title: "Invalid Pushgate configuration",
          status: 400,
          detail: err instanceof Error ? err.message : String(err),
        });
      }
    },
  );

  app.post(
    "/v1/pushgate/rules",
    {
      preHandler: requireScope(storage, "repository:write", {
        additionalAcceptedScopes: ["task:create", "agent:register"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = ManagePushgateRulesBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      try {
        const result = managePushgateRules(storage, parsed.data, { namespaceId });
        broadcaster.notifyNew();
        return result;
      } catch (err) {
        return reply.code(400).type("application/problem+json").send({
          type: "https://gitamesh.dev/problems/invalid-request",
          title: "Invalid Pushgate policy rule",
          status: 400,
          detail: err instanceof Error ? err.message : String(err),
        });
      }
    },
  );

  app.post(
    "/v1/pushgate/evaluate",
    {
      preHandler: requireScope(storage, "repository:read", {
        additionalAcceptedScopes: [
          "task:read",
          "task:create",
          "agent:read",
          "agent:register",
        ],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = EvaluatePushgateBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;

      const cfg = getPushgateInternalConfig(storage, namespaceId);
      const mergedToolInput =
        parsed.data.tool_input !== undefined
          ? parsed.data.tool_input
          : {
              ...(parsed.data.command ? { command: parsed.data.command } : {}),
              ...(parsed.data.file_path
                ? { file_path: parsed.data.file_path }
                : {}),
            };

      const evaluation = evaluatePushgatePolicy(cfg, {
        toolName: parsed.data.tool_name,
        toolInput: mergedToolInput,
        projectName: parsed.data.project_name,
        cwd: parsed.data.cwd,
        agent: parsed.data.agent,
        idleSecs: parsed.data.idle_seconds,
      });

      let audit = null;
      if (parsed.data.record_audit) {
        const decisionLabel =
          evaluation.action === "allow"
            ? "AUTO_ALLOW"
            : evaluation.action === "deny"
              ? "POLICY_DENY"
              : evaluation.action === "gate"
                ? "GATE_REQUIRED"
                : "PASS";
        audit = appendPushgateAuditEntry(
          storage,
          {
            event: "BeforeTool",
            agent: parsed.data.agent || "gitamesh",
            agent_id: parsed.data.agent_id ?? null,
            project: evaluation.summary.project_name,
            repository_id: parsed.data.repository_id ?? null,
            task_id: parsed.data.task_id ?? null,
            tool: parsed.data.tool_name,
            command: truncatePushgateText(
              parsed.data.command ||
                parsed.data.file_path ||
                JSON.stringify(mergedToolInput),
              160,
            ),
            risk: evaluation.risk,
            decision: decisionLabel,
            source: evaluation.rule_name
              ? `rule:${evaluation.rule_name}`
              : "smart-policy",
            routed_topic: evaluation.route_topic,
            latency_ms: 0,
          },
          { namespaceId },
        );
        broadcaster.notifyNew();
      }

      return { evaluation, audit };
    },
  );

  app.post(
    "/v1/pushgate/notify",
    {
      preHandler: requireScope(storage, "task:create", {
        additionalAcceptedScopes: [
          "task:complete",
          "agent:register",
          "repository:write",
        ],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = NotifyPushgateBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;

      const result = await sendPushgateNotification(storage, parsed.data, {
        namespaceId,
        fetchImpl: opts?.fetchImpl,
      });
      broadcaster.notifyNew();
      return result;
    },
  );

  app.post(
    "/v1/pushgate/gate",
    {
      preHandler: requireScope(storage, "task:create", {
        additionalAcceptedScopes: [
          "task:claim",
          "task:complete",
          "agent:register",
          "repository:write",
        ],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = GatePushgateBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;

      const started = Date.now();
      const created = await createPushgateApprovalRequest(storage, parsed.data, {
        namespaceId,
        fetchImpl: opts?.fetchImpl,
      });
      broadcaster.notifyNew();

      if (parsed.data.wait_ms <= 0) {
        reply.code(201);
        return {
          ...created,
          waited_ms: 0,
        };
      }

      const finalReq = await new Promise<typeof created.request>((resolve) => {
        let settled = false;
        const finish = (req: typeof created.request) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          unsubscribe();
          reply.raw.off("close", onClose);
          resolve(req);
        };
        const checkNow = () => {
          const found = listPushgatePendingRequests(
            storage,
            { includeResolved: true },
            { namespaceId },
          ).find((r) => r.req_id === created.request.req_id);
          if (found && found.status === "resolved") {
            finish(found);
          }
        };
        const unsubscribe = broadcaster.onChange(checkNow);
        const timer = setTimeout(() => {
          const found =
            listPushgatePendingRequests(
              storage,
              { includeResolved: true },
              { namespaceId },
            ).find((r) => r.req_id === created.request.req_id) ?? created.request;
          finish(found);
        }, parsed.data.wait_ms);
        const onClose = () => finish(created.request);
        reply.raw.on("close", onClose);
        checkNow();
      });

      reply.code(finalReq.status === "resolved" ? 200 : 201);
      return {
        request: finalReq,
        relay_dispatched: created.relay_dispatched,
        relay_error: created.relay_error,
        waited_ms: Date.now() - started,
      };
    },
  );

  app.post(
    "/v1/pushgate/ask",
    {
      preHandler: requireScope(storage, "task:create", {
        additionalAcceptedScopes: [
          "task:claim",
          "task:complete",
          "agent:register",
          "repository:write",
        ],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = AskPushgateBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;

      const started = Date.now();
      const created = await createPushgateQuestionRequest(storage, parsed.data, {
        namespaceId,
        fetchImpl: opts?.fetchImpl,
      });
      broadcaster.notifyNew();

      if (parsed.data.wait_ms <= 0) {
        reply.code(201);
        return {
          ...created,
          waited_ms: 0,
        };
      }

      const finalReq = await new Promise<typeof created.request>((resolve) => {
        let settled = false;
        const finish = (req: typeof created.request) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          unsubscribe();
          reply.raw.off("close", onClose);
          resolve(req);
        };
        const checkNow = () => {
          const found = listPushgatePendingRequests(
            storage,
            { includeResolved: true },
            { namespaceId },
          ).find((r) => r.req_id === created.request.req_id);
          if (found && found.status === "resolved") {
            finish(found);
          }
        };
        const unsubscribe = broadcaster.onChange(checkNow);
        const timer = setTimeout(() => {
          const found =
            listPushgatePendingRequests(
              storage,
              { includeResolved: true },
              { namespaceId },
            ).find((r) => r.req_id === created.request.req_id) ?? created.request;
          finish(found);
        }, parsed.data.wait_ms);
        const onClose = () => finish(created.request);
        reply.raw.on("close", onClose);
        checkNow();
      });

      reply.code(finalReq.status === "resolved" ? 200 : 201);
      return {
        request: finalReq,
        relay_dispatched: created.relay_dispatched,
        relay_error: created.relay_error,
        waited_ms: Date.now() - started,
      };
    },
  );

  app.post(
    "/v1/pushgate/resolve",
    {
      preHandler: requireScope(storage, "task:complete", {
        additionalAcceptedScopes: [
          "task:create",
          "agent:register",
          "repository:write",
        ],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = ResolvePushgateBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;

      try {
        const resolved = await resolvePushgateRequest(storage, parsed.data, {
          namespaceId,
          fetchImpl: opts?.fetchImpl,
        });

        let taskApprovalSynced = false;
        if (
          resolved.request.kind === "approval" &&
          resolved.request.task_id
        ) {
          const task = storage.getTask(resolved.request.task_id);
          if (task && task.status === "awaiting_approval") {
            try {
              if (resolved.resolution.decision === "ALLOW") {
                engine.approveTask({
                  taskId: task.task_id,
                  approvedBy:
                    resolved.resolution.resolved_by ?? "pushgate",
                  note: `Approved via Pushgate (${resolved.resolution.source})`,
                  mode: "resume",
                });
                taskApprovalSynced = true;
              } else if (resolved.resolution.decision === "DENY") {
                engine.rejectTaskApproval({
                  taskId: task.task_id,
                  rejectedBy:
                    resolved.resolution.resolved_by ?? "pushgate",
                  reason: `Denied via Pushgate (${resolved.resolution.source})`,
                  disposition: "requeue",
                });
                taskApprovalSynced = true;
              }
            } catch {
              // Task may have transitioned concurrently
            }
          }
        }

        broadcaster.notifyNew();
        return {
          ...resolved,
          task_approval_synced: taskApprovalSynced,
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const status = message.includes("not found")
          ? 404
          : message.includes("already resolved")
            ? 409
            : 400;
        return reply.code(status).type("application/problem+json").send({
          type: `https://gitamesh.dev/problems/pushgate-${status === 404 ? "not-found" : status === 409 ? "conflict" : "invalid"}`,
          title:
            status === 404
              ? "Pushgate request not found"
              : status === 409
                ? "Pushgate request already resolved"
                : "Invalid Pushgate resolution",
          status,
          detail: message,
        });
      }
    },
  );

  app.get(
    "/v1/pushgate/logs",
    {
      preHandler: requireScope(storage, "repository:read", {
        additionalAcceptedScopes: ["task:read", "agent:read"],
      }),
    },
    async (request, reply) => {
      const query = (request.query ?? {}) as {
        namespaceId?: string;
        limit?: string;
        agent?: string;
        project?: string;
        repositoryId?: string;
        taskId?: string;
        risk?: "low" | "medium" | "high";
        decision?: string;
        query?: string;
      };
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        query.namespaceId,
      );
      if (!namespaceId) return;

      const limit = query.limit
        ? Math.max(1, Math.min(500, Number.parseInt(query.limit, 10) || 60))
        : 60;
      const entries = listPushgateAuditEntries(
        storage,
        {
          limit,
          agent: query.agent,
          project: query.project,
          repositoryId: query.repositoryId,
          taskId: query.taskId,
          risk: query.risk,
          decision: query.decision,
          query: query.query,
        },
        { namespaceId },
      );
      return {
        count: entries.length,
        entries,
      };
    },
  );

  app.post(
    "/v1/pushgate/hook",
    {
      preHandler: requireScope(storage, "task:create", {
        additionalAcceptedScopes: [
          "task:read",
          "task:claim",
          "task:complete",
          "agent:read",
          "agent:register",
          "repository:read",
          "repository:write",
        ],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = HookPushgateBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;

      const started = Date.now();
      const result = await handlePushgateAgentHook(
        storage,
        {
          agent: parsed.data.agent,
          event: parsed.data.event,
          payload: parsed.data.payload,
          agent_id: parsed.data.agent_id,
          repository_id: parsed.data.repository_id,
          task_id: parsed.data.task_id,
          idle_seconds: parsed.data.idle_seconds,
          create_request_on_gate: parsed.data.create_request_on_gate,
          dispatch_relay: parsed.data.dispatch_relay,
        },
        {
          namespaceId,
          fetchImpl: opts?.fetchImpl,
        },
      );

      broadcaster.notifyNew();

      if (
        parsed.data.wait_ms <= 0 ||
        result.outcome !== "gate_pending" ||
        !result.request
      ) {
        return {
          ...result,
          waited_ms: 0,
        };
      }

      const pendingReq = result.request;
      const finalReq = await new Promise<typeof pendingReq>((resolve) => {
        let settled = false;
        const finish = (req: typeof pendingReq) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          unsubscribe();
          reply.raw.off("close", onClose);
          resolve(req);
        };
        const checkNow = () => {
          const found = listPushgatePendingRequests(
            storage,
            { includeResolved: true },
            { namespaceId },
          ).find((r) => r.req_id === pendingReq.req_id);
          if (found && found.status === "resolved") {
            finish(found);
          }
        };
        const unsubscribe = broadcaster.onChange(checkNow);
        const timer = setTimeout(() => {
          const found =
            listPushgatePendingRequests(
              storage,
              { includeResolved: true },
              { namespaceId },
            ).find((r) => r.req_id === pendingReq.req_id) ?? pendingReq;
          finish(found);
        }, parsed.data.wait_ms);
        const onClose = () => finish(pendingReq);
        reply.raw.on("close", onClose);
        checkNow();
      });

      if (finalReq.status === "resolved" && finalReq.resolution) {
        const cfg = getPushgateInternalConfig(storage, namespaceId);
        const resolvedOutcome =
          finalReq.resolution.decision === "ALLOW" ? "allow" : "deny";
        const reason =
          resolvedOutcome === "allow"
            ? `Approved via Pushgate (${finalReq.resolution.source})`
            : `Denied via Pushgate (${finalReq.resolution.source})`;
        return {
          ...result,
          outcome: resolvedOutcome,
          request: finalReq,
          hook_response: formatPushgateHookResponse({
            agent: parsed.data.agent,
            event: parsed.data.event,
            outcome: resolvedOutcome,
            reason,
            timeoutAction: cfg.timeout_action,
          }),
          waited_ms: Date.now() - started,
        };
      }

      return {
        ...result,
        request: finalReq,
        waited_ms: Date.now() - started,
      };
    },
  );

  app.get(
    "/v1/pushgate/analytics",
    {
      preHandler: requireScope(storage, "repository:read", {
        additionalAcceptedScopes: ["task:read", "agent:read"],
      }),
    },
    async (request, reply) => {
      const query = (request.query ?? {}) as {
        namespaceId?: string;
        auditLimit?: string;
      };
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        query.namespaceId,
      );
      if (!namespaceId) return;
      const auditLimit = query.auditLimit
        ? Math.max(1, Math.min(2000, Number.parseInt(query.auditLimit, 10) || 500))
        : 500;
      return computePushgateAnalytics(storage, { namespaceId, auditLimit });
    },
  );
}
