import type { FastifyRequest } from "fastify";
import { GitameshError, GraphFreshnessSchema, type GraphFreshness } from "@gitamesh/protocol";
import type { StorageAdapter } from "@gitamesh/core";

const PROBLEM_BASE = "https://gitamesh.dev/problems";

declare module "fastify" {
  interface FastifyContextConfig {
    /** Controls only filling an omitted namespace_id; explicit tenant checks still run. */
    autoTenantNamespace?: boolean;
  }
}

export function tenantForbidden(detail: string, requestedNamespace?: string | null): GitameshError {
  return new GitameshError({
    type: `${PROBLEM_BASE}/namespace-isolation-violation`,
    title: "Namespace access denied",
    status: 403,
    detail,
    extensions: {
      ...(requestedNamespace ? { requested_namespace: requestedNamespace } : {}),
    },
  });
}

export function resolveRepoNamespace(storage: StorageAdapter, repositoryId: string | null | undefined): string {
  if (!repositoryId) return "default";
  return storage.getRepository(repositoryId)?.namespace_id ?? "default";
}

export function getAuthorizedRepositoryIds(
  storage: StorageAdapter,
  allowedNamespaces: string[],
): string[] {
  const nsSet = new Set(allowedNamespaces);
  return storage
    .listRepositories()
    .filter((r) => nsSet.has(r.namespace_id))
    .map((r) => r.repository_id);
}

/**
 * Validates route params, query parameters, and request body fields against a
 * namespace-scoped token (`request.authNamespaces`). Returns a 403
 * `GitameshError` on any cross-tenant access attempt, or `null` when allowed.
 */
export function enforceTenantRequestGuard(
  storage: StorageAdapter,
  request: FastifyRequest,
): GitameshError | null {
  const allowed = request.authNamespaces;
  if (!allowed || allowed.length === 0) return null;
  const nsSet = new Set(allowed);

  const checkNs = (ns: string, label: string): GitameshError | null => {
    if (!nsSet.has(ns)) {
      return tenantForbidden(
        `Token ${request.authTokenId ?? "unknown"} is restricted to namespace(s) [${allowed.join(", ")}] and cannot access ${label} in namespace "${ns}".`,
        ns,
      );
    }
    return null;
  };

  // 1. Route path parameters
  const params = (request.params ?? {}) as Record<string, unknown>;
  if (typeof params.repositoryId === "string") {
    const repo = storage.getRepository(params.repositoryId);
    if (repo) {
      const err = checkNs(repo.namespace_id, `repository ${params.repositoryId}`);
      if (err) return err;
    }
  }
  if (typeof params.agentId === "string") {
    const agent = storage.getAgent(params.agentId);
    if (agent) {
      const err = checkNs(agent.namespace_id, `agent ${params.agentId}`);
      if (err) return err;
    }
  }
  if (typeof params.deviceId === "string") {
    const dev = storage.getDevice(params.deviceId);
    if (dev) {
      const err = checkNs(dev.namespace_id, `device ${params.deviceId}`);
      if (err) return err;
    }
  }
  if (typeof params.taskId === "string") {
    const task = storage.getTask(params.taskId);
    if (task) {
      const err = checkNs(resolveRepoNamespace(storage, task.repository_id), `task ${params.taskId}`);
      if (err) return err;
    }
  }
  if (typeof params.workflowId === "string") {
    const wf = storage.getWorkflow(params.workflowId);
    if (wf) {
      const err = checkNs(resolveRepoNamespace(storage, wf.repository_id), `workflow ${params.workflowId}`);
      if (err) return err;
    }
  }
  if (typeof params.integrationId === "string") {
    const ic = storage.getIntegrationCandidate(params.integrationId);
    if (ic) {
      const err = checkNs(resolveRepoNamespace(storage, ic.repository_id), `integration ${params.integrationId}`);
      if (err) return err;
    }
  }
  if (typeof params.lockId === "string") {
    const lock = storage.getPathLock(params.lockId);
    if (lock) {
      const err = checkNs(resolveRepoNamespace(storage, lock.repository_id), `lock ${params.lockId}`);
      if (err) return err;
    }
  }
  if (typeof params.messageId === "string") {
    const msg = storage.getMessage(params.messageId);
    if (msg) {
      const msgNs = msg.repository_id
        ? resolveRepoNamespace(storage, msg.repository_id)
        : (storage.getAgent(msg.from)?.namespace_id ?? "default");
      const err = checkNs(msgNs, `message ${params.messageId}`);
      if (err) return err;
    }
  }
  if (typeof params.traceId === "string") {
    const trace = storage.getTrace(params.traceId);
    if (trace) {
      const err = checkNs(trace.namespace_id, `trace ${params.traceId}`);
      if (err) return err;
    }
  }
  if (typeof params.datasetId === "string") {
    const ds = storage.getDataset(params.datasetId);
    if (ds) {
      const err = checkNs(ds.namespace_id, `dataset ${params.datasetId}`);
      if (err) return err;
    }
  }
  if (typeof params.experimentId === "string") {
    const exp = storage.getExperiment(params.experimentId);
    if (exp) {
      const err = checkNs(exp.namespace_id, `experiment ${params.experimentId}`);
      if (err) return err;
    }
  }
  if (typeof params.runId === "string") {
    const run = storage.getRedTeamRun(params.runId);
    if (run) {
      const err = checkNs(run.namespace_id, `redteam run ${params.runId}`);
      if (err) return err;
    }
  }
  if (typeof params.webhookId === "string") {
    const wh = storage.getWebhook(params.webhookId);
    if (wh) {
      const err = checkNs(wh.namespace_id, `webhook ${params.webhookId}`);
      if (err) return err;
    }
  }

  // 2. Query string parameters
  const query = (request.query ?? {}) as Record<string, unknown>;
  if (typeof query.namespaceId === "string" && query.namespaceId.length > 0) {
    const err = checkNs(query.namespaceId, `query namespaceId=${query.namespaceId}`);
    if (err) return err;
  }
  if (typeof query.repositoryId === "string" && query.repositoryId.length > 0) {
    const err = checkNs(
      resolveRepoNamespace(storage, query.repositoryId),
      `query repositoryId=${query.repositoryId}`,
    );
    if (err) return err;
  }

  // 3. JSON request body fields
  const body = request.body;
  if (body && typeof body === "object" && !Array.isArray(body)) {
    const b = body as Record<string, unknown>;
    if (typeof b.namespace_id === "string" && b.namespace_id.length > 0) {
      const err = checkNs(b.namespace_id, `body namespace_id=${b.namespace_id}`);
      if (err) return err;
    } else if (
      request.method === "POST" &&
      request.routeOptions.config.autoTenantNamespace !== false &&
      b.namespace_id === undefined &&
      !nsSet.has("default") &&
      allowed.length === 1
    ) {
      // Auto-scope single-tenant token creates when namespace_id was omitted.
      b.namespace_id = allowed[0];
    }

    if (typeof b.repository_id === "string" && b.repository_id.length > 0) {
      const repo = storage.getRepository(b.repository_id);
      const targetNs = repo ? repo.namespace_id : "default";
      // Allow POST /v1/repositories to register a brand-new repository in an allowed namespace_id
      const isRegisteringRepo = request.method === "POST" && request.url.split("?")[0] === "/v1/repositories";
      if (!isRegisteringRepo || repo) {
        const err = checkNs(targetNs, `repository ${b.repository_id}`);
        if (err) return err;
      }
    }

    if (Array.isArray(b.messages)) {
      for (const item of b.messages) {
        if (item && typeof item === "object") {
          const repoId = (item as Record<string, unknown>).repository_id;
          if (typeof repoId === "string" && repoId.length > 0) {
            const err = checkNs(resolveRepoNamespace(storage, repoId), `message repository ${repoId}`);
            if (err) return err;
          }
        }
      }
    }
  }

  return null;
}

