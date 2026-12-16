import type { FastifyInstance } from "fastify";
import {
  ARCHITECTURE,
  ArchitectureRequest,
  GitameshError,
  architectureReads,
  architectureWrites,
  type ArchitectureAction,
  type ArchitectureProvider,
} from "@gitamesh/protocol";
import type { StorageAdapter } from "@gitamesh/core";
import { requireScope } from "../auth.js";
import { sendError } from "../problem.js";
import type { EventBroadcaster } from "../events-bus.js";
import type { RateLimiter } from "../rate-limit.js";
import { ArchitectureAdapter, type ArchitectureRole } from "./adapter.js";

const READ_SET = new Set<string>(architectureReads);
const WRITE_SET = new Set<string>(architectureWrites);

function parseQueryRequest(query: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (typeof query.repo === "string" && query.repo.length > 0) out.repo = query.repo;
  if (query.all === "true" || query.all === true) out.all = true;
  if (query.dryRun === "true" || query.dryRun === true) out.dryRun = true;
  if (typeof query.agentId === "string" && query.agentId.length > 0) out.agentId = query.agentId;
  if (typeof query.workspaceSessionId === "string" && query.workspaceSessionId.length > 0) {
    out.workspaceSessionId = query.workspaceSessionId;
  }
  if (typeof query.findingId === "string" && query.findingId.length > 0) out.findingId = query.findingId;
  if (typeof query.snapshot === "string" && query.snapshot.length > 0) out.snapshot = query.snapshot;
  if (typeof query.component === "string" && query.component.length > 0) out.component = query.component;
  if (typeof query.from === "string" && query.from.length > 0) out.from = query.from;
  if (typeof query.to === "string" && query.to.length > 0) out.to = query.to;
  if (typeof query.taskId === "string" && query.taskId.length > 0) out.taskId = query.taskId;
  if (typeof query.attemptId === "string" && query.attemptId.length > 0) out.attemptId = query.attemptId;

  if (Array.isArray(query.paths)) {
    out.paths = query.paths.filter((p): p is string => typeof p === "string" && p.length > 0);
  } else if (typeof query.paths === "string" && query.paths.length > 0) {
    try {
      const parsed: unknown = JSON.parse(query.paths);
      if (Array.isArray(parsed)) {
        out.paths = parsed.filter((p): p is string => typeof p === "string" && p.length > 0);
      } else {
        out.paths = query.paths.split(",").map((s) => s.trim()).filter(Boolean);
      }
    } catch {
      out.paths = query.paths.split(",").map((s) => s.trim()).filter(Boolean);
    }
  }
  return out;
}

/**
 * Registers the thin daemon HTTP surface for `gitamesh engineering architecture`:
 * - Read-only actions (`GET /v1/engineering/architecture/:action`) require `task:read`.
 * - State-changing actions (`POST /v1/engineering/architecture/:action`) require `task:create`
 *   (and `admin` or `task:complete` for independent `verify` role).
 * - Client-supplied provider paths, approval flags, or verification flags are rejected by
 *   `ArchitectureRequest.strict()`.
 */
export function registerArchitecture(
  app: FastifyInstance,
  storage: StorageAdapter,
  broadcaster: EventBroadcaster,
  provider: ArchitectureProvider | null,
  allowedRepos: Iterable<string>,
  rateLimiter?: RateLimiter,
): void {
  const adapter = new ArchitectureAdapter(storage, provider, allowedRepos);

  app.get<{ Params: { action: string }; Querystring: Record<string, unknown> }>(
    "/v1/engineering/architecture/:action",
    { preHandler: requireScope(storage, "task:read") },
    async (request, reply) => {
      const action = request.params.action;
      if (!READ_SET.has(action)) {
        return sendError(
          reply,
          new GitameshError({
            type: "https://gitamesh.dev/problems/invalid-architecture-action",
            title: "Invalid read-only architecture action",
            status: 400,
            detail: `Action "${action}" is not a read-only architecture query.`,
          }),
        );
      }

      const raw = parseQueryRequest(request.query ?? {});
      const parsed = ArchitectureRequest.safeParse(raw);
      if (!parsed.success) {
        return sendError(
          reply,
          new GitameshError({
            type: "https://gitamesh.dev/problems/invalid-request",
            title: "Invalid architecture query",
            status: 400,
            detail: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
          }),
        );
      }

      const controller = new AbortController();
      const onClose = () => {
        if (!reply.sent) controller.abort();
      };
      request.raw.once("close", onClose);
      try {
        const result = await adapter.execute(action as ArchitectureAction, parsed.data, "author", controller.signal);
        return { protocol: ARCHITECTURE, command: action, ok: true, result };
      } catch (err) {
        return sendError(reply, err);
      } finally {
        request.raw.off("close", onClose);
      }
    },
  );

  app.post<{ Params: { action: string }; Body: Record<string, unknown> }>(
    "/v1/engineering/architecture/:action",
    { preHandler: requireScope(storage, "task:create", { rateLimiter }) },
    async (request, reply) => {
      const action = request.params.action;
      if (!WRITE_SET.has(action)) {
        return sendError(
          reply,
          new GitameshError({
            type: "https://gitamesh.dev/problems/invalid-architecture-action",
            title: "Invalid mutating architecture action",
            status: 400,
            detail: `Action "${action}" is not a supported architecture write command.`,
          }),
        );
      }

      const parsed = ArchitectureRequest.safeParse(request.body ?? {});
      if (!parsed.success) {
        return sendError(
          reply,
          new GitameshError({
            type: "https://gitamesh.dev/problems/invalid-request",
            title: "Invalid architecture request",
            status: 400,
            detail: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
          }),
        );
      }

      // Independent verification role is determined strictly by server-verified scopes,
      // never by client body fields, and ArchitectureAdapter also enforces agentId !== author.
      const scopes = request.authScopes ?? [];
      const role: ArchitectureRole =
        action === "verify" && (scopes.includes("admin") || scopes.includes("task:complete"))
          ? "independent"
          : "author";

      const controller = new AbortController();
      const onClose = () => {
        if (!reply.sent) controller.abort();
      };
      request.raw.once("close", onClose);
      try {
        const result = await adapter.execute(action as ArchitectureAction, parsed.data, role, controller.signal);
        const mutations =
          typeof result === "object" && result !== null && "mutations" in result
            ? Number((result as { mutations?: unknown }).mutations ?? 0)
            : Array.isArray(result)
              ? result.reduce((sum, item) => sum + Number((item as { mutations?: unknown })?.mutations ?? 0), 0)
              : 0;
        if (mutations > 0) broadcaster.notifyNew();
        return { protocol: ARCHITECTURE, command: action, ok: true, result };
      } catch (err) {
        return sendError(reply, err);
      } finally {
        request.raw.off("close", onClose);
      }
    },
  );
}
