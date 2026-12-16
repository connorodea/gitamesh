import Fastify, { type FastifyInstance } from "fastify";
import websocketPlugin from "@fastify/websocket";
import {
  CoordinationEngine,
  canTransitionAgent,
  type DeadlinePolicy,
  type SweepOverdueTasksOptions,
  type SweepOverdueTasksResult,
} from "@gitamesh/core";
import type { StorageAdapter } from "@gitamesh/core";
import { Metrics } from "./metrics.js";
import { EventBroadcaster } from "./events-bus.js";
import { RateLimiter } from "./rate-limit.js";
import { AgentRunner } from "./agent-runner.js";
import { registerHealthRoutes } from "./routes/health.js";
import { registerAgentRoutes } from "./routes/agents.js";
import { registerTaskRoutes } from "./routes/tasks.js";
import { registerClaimRoutes } from "./routes/claims.js";
import { registerEventRoutes } from "./routes/events.js";
import { registerMessageRoutes } from "./routes/messages.js";
import { registerLockRoutes } from "./routes/locks.js";
import { registerRepositoryRoutes } from "./routes/repositories.js";
import { registerCatalystRoutes } from "./routes/catalyst.js";
import { registerTokenRoutes } from "./routes/tokens.js";
import { registerIntegrationAndWorkspaceRoutes } from "./routes/integrations.js";
import { registerOrchestrationRoutes } from "./routes/orchestration.js";
import { registerDeviceRoutes } from "./routes/devices.js";
import { registerAnalyticsRoutes } from "./routes/analytics.js";
import { registerWebhookRoutes } from "./routes/webhooks.js";
import { registerAdminRoutes } from "./routes/admin.js";
import { registerSearchRoutes } from "./routes/search.js";
import { registerPushgateRoutes } from "./routes/pushgate.js";
import { registerRelayRoutes } from "./routes/relay.js";
import { attachOpenApiCollector, registerOpenApiRoutes } from "./openapi.js";
import { WebhookDispatcher } from "./webhooks.js";
import { filterPayloadForTenant } from "./tenant.js";
import type { UnregisteredRepositoryPolicy } from "./collab.js";

export interface BuildServerOptions {
  storage: StorageAdapter;
  logger?: boolean | Record<string, unknown>;
  /** Rolling-window mutating-request cap per token; default 60/min (see rate-limit.ts). */
  rateLimitPerMinute?: number;
  /**
   * Writes (task create, message send, lock acquire) that name an
   * unregistered repository: `warn` (default) stores them and returns a
   * `warnings` entry; `refuse` answers 404. See collab.ts.
   */
  unregisteredRepository?: UnregisteredRepositoryPolicy;
  /** Injectable outbound HTTP transport for signed webhook deliveries (used by tests). */
  webhookFetchImpl?: typeof fetch;
  /** Allows `localhost` / `127.0.0.1` / `::1` webhook targets in local/test harnesses. */
  allowLoopbackWebhooks?: boolean;
}

export interface BuiltServer {
  app: FastifyInstance;
  metrics: Metrics;
  broadcaster: EventBroadcaster;
  webhookDispatcher: WebhookDispatcher;
  /** Runs one lease-expiration sweep and folds the count into metrics. Call on an interval from index.ts. */
  sweepExpiredLeases: () => void;
  /** Transitions idle "online" agents whose last_heartbeat_at exceeds `staleAfterMs` (default 15m) to "stale". */
  sweepStaleAgents: (staleAfterMs?: number) => string[];
  /** Evaluates non-settled tasks whose `deadline_at` has passed (`warn_only` by default). */
  sweepOverdueTasks: (opts?: SweepOverdueTasksOptions) => SweepOverdueTasksResult;
}

/**
 * Builds (but does not `listen()`) the Fastify daemon. Split out from
 * `index.ts` so tests can drive it via `.inject()` / a real ephemeral
 * port without going through CLI arg parsing or process-level concerns.
 */
