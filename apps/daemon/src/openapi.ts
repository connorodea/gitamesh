import type { FastifyInstance, RouteOptions } from "fastify";
import { getProtocolJsonSchemas } from "@gitamesh/protocol";
import { CURRENT_SCHEMA_VERSION } from "@gitamesh/core";

export interface CollectedRoute {
  method: "get" | "post" | "patch" | "delete" | "put";
  fastifyPath: string;
  openApiPath: string;
  pathParams: string[];
  websocket: boolean;
}

export interface OpenApiRouteCollector {
  routes: CollectedRoute[];
  buildDocument: () => Record<string, unknown>;
}

const PUBLIC_PATHS = new Set<string>(["/healthz", "/readyz", "/openapi.json"]);

/**
 * Converts Fastify's `:paramName` path segments into OpenAPI `{paramName}`
 * template segments and returns both the normalized path and ordered param names.
 */
export function normalizeFastifyPathToOpenApi(fastifyPath: string): {
  openApiPath: string;
  pathParams: string[];
} {
  const pathParams: string[] = [];
  const openApiPath = fastifyPath.replace(/:([A-Za-z0-9_]+)/g, (_match, param: string) => {
    pathParams.push(param);
    return `{${param}}`;
  });
  return { openApiPath, pathParams };
}

function inferTag(openApiPath: string): string {
  if (
    openApiPath === "/healthz" ||
    openApiPath === "/readyz" ||
    openApiPath === "/metrics" ||
    openApiPath === "/openapi.json" ||
    openApiPath.startsWith("/v1/schema")
  ) {
    return "Health & Schema";
  }
  if (openApiPath.startsWith("/v1/repositories") || openApiPath.startsWith("/v1/worktrees")) {
    return "Repositories & Worktrees";
  }
  if (openApiPath.startsWith("/v1/workspace-sessions")) {
    return "Workspace Sessions";
  }
  if (openApiPath.startsWith("/v1/agents") || openApiPath.startsWith("/v1/runtimes")) {
    return "Agents & Runtimes";
  }
  if (openApiPath.startsWith("/v1/devices")) {
    return "Devices";
  }
  if (
    openApiPath.includes("/dispatch") ||
    openApiPath.includes("/subtasks") ||
    openApiPath.includes("/wait") ||
    openApiPath.includes("/cancel-subtasks")
  ) {
    return "Subtask Orchestration";
  }
  if (openApiPath.startsWith("/v1/tasks")) {
    return "Tasks & Approval Gates";
  }
  if (openApiPath.startsWith("/v1/workflows") || openApiPath.startsWith("/v1/integrations")) {
    return "Workflows & Integrations";
  }
  if (openApiPath.startsWith("/v1/claims") || openApiPath.startsWith("/v1/locks")) {
    return "Claims & Advisory Locks";
  }
  if (
    openApiPath.startsWith("/v1/messages") ||
    openApiPath.startsWith("/v1/conversations") ||
    openApiPath.startsWith("/v1/events")
  ) {
    return "Messages & Events";
  }
  if (openApiPath.startsWith("/v1/analytics") || openApiPath.startsWith("/v1/search")) {
    return "Analytics & Property Graph";
  }
  if (openApiPath.startsWith("/v1/webhooks")) {
    return "Webhooks";
  }
  if (openApiPath.startsWith("/v1/pushgate")) {
    return "Pushgate";
  }
  if (openApiPath.startsWith("/v1/relay")) {
    return "Cloud Relay & Internet Agent Mesh";
  }
  if (openApiPath.startsWith("/v1/admin")) {
    return "Admin Maintenance";
  }
  if (openApiPath.startsWith("/v1/tokens")) {
    return "Tokens";
  }
  if (
    openApiPath.startsWith("/v1/traces") ||
    openApiPath.startsWith("/v1/datasets") ||
    openApiPath.startsWith("/v1/evals") ||
    openApiPath.startsWith("/v1/prompts") ||
    openApiPath.startsWith("/v1/guardrails") ||
    openApiPath.startsWith("/v1/redteam")
  ) {
    return "Catalyst Observability & Evals";
  }
  return "General";
}

