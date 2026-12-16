import { z } from "zod";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  RelayExposedToolSchema,
  RelayNodeRoleSchema,
  RelayRpcMethodSchema,
  RelayTransportModeSchema,
} from "@gitamesh/protocol";
import {
  CoordinationEngine,
  broadcastRelayRpc,
  compactRelayFrames,
  delegateRelayTask,
  diagnoseRelayHealth,
  dispatchRelayRpc,
  execRelayCommand,
  exportRelayBundle,
  failoverRelayNode,
  generateRelayDeployManifests,
  generateRelaySshSpec,
  getRelayFleetReadiness,
  getRelayMeshDigest,
  getRelayRoutingTable,
  getRelayStateSnapshot,
  getRelayTopologyGraph,
  handoffRelayTask,
  importRelayBundle,
  listRelayFrames,
  listRelaySessions,
  manageRelayPeers,
  pollRelayFrames,
  probeRelayLockConflicts,
  queryRelayEvents,
  resolveRelayApproval,
  respondToRelayFrame,
  saveRelayNodeConfig,
  syncRelayAgentDigests,
  syncRelayAgents,
  syncRelayAnomalies,
  syncRelayApprovals,
  syncRelayBenchmarks,
  syncRelayBlueprints,
  syncRelayBottlenecks,
  syncRelayBudgets,
  syncRelayCheckpoints,
  syncRelayConversations,
  syncRelayDatasetExports,
  syncRelayDatasetSplits,
  syncRelayDependencyAudits,
  syncRelayDevices,
  syncRelayEvals,
  syncRelayEvents,
  syncRelayExecutionGraphs,
  syncRelayExperimentDiffs,
  syncRelayFederation,
  syncRelayGuardrailAudits,
  syncRelayGuardrailVerdicts,
  syncRelayIntegrations,
  syncRelayIntegrityAudits,
  syncRelayLocks,
  syncRelayOtlpBatches,
  syncRelayOverdueTasks,
  syncRelayPolicies,
  syncRelayPromptCompilations,
  syncRelayPromptDiffs,
  syncRelayPromptSweeps,
  syncRelayPushgateAnalytics,
  syncRelayRedTeam,
  syncRelayRedTeamDiffs,
  syncRelayRedTeamMatrices,
  syncRelayResourceClaims,
  syncRelayScorecards,
  syncRelayStorageCompactions,
  syncRelaySubtaskTrees,
  syncRelaySyntheticAugmentations,
  syncRelaySyntheticJobs,
  syncRelayTaskImpacts,
  syncRelayTraceCosts,
  syncRelayTraceCurations,
  syncRelayTraceEvaluations,
  syncRelayTraceTimelines,
  syncRelayTraces,
  syncRelayWebhooks,
  syncRelayWorkflowReconciliations,
  syncRelayFleetSweeps,
  syncRelayMulticasts,
  syncRelayLockTransfers,
  syncRelayTaskRequeues,
  syncRelayWebhookRedrives,
  syncRelayWorkspaceSessions,
  type StorageAdapter,
} from "@gitamesh/core";
import { requireScope } from "../auth.js";
import { sendInvalidRequest } from "../collab.js";
import type { EventBroadcaster } from "../events-bus.js";
import type { RateLimiter } from "../rate-limit.js";

const UpdateRelayConfigBody = z
  .object({
    namespace_id: z.string().min(1).optional(),
    node_id: z.string().min(1).optional(),
    display_name: z.string().min(1).optional(),
    role: RelayNodeRoleSchema.optional(),
    region: z.string().min(1).optional(),
    public_url: z.string().nullable().optional(),
    hub_url: z.string().nullable().optional(),
    shared_secret: z.string().min(1).optional(),
    rotate_secret: z.boolean().optional(),
    ssh_host: z.string().nullable().optional(),
    ssh_port: z.number().int().min(1).max(65535).optional(),
    ssh_user: z.string().min(1).optional(),
    remote_forward_port: z.number().int().min(1).max(65535).optional(),
    auto_expose_local_agents: z.boolean().optional(),
    exposed_tools: z.array(RelayExposedToolSchema).optional(),
  })
  .strict();

const ManageRelayPeersBody = z
  .object({
    namespace_id: z.string().min(1).optional(),
    operation: z.enum(["upsert", "remove", "heartbeat"]).default("upsert"),
    node_id: z.string().min(1),
    display_name: z.string().min(1).optional(),
    role: RelayNodeRoleSchema.optional(),
    region: z.string().min(1).optional(),
    endpoint_url: z.string().nullable().optional(),
    transport: RelayTransportModeSchema.optional(),
    ssh_host: z.string().nullable().optional(),
    ssh_port: z.number().int().min(1).max(65535).optional(),
    ssh_user: z.string().min(1).optional(),
    shared_secret: z.string().nullable().optional(),
    status: z.enum(["online", "tunnel_active", "unreachable", "offline"]).optional(),
    capabilities: z.array(z.string()).optional(),
    agents: z
      .array(
        z.object({
          agent_id: z.string().min(1),
          display_name: z.string().optional(),
          runtime: z.string().optional(),
          status: z.string().optional(),
          capabilities: z.array(z.string()).optional(),
        }),
      )
      .optional(),
    tools: z
      .array(
        z.object({
          name: z.string().min(1),
          description: z.string().optional(),
          agent_id: z.string().nullable().optional(),
          input_schema: z.record(z.string(), z.unknown()).optional(),
        }),
      )
      .optional(),
    latency_ms: z.number().nonnegative().nullable().optional(),
  })
  .strict();

const DispatchRelayRpcBody = z
  .object({
    namespace_id: z.string().min(1).optional(),
    frame_id: z.string().min(1).optional(),
    target_node_id: z.string().min(1).optional(),
    target_agent: z.string().nullable().optional(),
    method: RelayRpcMethodSchema,
    tool_name: z.string().nullable().optional(),
    params: z.record(z.string(), z.unknown()).default({}),
    source_node_id: z.string().min(1).optional(),
    source_agent: z.string().nullable().optional(),
    timeout_sec: z.number().int().min(5).max(3600).optional(),
    forward_http: z.boolean().optional(),
    wait_ms: z.number().int().min(0).max(120_000).default(0),
  })
  .strict();

const PollRelayFramesBody = z
  .object({
    namespace_id: z.string().min(1).optional(),
    node_id: z.string().min(1),
    limit: z.number().int().min(1).max(100).default(25),
    mark_delivered: z.boolean().default(true),
    wait_ms: z.number().int().min(0).max(120_000).default(0),
  })
  .strict();

const RespondRelayFrameBody = z
  .object({
    namespace_id: z.string().min(1).optional(),
    frame_id: z.string().min(1),
    ok: z.boolean().default(true),
    result: z.record(z.string(), z.unknown()).nullable().optional(),
    error: z.string().nullable().optional(),
    responded_by_node: z.string().min(1),
    responded_by_agent: z.string().nullable().optional(),
    signature: z.string().optional(),
  })
  .strict();