export function buildServer(options: BuildServerOptions): BuiltServer {
  const { storage } = options;
  const engine = new CoordinationEngine(storage);
  const metrics = new Metrics();
  const broadcaster = new EventBroadcaster(storage, metrics);
  const rateLimiter = new RateLimiter(options.rateLimitPerMinute ?? 60);
  const repositoryPolicy = options.unregisteredRepository ?? "warn";
  const agentRunner = new AgentRunner(storage, engine, broadcaster);
  const webhookDispatcher = new WebhookDispatcher({
    storage,
    metrics,
    fetchImpl: options.webhookFetchImpl,
    allowLoopback: options.allowLoopbackWebhooks,
  });
  broadcaster.onChange(() => {
    try {
      if (storage.listWebhooks({ enabledOnly: true }).length > 0) {
        void webhookDispatcher.flush().catch(() => {});
      }
    } catch {
      // Ignore if storage was already closed during teardown
    }
  });

  const app = Fastify({
    logger: options.logger ?? {
      level: process.env.LOG_LEVEL ?? "info",
      // Never log secrets: redact Authorization headers outright. Request
      // ids are included automatically by Fastify's default logger.
      redact: ["req.headers.authorization"],
    },
  });

  app.addHook("onRequest", async (request, reply) => {
    reply.header("Access-Control-Allow-Origin", "*");
    reply.header("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS");
    reply.header(
      "Access-Control-Allow-Headers",
      "Content-Type, Authorization, Idempotency-Key",
    );
    if (request.method === "OPTIONS") {
      return reply.code(204).send();
    }
    const safeUrl = request.url.replace(/([?&]token=)[^&]*/gi, "$1[REDACTED]");
    request.log.info(
      {
        reqId: request.id,
        method: request.method,
        url: safeUrl,
      },
      "request received",
    );
  });

  app.addHook("preSerialization", async (request, _reply, payload) => {
    return filterPayloadForTenant(storage, request, payload);
  });

  app.addHook("onResponse", async (request, reply) => {
    request.log.info(
      {
        reqId: request.id,
        statusCode: reply.statusCode,
        tokenId: request.authTokenId,
      },
      "request completed",
    );
  });

  app.setNotFoundHandler((request, reply) => {
    const safeUrl = request.url.replace(/([?&]token=)[^&]*/gi, "$1[REDACTED]");
    reply.code(404).type("application/problem+json").send({
      type: "https://gitamesh.dev/problems/not-found",
      title: "Route not found",
      status: 404,
      detail: `Route ${request.method}:${safeUrl} not found`,
    });
  });

  app.setErrorHandler((error: Error, _request, reply) => {
    app.log.error({ err: error.message }, "unhandled route error");
    reply.code(500).type("application/problem+json").send({
      type: "https://gitamesh.dev/problems/internal-error",
      title: "Internal Server Error",
      status: 500,
      detail: error.message,
    });
  });

  const openApiCollector = attachOpenApiCollector(app);

  // IMPORTANT: @fastify/websocket's `onRoute` hook (which makes
  // `{ websocket: true }` routes actually intercept the upgrade) is only
  // attached once the plugin's registration finishes booting. Fastify's
  // plugin boot (avvio) is asynchronous, so routes added synchronously
  // right after a bare `app.register(websocketPlugin)` call can be
  // registered BEFORE that hook exists — the route then silently falls
  // back to being treated as a normal HTTP handler. `.after()` guarantees
  // everything inside it runs only once the websocket plugin has fully
  // booted.
  app.register(websocketPlugin).after(() => {
    registerOpenApiRoutes(app, openApiCollector);
    registerHealthRoutes(app, storage, metrics);
    registerAgentRoutes(app, storage, broadcaster, rateLimiter, agentRunner, engine);
    registerTaskRoutes(app, storage, engine, broadcaster, metrics, rateLimiter, repositoryPolicy, agentRunner);
    registerClaimRoutes(app, storage, broadcaster, rateLimiter);
    registerEventRoutes(app, storage, broadcaster);
    registerMessageRoutes(app, storage, broadcaster, rateLimiter, repositoryPolicy, agentRunner);
    registerLockRoutes(app, storage, broadcaster, rateLimiter, repositoryPolicy);
    registerRepositoryRoutes(app, storage, broadcaster, rateLimiter);
    registerTokenRoutes(app, storage, broadcaster, rateLimiter);
    registerIntegrationAndWorkspaceRoutes(app, storage, engine, broadcaster, rateLimiter);
    registerOrchestrationRoutes(app, storage, engine, broadcaster, rateLimiter);
    registerDeviceRoutes(app, storage, broadcaster, rateLimiter);
    registerAnalyticsRoutes(app, storage, broadcaster, rateLimiter);
    registerWebhookRoutes(app, storage, rateLimiter, webhookDispatcher, {
      allowLoopback: options.allowLoopbackWebhooks,
    });
    registerAdminRoutes(app, storage, rateLimiter);
    registerSearchRoutes(app, storage);
    registerCatalystRoutes(app, storage, broadcaster, rateLimiter, agentRunner);
    registerPushgateRoutes(app, storage, engine, broadcaster, rateLimiter, {
      fetchImpl: options.webhookFetchImpl,
    });
    registerRelayRoutes(app, storage, engine, broadcaster, rateLimiter, {
      fetchImpl: options.webhookFetchImpl,
    });
  });

  const sweepExpiredLeases = () => {
    const result = engine.expireStaleLeases();
    if (result.expiredAttemptIds.length > 0) {
      metrics.incrementLeaseExpirations(result.expiredAttemptIds.length);
      broadcaster.notifyNew();
    }
  };

  const DEFAULT_AGENT_STALE_MS = 15 * 60_000;
  const sweepStaleAgents = (staleAfterMs = DEFAULT_AGENT_STALE_MS): string[] => {
    const nowIso = storage.now();
    const nowMs = new Date(nowIso).getTime();
    const staledIds: string[] = [];
    for (const agent of storage.listAgents()) {
      if (agent.status !== "online") continue;
      if (agentRunner.getActiveExecution(agent.agent_id)) continue;
      if (!agent.last_heartbeat_at) continue;
      const ageMs = nowMs - new Date(agent.last_heartbeat_at).getTime();
      if (ageMs <= staleAfterMs) continue;
      if (!canTransitionAgent(agent.status, "stale")) continue;

      storage.saveAgent({
        ...agent,
        status: "stale",
      });
      storage.appendEvent({
        schema_version: 1,
        event_type: "agent.stale",
        occurred_at: nowIso,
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
        payload: {
          last_heartbeat_at: agent.last_heartbeat_at,
          stale_after_ms: staleAfterMs,
        },
        metadata: {},
      });
      staledIds.push(agent.agent_id);
    }
    if (staledIds.length > 0) {
      broadcaster.notifyNew();
    }
    return staledIds;
  };

  const defaultDeadlinePolicy: DeadlinePolicy =
    process.env.GITAMESH_DEADLINE_POLICY === "auto_cancel" ? "auto_cancel" : "warn_only";
  const sweepOverdueTasks = (
    opts?: SweepOverdueTasksOptions,
  ): SweepOverdueTasksResult => {
    const result = engine.sweepOverdueTasks({
      policy: defaultDeadlinePolicy,
      ...opts,
    });
    const count = Math.max(
      result.newlyWarnedTaskIds.length,
      result.autoCancelledTaskIds.length,
    );
    if (count > 0 || result.escalationMessageIds.length > 0) {
      metrics.incrementDeadlineEscalations(count);
      broadcaster.notifyNew();
    }
    return result;
  };

  return {
    app,
    metrics,
    broadcaster,
    webhookDispatcher,
    sweepExpiredLeases,
    sweepStaleAgents,
    sweepOverdueTasks,
  };
}