function buildOperationId(method: string, openApiPath: string): string {
  const cleaned = openApiPath
    .replace(/^\/+/, "")
    .replace(/\{([^}]+)\}/g, "by_$1")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return `${method}_${cleaned || "root"}`;
}

const CURATED_SUMMARIES: Record<string, string> = {
  "GET /healthz": "Liveness probe (unauthenticated)",
  "GET /readyz": "Storage readiness probe (unauthenticated)",
  "GET /metrics": "Prometheus text exposition metrics (admin scope)",
  "GET /openapi.json": "OpenAPI 3.1.0 machine-readable API specification",
  "GET /v1/schema": "Inspect durable storage schema migration status",
  "GET /v1/admin/integrity": "Audit coordination invariants and referential storage health",
  "POST /v1/admin/compact": "Cursor-safe retention compaction for events, webhooks, idempotency keys, and released locks",
  "GET /v1/admin/snapshot": "Export a secret-redacted portable JSON snapshot of mesh state",
  "POST /v1/tasks/{taskId}/request-approval": "Transition a running task into awaiting_approval",
  "POST /v1/tasks/{taskId}/approve": "Approve an awaiting_approval task (resume or complete)",
  "POST /v1/tasks/{taskId}/reject": "Reject an awaiting_approval task (rework, requeue, or cancel)",
  "POST /v1/tasks/sweep-overdue": "Evaluate overdue task deadlines with warn_only or auto_cancel policy",
  "POST /v1/evals/benchmark": "Execute the Catalyst mesh coordination regression benchmark suite",
  "GET /v1/events/stream": "Live WebSocket event stream (supports cursor replay via since)",
  "POST /v1/locks/check": "Non-destructively probe active advisory path locks for glob overlaps",
  "POST /v1/locks/{lockId}/force-release": "Administratively force-release a wedged advisory path lock",
  "GET /v1/agents/{agentId}/digest": "Single-call agent wakeup digest (unread messages, active/overdue/approval tasks, and held locks)",
  "GET /v1/conversations/{conversationId}": "Reconstruct a chronological and reply-tree conversation thread",
  "GET /v1/datasets/{datasetId}/export": "Export an evaluation dataset as JSONL or RFC 4180 CSV",
  "GET /v1/prompts/diff": "Compute variable-set and unified line diff between two prompt template versions",
  "GET /v1/search": "Unified cross-mesh search across tasks, notes, messages, and Catalyst traces",
  "POST /v1/tasks/{taskId}/requeue": "Requeue a failed or blocked task (or force-rescue cancelled/dead_letter) back to queued",
  "POST /v1/tasks/retry-failed": "Bulk requeue failed tasks in a repository or workflow with optional dry-run",
  "POST /v1/webhooks/{webhookId}/redrive": "Redrive dead-letter or retrying webhook deliveries with optional immediate flush",
  "GET /v1/analytics/scorecard": "Per-agent and fleet-wide SLA, reliability, collaboration, and Catalyst token/cost scorecard",
  "GET /v1/integrations/plan-merge-order": "Compute path-overlap conflict matrix and parallel merge waves for integration candidates",
  "POST /v1/workflows/{workflowId}/clone": "Clone an existing workflow DAG with optional skip_completed partial replay",
  "POST /v1/guardrails/audit": "Dry-run batch audit of stored or candidate Catalyst guardrails over a dataset or trace corpus",
  "GET /v1/workflows/{workflowId}/blueprint": "Reverse-export a workflow DAG into a portable, topologically ordered WorkflowBlueprint JSON",
  "POST /v1/agents/sweep-stale": "Sweep stale online/draining agents to offline/stale and reclaim orphaned path locks and task leases",
  "GET /v1/events/audit-trail": "Query filtered entity event audit trail by workflow, task, attempt, agent, repository, and event_type prefix",
  "POST /v1/tasks/{taskId}/handoff": "Atomically hand off a task between agent sessions (releasing locks, yielding lease, recording note, and messaging target agent)",
  "GET /v1/redteam/runs/compare": "Compare two Catalyst red-team runs across detector pass rates and newly compromised/remediated scenarios",
  "POST /v1/workflows/reconcile": "Reconcile status and completed_at across all workflows in a repository or mesh",
  "POST /v1/workflows/{workflowId}/reconcile": "Reconcile a single workflow's lifecycle status against its task settlement states",
  "POST /v1/agents/{agentId}/pulse": "Single-call agent tick helper: heartbeat agent, renew active attempt leases and held path locks, and return unread messages",
  "POST /v1/datasets/{datasetId}/curate-traces": "Promote quality-filtered, deduplicated AgentTraces into a golden EvalDataset with dry-run preview",
  "POST /v1/agents/batch-heartbeat": "Atomically heartbeat multiple agents (with optional metadata patches) in a single transaction",
  "POST /v1/messages/multicast": "Atomically multicast a threaded message to a cohort of peer agents filtered by IDs, runtime, or capabilities",
  "POST /v1/evals/prompt-sweep": "Evaluate multiple PromptTemplate versions over an EvalDataset across Catalyst metrics and rank the winning version",
  "POST /v1/locks/release-all": "Atomically release all active advisory path locks held by an agent (optionally scoped by repository or task) with dry-run preview",
  "POST /v1/locks/{lockId}/transfer": "Atomically transfer ownership of an active advisory path lock between peer agents with zero contention window",
  "GET /v1/tasks/{taskId}/impact": "Compute transitive downstream DAG blast radius (will_dead_letter vs has_alternate_paths across all/any/quorum join policies), upstream blockers, and affected agent locks",
  "GET /v1/traces/anomalies": "Detect statistical latency/token/cost outliers and structural tool-retry or empty-output anomalies across AgentTraces",
  "GET /v1/webhooks/health": "Summarize fleet-wide and per-webhook delivery health, cursor lag against the event log head, and dead-letter/retry counts",
  "POST /v1/webhooks/redrive-all": "Bulk redrive dead-letter (and optionally retrying) deliveries across all matching webhooks with dry-run preview and optional immediate flush",
  "GET /v1/workflows/{workflowId}/bottlenecks": "Compute Critical Path Method (CPM) earliest/latest start & finish times, total/free slack, critical path tasks, and ranked bottleneck tasks for a workflow DAG",
  "POST /v1/tasks/audit-dependencies": "Audit task dependency graphs for circular cycles, self-dependencies, dangling upstream task IDs, invalid quorum thresholds, and stranded ready/doomed blocked tasks with optional transactional auto-repair",
  "POST /v1/datasets/{datasetId}/split": "Deterministically partition an EvalDataset into seed-hashed holdout split datasets (e.g. train/test or train/val/test) with zero data leakage and dry-run preview",
  "GET /v1/agents/readiness": "Evaluate fleet capability and runtime coverage against waiting tasks, identifying single-point-of-failure capabilities, unserviceable tasks, and per-agent lease/lock utilization",
  "GET /v1/pushgate/state": "Inspect full Pushgate human-in-the-loop control-plane state (mode, relay topic, hooked agents, live pending mobile/dashboard gates & questions, and audit trail)",
  "POST /v1/pushgate/config": "Configure Pushgate relay server, private topic, HMAC secret, gate mode (always/smart/away/notify-only/off), desktop bell, and local ~/.pushgate sync",
  "POST /v1/pushgate/rules": "Add, remove, or replace Pushgate regex policy and team topic routing rules",
  "POST /v1/pushgate/evaluate": "Evaluate Pushgate smart risk tier (low/medium/high) and policy/routing outcome (pass/allow/deny/gate) for a tool call or shell command",
  "POST /v1/pushgate/notify": "Dispatch an instant mobile lock-screen push notification (ntfy) and/or desktop banner alert via Pushgate",
  "POST /v1/pushgate/gate": "Request cryptographic HMAC-SHA256 mobile lock-screen or dashboard approval for a sensitive agent action",
  "POST /v1/pushgate/ask": "Send a multiple-choice or free-text question to the developer's mobile lock screen and Pushgate dashboard",
  "POST /v1/pushgate/resolve": "Cryptographically resolve a pending Pushgate approval or question (and automatically sync linked awaiting_approval tasks)",
  "GET /v1/pushgate/logs": "Query and filter the Pushgate human-in-the-loop decision audit trail",
  "POST /v1/pushgate/hook": "Native coding-agent hook bridge (Claude Code PreToolUse/Stop, Gemini/Antigravity BeforeTool/AfterAgent, Cursor beforeShellExecution/beforeMcpExecution/stop, Codex notify) with Pushgate smart policy evaluation and optional live approval gating",
  "GET /v1/pushgate/analytics": "Compute Pushgate operator response SLA latency percentiles (p50/p95/mean/max), risk-tier distribution, per-agent volume, and approval rate",
  "GET /v1/relay/state": "Inspect Cloud Relay node identity, connected internet peers/tunnels, federated cross-mesh agent directory, exposed remote tools, queued reverse-tunnel frames, and SSH tunnel specs",
  "POST /v1/relay/config": "Configure Cloud Relay node identity, role (hub/edge/hybrid), public endpoint, upstream hub URL, HMAC shared secret, and SSH tunnel defaults",
  "POST /v1/relay/peers": "Register, update, heartbeat, or remove a remote Gitamesh Relay peer or NAT-tunneled edge node, advertising its agents and MCP-style tools",
  "POST /v1/relay/rpc": "Universal Cross-Mesh Agent RPC ('MCP for All Agents Across the Internet'): route agent.message, agent.steer, agent.exec, tool.call, mcp.call, task.dispatch, or ping to any agent or node across the internet via direct HTTPS or reverse-tunnel mailbox",
  "POST /v1/relay/poll": "Long-poll the Cloud Relay reverse-tunnel mailbox for inbound RPC frames targeted at a firewalled/NAT edge node",
  "POST /v1/relay/respond": "Submit a signed RPC response for a delivered reverse-tunnel Relay frame",
  "GET /v1/relay/tunnel": "Persistent duplex WebSocket reverse tunnel for edge nodes behind NAT to receive and answer cross-mesh agent RPCs in real time",
  "POST /v1/relay/ssh": "Generate SSH reverse-tunnel (-R), local port-forward (-L), and interactive remote agent attach commands for any mesh node or agent",
  "GET /v1/relay/deploy-manifest": "Generate ready-to-deploy Cloud Relay manifests for Cloudflare Workers + Durable Objects (wrangler.jsonc), Docker, Fly.io, and systemd SSH tunnels",
  "POST /v1/relay/sync": "Synchronize federated peer agent directories, exposed MCP tools, and LoopMem shared memory entries across Cloud Relay nodes",
  "GET /v1/relay/sessions": "List active and historical Cloud Relay virtual SSH sessions and their command/response transcripts across mesh://<node>/<agent> targets",
  "POST /v1/relay/exec": "Execute a virtual SSH command (status, digest, tasks, locks, memories, traces, routes, msg, steer, call, or remote agent.exec) against any mesh://<node>/<agent> target with optional Pushgate human approval gating",
  "POST /v1/relay/traces-sync": "Synchronize and federate Catalyst agent traces and evaluation summaries across Cloud Relay nodes (with optional local Catalyst ingestion)",
  "GET /v1/relay/routes": "Compute the cross-mesh internet routing table and reachability planner across all local and federated mesh://<node>/<agent> targets",
  "POST /v1/relay/broadcast": "Broadcast a cross-mesh RPC frame (agent.message, agent.steer, agent.exec, tool.call, mcp.call, task.dispatch, or ping) across a filtered cohort of mesh://<node>/<agent> routes",
  "POST /v1/relay/gc": "Expire stale queued/delivered Cloud Relay reverse-tunnel frames and optionally prune settled (responded/failed/expired) frames",
  "GET /v1/relay/topology": "Compute the Cloud Relay cross-mesh internet topology graph, directed peering/tunnel links, per-region clusters, and latency matrix",
  "GET /v1/relay/doctor": "Diagnose Cloud Relay HMAC signing readiness, peer tunnel connectivity, reverse-tunnel mailbox backlog, and cross-mesh route health",
  "POST /v1/relay/delegate-task": "Delegate and route a task across the Cloud Relay internet mesh to a target mesh://<node>/<agent> or highest-scoring capability-matched route",
  "POST /v1/relay/events/sync": "Replicate and synchronize high-signal mesh lifecycle events across Cloud Relay nodes",
  "GET /v1/relay/events/query": "Query and filter replicated cross-mesh lifecycle events by node, region, event type prefix, agent, repository, task, or search query",
  "POST /v1/relay/locks/sync": "Replicate and synchronize advisory path locks across Cloud Relay nodes",
  "POST /v1/relay/locks/probe": "Probe local and federated cross-mesh advisory path locks for overlapping path conflicts before editing",
  "GET /v1/relay/digest": "Compute a single-call federated cross-mesh wakeup digest (node health, topology, routes, mailbox frames, federated locks/events/memories/traces, and agent focus)",
  "POST /v1/relay/approvals/sync": "Replicate and synchronize Pushgate human-in-the-loop approval gates and questions across Cloud Relay nodes",
  "POST /v1/relay/approvals/resolve": "Resolve a local or federated cross-mesh Pushgate approval or question (forwarding resolution across Cloud Relay when needed)",
  "GET /v1/relay/bundle": "Export a secret-redacted portable Cloud Relay state bundle (node config, peers, federated memories/traces/locks/approvals, and replicated events)",
  "POST /v1/relay/bundle/import": "Import a portable Cloud Relay state bundle into local federated Relay state (with optional dry-run preview)",
  "GET /v1/relay/readiness": "Evaluate cross-mesh capability coverage, single-point-of-failure capabilities, runtime/region distribution, and unserviceable waiting tasks across the Cloud Relay internet mesh",
  "POST /v1/relay/handoff": "Atomically hand off a task and its context (releasing path locks, syncing LoopMem handoff notes, and routing a signed steering frame) to a target mesh://<node>/<agent> across the Cloud Relay internet mesh",
};