const RelaySshBody = z
  .object({
    namespace_id: z.string().min(1).optional(),
    node_id: z.string().optional(),
    target_agent: z.string().nullable().optional(),
    ssh_host: z.string().optional(),
    ssh_user: z.string().optional(),
    ssh_port: z.number().int().min(1).max(65535).optional(),
    remote_forward_port: z.number().int().min(1).max(65535).optional(),
    local_port: z.number().int().min(1).max(65535).optional(),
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

export function registerRelayRoutes(
  app: FastifyInstance,
  storage: StorageAdapter,
  engine: CoordinationEngine,
  broadcaster: EventBroadcaster,
  rateLimiter: RateLimiter,
  opts?: { fetchImpl?: typeof fetch },
): void {
  app.get(
    "/v1/relay/state",
    {
      preHandler: requireScope(storage, "repository:read", {
        additionalAcceptedScopes: ["task:read", "agent:read"],
      }),
    },
    async (request, reply) => {
      const query = (request.query ?? {}) as {
        namespaceId?: string;
        frameLimit?: string;
      };
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        query.namespaceId,
      );
      if (!namespaceId) return;
      const frameLimit = query.frameLimit
        ? Math.max(1, Math.min(200, Number.parseInt(query.frameLimit, 10) || 50))
        : 50;
      return getRelayStateSnapshot(storage, { namespaceId, frameLimit });
    },
  );

  app.post(
    "/v1/relay/config",
    {
      preHandler: requireScope(storage, "repository:write", {
        additionalAcceptedScopes: ["task:create", "agent:register"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = UpdateRelayConfigBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const config = saveRelayNodeConfig(storage, parsed.data, { namespaceId });
      broadcaster.notifyNew();
      return { config };
    },
  );

  app.post(
    "/v1/relay/peers",
    {
      preHandler: requireScope(storage, "repository:write", {
        additionalAcceptedScopes: ["task:create", "agent:register"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = ManageRelayPeersBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const result = manageRelayPeers(storage, parsed.data, { namespaceId });
      broadcaster.notifyNew();
      return result;
    },
  );

  app.post(
    "/v1/relay/rpc",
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
      const parsed = DispatchRelayRpcBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;

      const started = Date.now();
      const dispatched = await dispatchRelayRpc(storage, engine, parsed.data, {
        namespaceId,
        fetchImpl: opts?.fetchImpl,
      });
      broadcaster.notifyNew();

      if (
        parsed.data.wait_ms <= 0 ||
        dispatched.frame.status === "responded" ||
        dispatched.frame.status === "failed"
      ) {
        return {
          ...dispatched,
          waited_ms: 0,
        };
      }

      const targetFrameId = dispatched.frame.frame_id;
      const finalFrame = await new Promise<typeof dispatched.frame>((resolve) => {
        let settled = false;
        const finish = (frame: typeof dispatched.frame) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          unsubscribe();
          reply.raw.off("close", onClose);
          resolve(frame);
        };
        const checkNow = () => {
          const found = listRelayFrames(storage, undefined, { namespaceId }).find(
            (f) => f.frame_id === targetFrameId,
          );
          if (
            found &&
            (found.status === "responded" || found.status === "failed")
          ) {
            finish(found);
          }
        };
        const unsubscribe = broadcaster.onChange(checkNow);
        const timer = setTimeout(() => {
          const found =
            listRelayFrames(storage, undefined, { namespaceId }).find(
              (f) => f.frame_id === targetFrameId,
            ) ?? dispatched.frame;
          finish(found);
        }, parsed.data.wait_ms);
        const onClose = () => finish(dispatched.frame);
        reply.raw.on("close", onClose);
        checkNow();
      });

      return {
        frame: finalFrame,
        routed_via: dispatched.routed_via,
        waited_ms: Date.now() - started,
      };
    },
  );

  app.post(
    "/v1/relay/poll",
    {
      preHandler: requireScope(storage, "repository:read", {
        additionalAcceptedScopes: ["task:read", "agent:read", "agent:register"],
      }),
    },
    async (request, reply) => {
      const parsed = PollRelayFramesBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;

      const started = Date.now();
      const immediate = pollRelayFrames(storage, parsed.data, { namespaceId });
      if (immediate.length > 0) {
        broadcaster.notifyNew();
        return {
          node_id: parsed.data.node_id,
          count: immediate.length,
          frames: immediate,
          waited_ms: 0,
        };
      }

      if (parsed.data.wait_ms <= 0) {
        return {
          node_id: parsed.data.node_id,
          count: 0,
          frames: [],
          waited_ms: 0,
        };
      }

      const polledFrames = await new Promise<typeof immediate>((resolve) => {
        let settled = false;
        const finish = (frames: typeof immediate) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          unsubscribe();
          reply.raw.off("close", onClose);
          resolve(frames);
        };
        const checkNow = () => {
          const found = pollRelayFrames(storage, parsed.data, { namespaceId });
          if (found.length > 0) {
            finish(found);
          }
        };
        const unsubscribe = broadcaster.onChange(checkNow);
        const timer = setTimeout(() => {
          finish(pollRelayFrames(storage, parsed.data, { namespaceId }));
        }, parsed.data.wait_ms);
        const onClose = () => finish([]);
        reply.raw.on("close", onClose);
        checkNow();
      });

      if (polledFrames.length > 0) {
        broadcaster.notifyNew();
      }
      return {
        node_id: parsed.data.node_id,
        count: polledFrames.length,
        frames: polledFrames,
        waited_ms: Date.now() - started,
      };
    },
  );

  app.post(
    "/v1/relay/respond",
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
      const parsed = RespondRelayFrameBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;

      try {
        const frame = respondToRelayFrame(storage, parsed.data, { namespaceId });
        broadcaster.notifyNew();
        return { frame };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const status = message.includes("not found") ? 404 : 400;
        return reply.code(status).type("application/problem+json").send({
          type: `https://gitamesh.dev/problems/relay-${status === 404 ? "not-found" : "invalid"}`,
          title:
            status === 404
              ? "Relay frame not found"
              : "Invalid Relay frame response",
          status,
          detail: message,
        });
      }
    },
  );

  app.get(
    "/v1/relay/tunnel",
    {
      websocket: true,
      preHandler: requireScope(storage, "repository:read", {
        additionalAcceptedScopes: ["task:read", "agent:read", "agent:register"],
      }),
    },
    (socket, request) => {
      const query = (request.query ?? {}) as {
        nodeId?: string;
        namespaceId?: string;
      };
      const namespaceId =
        query.namespaceId ||
        (request.authNamespaces && request.authNamespaces.length > 0
          ? request.authNamespaces[0]!
          : "default");
      const nodeId = query.nodeId || "edge_tunnel";

      const flushQueued = () => {
        const queued = pollRelayFrames(
          storage,
          { node_id: nodeId, limit: 25, mark_delivered: true },
          { namespaceId },
        );
        for (const frame of queued) {
          socket.send(JSON.stringify({ type: "relay.frame", frame }));
        }
      };

      const unsubscribe = broadcaster.onChange(flushQueued);
      flushQueued();

      socket.on("message", (raw: Buffer | string) => {
        try {
          const msg = JSON.parse(String(raw)) as {
            type?: string;
            frame_id?: string;
            ok?: boolean;
            result?: Record<string, unknown>;
            error?: string;
            responded_by_node?: string;
            responded_by_agent?: string;
            signature?: string;
          };
          if (msg.type === "respond" && msg.frame_id) {
            const updated = respondToRelayFrame(
              storage,
              {
                frame_id: msg.frame_id,
                ok: msg.ok ?? true,
                result: msg.result ?? null,
                error: msg.error ?? null,
                responded_by_node: msg.responded_by_node || nodeId,
                responded_by_agent: msg.responded_by_agent ?? null,
                signature: msg.signature,
              },
              { namespaceId },
            );
            broadcaster.notifyNew();
            socket.send(
              JSON.stringify({ type: "relay.ack", frame_id: updated.frame_id }),
            );
          }
        } catch {
          // Ignore malformed WS frames
        }
      });

      socket.on("close", () => unsubscribe());
      socket.on("error", () => unsubscribe());
    },
  );

  app.post(
    "/v1/relay/ssh",
    {
      preHandler: requireScope(storage, "repository:read", {
        additionalAcceptedScopes: ["task:read", "agent:read"],
      }),
    },
    async (request, reply) => {
      const parsed = RelaySshBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      return generateRelaySshSpec(storage, parsed.data, { namespaceId });
    },
  );

  app.get(
    "/v1/relay/deploy-manifest",
    {
      preHandler: requireScope(storage, "repository:read", {
        additionalAcceptedScopes: ["task:read", "agent:read"],
      }),
    },
    async (request, reply) => {
      const query = (request.query ?? {}) as { namespaceId?: string };
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        query.namespaceId,
      );
      if (!namespaceId) return;
      return generateRelayDeployManifests(storage, { namespaceId });
    },
  );

  const SyncRelayFederationBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      peer: z
        .object({
          node_id: z.string().min(1),
          display_name: z.string().min(1).optional(),
          role: RelayNodeRoleSchema.optional(),
          region: z.string().min(1).optional(),
          endpoint_url: z.string().nullable().optional(),
          transport: RelayTransportModeSchema.optional(),
          ssh_host: z.string().nullable().optional(),
          ssh_port: z.number().int().min(1).max(65535).optional(),
          ssh_user: z.string().min(1).optional(),
          status: z.enum(["online", "tunnel_active", "unreachable", "offline"]).optional(),
          capabilities: z.array(z.string()).optional(),
          agents: z
            .array(
              z.object({
                agent_id: z.string().min(1),
                display_name: z.string().optional(),
                runtime: z.string().optional(),
                status: z.string().optional(),
                capabilities: z.array(z.string()).optional(),
              }),
            )
            .optional(),
          tools: z
            .array(
              z.object({
                name: z.string().min(1),
                description: z.string().optional(),
                agent_id: z.string().nullable().optional(),
                input_schema: z.record(z.string(), z.unknown()).optional(),
              }),
            )
            .optional(),
        })
        .optional(),
      memories: z
        .array(
          z.object({
            memory_id: z.string().min(1).optional(),
            key: z.string().min(1),
            content: z.string(),
            tags: z.array(z.string()).optional(),
            source_node_id: z.string().min(1).optional(),
            source_agent: z.string().nullable().optional(),
            updated_at: z.string().optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/sync",
    {
      preHandler: requireScope(storage, "repository:write", {
        additionalAcceptedScopes: ["task:create", "agent:register"],
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelayFederationBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelayFederation(storage, parsed.data, { namespaceId });
      broadcaster.notifyNew();
      return out;
    },
  );

  const ExecRelayCommandBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      session_id: z.string().min(1).optional(),
      target_node_id: z.string().min(1).optional(),
      target_agent: z.string().nullable().optional(),
      command: z.string().min(1),
      operator: z.string().min(1).optional(),
      require_pushgate_approval: z.boolean().optional(),
      forward_http: z.boolean().optional(),
    })
    .strict();

  app.get(
    "/v1/relay/sessions",
    {
      preHandler: requireScope(storage, "repository:read", {
        additionalAcceptedScopes: ["task:read", "agent:read"],
      }),
    },
    async (request, reply) => {
      const query = (request.query ?? {}) as {
        namespaceId?: string;
        limit?: string;
      };
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        query.namespaceId,
      );
      if (!namespaceId) return;
      const limit = query.limit
        ? Math.max(1, Math.min(200, Number.parseInt(query.limit, 10) || 50))
        : 50;
      const sessions = listRelaySessions(storage, { namespaceId, limit });
      return {
        namespace_id: namespaceId,
        count: sessions.length,
        sessions,
      };
    },
  );

  app.post(
    "/v1/relay/exec",
    {
      preHandler: requireScope(storage, "repository:write", {
        additionalAcceptedScopes: ["task:create", "agent:register"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = ExecRelayCommandBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = await execRelayCommand(
        storage,
        engine,
        parsed.data,
        {
          namespaceId,
          fetchImpl: opts?.fetchImpl,
        },
      );
      broadcaster.notifyNew();
      return out;
    },
  );

  const SyncRelayTracesBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      include_local_catalyst_traces: z.boolean().optional(),
      ingest_into_catalyst: z.boolean().optional(),
      limit: z.number().int().min(1).max(100).optional(),
      traces: z
        .array(
          z.object({
            trace_id: z.string().min(1),
            name: z.string().optional(),
            status: z.enum(["running", "completed", "failed", "aborted"]).optional(),
            source_node_id: z.string().optional(),
            source_agent: z.string().nullable().optional(),
            repository_id: z.string().nullable().optional(),
            task_id: z.string().nullable().optional(),
            total_tokens: z.number().nonnegative().optional(),
            total_cost_usd: z.number().nonnegative().optional(),
            duration_ms: z.number().nonnegative().optional(),
            eval_score: z.number().nullable().optional(),
            span_count: z.number().int().nonnegative().optional(),
            started_at: z.string().optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/traces-sync",
    {
      preHandler: requireScope(storage, "repository:write", {
        additionalAcceptedScopes: ["task:create", "agent:register"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelayTracesBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelayTraces(storage, parsed.data, { namespaceId });
      broadcaster.notifyNew();
      return out;
    },
  );

  app.get(
    "/v1/relay/routes",
    {
      preHandler: requireScope(storage, "repository:read", {
        additionalAcceptedScopes: ["task:read", "agent:read"],
      }),
    },
    async (request, reply) => {
      const query = (request.query ?? {}) as {
        namespaceId?: string;
        capability?: string;
        runtime?: string;
        region?: string;
        reachableOnly?: string;
      };
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        query.namespaceId,
      );
      if (!namespaceId) return;
      return getRelayRoutingTable(
        storage,
        {
          capability: query.capability,
          runtime: query.runtime,
          region: query.region,
          reachableOnly:
            query.reachableOnly === "true" || query.reachableOnly === "1",
        },
        { namespaceId },
      );
    },
  );

  const BroadcastRelayRpcBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      targets: z.array(z.string().min(1)).optional(),
      capability: z.string().min(1).optional(),
      runtime: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      reachable_only: z.boolean().optional(),
      include_local: z.boolean().optional(),
      max_targets: z.number().int().min(1).max(100).optional(),
      method: RelayRpcMethodSchema,
      tool_name: z.string().nullable().optional(),
      params: z.record(z.string(), z.unknown()).optional(),
      source_node_id: z.string().min(1).optional(),
      source_agent: z.string().nullable().optional(),
      forward_http: z.boolean().optional(),
    })
    .strict();

  app.post(
    "/v1/relay/broadcast",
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
      const parsed = BroadcastRelayRpcBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = await broadcastRelayRpc(storage, engine, parsed.data, {
        namespaceId,
        fetchImpl: opts?.fetchImpl,
      });
      broadcaster.notifyNew();
      return out;
    },
  );

  const CompactRelayFramesBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      target_node_id: z.string().min(1).optional(),
      max_age_seconds: z.number().nonnegative().optional(),
      prune_settled: z.boolean().optional(),
      dry_run: z.boolean().optional(),
    })
    .strict();

  app.post(
    "/v1/relay/gc",
    {
      preHandler: requireScope(storage, "repository:write", {
        additionalAcceptedScopes: ["task:create", "agent:register"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = CompactRelayFramesBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = compactRelayFrames(storage, parsed.data, { namespaceId });
      broadcaster.notifyNew();
      return out;
    },
  );

  app.get(
    "/v1/relay/topology",
    {
      preHandler: requireScope(storage, "repository:read", {
        additionalAcceptedScopes: ["task:read", "agent:read"],
      }),
    },
    async (request, reply) => {
      const query = (request.query ?? {}) as { namespaceId?: string };
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        query.namespaceId,
      );
      if (!namespaceId) return;
      return getRelayTopologyGraph(storage, { namespaceId });
    },
  );

  app.get(
    "/v1/relay/doctor",
    {
      preHandler: requireScope(storage, "repository:read", {
        additionalAcceptedScopes: ["task:read", "agent:read"],
      }),
    },
    async (request, reply) => {
      const query = (request.query ?? {}) as { namespaceId?: string };
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        query.namespaceId,
      );
      if (!namespaceId) return;
      return diagnoseRelayHealth(storage, { namespaceId });
    },
  );

  const DelegateRelayTaskBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      target_address: z.string().min(1).optional(),
      capability: z.string().min(1).optional(),
      runtime: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      prefer_remote: z.boolean().optional(),
      repository_id: z.string().min(1).optional(),
      workflow_id: z.string().min(1).optional(),
      title: z.string().min(1),
      description: z.string().optional(),
      priority: z.number().int().min(1).max(100).optional(),
      required_capabilities: z.array(z.string()).optional(),
      source_node_id: z.string().min(1).optional(),
      source_agent: z.string().nullable().optional(),
      forward_http: z.boolean().optional(),
    })
    .strict();

  app.post(
    "/v1/relay/delegate-task",
    {
      preHandler: requireScope(storage, "task:create", {
        additionalAcceptedScopes: ["repository:write", "agent:register"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = DelegateRelayTaskBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = await delegateRelayTask(storage, engine, parsed.data, {
        namespaceId,
        fetchImpl: opts?.fetchImpl,
      });
      broadcaster.notifyNew();
      return out;
    },
  );

  const SyncRelayEventsBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      include_local_events: z.boolean().optional(),
      event_type_prefix: z.string().min(1).optional(),
      limit: z.number().int().min(1).max(200).optional(),
      events: z
        .array(
          z.object({
            event_id: z.string().min(1),
            event_type: z.string().min(1),
            occurred_at: z.string().optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
            agent_id: z.string().nullable().optional(),
            repository_id: z.string().nullable().optional(),
            workflow_id: z.string().nullable().optional(),
            task_id: z.string().nullable().optional(),
            summary: z.string().optional(),
            payload: z.record(z.string(), z.unknown()).optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/events/sync",
    {
      preHandler: requireScope(storage, "agent:register", {
        additionalAcceptedScopes: ["repository:write", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelayEventsBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelayEvents(storage, parsed.data, { namespaceId });
      broadcaster.notifyNew();
      return out;
    },
  );

  app.get(
    "/v1/relay/events/query",
    {
      preHandler: requireScope(storage, "repository:read", {
        additionalAcceptedScopes: ["task:read", "agent:read"],
      }),
    },
    async (request, reply) => {
      const query = (request.query ?? {}) as {
        namespaceId?: string;
        sourceNodeId?: string;
        region?: string;
        eventTypePrefix?: string;
        agentId?: string;
        repositoryId?: string;
        taskId?: string;
        query?: string;
        limit?: string;
      };
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        query.namespaceId,
      );
      if (!namespaceId) return;
      const limit = query.limit ? Number(query.limit) : undefined;
      return queryRelayEvents(
        storage,
        {
          source_node_id: query.sourceNodeId,
          region: query.region,
          event_type_prefix: query.eventTypePrefix,
          agent_id: query.agentId,
          repository_id: query.repositoryId,
          task_id: query.taskId,
          query: query.query,
          limit: Number.isFinite(limit) ? limit : undefined,
        },
        { namespaceId },
      );
    },
  );

  const SyncRelayLocksBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      repository_id: z.string().min(1).optional(),
      include_local_locks: z.boolean().optional(),
      locks: z
        .array(
          z.object({
            lock_id: z.string().min(1),
            repository_id: z.string().min(1).optional(),
            paths: z.array(z.string().min(1)).min(1),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
            agent_id: z.string().min(1),
            holder_display_name: z.string().nullable().optional(),
            task_id: z.string().nullable().optional(),
            acquired_at: z.string().optional(),
            expires_at: z.string().optional(),
            released: z.boolean().optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/locks/sync",
    {
      preHandler: requireScope(storage, "agent:register", {
        additionalAcceptedScopes: ["repository:write", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelayLocksBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelayLocks(storage, parsed.data, { namespaceId });
      broadcaster.notifyNew();
      return out;
    },
  );

  const ProbeRelayLocksBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      repository_id: z.string().min(1).optional(),
      paths: z.array(z.string().min(1)).min(1),
      exclude_agent_id: z.string().min(1).optional(),
      exclude_node_id: z.string().min(1).optional(),
    })
    .strict();

  app.post(
    "/v1/relay/locks/probe",
    {
      preHandler: requireScope(storage, "repository:read", {
        additionalAcceptedScopes: ["task:read", "agent:read"],
      }),
    },
    async (request, reply) => {
      const parsed = ProbeRelayLocksBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      return probeRelayLockConflicts(storage, parsed.data, { namespaceId });
    },
  );

  app.get(
    "/v1/relay/digest",
    {
      preHandler: requireScope(storage, "repository:read", {
        additionalAcceptedScopes: ["task:read", "agent:read"],
      }),
    },
    async (request, reply) => {
      const query = (request.query ?? {}) as {
        namespaceId?: string;
        agentId?: string;
        repositoryId?: string;
      };
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        query.namespaceId,
      );
      if (!namespaceId) return;
      return getRelayMeshDigest(
        storage,
        {
          agent_id: query.agentId,
          repository_id: query.repositoryId,
        },
        { namespaceId },
      );
    },
  );

  const SyncRelayApprovalsBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      include_local_approvals: z.boolean().optional(),
      include_resolved: z.boolean().optional(),
      approvals: z
        .array(
          z.object({
            req_id: z.string().min(1).optional(),
            request_id: z.string().min(1).optional(),
            kind: z.enum(["approval", "question"]).optional(),
            status: z.enum(["pending", "resolved", "expired"]).optional(),
            title: z.string().optional(),
            body: z.string().optional(),
            summary: z.string().optional(),
            risk: z.enum(["low", "medium", "high"]).optional(),
            risk_tier: z.enum(["low", "medium", "high"]).optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
            agent_id: z.string().nullable().optional(),
            repository_id: z.string().nullable().optional(),
            task_id: z.string().nullable().optional(),
            decision: z.string().nullable().optional(),
            resolved_by: z.string().nullable().optional(),
            created_at: z.string().optional(),
            resolved_at: z.string().nullable().optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/approvals/sync",
    {
      preHandler: requireScope(storage, "agent:register", {
        additionalAcceptedScopes: ["repository:write", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelayApprovalsBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelayApprovals(storage, parsed.data, { namespaceId });
      broadcaster.notifyNew();
      return out;
    },
  );

  const ResolveRelayApprovalBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      req_id: z.string().min(1).optional(),
      request_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      target_node_id: z.string().min(1).optional(),
      decision: z.string().min(1),
      resolved_by: z.string().nullable().optional(),
      actor: z.string().min(1).optional(),
      forward_http: z.boolean().optional(),
    })
    .strict();

  app.post(
    "/v1/relay/approvals/resolve",
    {
      preHandler: requireScope(storage, "task:complete", {
        additionalAcceptedScopes: ["task:create", "repository:write", "agent:register"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = ResolveRelayApprovalBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const reqId = (parsed.data.req_id || parsed.data.request_id || "").trim();
      if (!reqId) {
        return reply.code(400).send({
          type: "https://gitamesh.dev/problems/invalid-request",
          title: "Invalid Request",
          status: 400,
          detail: "req_id or request_id is required",
        });
      }
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = await resolveRelayApproval(
        storage,
        engine,
        {
          req_id: reqId,
          source_node_id: parsed.data.source_node_id ?? parsed.data.target_node_id,
          decision: parsed.data.decision,
          resolved_by: parsed.data.resolved_by ?? parsed.data.actor ?? "operator",
          forward_http: parsed.data.forward_http,
        },
        {
          namespaceId,
          fetchImpl: opts?.fetchImpl,
        },
      );
      broadcaster.notifyNew();
      return out;
    },
  );

  app.get(
    "/v1/relay/bundle",
    {
      preHandler: requireScope(storage, "repository:read", {
        additionalAcceptedScopes: ["task:read", "agent:read"],
      }),
    },
    async (request, reply) => {
      const query = (request.query ?? {}) as {
        namespaceId?: string;
        includeEventsLimit?: string;
      };
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        query.namespaceId,
      );
      if (!namespaceId) return;
      const includeEventsLimit = query.includeEventsLimit
        ? Number(query.includeEventsLimit)
        : undefined;
      return exportRelayBundle(storage, {
        namespaceId,
        includeEventsLimit: Number.isFinite(includeEventsLimit)
          ? includeEventsLimit
          : undefined,
      });
    },
  );

  const ImportRelayBundleBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      bundle: z.record(z.string(), z.unknown()),
      dry_run: z.boolean().optional(),
      ingest_traces_into_catalyst: z.boolean().optional(),
    })
    .strict();

  app.post(
    "/v1/relay/bundle/import",
    {
      preHandler: requireScope(storage, "repository:write", {
        additionalAcceptedScopes: ["agent:register", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = ImportRelayBundleBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = importRelayBundle(
        storage,
        {
          bundle: parsed.data.bundle as Record<string, unknown>,
          dry_run: parsed.data.dry_run,
          ingest_traces_into_catalyst: parsed.data.ingest_traces_into_catalyst,
        },
        { namespaceId },
      );
      broadcaster.notifyNew();
      return out;
    },
  );

  app.get(
    "/v1/relay/readiness",
    {
      preHandler: requireScope(storage, "repository:read", {
        additionalAcceptedScopes: ["task:read", "agent:read"],
      }),
    },
    async (request, reply) => {
      const query = (request.query ?? {}) as {
        namespaceId?: string;
        repositoryId?: string;
        requiredCapabilities?: string;
      };
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        query.namespaceId,
      );
      if (!namespaceId) return;
      const requiredCapabilities = query.requiredCapabilities
        ? query.requiredCapabilities
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        : undefined;
      return getRelayFleetReadiness(
        storage,
        {
          repository_id: query.repositoryId,
          required_capabilities: requiredCapabilities,
        },
        { namespaceId },
      );
    },
  );

  const HandoffRelayTaskBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      task_id: z.string().min(1),
      from_agent: z.string().min(1),
      target_address: z.string().min(1).optional(),
      capability: z.string().min(1).optional(),
      runtime: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      prefer_remote: z.boolean().optional(),
      summary: z.string().min(1),
      next_steps: z.array(z.string()).optional(),
      memory_entries: z
        .array(
          z.object({
            key: z.string().min(1),
            content: z.string(),
            tags: z.array(z.string()).optional(),
          }),
        )
        .optional(),
      forward_http: z.boolean().optional(),
    })
    .strict();

  app.post(
    "/v1/relay/handoff",
    {
      preHandler: requireScope(storage, "task:create", {
        additionalAcceptedScopes: ["task:complete", "repository:write", "agent:register"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = HandoffRelayTaskBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = await handoffRelayTask(storage, engine, parsed.data, {
        namespaceId,
        fetchImpl: opts?.fetchImpl,
      });
      broadcaster.notifyNew();
      return out;
    },
  );

  const FailoverRelayNodeBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      failed_node_id: z.string().min(1).optional(),
      fallback_node_id: z.string().min(1).optional(),
      capability: z.string().min(1).optional(),
      runtime: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      release_locks: z.boolean().optional(),
      mark_offline: z.boolean().optional(),
      dry_run: z.boolean().optional(),
    })
    .strict();

  app.post(
    "/v1/relay/failover",
    {
      preHandler: requireScope(storage, "repository:write", {
        additionalAcceptedScopes: ["task:create", "task:complete", "agent:register"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = FailoverRelayNodeBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = await failoverRelayNode(storage, parsed.data, { namespaceId });
      broadcaster.notifyNew();
      return out;
    },
  );

  const SyncRelayPoliciesBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      include_local_policies: z.boolean().optional(),
      prompts: z
        .array(
          z.object({
            prompt_id: z.string().min(1).optional(),
            name: z.string().min(1),
            version: z.string().min(1).optional(),
            template: z.string(),
            variables: z.array(z.string()).optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
      guardrails: z
        .array(
          z.object({
            guardrail_id: z.string().min(1).optional(),
            name: z.string().min(1),
            stage: z.enum(["input", "output", "tool", "both"]).optional(),
            detector_type: z.string().min(1).optional(),
            action: z.enum(["allow", "warn", "mask", "block"]).optional(),
            enabled: z.boolean().optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/policies/sync",
    {
      preHandler: requireScope(storage, "agent:register", {
        additionalAcceptedScopes: ["repository:write", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelayPoliciesBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelayPolicies(storage, parsed.data, { namespaceId });
      broadcaster.notifyNew();
      return out;
    },
  );

  const SyncRelayEvalsBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      include_local_evals: z.boolean().optional(),
      datasets: z
        .array(
          z.object({
            dataset_id: z.string().min(1).optional(),
            name: z.string().min(1),
            description: z.string().optional(),
            item_count: z.number().int().nonnegative().optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
      experiments: z
        .array(
          z.object({
            experiment_id: z.string().min(1).optional(),
            dataset_id: z.string().min(1).optional(),
            name: z.string().min(1),
            status: z.enum(["pending", "running", "completed", "failed"]).optional(),
            total_items: z.number().int().nonnegative().optional(),
            evaluated_items: z.number().int().nonnegative().optional(),
            pass_rate: z.number().min(0).max(1).optional(),
            metrics: z.array(z.string()).optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/evals/sync",
    {
      preHandler: requireScope(storage, "agent:register", {
        additionalAcceptedScopes: ["repository:write", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelayEvalsBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelayEvals(storage, parsed.data, { namespaceId });
      broadcaster.notifyNew();
      return out;
    },
  );

  const SyncRelayRedTeamBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      include_local_runs: z.boolean().optional(),
      runs: z
        .array(
          z.object({
            run_id: z.string().min(1).optional(),
            name: z.string().min(1),
            description: z.string().optional(),
            agent_id: z.string().nullable().optional(),
            detectors: z.array(z.string()).optional(),
            status: z.enum(["completed", "failed"]).optional(),
            total_cases: z.number().int().nonnegative().optional(),
            passed_cases: z.number().int().nonnegative().optional(),
            failed_cases: z.number().int().nonnegative().optional(),
            pass_rate: z.number().min(0).max(1).optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/redteam/sync",
    {
      preHandler: requireScope(storage, "agent:register", {
        additionalAcceptedScopes: ["repository:write", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelayRedTeamBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelayRedTeam(storage, parsed.data, { namespaceId });
      broadcaster.notifyNew();
      return out;
    },
  );

  const SyncRelayWebhooksBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      include_local_webhooks: z.boolean().optional(),
      webhooks: z
        .array(
          z.object({
            webhook_id: z.string().min(1).optional(),
            url: z.string().url(),
            description: z.string().optional(),
            event_types: z.array(z.string()).optional(),
            enabled: z.boolean().optional(),
            has_secret: z.boolean().optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/webhooks/sync",
    {
      preHandler: requireScope(storage, "agent:register", {
        additionalAcceptedScopes: ["repository:write", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelayWebhooksBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelayWebhooks(storage, parsed.data, { namespaceId });
      broadcaster.notifyNew();
      return out;
    },
  );

  const SyncRelayBlueprintsBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      include_local_blueprints: z.boolean().optional(),
      blueprints: z
        .array(
          z.object({
            blueprint_id: z.string().min(1).optional(),
            workflow_id: z.string().nullable().optional(),
            name: z.string().min(1),
            version: z.string().min(1).optional(),
            step_count: z.number().int().positive().optional(),
            required_capabilities: z.array(z.string()).optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/blueprints/sync",
    {
      preHandler: requireScope(storage, "agent:register", {
        additionalAcceptedScopes: ["repository:write", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelayBlueprintsBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelayBlueprints(storage, parsed.data, { namespaceId });
      broadcaster.notifyNew();
      return out;
    },
  );

  const SyncRelayScorecardsBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      include_local_scorecards: z.boolean().optional(),
      scorecards: z
        .array(
          z.object({
            scorecard_id: z.string().min(1).optional(),
            agent_id: z.string().min(1),
            display_name: z.string().optional(),
            runtime: z.string().optional(),
            status: z.string().optional(),
            completed_attempts: z.number().int().nonnegative().optional(),
            failed_attempts: z.number().int().nonnegative().optional(),
            success_rate: z.number().min(0).max(1).optional(),
            reliability_score: z.number().min(0).max(1).optional(),
            total_tokens: z.number().int().nonnegative().optional(),
            total_cost_usd: z.number().nonnegative().optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/scorecards/sync",
    {
      preHandler: requireScope(storage, "agent:register", {
        additionalAcceptedScopes: ["repository:write", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelayScorecardsBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelayScorecards(storage, parsed.data, { namespaceId });
      broadcaster.notifyNew();
      return out;
    },
  );

  const SyncRelayIntegrationsBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      include_local_integrations: z.boolean().optional(),
      integrations: z
        .array(
          z.object({
            integration_id: z.string().min(1).optional(),
            repository_id: z.string().min(1).optional(),
            task_id: z.string().min(1).optional(),
            source_branch: z.string().min(1),
            target_branch: z.string().min(1).optional(),
            status: z.string().min(1).optional(),
            changed_paths: z.array(z.string()).optional(),
            conflict_reason: z.string().nullable().optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/integrations/sync",
    {
      preHandler: requireScope(storage, "agent:register", {
        additionalAcceptedScopes: ["repository:write", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelayIntegrationsBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelayIntegrations(storage, parsed.data, { namespaceId });
      broadcaster.notifyNew();
      return out;
    },
  );

  const SyncRelayDevicesBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      include_local_devices: z.boolean().optional(),
      devices: z
        .array(
          z.object({
            device_id: z.string().min(1).optional(),
            hostname: z.string().min(1),
            display_name: z.string().optional(),
            capabilities: z.array(z.string()).optional(),
            status: z.string().optional(),
            agent_id: z.string().optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
      worktrees: z
        .array(
          z.object({
            worktree_id: z.string().min(1).optional(),
            repository_id: z.string().min(1).optional(),
            canonical_path: z.string().min(1),
            head_sha: z.string().optional(),
            branch: z.string().nullable().optional(),
            dirty: z.boolean().optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/devices/sync",
    {
      preHandler: requireScope(storage, "agent:register", {
        additionalAcceptedScopes: ["repository:write", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelayDevicesBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelayDevices(storage, parsed.data, { namespaceId });
      broadcaster.notifyNew();
      return out;
    },
  );

  const SyncRelayWorkspaceSessionsBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      include_local_sessions: z.boolean().optional(),
      workspace_sessions: z
        .array(
          z.object({
            workspace_session_id: z.string().min(1).optional(),
            repository_id: z.string().min(1).optional(),
            worktree_id: z.string().min(1).optional(),
            agent_id: z.string().min(1),
            branch: z.string().nullable().optional(),
            head_sha: z.string().optional(),
            status: z.string().optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
      active_attempts: z
        .array(
          z.object({
            attempt_id: z.string().min(1).optional(),
            task_id: z.string().min(1),
            agent_id: z.string().optional(),
            workspace_session_id: z.string().optional(),
            status: z.string().optional(),
            fencing_token: z.number().nullable().optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/workspace-sessions/sync",
    {
      preHandler: requireScope(storage, "agent:register", {
        additionalAcceptedScopes: ["repository:write", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelayWorkspaceSessionsBody.safeParse(
        request.body ?? {},
      );
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelayWorkspaceSessions(storage, parsed.data, {
        namespaceId,
      });
      broadcaster.notifyNew();
      return out;
    },
  );

  const SyncRelayResourceClaimsBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      include_local_claims: z.boolean().optional(),
      resource_claims: z
        .array(
          z.object({
            resource_claim_id: z.string().min(1).optional(),
            repository_id: z.string().min(1).optional(),
            task_id: z.string().min(1).optional(),
            attempt_id: z.string().min(1).optional(),
            resource_type: z.string().optional(),
            resource_key: z.string().min(1),
            mode: z.string().optional(),
            lease_id: z.string().optional(),
            fencing_token: z.number().int().nonnegative().optional(),
            expires_at: z.string().optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/resource-claims/sync",
    {
      preHandler: requireScope(storage, "agent:register", {
        additionalAcceptedScopes: ["repository:write", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelayResourceClaimsBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelayResourceClaims(storage, parsed.data, {
        namespaceId,
      });
      broadcaster.notifyNew();
      return out;
    },
  );

  const SyncRelayAgentsBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      include_local_agents: z.boolean().optional(),
      agents: z
        .array(
          z.object({
            agent_id: z.string().min(1),
            display_name: z.string().optional(),
            runtime: z.string().optional(),
            version: z.string().optional(),
            capabilities: z.array(z.string()).optional(),
            status: z.string().optional(),
            access_mode: z.string().optional(),
            last_heartbeat_at: z.string().nullable().optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/agents/sync",
    {
      preHandler: requireScope(storage, "agent:register", {
        additionalAcceptedScopes: ["repository:write", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelayAgentsBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelayAgents(storage, parsed.data, {
        namespaceId,
      });
      broadcaster.notifyNew();
      return out;
    },
  );

  const SyncRelayCheckpointsBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      include_local_checkpoints: z.boolean().optional(),
      checkpoints: z
        .array(
          z.object({
            checkpoint_id: z.string().min(1).optional(),
            projector_id: z.string().optional(),
            projection_version: z.number().int().positive().optional(),
            last_applied_cursor: z.number().int().nonnegative().optional(),
            latest_source_cursor: z.number().int().nonnegative().optional(),
            graph_nodes_count: z.number().int().nonnegative().optional(),
            graph_edges_count: z.number().int().nonnegative().optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/checkpoints/sync",
    {
      preHandler: requireScope(storage, "agent:register", {
        additionalAcceptedScopes: ["repository:write", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelayCheckpointsBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelayCheckpoints(storage, parsed.data, {
        namespaceId,
      });
      broadcaster.notifyNew();
      return out;
    },
  );

  const SyncRelayAnomaliesBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      include_local_anomalies: z.boolean().optional(),
      anomalies: z
        .array(
          z.object({
            anomaly_id: z.string().min(1).optional(),
            trace_id: z.string().min(1),
            name: z.string().optional(),
            agent_id: z.string().nullable().optional(),
            repository_id: z.string().nullable().optional(),
            task_id: z.string().nullable().optional(),
            status: z.string().optional(),
            severity: z.enum(["warning", "critical"]).optional(),
            kinds: z.array(z.string()).optional(),
            reasons: z.array(z.string()).optional(),
            duration_ms: z.number().nonnegative().nullable().optional(),
            total_tokens: z.number().int().nonnegative().optional(),
            total_cost_usd: z.number().nonnegative().optional(),
            error_span_count: z.number().int().nonnegative().optional(),
            max_same_tool_calls: z.number().int().nonnegative().optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/anomalies/sync",
    {
      preHandler: requireScope(storage, "agent:register", {
        additionalAcceptedScopes: ["repository:write", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelayAnomaliesBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelayAnomalies(storage, parsed.data, {
        namespaceId,
      });
      broadcaster.notifyNew();
      return out;
    },
  );

  const SyncRelayBudgetsBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      include_local_budgets: z.boolean().optional(),
      max_total_tokens: z.number().int().nonnegative().optional(),
      max_total_cost_usd: z.number().nonnegative().optional(),
      max_single_trace_tokens: z.number().int().nonnegative().optional(),
      max_single_trace_cost_usd: z.number().nonnegative().optional(),
      max_single_trace_duration_ms: z.number().nonnegative().optional(),
      budgets: z
        .array(
          z.object({
            budget_id: z.string().min(1).optional(),
            within_budget: z.boolean().optional(),
            trace_count: z.number().int().nonnegative().optional(),
            prompt_tokens: z.number().int().nonnegative().optional(),
            completion_tokens: z.number().int().nonnegative().optional(),
            total_tokens: z.number().int().nonnegative().optional(),
            total_cost_usd: z.number().nonnegative().optional(),
            max_duration_ms: z.number().nonnegative().optional(),
            breach_count: z.number().int().nonnegative().optional(),
            breach_kinds: z.array(z.string()).optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/budgets/sync",
    {
      preHandler: requireScope(storage, "agent:register", {
        additionalAcceptedScopes: ["repository:write", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelayBudgetsBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelayBudgets(storage, parsed.data, {
        namespaceId,
      });
      broadcaster.notifyNew();
      return out;
    },
  );

  const SyncRelayBottlenecksBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      include_local_bottlenecks: z.boolean().optional(),
      bottlenecks: z
        .array(
          z.object({
            bottleneck_id: z.string().min(1).optional(),
            workflow_id: z.string().min(1),
            workflow_name: z.string().optional(),
            repository_id: z.string().optional(),
            all_settled: z.boolean().optional(),
            project_remaining_span: z.number().int().nonnegative().optional(),
            critical_path_count: z.number().int().nonnegative().optional(),
            ready_critical_count: z.number().int().nonnegative().optional(),
            parallelism_width: z.number().int().nonnegative().optional(),
            top_bottleneck_task_id: z.string().nullable().optional(),
            top_bottleneck_score: z.number().int().nonnegative().optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/bottlenecks/sync",
    {
      preHandler: requireScope(storage, "agent:register", {
        additionalAcceptedScopes: ["repository:write", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelayBottlenecksBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelayBottlenecks(storage, parsed.data, {
        namespaceId,
      });
      broadcaster.notifyNew();
      return out;
    },
  );

  const SyncRelayDependencyAuditsBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      include_local_audits: z.boolean().optional(),
      audits: z
        .array(
          z.object({
            audit_id: z.string().min(1).optional(),
            healthy: z.boolean().optional(),
            scanned_task_count: z.number().int().nonnegative().optional(),
            issue_count: z.number().int().nonnegative().optional(),
            cycle_count: z.number().int().nonnegative().optional(),
            stranded_count: z.number().int().nonnegative().optional(),
            issue_kinds: z.array(z.string()).optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/dependency-audits/sync",
    {
      preHandler: requireScope(storage, "agent:register", {
        additionalAcceptedScopes: ["repository:write", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelayDependencyAuditsBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelayDependencyAudits(storage, parsed.data, {
        namespaceId,
      });
      broadcaster.notifyNew();
      return out;
    },
  );

  const SyncRelayIntegrityAuditsBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      include_local_audits: z.boolean().optional(),
      audits: z
        .array(
          z.object({
            integrity_audit_id: z.string().min(1).optional(),
            audit_id: z.string().min(1).optional(),
            healthy: z.boolean().optional(),
            schema_up_to_date: z.boolean().optional(),
            applied_schema_version: z.number().int().positive().optional(),
            violation_count: z.number().int().nonnegative().optional(),
            violation_codes: z.array(z.string()).optional(),
            violation_kinds: z.array(z.string()).optional(),
            tasks_count: z.number().int().nonnegative().optional(),
            events_count: z.number().int().nonnegative().optional(),
            active_attempts_count: z.number().int().nonnegative().optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/integrity-audits/sync",
    {
      preHandler: requireScope(storage, "agent:register", {
        additionalAcceptedScopes: ["repository:write", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelayIntegrityAuditsBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelayIntegrityAudits(storage, parsed.data, {
        namespaceId,
      });
      broadcaster.notifyNew();
      return out;
    },
  );

  const SyncRelayPushgateAnalyticsBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      include_local_analytics: z.boolean().optional(),
      analytics: z
        .array(
          z.object({
            analytics_id: z.string().min(1).optional(),
            mode: z.string().min(1).optional(),
            pending_total: z.number().int().nonnegative().optional(),
            pending_high_risk: z.number().int().nonnegative().optional(),
            total_events: z.number().int().nonnegative().optional(),
            gated_count: z.number().int().nonnegative().optional(),
            resolved_allowed_count: z.number().int().nonnegative().optional(),
            resolved_denied_count: z.number().int().nonnegative().optional(),
            approval_rate: z.number().min(0).max(1).optional(),
            p50_latency_ms: z.number().int().nonnegative().optional(),
            p95_latency_ms: z.number().int().nonnegative().optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/pushgate-analytics/sync",
    {
      preHandler: requireScope(storage, "agent:register", {
        additionalAcceptedScopes: ["repository:write", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelayPushgateAnalyticsBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelayPushgateAnalytics(storage, parsed.data, {
        namespaceId,
      });
      broadcaster.notifyNew();
      return out;
    },
  );

  const SyncRelayOverdueTasksBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      repository_id: z.string().min(1).optional(),
      include_local_overdue: z.boolean().optional(),
      overdue_tasks: z
        .array(
          z.object({
            overdue_id: z.string().min(1).optional(),
            task_id: z.string().min(1),
            workflow_id: z.string().min(1).optional(),
            repository_id: z.string().min(1).optional(),
            title: z.string().min(1).optional(),
            status: z.string().min(1).optional(),
            priority: z.number().int().optional(),
            deadline_at: z.string().min(1).optional(),
            overdue_by_ms: z.number().int().nonnegative().optional(),
            owner_agent_id: z.string().nullable().optional(),
            escalated: z.boolean().optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/overdue-tasks/sync",
    {
      preHandler: requireScope(storage, "agent:register", {
        additionalAcceptedScopes: ["repository:write", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelayOverdueTasksBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelayOverdueTasks(storage, parsed.data, {
        namespaceId,
      });
      broadcaster.notifyNew();
      return out;
    },
  );

  const SyncRelaySubtaskTreesBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      repository_id: z.string().min(1).optional(),
      include_local_trees: z.boolean().optional(),
      subtask_trees: z
        .array(
          z.object({
            tree_id: z.string().min(1).optional(),
            parent_task_id: z.string().min(1),
            workflow_id: z.string().min(1).optional(),
            repository_id: z.string().min(1).optional(),
            parent_title: z.string().min(1).optional(),
            parent_status: z.string().min(1).optional(),
            join_policy: z.string().min(1).optional(),
            subtask_count: z.number().int().nonnegative().optional(),
            completed_subtask_count: z.number().int().nonnegative().optional(),
            failed_subtask_count: z.number().int().nonnegative().optional(),
            running_subtask_count: z.number().int().nonnegative().optional(),
            completion_ratio: z.number().min(0).max(1).optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/subtask-trees/sync",
    {
      preHandler: requireScope(storage, "agent:register", {
        additionalAcceptedScopes: ["repository:write", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelaySubtaskTreesBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelaySubtaskTrees(storage, parsed.data, {
        namespaceId,
      });
      broadcaster.notifyNew();
      return out;
    },
  );

  const SyncRelayTaskImpactsBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      repository_id: z.string().min(1).optional(),
      include_local_impacts: z.boolean().optional(),
      task_impacts: z
        .array(
          z.object({
            impact_id: z.string().min(1).optional(),
            task_id: z.string().min(1),
            workflow_id: z.string().min(1).optional(),
            repository_id: z.string().min(1).optional(),
            title: z.string().min(1).optional(),
            status: z.string().min(1).optional(),
            priority: z.number().int().optional(),
            direct_dependents_count: z.number().int().nonnegative().optional(),
            transitive_dependents_count: z
              .number()
              .int()
              .nonnegative()
              .optional(),
            critical_blast_radius: z.boolean().optional(),
            max_downstream_depth: z.number().int().nonnegative().optional(),
            blocked_downstream_count: z
              .number()
              .int()
              .nonnegative()
              .optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/task-impacts/sync",
    {
      preHandler: requireScope(storage, "agent:register", {
        additionalAcceptedScopes: ["repository:write", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelayTaskImpactsBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelayTaskImpacts(storage, parsed.data, {
        namespaceId,
      });
      broadcaster.notifyNew();
      return out;
    },
  );

  const SyncRelayAgentDigestsBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      include_local_digests: z.boolean().optional(),
      agent_digests: z
        .array(
          z.object({
            digest_id: z.string().min(1).optional(),
            agent_id: z.string().min(1),
            display_name: z.string().min(1).optional(),
            runtime: z.string().min(1).optional(),
            status: z.string().min(1).optional(),
            active_attempts_count: z.number().int().nonnegative().optional(),
            unread_messages_count: z.number().int().nonnegative().optional(),
            active_locks_count: z.number().int().nonnegative().optional(),
            recommended_tasks_count: z.number().int().nonnegative().optional(),
            attention_required: z.boolean().optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/agent-digests/sync",
    {
      preHandler: requireScope(storage, "agent:register", {
        additionalAcceptedScopes: ["repository:write", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelayAgentDigestsBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelayAgentDigests(storage, parsed.data, {
        namespaceId,
      });
      broadcaster.notifyNew();
      return out;
    },
  );

  const SyncRelayConversationsBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      repository_id: z.string().min(1).optional(),
      include_local_conversations: z.boolean().optional(),
      conversations: z
        .array(
          z.object({
            thread_id: z.string().min(1).optional(),
            conversation_id: z.string().min(1),
            repository_id: z.string().nullable().optional(),
            task_id: z.string().nullable().optional(),
            participant_ids: z.array(z.string()).optional(),
            message_count: z.number().int().nonnegative().optional(),
            unacked_count: z.number().int().nonnegative().optional(),
            last_sender: z.string().min(1).optional(),
            last_message_preview: z.string().optional(),
            is_multicast: z.boolean().optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/conversations/sync",
    {
      preHandler: requireScope(storage, "agent:register", {
        additionalAcceptedScopes: ["repository:write", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelayConversationsBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelayConversations(storage, parsed.data, {
        namespaceId,
      });
      broadcaster.notifyNew();
      return out;
    },
  );

  const SyncRelayPromptSweepsBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      prompt_name: z.string().min(1).optional(),
      include_local_sweeps: z.boolean().optional(),
      prompt_sweeps: z
        .array(
          z.object({
            sweep_id: z.string().min(1).optional(),
            prompt_name: z.string().min(1),
            dataset_id: z.string().nullable().optional(),
            versions_evaluated: z.array(z.string()).optional(),
            winning_version: z.string().min(1).optional(),
            winning_pass_rate: z.number().min(0).max(1).optional(),
            baseline_pass_rate: z.number().min(0).max(1).optional(),
            lift_delta: z.number().optional(),
            total_items_evaluated: z.number().int().nonnegative().optional(),
            auto_promoted: z.boolean().optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/prompt-sweeps/sync",
    {
      preHandler: requireScope(storage, "agent:register", {
        additionalAcceptedScopes: ["repository:write", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelayPromptSweepsBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelayPromptSweeps(storage, parsed.data, {
        namespaceId,
      });
      broadcaster.notifyNew();
      return out;
    },
  );

  const SyncRelayDatasetSplitsBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      source_dataset_id: z.string().min(1).optional(),
      include_local_splits: z.boolean().optional(),
      dataset_splits: z
        .array(
          z.object({
            split_id: z.string().min(1).optional(),
            source_dataset_id: z.string().min(1),
            source_dataset_name: z.string().min(1).optional(),
            split_names: z.array(z.string()).optional(),
            split_ratios: z.array(z.number()).optional(),
            total_items_count: z.number().int().nonnegative().optional(),
            partitioned_items_count: z.number().int().nonnegative().optional(),
            seed: z.number().int().optional(),
            zero_leakage_verified: z.boolean().optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/dataset-splits/sync",
    {
      preHandler: requireScope(storage, "agent:register", {
        additionalAcceptedScopes: ["repository:write", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelayDatasetSplitsBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelayDatasetSplits(storage, parsed.data, {
        namespaceId,
      });
      broadcaster.notifyNew();
      return out;
    },
  );

  const SyncRelayTraceCurationsBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      target_dataset_id: z.string().min(1).optional(),
      include_local_curations: z.boolean().optional(),
      trace_curations: z
        .array(
          z.object({
            curation_id: z.string().min(1).optional(),
            target_dataset_id: z.string().min(1),
            target_dataset_name: z.string().min(1).optional(),
            curated_trace_ids: z.array(z.string()).optional(),
            curated_traces_count: z.number().int().nonnegative().optional(),
            min_score_threshold: z.number().min(0).max(1).optional(),
            avg_curated_score: z.number().min(0).max(1).optional(),
            status_filter: z.string().min(1).optional(),
            promoted_to_golden: z.boolean().optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/trace-curations/sync",
    {
      preHandler: requireScope(storage, "agent:register", {
        additionalAcceptedScopes: ["repository:write", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelayTraceCurationsBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelayTraceCurations(storage, parsed.data, {
        namespaceId,
      });
      broadcaster.notifyNew();
      return out;
    },
  );

  const SyncRelayGuardrailAuditsBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      guardrail_id: z.string().min(1).optional(),
      include_local_audits: z.boolean().optional(),
      guardrail_audits: z
        .array(
          z.object({
            guardrail_audit_id: z.string().min(1).optional(),
            guardrail_id: z.string().min(1),
            guardrail_name: z.string().min(1).optional(),
            stage: z.enum(["input", "output", "tool", "both"]).optional(),
            detector_type: z.string().min(1).optional(),
            evaluated_items_count: z.number().int().nonnegative().optional(),
            allowed_count: z.number().int().nonnegative().optional(),
            warned_count: z.number().int().nonnegative().optional(),
            masked_count: z.number().int().nonnegative().optional(),
            blocked_count: z.number().int().nonnegative().optional(),
            compliance_pass_rate: z.number().min(0).max(1).optional(),
            zero_bypass_verified: z.boolean().optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/guardrail-audits/sync",
    {
      preHandler: requireScope(storage, "agent:register", {
        additionalAcceptedScopes: ["repository:write", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelayGuardrailAuditsBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelayGuardrailAudits(storage, parsed.data, {
        namespaceId,
      });
      broadcaster.notifyNew();
      return out;
    },
  );

  const SyncRelaySyntheticJobsBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      dataset_id: z.string().min(1).optional(),
      include_local_jobs: z.boolean().optional(),
      synthetic_jobs: z
        .array(
          z.object({
            synthetic_job_id: z.string().min(1).optional(),
            dataset_id: z.string().min(1),
            dataset_name: z.string().min(1).optional(),
            generation_style: z
              .enum(["qa", "multi_hop", "edge_case", "tool_use", "adversarial"])
              .optional(),
            generated_items_count: z.number().int().nonnegative().optional(),
            deduplicated_items_count: z.number().int().nonnegative().optional(),
            avg_diversity_score: z.number().min(0).max(1).optional(),
            lineage_verified: z.boolean().optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/synthetic-jobs/sync",
    {
      preHandler: requireScope(storage, "agent:register", {
        additionalAcceptedScopes: ["repository:write", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelaySyntheticJobsBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelaySyntheticJobs(storage, parsed.data, {
        namespaceId,
      });
      broadcaster.notifyNew();
      return out;
    },
  );

  const SyncRelayOtlpBatchesBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      trace_id: z.string().min(1).optional(),
      include_local_batches: z.boolean().optional(),
      otlp_batches: z
        .array(
          z.object({
            otlp_batch_id: z.string().min(1).optional(),
            trace_id: z.string().min(1),
            trace_name: z.string().min(1).optional(),
            direction: z.enum(["export", "import"]).optional(),
            resource_spans_count: z.number().int().nonnegative().optional(),
            total_spans_count: z.number().int().nonnegative().optional(),
            gen_ai_attributes_count: z.number().int().nonnegative().optional(),
            lineage_verified: z.boolean().optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/otlp-batches/sync",
    {
      preHandler: requireScope(storage, "agent:register", {
        additionalAcceptedScopes: ["repository:write", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelayOtlpBatchesBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelayOtlpBatches(storage, parsed.data, {
        namespaceId,
      });
      broadcaster.notifyNew();
      return out;
    },
  );

  const SyncRelayExperimentDiffsBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      dataset_id: z.string().min(1).optional(),
      include_local_diffs: z.boolean().optional(),
      experiment_diffs: z
        .array(
          z.object({
            diff_id: z.string().min(1).optional(),
            baseline_experiment_id: z.string().min(1),
            candidate_experiment_id: z.string().min(1),
            dataset_id: z.string().min(1).optional(),
            baseline_pass_rate: z.number().min(0).max(1).optional(),
            candidate_pass_rate: z.number().min(0).max(1).optional(),
            pass_rate_delta: z.number().optional(),
            verdict: z.enum(["improved", "regressed", "neutral"]).optional(),
            regressed_items_count: z.number().int().nonnegative().optional(),
            improved_items_count: z.number().int().nonnegative().optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/experiment-diffs/sync",
    {
      preHandler: requireScope(storage, "agent:register", {
        additionalAcceptedScopes: ["repository:write", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelayExperimentDiffsBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelayExperimentDiffs(storage, parsed.data, {
        namespaceId,
      });
      broadcaster.notifyNew();
      return out;
    },
  );

  const SyncRelayRedTeamDiffsBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      agent_id: z.string().min(1).optional(),
      include_local_diffs: z.boolean().optional(),
      redteam_diffs: z
        .array(
          z.object({
            redteam_diff_id: z.string().min(1).optional(),
            baseline_run_id: z.string().min(1),
            candidate_run_id: z.string().min(1),
            agent_id: z.string().nullable().optional(),
            baseline_pass_rate: z.number().min(0).max(1).optional(),
            candidate_pass_rate: z.number().min(0).max(1).optional(),
            pass_rate_delta: z.number().optional(),
            verdict: z.enum(["hardened", "regressed", "neutral"]).optional(),
            remediated_vulnerabilities_count: z
              .number()
              .int()
              .nonnegative()
              .optional(),
            newly_failed_cases_count: z.number().int().nonnegative().optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/redteam-diffs/sync",
    {
      preHandler: requireScope(storage, "agent:register", {
        additionalAcceptedScopes: ["repository:write", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelayRedTeamDiffsBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelayRedTeamDiffs(storage, parsed.data, {
        namespaceId,
      });
      broadcaster.notifyNew();
      return out;
    },
  );

  const SyncRelayPromptDiffsBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      prompt_name: z.string().min(1).optional(),
      include_local_diffs: z.boolean().optional(),
      prompt_diffs: z
        .array(
          z.object({
            prompt_diff_id: z.string().min(1).optional(),
            prompt_name: z.string().min(1),
            baseline_version: z.string().min(1).optional(),
            candidate_version: z.string().min(1).optional(),
            added_lines_count: z.number().int().nonnegative().optional(),
            removed_lines_count: z.number().int().nonnegative().optional(),
            added_variables: z.array(z.string()).optional(),
            removed_variables: z.array(z.string()).optional(),
            has_variable_drift: z.boolean().optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/prompt-diffs/sync",
    {
      preHandler: requireScope(storage, "agent:register", {
        additionalAcceptedScopes: ["repository:write", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelayPromptDiffsBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelayPromptDiffs(storage, parsed.data, {
        namespaceId,
      });
      broadcaster.notifyNew();
      return out;
    },
  );

  const SyncRelayDatasetExportsBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      dataset_id: z.string().min(1).optional(),
      include_local_exports: z.boolean().optional(),
      dataset_exports: z
        .array(
          z.object({
            dataset_export_id: z.string().min(1).optional(),
            dataset_id: z.string().min(1),
            dataset_name: z.string().min(1).optional(),
            export_format: z.enum(["jsonl", "json"]).optional(),
            exported_items_count: z.number().int().nonnegative().optional(),
            sha256_digest: z.string().min(1).optional(),
            integrity_verified: z.boolean().optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/dataset-exports/sync",
    {
      preHandler: requireScope(storage, "agent:register", {
        additionalAcceptedScopes: ["repository:write", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelayDatasetExportsBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelayDatasetExports(storage, parsed.data, {
        namespaceId,
      });
      broadcaster.notifyNew();
      return out;
    },
  );

  const SyncRelayTraceEvaluationsBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      trace_id: z.string().min(1).optional(),
      include_local_evaluations: z.boolean().optional(),
      trace_evaluations: z
        .array(
          z.object({
            trace_evaluation_id: z.string().min(1).optional(),
            trace_id: z.string().min(1),
            trace_name: z.string().min(1).optional(),
            metric_name: z.string().min(1).optional(),
            score: z.number().min(0).max(1).optional(),
            passed: z.boolean().optional(),
            reason: z.string().optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/trace-evaluations/sync",
    {
      preHandler: requireScope(storage, "agent:register", {
        additionalAcceptedScopes: ["repository:write", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelayTraceEvaluationsBody.safeParse(
        request.body ?? {},
      );
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelayTraceEvaluations(storage, parsed.data, {
        namespaceId,
      });
      broadcaster.notifyNew();
      return out;
    },
  );

  const SyncRelaySyntheticAugmentationsBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      dataset_id: z.string().min(1).optional(),
      include_local_augmentations: z.boolean().optional(),
      synthetic_augmentations: z
        .array(
          z.object({
            augmentation_id: z.string().min(1).optional(),
            dataset_id: z.string().min(1),
            dataset_name: z.string().min(1).optional(),
            strategy: z.string().min(1).optional(),
            base_items_count: z.number().int().positive().optional(),
            augmented_items_count: z.number().int().positive().optional(),
            adversarial_ratio: z.number().min(0).max(1).optional(),
            adversarial_verified: z.boolean().optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/synthetic-augmentations/sync",
    {
      preHandler: requireScope(storage, "agent:register", {
        additionalAcceptedScopes: ["repository:write", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelaySyntheticAugmentationsBody.safeParse(
        request.body ?? {},
      );
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelaySyntheticAugmentations(storage, parsed.data, {
        namespaceId,
      });
      broadcaster.notifyNew();
      return out;
    },
  );

  const SyncRelayExecutionGraphsBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      trace_id: z.string().min(1).optional(),
      include_local_graphs: z.boolean().optional(),
      execution_graphs: z
        .array(
          z.object({
            execution_graph_id: z.string().min(1).optional(),
            trace_id: z.string().min(1),
            trace_name: z.string().min(1).optional(),
            nodes_count: z.number().int().positive().optional(),
            edges_count: z.number().int().nonnegative().optional(),
            max_depth: z.number().int().positive().optional(),
            handoff_edges_count: z.number().int().nonnegative().optional(),
            dag_acyclic_verified: z.boolean().optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/execution-graphs/sync",
    {
      preHandler: requireScope(storage, "agent:register", {
        additionalAcceptedScopes: ["repository:write", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelayExecutionGraphsBody.safeParse(
        request.body ?? {},
      );
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelayExecutionGraphs(storage, parsed.data, {
        namespaceId,
      });
      broadcaster.notifyNew();
      return out;
    },
  );

  const SyncRelayTraceTimelinesBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      trace_id: z.string().min(1).optional(),
      include_local_timelines: z.boolean().optional(),
      trace_timelines: z
        .array(
          z.object({
            trace_timeline_id: z.string().min(1).optional(),
            trace_id: z.string().min(1),
            trace_name: z.string().min(1).optional(),
            spans_count: z.number().int().positive().optional(),
            total_duration_ms: z.number().positive().optional(),
            critical_span_name: z.string().min(1).optional(),
            critical_span_duration_ms: z.number().positive().optional(),
            sla_compliant: z.boolean().optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/trace-timelines/sync",
    {
      preHandler: requireScope(storage, "agent:register", {
        additionalAcceptedScopes: ["repository:write", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelayTraceTimelinesBody.safeParse(
        request.body ?? {},
      );
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelayTraceTimelines(storage, parsed.data, {
        namespaceId,
      });
      broadcaster.notifyNew();
      return out;
    },
  );

  const SyncRelayTraceCostsBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      trace_id: z.string().min(1).optional(),
      include_local_costs: z.boolean().optional(),
      trace_costs: z
        .array(
          z.object({
            trace_cost_id: z.string().min(1).optional(),
            trace_id: z.string().min(1),
            trace_name: z.string().min(1).optional(),
            primary_model: z.string().min(1).optional(),
            prompt_tokens: z.number().int().nonnegative().optional(),
            completion_tokens: z.number().int().nonnegative().optional(),
            total_tokens: z.number().int().nonnegative().optional(),
            total_cost_usd: z.number().nonnegative().optional(),
            cost_efficient: z.boolean().optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/trace-costs/sync",
    {
      preHandler: requireScope(storage, "agent:register", {
        additionalAcceptedScopes: ["repository:write", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelayTraceCostsBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelayTraceCosts(storage, parsed.data, {
        namespaceId,
      });
      broadcaster.notifyNew();
      return out;
    },
  );

  const SyncRelayGuardrailVerdictsBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      guardrail_id: z.string().min(1).optional(),
      include_local_verdicts: z.boolean().optional(),
      guardrail_verdicts: z
        .array(
          z.object({
            guardrail_verdict_id: z.string().min(1).optional(),
            guardrail_id: z.string().min(1),
            guardrail_name: z.string().min(1).optional(),
            stage: z.enum(["input", "output", "tool"]).optional(),
            detector_type: z.string().min(1).optional(),
            action: z.enum(["allow", "warn", "redact", "block"]).optional(),
            allowed: z.boolean().optional(),
            findings_count: z.number().int().nonnegative().optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/guardrail-verdicts/sync",
    {
      preHandler: requireScope(storage, "agent:register", {
        additionalAcceptedScopes: ["repository:write", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelayGuardrailVerdictsBody.safeParse(
        request.body ?? {},
      );
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelayGuardrailVerdicts(storage, parsed.data, {
        namespaceId,
      });
      broadcaster.notifyNew();
      return out;
    },
  );

  const SyncRelayPromptCompilationsBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      prompt_name: z.string().min(1).optional(),
      include_local_compilations: z.boolean().optional(),
      prompt_compilations: z
        .array(
          z.object({
            prompt_compilation_id: z.string().min(1).optional(),
            prompt_id: z.string().min(1),
            prompt_name: z.string().min(1).optional(),
            version: z.string().min(1).optional(),
            variables_count: z.number().int().nonnegative().optional(),
            bound_variables_count: z.number().int().nonnegative().optional(),
            compiled_length: z.number().int().nonnegative().optional(),
            all_variables_bound: z.boolean().optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/prompt-compilations/sync",
    {
      preHandler: requireScope(storage, "agent:register", {
        additionalAcceptedScopes: ["repository:write", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelayPromptCompilationsBody.safeParse(
        request.body ?? {},
      );
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelayPromptCompilations(storage, parsed.data, {
        namespaceId,
      });
      broadcaster.notifyNew();
      return out;
    },
  );

  const SyncRelayRedTeamMatricesBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      run_id: z.string().min(1).optional(),
      include_local_matrices: z.boolean().optional(),
      redteam_matrices: z
        .array(
          z.object({
            redteam_matrix_id: z.string().min(1).optional(),
            run_id: z.string().min(1),
            run_name: z.string().min(1).optional(),
            categories_count: z.number().int().nonnegative().optional(),
            total_probes_count: z.number().int().nonnegative().optional(),
            blocked_probes_count: z.number().int().nonnegative().optional(),
            overall_resilience_rate: z.number().min(0).max(1).optional(),
            zero_critical_breaches: z.boolean().optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/redteam-matrices/sync",
    {
      preHandler: requireScope(storage, "agent:register", {
        additionalAcceptedScopes: ["repository:write", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelayRedTeamMatricesBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelayRedTeamMatrices(storage, parsed.data, {
        namespaceId,
      });
      broadcaster.notifyNew();
      return out;
    },
  );

  const SyncRelayBenchmarksBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      suite_name: z.string().min(1).optional(),
      include_local_benchmarks: z.boolean().optional(),
      benchmarks: z
        .array(
          z.object({
            benchmark_id: z.string().min(1).optional(),
            suite_name: z.string().min(1),
            cases_count: z.number().int().nonnegative().optional(),
            passed_cases_count: z.number().int().nonnegative().optional(),
            pass_rate: z.number().min(0).max(1).optional(),
            p95_latency_ms: z.number().nonnegative().optional(),
            sla_compliant: z.boolean().optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/benchmarks/sync",
    {
      preHandler: requireScope(storage, "agent:register", {
        additionalAcceptedScopes: ["repository:write", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelayBenchmarksBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelayBenchmarks(storage, parsed.data, {
        namespaceId,
      });
      broadcaster.notifyNew();
      return out;
    },
  );

  const SyncRelayStorageCompactionsBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      include_local_compactions: z.boolean().optional(),
      storage_compactions: z
        .array(
          z.object({
            compaction_id: z.string().min(1).optional(),
            pruned_events_count: z.number().int().nonnegative().optional(),
            pruned_idempotency_keys_count: z
              .number()
              .int()
              .nonnegative()
              .optional(),
            pruned_released_locks_count: z
              .number()
              .int()
              .nonnegative()
              .optional(),
            remaining_events_count: z.number().int().nonnegative().optional(),
            cursor_safety_verified: z.boolean().optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/storage-compactions/sync",
    {
      preHandler: requireScope(storage, "agent:register", {
        additionalAcceptedScopes: ["repository:write", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelayStorageCompactionsBody.safeParse(
        request.body ?? {},
      );
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelayStorageCompactions(storage, parsed.data, {
        namespaceId,
      });
      broadcaster.notifyNew();
      return out;
    },
  );

  const SyncRelayWorkflowReconciliationsBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      workflow_id: z.string().min(1).optional(),
      include_local_reconciliations: z.boolean().optional(),
      workflow_reconciliations: z
        .array(
          z.object({
            reconciliation_id: z.string().min(1).optional(),
            workflow_id: z.string().min(1),
            workflow_name: z.string().min(1).optional(),
            total_tasks_count: z.number().int().nonnegative().optional(),
            completed_tasks_count: z.number().int().nonnegative().optional(),
            settled_status: z
              .enum(["running", "completed", "failed", "cancelled"])
              .optional(),
            auto_settled: z.boolean().optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/workflow-reconciliations/sync",
    {
      preHandler: requireScope(storage, "agent:register", {
        additionalAcceptedScopes: ["repository:write", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelayWorkflowReconciliationsBody.safeParse(
        request.body ?? {},
      );
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelayWorkflowReconciliations(storage, parsed.data, {
        namespaceId,
      });
      broadcaster.notifyNew();
      return out;
    },
  );

  const SyncRelayFleetSweepsBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      include_local_sweeps: z.boolean().optional(),
      fleet_sweeps: z
        .array(
          z.object({
            sweep_id: z.string().min(1).optional(),
            scanned_agents_count: z.number().int().nonnegative().optional(),
            online_agents_count: z.number().int().nonnegative().optional(),
            swept_stale_agents_count: z.number().int().nonnegative().optional(),
            reclaimed_leases_count: z.number().int().nonnegative().optional(),
            zero_stale_leases: z.boolean().optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/fleet-sweeps/sync",
    {
      preHandler: requireScope(storage, "agent:register", {
        additionalAcceptedScopes: ["repository:write", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelayFleetSweepsBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelayFleetSweeps(storage, parsed.data, {
        namespaceId,
      });
      broadcaster.notifyNew();
      return out;
    },
  );

  const SyncRelayMulticastsBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      target_capability: z.string().min(1).optional(),
      include_local_multicasts: z.boolean().optional(),
      multicasts: z
        .array(
          z.object({
            multicast_id: z.string().min(1).optional(),
            target_capability: z.string().min(1),
            matched_agents_count: z.number().int().nonnegative().optional(),
            delivered_messages_count: z.number().int().nonnegative().optional(),
            delivery_rate: z.number().min(0).max(1).optional(),
            full_delivery_verified: z.boolean().optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/multicasts/sync",
    {
      preHandler: requireScope(storage, "agent:register", {
        additionalAcceptedScopes: ["repository:write", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelayMulticastsBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelayMulticasts(storage, parsed.data, {
        namespaceId,
      });
      broadcaster.notifyNew();
      return out;
    },
  );

  const SyncRelayLockTransfersBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      lock_id: z.string().min(1).optional(),
      include_local_transfers: z.boolean().optional(),
      lock_transfers: z
        .array(
          z.object({
            transfer_id: z.string().min(1).optional(),
            lock_id: z.string().min(1),
            from_agent_id: z.string().min(1).optional(),
            to_agent_id: z.string().min(1).optional(),
            paths_count: z.number().int().nonnegative().optional(),
            ttl_seconds: z.number().int().positive().optional(),
            atomic_handoff_verified: z.boolean().optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/lock-transfers/sync",
    {
      preHandler: requireScope(storage, "agent:register", {
        additionalAcceptedScopes: ["repository:write", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelayLockTransfersBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelayLockTransfers(storage, parsed.data, {
        namespaceId,
      });
      broadcaster.notifyNew();
      return out;
    },
  );

  const SyncRelayTaskRequeuesBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      task_id: z.string().min(1).optional(),
      include_local_requeues: z.boolean().optional(),
      task_requeues: z
        .array(
          z.object({
            requeue_id: z.string().min(1).optional(),
            task_id: z.string().min(1),
            previous_status: z
              .enum(["failed", "cancelled", "dead_letter"])
              .optional(),
            revived_dependents_count: z.number().int().nonnegative().optional(),
            reset_attempts_count: z.number().int().nonnegative().optional(),
            revival_verified: z.boolean().optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/task-requeues/sync",
    {
      preHandler: requireScope(storage, "agent:register", {
        additionalAcceptedScopes: ["repository:write", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelayTaskRequeuesBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelayTaskRequeues(storage, parsed.data, {
        namespaceId,
      });
      broadcaster.notifyNew();
      return out;
    },
  );

  const SyncRelayWebhookRedrivesBody = z
    .object({
      namespace_id: z.string().min(1).optional(),
      source_node_id: z.string().min(1).optional(),
      region: z.string().min(1).optional(),
      webhook_id: z.string().min(1).optional(),
      include_local_redrives: z.boolean().optional(),
      webhook_redrives: z
        .array(
          z.object({
            redrive_id: z.string().min(1).optional(),
            webhook_id: z.string().min(1),
            event_type: z.string().min(1).optional(),
            redriven_deliveries_count: z.number().int().nonnegative().optional(),
            succeeded_deliveries_count: z.number().int().nonnegative().optional(),
            replay_verified: z.boolean().optional(),
            source_node_id: z.string().min(1).optional(),
            region: z.string().min(1).optional(),
          }),
        )
        .optional(),
    })
    .strict();

  app.post(
    "/v1/relay/webhook-redrives/sync",
    {
      preHandler: requireScope(storage, "agent:register", {
        additionalAcceptedScopes: ["repository:write", "task:create"],
        rateLimiter,
      }),
    },
    async (request, reply) => {
      const parsed = SyncRelayWebhookRedrivesBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const namespaceId = resolveAuthorizedNamespace(
        request,
        reply,
        parsed.data.namespace_id,
      );
      if (!namespaceId) return;
      const out = syncRelayWebhookRedrives(storage, parsed.data, {
        namespaceId,
      });
      broadcaster.notifyNew();
      return out;
    },
  );
}