/**
 * Filters collection list responses in `preSerialization` so namespace-scoped
 * tokens never observe entities belonging to other tenants.
 */
export function filterPayloadForTenant(
  storage: StorageAdapter,
  request: FastifyRequest,
  payload: unknown,
): unknown {
  const allowed = request.authNamespaces;
  if (!allowed || allowed.length === 0) return payload;
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return payload;

  const nsSet = new Set(allowed);
  const repoAllowed = (repoId: unknown): boolean => {
    if (typeof repoId !== "string" || !repoId) return nsSet.has("default");
    return nsSet.has(resolveRepoNamespace(storage, repoId));
  };
  const itemNsAllowed = (item: unknown): boolean => {
    if (!item || typeof item !== "object") return true;
    const rec = item as Record<string, unknown>;
    if (typeof rec.namespace_id === "string") {
      if (rec.repository_id && typeof rec.repository_id === "string") {
        return nsSet.has(rec.namespace_id) || repoAllowed(rec.repository_id);
      }
      return nsSet.has(rec.namespace_id);
    }
    if ("repository_id" in rec) {
      if (rec.repository_id === null && typeof rec.from === "string") {
        const sender = storage.getAgent(rec.from);
        return sender ? nsSet.has(sender.namespace_id) : nsSet.has("default");
      }
      return repoAllowed(rec.repository_id);
    }
    return true;
  };

  const out: Record<string, unknown> = { ...(payload as Record<string, unknown>) };
  for (const key of [
    "repositories",
    "agents",
    "devices",
    "tasks",
    "messages",
    "locks",
    "claims",
    "events",
    "workflows",
    "worktrees",
    "sessions",
    "candidates",
    "traces",
    "datasets",
    "experiments",
    "prompts",
    "guardrails",
    "runs",
    "webhooks",
  ]) {
    if (Array.isArray(out[key])) {
      out[key] = (out[key] as unknown[]).filter(itemNsAllowed);
    }
  }
  const route = request.routeOptions.url ?? request.url.split("?")[0] ?? "";
  if (route.startsWith("/v1/analytics/") && "freshness" in out) {
    // The projector is shared. Its cursors, lag, timestamps and rebuild counts
    // reveal activity outside a scoped caller's authorized repositories.
    // Allowlist the response rather than spreading future global metadata.
    const freshness = GraphFreshnessSchema.parse(out.freshness);
    const redacted: GraphFreshness = {
      projector_id: freshness.projector_id,
      projection_version: freshness.projection_version,
      metadata_visibility: "redacted",
      last_applied_cursor: null,
      latest_source_cursor: null,
      lag_events: null,
      is_current: null,
      updated_at: null,
    };
    if (request.method === "POST" && route === "/v1/analytics/project") {
      return {
        projector_id: freshness.projector_id,
        projection_version: freshness.projection_version,
        metadata_visibility: "redacted",
        previous_cursor: null,
        last_applied_cursor: null,
        nodes_upserted: null,
        edges_upserted: null,
        freshness: redacted,
      };
    }
    out.freshness = redacted;
  }
  return out;
}