function inferSummary(method: string, openApiPath: string, websocket: boolean): string {
  const key = `${method.toUpperCase()} ${openApiPath}`;
  if (CURATED_SUMMARIES[key]) return CURATED_SUMMARIES[key]!;
  if (websocket) return `WebSocket endpoint ${openApiPath}`;
  return `${method.toUpperCase()} ${openApiPath}`;
}

/**
 * Attaches an `onRoute` collector to a Fastify instance BEFORE routes are
 * registered so `GET /openapi.json` stays 100% synchronized with the live
 * daemon surface with zero manual drift.
 */
export function attachOpenApiCollector(app: FastifyInstance): OpenApiRouteCollector {
  const seen = new Set<string>();
  const routes: CollectedRoute[] = [];

  app.addHook("onRoute", (routeOptions: RouteOptions) => {
    const methods = Array.isArray(routeOptions.method)
      ? routeOptions.method
      : [routeOptions.method];
    const fastifyPath = routeOptions.url;
    const { openApiPath, pathParams } = normalizeFastifyPathToOpenApi(fastifyPath);
    const websocket = Boolean((routeOptions as unknown as { websocket?: boolean }).websocket);

    for (const rawMethod of methods) {
      const upper = String(rawMethod).toUpperCase();
      if (upper === "HEAD" || upper === "OPTIONS") continue;
      if (
        upper !== "GET" &&
        upper !== "POST" &&
        upper !== "PATCH" &&
        upper !== "DELETE" &&
        upper !== "PUT"
      ) {
        continue;
      }
      const method = upper.toLowerCase() as CollectedRoute["method"];
      const dedupeKey = `${method}:${openApiPath}`;
      const existingIdx = routes.findIndex(
        (r) => r.method === method && r.openApiPath === openApiPath,
      );
      if (existingIdx >= 0) {
        if (websocket) routes[existingIdx]!.websocket = true;
        continue;
      }
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      routes.push({
        method,
        fastifyPath,
        openApiPath,
        pathParams,
        websocket,
      });
    }
  });

  let cachedDoc: Record<string, unknown> | null = null;
  let cachedRouteCount = -1;

  const buildDocument = (): Record<string, unknown> => {
    if (cachedDoc && cachedRouteCount === routes.length) {
      return cachedDoc;
    }

    const sortedRoutes = [...routes].sort((a, b) =>
      a.openApiPath === b.openApiPath
        ? a.method.localeCompare(b.method)
        : a.openApiPath.localeCompare(b.openApiPath),
    );

    const paths: Record<string, Record<string, unknown>> = {};
    const tagSet = new Set<string>();

    for (const r of sortedRoutes) {
      const tag = inferTag(r.openApiPath);
      tagSet.add(tag);
      if (!paths[r.openApiPath]) {
        paths[r.openApiPath] = {};
      }

      const parameters: Array<Record<string, unknown>> = r.pathParams.map((param) => ({
        name: param,
        in: "path",
        required: true,
        schema: { type: "string" },
      }));

      if (r.method === "post" && !PUBLIC_PATHS.has(r.openApiPath)) {
        parameters.push({
          name: "Idempotency-Key",
          in: "header",
          required: false,
          description: "Optional caller-supplied key for safe idempotent retries.",
          schema: { type: "string" },
        });
      }

      const isPublic = PUBLIC_PATHS.has(r.openApiPath);
      const isPlainTextMetrics = r.openApiPath === "/metrics" && r.method === "get";
      const successStatus = r.websocket ? "101" : "200";

      const responses: Record<string, unknown> = r.websocket
        ? {
            "101": {
              description: "Switching Protocols — WebSocket event stream established.",
            },
            default: {
              description: "RFC 9457 Problem Details error response",
              content: {
                "application/problem+json": {
                  schema: { $ref: "#/components/schemas/ProblemDetails" },
                },
              },
            },
          }
        : isPlainTextMetrics
          ? {
              "200": {
                description: "Prometheus text exposition format (0.0.4)",
                content: {
                  "text/plain": {
                    schema: { type: "string" },
                  },
                },
              },
              default: {
                description: "RFC 9457 Problem Details error response",
                content: {
                  "application/problem+json": {
                    schema: { $ref: "#/components/schemas/ProblemDetails" },
                  },
                },
              },
            }
          : {
              [successStatus]: {
                description: "Successful JSON response",
                content: {
                  "application/json": {
                    schema: {
                      type: "object",
                      additionalProperties: true,
                    },
                  },
                },
              },
              default: {
                description: "RFC 9457 Problem Details error response",
                content: {
                  "application/problem+json": {
                    schema: { $ref: "#/components/schemas/ProblemDetails" },
                  },
                },
              },
            };

      const operation: Record<string, unknown> = {
        operationId: buildOperationId(r.method, r.openApiPath),
        tags: [tag],
        summary: inferSummary(r.method, r.openApiPath, r.websocket),
        security: isPublic ? [] : [{ bearerAuth: [] }],
        ...(parameters.length > 0 ? { parameters } : {}),
        ...(r.method === "post" || r.method === "patch" || r.method === "put"
          ? {
              requestBody: {
                required: false,
                content: {
                  "application/json": {
                    schema: {
                      type: "object",
                      additionalProperties: true,
                    },
                  },
                },
              },
            }
          : {}),
        responses,
        ...(r.websocket ? { "x-websocket": true } : {}),
      };

      paths[r.openApiPath]![r.method] = operation;
    }

    const doc: Record<string, unknown> = {
      openapi: "3.1.0",
      info: {
        title: "Gitamesh Coordination Daemon API",
        version: "0.1.0",
        summary:
          "Local-first and multi-tenant multi-agent coordination mesh, Catalyst observability/evals, property-graph analytics, and signed outbound webhooks.",
        description: `Schema version v${CURRENT_SCHEMA_VERSION}. Protected endpoints accept a Bearer token (\`Authorization: Bearer <token>\`) with granular scopes and optional tenant namespace restrictions.`,
        license: {
          name: "Apache-2.0",
          identifier: "Apache-2.0",
        },
      },
      servers: [
        {
          url: "http://127.0.0.1:8787",
          description: "Local Gitamesh coordination daemon",
        },
      ],
      tags: [...tagSet].sort().map((name) => ({ name })),
      paths,
      components: {
        securitySchemes: {
          bearerAuth: {
            type: "http",
            scheme: "bearer",
            description:
              "Scoped Gitamesh bearer token minted via `gitamesh init` or `POST /v1/tokens`.",
          },
        },
        schemas: getProtocolJsonSchemas(),
      },
    };

    cachedDoc = doc;
    cachedRouteCount = routes.length;
    return doc;
  };

  return { routes, buildDocument };
}

export function registerOpenApiRoutes(
  app: FastifyInstance,
  collector: OpenApiRouteCollector,
): void {
  // Unauthenticated discovery endpoint, matching /healthz and /readyz.
  app.get("/openapi.json", async () => collector.buildDocument());
}
