import fs from "node:fs";
import { z } from "zod";
import type { FastifyInstance } from "fastify";
import type { Workflow, WorkspaceSession, Worktree } from "@gitamesh/protocol";
import { GitameshError, taskNotFound } from "@gitamesh/protocol";
import {
  analyzeWorkflowBottlenecks,
  analyzeWorkflowDag,
  cloneWorkflow,
  exportWorkflowBlueprint,
  instantiateWorkflowBlueprint,
  planIntegrationMergeOrder,
  reconcileWorkflow,
  reconcileWorkflows,
  type CoordinationEngine,
  type StorageAdapter,
} from "@gitamesh/core";
import {
  assessMergeConflict,
  getChangedPaths,
  getMergeBase,
  listWorktrees as discoverGitWorktrees,
} from "@gitamesh/git-adapter";
import { requireScope } from "../auth.js";
import { getAuthorizedRepositoryIds, resolveRepoNamespace, tenantForbidden } from "../tenant.js";
import { sendError } from "../problem.js";
import { emitEvent, sendInvalidRequest } from "../collab.js";
import { getIdempotencyKey, withIdempotency } from "../idempotency.js";
import type { EventBroadcaster } from "../events-bus.js";
import type { RateLimiter } from "../rate-limit.js";
import { resolveRepositoryWorktreeRoot } from "./repositories.js";

const CreateWorkflowBody = z.object({
  workflow_id: z.string().min(1).optional(),
  repository_id: z.string().min(1),
  name: z.string().min(1),
  version: z.string().min(1).default("1.0.0"),
  status: z.string().min(1).default("active"),
  correlation_id: z.string().nullable().default(null),
});

const BlueprintStepSchema = z
  .object({
    key: z.string().min(1),
    title: z.string().min(1),
    description: z.string().optional(),
    priority: z.number().optional(),
    required_capabilities: z.array(z.string().min(1)).optional(),
    depends_on_keys: z.array(z.string().min(1)).optional(),
    join_policy: z.enum(["all", "any", "quorum"]).optional(),
    quorum_count: z.number().int().positive().nullable().optional(),
    branch: z.string().min(1).nullable().optional(),
    base_sha: z.string().min(1).nullable().optional(),
    deadline_offset_ms: z.number().int().positive().nullable().optional(),
  })
  .strict();

const InstantiateWorkflowBody = z
  .object({
    workflow_id: z.string().min(1).optional(),
    repository_id: z.string().min(1),
    name: z.string().min(1),
    version: z.string().min(1).optional(),
    correlation_id: z.string().nullable().optional(),
    steps: z.array(BlueprintStepSchema).min(1).max(200),
  })
  .strict();

const UpdateWorkflowBody = z
  .object({
    name: z.string().min(1).optional(),
    version: z.string().min(1).optional(),
    status: z.string().min(1).optional(),
    completed_at: z.string().datetime().nullable().optional(),
  })
  .strict();

const CloneWorkflowBody = z
  .object({
    workflow_id: z.string().min(1).optional(),
    name: z.string().min(1).optional(),
    version: z.string().min(1).optional(),
    repository_id: z.string().min(1).optional(),
    correlation_id: z.string().nullable().optional(),
    skip_completed: z.boolean().optional().default(false),
  })
  .strict();

const ReconcileWorkflowsBody = z
  .object({
    repository_id: z.string().min(1).optional(),
    dry_run: z.boolean().optional().default(false),
  })
  .strict();

const SaveWorktreeBody = z.object({
  worktree_id: z.string().min(1).optional(),
  repository_id: z.string().min(1),
  canonical_path: z.string().min(1),
  head_sha: z.string().min(1),
  branch: z.string().nullable().default(null),
  detached: z.boolean().default(false),
  dirty: z.boolean().default(false),
});

const CreateWorkspaceSessionBody = z.object({
  workspace_session_id: z.string().min(1).optional(),
  repository_id: z.string().min(1),
  worktree_id: z.string().min(1),
  agent_id: z.string().min(1),
  head_sha: z.string().min(1),
  branch: z.string().nullable().default(null),
  status: z.string().min(1).default("active"),
});

const UpdateWorkspaceSessionBody = z
  .object({
    worktree_id: z.string().min(1).optional(),
    head_sha: z.string().min(1).optional(),
    branch: z.string().nullable().optional(),
    status: z.string().min(1).optional(),
    ended_at: z.string().datetime().nullable().optional(),
  })
  .strict();

const EnqueueIntegrationBody = z.object({
  repository_id: z.string().min(1),
  task_id: z.string().min(1),
  source_branch: z.string().min(1).optional(),
  target_branch: z.string().min(1).optional(),
  notes: z.string().default(""),
  changed_paths: z.array(z.string()).default([]),
});

const ClaimIntegrationBody = z.object({
  agent_id: z.string().min(1),
});

const VerifyIntegrationBody = z.object({
  outcome: z.enum(["ready", "conflicted", "stale", "failed"]).optional(),
  changed_paths: z.array(z.string()).optional(),
  conflict_reason: z.string().nullable().optional(),
});

const ResolveIntegrationBody = z.object({
  resolution: z.enum(["integrated", "rejected", "queued"]),
  reason: z.string().optional(),
});

export function registerIntegrationAndWorkspaceRoutes(
  app: FastifyInstance,
  storage: StorageAdapter,
  engine: CoordinationEngine,
  broadcaster: EventBroadcaster,
  rateLimiter: RateLimiter,
): void {
  // --- Workflows -----------------------------------------------------------
  app.post(
    "/v1/workflows",
    { preHandler: requireScope(storage, "task:create", { rateLimiter }) },
    async (request, reply) => {
      const parsed = CreateWorkflowBody.safeParse(request.body);
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const idempotencyKey = getIdempotencyKey(request);
      try {
        const { result: workflow, replayed } = withIdempotency<Workflow>(
          storage,
          "createWorkflow",
          idempotencyKey,
          () => {
            const now = storage.now();
            const created: Workflow = {
              workflow_id: parsed.data.workflow_id ?? storage.generateId("wf"),
              repository_id: parsed.data.repository_id,
              name: parsed.data.name,
              version: parsed.data.version,
              status: parsed.data.status,
              correlation_id: parsed.data.correlation_id,
              created_at: now,
              completed_at: null,
            };
            storage.saveWorkflow(created);
            emitEvent(storage, {
              event_type: "workflow.created",
              namespace_id: created.repository_id,
              repository_id: created.repository_id,
              workflow_id: created.workflow_id,
              payload: { name: created.name, version: created.version, status: created.status },
            });
            return created;
          },
        );
        if (!replayed) broadcaster.notifyNew();
        reply.code(201);
        return { workflow, replayed };
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    "/v1/workflows/instantiate",
    { preHandler: requireScope(storage, "task:create", { rateLimiter }) },
    async (request, reply) => {
      const parsed = InstantiateWorkflowBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const idempotencyKey = getIdempotencyKey(request);
      try {
        const namespaceId = resolveRepoNamespace(storage, parsed.data.repository_id);
        const instantiated = instantiateWorkflowBlueprint(storage, {
          workflowId: parsed.data.workflow_id,
          repositoryId: parsed.data.repository_id,
          namespaceId,
          name: parsed.data.name,
          version: parsed.data.version,
          correlationId: parsed.data.correlation_id,
          steps: parsed.data.steps,
          idempotencyKey,
        });
        if (!instantiated.replayed) broadcaster.notifyNew();
        reply.code(instantiated.replayed ? 200 : 201);
        return instantiated;
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    "/v1/workflows/reconcile",
    { preHandler: requireScope(storage, "task:create", { rateLimiter }) },
    async (request, reply) => {
      const parsed = ReconcileWorkflowsBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);

      let authorizedRepositoryIds: string[] | undefined;
      if (request.authNamespaces && request.authNamespaces.length > 0) {
        authorizedRepositoryIds = getAuthorizedRepositoryIds(storage, request.authNamespaces);
        if (
          parsed.data.repository_id &&
          !authorizedRepositoryIds.includes(parsed.data.repository_id)
        ) {
          return sendError(
            reply,
            tenantForbidden(
              `Token is not authorized for repository ${parsed.data.repository_id}.`,
            ),
          );
        }
      }

      try {
        const report = reconcileWorkflows(storage, {
          repositoryId: parsed.data.repository_id,
          authorizedRepositoryIds,
          dryRun: parsed.data.dry_run,
        });
        if (!report.dry_run && report.changed_count > 0) {
          broadcaster.notifyNew();
        }
        return report;
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    "/v1/workflows/:workflowId/reconcile",
    { preHandler: requireScope(storage, "task:create", { rateLimiter }) },
    async (request, reply) => {
      const { workflowId } = request.params as { workflowId: string };
      const parsed = ReconcileWorkflowsBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);

      try {
        const storedWf = storage.getWorkflow(workflowId);
        const wfTasks = storage.listTasks().filter((t) => t.workflow_id === workflowId);
        const repoId = storedWf?.repository_id ?? wfTasks[0]?.repository_id;
        if (repoId && request.authNamespaces && request.authNamespaces.length > 0) {
          const allowedRepos = new Set(
            getAuthorizedRepositoryIds(storage, request.authNamespaces),
          );
          if (!allowedRepos.has(repoId)) {
            return sendError(
              reply,
              tenantForbidden(
                `Token is not authorized to reconcile workflow ${workflowId}.`,
              ),
            );
          }
        }

        const result = reconcileWorkflow(storage, workflowId, {
          dryRun: parsed.data.dry_run,
        });
        if (!result.dry_run && result.changed) {
          broadcaster.notifyNew();
        }
        return result;
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.get(
    "/v1/workflows",
    { preHandler: requireScope(storage, "task:read") },
    async (request) => {
      const query = request.query as { repositoryId?: string; status?: string };
      const stored = storage.listWorkflows({
        repositoryId: query.repositoryId,
        status: query.status,
      });
      const tasks = storage.listTasks({ repositoryId: query.repositoryId });
      const countsByWorkflow = new Map<
        string,
        { total: number; pending: number; running: number; completed: number; failed: number; cancelled: number }
      >();
      for (const t of tasks) {
        let counts = countsByWorkflow.get(t.workflow_id);
        if (!counts) {
          counts = { total: 0, pending: 0, running: 0, completed: 0, failed: 0, cancelled: 0 };
          countsByWorkflow.set(t.workflow_id, counts);
        }
        counts.total += 1;
        if (t.status === "pending" || t.status === "queued" || t.status === "blocked") counts.pending += 1;
        else if (t.status === "running" || t.status === "claiming") counts.running += 1;
        else if (t.status === "completed") counts.completed += 1;
        else if (t.status === "failed" || t.status === "dead_letter") counts.failed += 1;
        else if (t.status === "cancelled") counts.cancelled += 1;
      }

      const workflows = stored.map((wf) => ({
        ...wf,
        task_counts: countsByWorkflow.get(wf.workflow_id) ?? {
          total: 0,
          pending: 0,
          running: 0,
          completed: 0,
          failed: 0,
          cancelled: 0,
        },
      }));
      return { workflows };
    },
  );

  app.get(
    "/v1/workflows/:workflowId",
    { preHandler: requireScope(storage, "task:read") },
    async (request, reply) => {
      const { workflowId } = request.params as { workflowId: string };
      const stored = storage.getWorkflow(workflowId);
      const tasks = storage.listTasks().filter((t) => t.workflow_id === workflowId);
      if (!stored && tasks.length === 0) {
        return sendError(
          reply,
          new GitameshError({
            type: "https://gitamesh.dev/problems/workflow-not-found",
            title: "Workflow not found",
            status: 404,
            detail: `No workflow exists with id ${workflowId}.`,
            extensions: { workflow_id: workflowId },
          }),
        );
      }
      const workflow: Workflow =
        stored ?? {
          workflow_id: workflowId,
          repository_id: tasks[0]!.repository_id,
          name: workflowId,
          version: "1.0.0",
          status: "active",
          correlation_id: null,
          created_at: tasks[0]!.created_at,
          completed_at: null,
        };
      return { workflow, tasks };
    },
  );

  app.get(
    "/v1/workflows/:workflowId/dag",
    { preHandler: requireScope(storage, "task:read") },
    async (request, reply) => {
      const { workflowId } = request.params as { workflowId: string };
      try {
        const analysis = analyzeWorkflowDag(storage, workflowId);
        if (request.authNamespaces && request.authNamespaces.length > 0) {
          const allowedRepos = new Set(
            getAuthorizedRepositoryIds(storage, request.authNamespaces),
          );
          if (!allowedRepos.has(analysis.workflow.repository_id)) {
            return sendError(
              reply,
              tenantForbidden(
                `Token is not authorized to inspect workflow ${workflowId} in repository ${analysis.workflow.repository_id}.`,
              ),
            );
          }
        }
        return analysis;
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.get(
    "/v1/workflows/:workflowId/bottlenecks",
    { preHandler: requireScope(storage, "task:read") },
    async (request, reply) => {
      const { workflowId } = request.params as { workflowId: string };
      try {
        const analysis = analyzeWorkflowBottlenecks(storage, workflowId);
        if (request.authNamespaces && request.authNamespaces.length > 0) {
          const allowedRepos = new Set(
            getAuthorizedRepositoryIds(storage, request.authNamespaces),
          );
          if (!allowedRepos.has(analysis.workflow.repository_id)) {
            return sendError(
              reply,
              tenantForbidden(
                `Token is not authorized to inspect workflow ${workflowId} in repository ${analysis.workflow.repository_id}.`,
              ),
            );
          }
        }
        return analysis;
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.get(
    "/v1/workflows/:workflowId/blueprint",
    { preHandler: requireScope(storage, "task:read") },
    async (request, reply) => {
      const { workflowId } = request.params as { workflowId: string };
      const query = (request.query ?? {}) as { omitCompleted?: string };
      const omitCompleted =
        query.omitCompleted === "true" || query.omitCompleted === "1";
      try {
        const blueprint = exportWorkflowBlueprint(storage, workflowId, {
          omitCompleted,
        });
        if (request.authNamespaces && request.authNamespaces.length > 0) {
          const allowedRepos = new Set(
            getAuthorizedRepositoryIds(storage, request.authNamespaces),
          );
          if (!allowedRepos.has(blueprint.repository_id)) {
            return sendError(
              reply,
              tenantForbidden(
                `Token is not authorized to export workflow ${workflowId} in repository ${blueprint.repository_id}.`,
              ),
            );
          }
        }
        return blueprint;
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    "/v1/workflows/:workflowId/clone",
    { preHandler: requireScope(storage, "task:create", { rateLimiter }) },
    async (request, reply) => {
      const { workflowId } = request.params as { workflowId: string };
      const parsed = CloneWorkflowBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const idempotencyKey = getIdempotencyKey(request);

      try {
        const storedSrc = storage.getWorkflow(workflowId);
        const srcTasks = storage.listTasks().filter((t) => t.workflow_id === workflowId);
        const srcRepoId = storedSrc?.repository_id ?? srcTasks[0]?.repository_id;
        const targetRepoId = parsed.data.repository_id ?? srcRepoId;

        if (request.authNamespaces && request.authNamespaces.length > 0 && srcRepoId) {
          const allowedRepos = new Set(
            getAuthorizedRepositoryIds(storage, request.authNamespaces),
          );
          if (!allowedRepos.has(srcRepoId) || (targetRepoId && !allowedRepos.has(targetRepoId))) {
            return sendError(
              reply,
              tenantForbidden(
                `Token is not authorized to clone workflow ${workflowId}.`,
              ),
            );
          }
        }

        const namespaceId = targetRepoId
          ? resolveRepoNamespace(storage, targetRepoId)
          : undefined;
        const cloned = cloneWorkflow(storage, {
          sourceWorkflowId: workflowId,
          newWorkflowId: parsed.data.workflow_id,
          name: parsed.data.name,
          version: parsed.data.version,
          repositoryId: parsed.data.repository_id,
          namespaceId,
          correlationId: parsed.data.correlation_id,
          skipCompleted: parsed.data.skip_completed,
          idempotencyKey,
        });
        if (!cloned.replayed) broadcaster.notifyNew();
        reply.code(cloned.replayed ? 200 : 201);
        return cloned;
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.patch(
    "/v1/workflows/:workflowId",
    { preHandler: requireScope(storage, "task:create", { rateLimiter }) },
    async (request, reply) => {
      const { workflowId } = request.params as { workflowId: string };
      const parsed = UpdateWorkflowBody.safeParse(request.body);
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const existing = storage.getWorkflow(workflowId);
      if (!existing) {
        return sendError(
          reply,
          new GitameshError({
            type: "https://gitamesh.dev/problems/workflow-not-found",
            title: "Workflow not found",
            status: 404,
            detail: `No workflow exists with id ${workflowId}.`,
            extensions: { workflow_id: workflowId },
          }),
        );
      }
      const now = storage.now();
      const nextStatus = parsed.data.status ?? existing.status;
      const updated: Workflow = {
        ...existing,
        ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
        ...(parsed.data.version !== undefined ? { version: parsed.data.version } : {}),
        status: nextStatus,
        completed_at:
          parsed.data.completed_at !== undefined
            ? parsed.data.completed_at
            : nextStatus === "completed" && !existing.completed_at
              ? now
              : existing.completed_at,
      };
      storage.saveWorkflow(updated);
      emitEvent(storage, {
        event_type: "workflow.updated",
        namespace_id: updated.repository_id,
        repository_id: updated.repository_id,
        workflow_id: updated.workflow_id,
        payload: { status: updated.status },
      });
      broadcaster.notifyNew();
      return { workflow: updated };
    },
  );

  // --- Worktrees -----------------------------------------------------------
  app.post(
    "/v1/worktrees",
    { preHandler: requireScope(storage, "repository:write", { rateLimiter }) },
    async (request, reply) => {
      const parsed = SaveWorktreeBody.safeParse(request.body);
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const now = storage.now();
      const existingByPath = storage
        .listWorktrees(parsed.data.repository_id)
        .find((w) => w.canonical_path === parsed.data.canonical_path);
      const worktree: Worktree = {
        worktree_id:
          parsed.data.worktree_id ?? existingByPath?.worktree_id ?? storage.generateId("wt"),
        repository_id: parsed.data.repository_id,
        canonical_path: parsed.data.canonical_path,
        head_sha: parsed.data.head_sha,
        branch: parsed.data.branch,
        detached: parsed.data.detached,
        dirty: parsed.data.dirty,
        last_seen_at: now,
      };
      storage.saveWorktree(worktree);
      broadcaster.notifyNew();
      reply.code(201);
      return { worktree };
    },
  );

  app.post(
    "/v1/repositories/:repositoryId/worktrees/sync",
    { preHandler: requireScope(storage, "repository:write", { rateLimiter }) },
    async (request, reply) => {
      const { repositoryId } = request.params as { repositoryId: string };
      const repo = storage.getRepository(repositoryId);
      if (!repo) {
        return sendError(
          reply,
          new GitameshError({
            type: "https://gitamesh.dev/problems/repository-not-found",
            title: "Repository not found",
            status: 404,
            detail: `No repository exists with id ${repositoryId}.`,
            extensions: { repository_id: repositoryId },
          }),
        );
      }
      const root = resolveRepositoryWorktreeRoot(repo);
      if (!fs.existsSync(root)) {
        return sendError(
          reply,
          new GitameshError({
            type: "https://gitamesh.dev/problems/repository-checkout-unavailable",
            title: "Repository checkout unavailable",
            status: 409,
            detail: `Checkout path "${root}" does not exist on this host.`,
            extensions: { repository_id: repositoryId, worktree_root: root },
          }),
        );
      }
      try {
        const discovered = await discoverGitWorktrees(root);
        const now = storage.now();
        const existing = storage.listWorktrees(repositoryId);
        const synced: Worktree[] = [];
        for (const item of discovered) {
          const match = existing.find((w) => w.canonical_path === item.canonical_path);
          const wt: Worktree = {
            worktree_id: match?.worktree_id ?? storage.generateId("wt"),
            repository_id: repositoryId,
            canonical_path: item.canonical_path,
            head_sha: item.head_sha,
            branch: item.branch,
            detached: item.detached,
            dirty: item.dirty,
            last_seen_at: now,
          };
          storage.saveWorktree(wt);
          synced.push(wt);
        }
        broadcaster.notifyNew();
        return { worktrees: synced };
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.get(
    "/v1/worktrees",
    { preHandler: requireScope(storage, "repository:read") },
    async (request) => {
      const query = request.query as { repositoryId?: string };
      return { worktrees: storage.listWorktrees(query.repositoryId) };
    },
  );

  // --- Workspace Sessions --------------------------------------------------
  app.post(
    "/v1/workspace-sessions",
    { preHandler: requireScope(storage, "task:claim", { rateLimiter }) },
    async (request, reply) => {
      const parsed = CreateWorkspaceSessionBody.safeParse(request.body);
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const now = storage.now();
      const session: WorkspaceSession = {
        workspace_session_id:
          parsed.data.workspace_session_id ?? storage.generateId("ws"),
        repository_id: parsed.data.repository_id,
        worktree_id: parsed.data.worktree_id,
        agent_id: parsed.data.agent_id,
        started_at: now,
        ended_at: null,
        head_sha: parsed.data.head_sha,
        branch: parsed.data.branch,
        status: parsed.data.status,
      };
      storage.saveWorkspaceSession(session);
      emitEvent(storage, {
        event_type: "workspace_session.started",
        namespace_id: session.repository_id,
        repository_id: session.repository_id,
        agent_id: session.agent_id,
        workspace_session_id: session.workspace_session_id,
        payload: { worktree_id: session.worktree_id, branch: session.branch },
      });
      broadcaster.notifyNew();
      reply.code(201);
      return { session };
    },
  );

  app.get(
    "/v1/workspace-sessions",
    { preHandler: requireScope(storage, "task:read") },
    async (request) => {
      const query = request.query as {
        repositoryId?: string;
        agentId?: string;
        status?: string;
      };
      return {
        sessions: storage.listWorkspaceSessions({
          repositoryId: query.repositoryId,
          agentId: query.agentId,
          status: query.status,
        }),
      };
    },
  );

  app.patch(
    "/v1/workspace-sessions/:sessionId",
    { preHandler: requireScope(storage, "task:claim", { rateLimiter }) },
    async (request, reply) => {
      const { sessionId } = request.params as { sessionId: string };
      const parsed = UpdateWorkspaceSessionBody.safeParse(request.body);
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const existing = storage.getWorkspaceSession(sessionId);
      if (!existing) {
        return sendError(
          reply,
          new GitameshError({
            type: "https://gitamesh.dev/problems/workspace-session-not-found",
            title: "Workspace session not found",
            status: 404,
            detail: `No workspace session exists with id ${sessionId}.`,
            extensions: { workspace_session_id: sessionId },
          }),
        );
      }
      const now = storage.now();
      const nextStatus = parsed.data.status ?? existing.status;
      const updated: WorkspaceSession = {
        ...existing,
        ...(parsed.data.worktree_id !== undefined ? { worktree_id: parsed.data.worktree_id } : {}),
        ...(parsed.data.head_sha !== undefined ? { head_sha: parsed.data.head_sha } : {}),
        ...(parsed.data.branch !== undefined ? { branch: parsed.data.branch } : {}),
        status: nextStatus,
        ended_at:
          parsed.data.ended_at !== undefined
            ? parsed.data.ended_at
            : (nextStatus === "ended" || nextStatus === "closed") && !existing.ended_at
              ? now
              : existing.ended_at,
      };
      storage.saveWorkspaceSession(updated);
      broadcaster.notifyNew();
      return { session: updated };
    },
  );

  // --- Integration Candidate Queue -----------------------------------------
  app.post(
    "/v1/integrations",
    { preHandler: requireScope(storage, "task:complete", { rateLimiter }) },
    async (request, reply) => {
      const parsed = EnqueueIntegrationBody.safeParse(request.body);
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const idempotencyKey = getIdempotencyKey(request);
      try {
        const task = storage.getTask(parsed.data.task_id);
        if (!task) return sendError(reply, taskNotFound(parsed.data.task_id));
        const repo = storage.getRepository(parsed.data.repository_id);
        const sourceBranch = parsed.data.source_branch ?? task.branch;
        if (!sourceBranch) {
          return reply.code(400).type("application/problem+json").send({
            type: "https://gitamesh.dev/problems/invalid-request",
            title: "Missing source_branch",
            status: 400,
            detail:
              "source_branch is required when the referenced task does not have a recorded branch.",
          });
        }
        const targetBranch =
          parsed.data.target_branch ?? repo?.default_branch ?? "main";

        const result = engine.enqueueIntegration({
          repositoryId: parsed.data.repository_id,
          taskId: parsed.data.task_id,
          sourceBranch,
          targetBranch,
          notes: parsed.data.notes,
          changedPaths: parsed.data.changed_paths,
          idempotencyKey,
        });
        if (!result.replayed) broadcaster.notifyNew();
        reply.code(201);
        return result;
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.get(
    "/v1/integrations",
    { preHandler: requireScope(storage, "task:read") },
    async (request) => {
      const query = request.query as {
        repositoryId?: string;
        status?: string;
        taskId?: string;
      };
      return {
        candidates: storage.listIntegrationCandidates({
          repositoryId: query.repositoryId,
          status: query.status,
          taskId: query.taskId,
        }),
      };
    },
  );

  app.get(
    "/v1/integrations/plan-merge-order",
    { preHandler: requireScope(storage, "task:read", { additionalAcceptedScopes: ["repository:read"] }) },
    async (request) => {
      const query = (request.query ?? {}) as {
        repositoryId?: string;
        targetBranch?: string;
      };
      const authorizedRepositoryIds =
        request.authNamespaces && !query.repositoryId
          ? getAuthorizedRepositoryIds(storage, request.authNamespaces)
          : undefined;
      return planIntegrationMergeOrder(storage, {
        repositoryId: query.repositoryId,
        targetBranch: query.targetBranch,
        ...(authorizedRepositoryIds ? { authorizedRepositoryIds } : {}),
      });
    },
  );

  app.get(
    "/v1/integrations/:integrationId",
    { preHandler: requireScope(storage, "task:read") },
    async (request, reply) => {
      const { integrationId } = request.params as { integrationId: string };
      const candidate = storage.getIntegrationCandidate(integrationId);
      if (!candidate) {
        return sendError(
          reply,
          new GitameshError({
            type: "https://gitamesh.dev/problems/integration-not-found",
            title: "Integration candidate not found",
            status: 404,
            detail: `No integration candidate exists with id ${integrationId}.`,
            extensions: { integration_id: integrationId },
          }),
        );
      }
      return { candidate };
    },
  );

  app.post(
    "/v1/integrations/:integrationId/claim",
    { preHandler: requireScope(storage, "task:claim", { rateLimiter }) },
    async (request, reply) => {
      const { integrationId } = request.params as { integrationId: string };
      const parsed = ClaimIntegrationBody.safeParse(request.body);
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        const result = engine.claimIntegration({
          integrationId,
          agentId: parsed.data.agent_id,
        });
        broadcaster.notifyNew();
        return result;
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    "/v1/integrations/:integrationId/verify",
    { preHandler: requireScope(storage, "task:complete", { rateLimiter }) },
    async (request, reply) => {
      const { integrationId } = request.params as { integrationId: string };
      const parsed = VerifyIntegrationBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        const candidate = storage.getIntegrationCandidate(integrationId);
        if (!candidate) {
          return sendError(
            reply,
            new GitameshError({
              type: "https://gitamesh.dev/problems/integration-not-found",
              title: "Integration candidate not found",
              status: 404,
              detail: `No integration candidate exists with id ${integrationId}.`,
              extensions: { integration_id: integrationId },
            }),
          );
        }

        let outcome = parsed.data.outcome;
        let changedPaths = parsed.data.changed_paths;
        let conflictReason = parsed.data.conflict_reason;

        if (!outcome) {
          const repo = storage.getRepository(candidate.repository_id);
          const root = repo ? resolveRepositoryWorktreeRoot(repo) : null;
          if (!root || !fs.existsSync(root)) {
            return reply.code(409).type("application/problem+json").send({
              type: "https://gitamesh.dev/problems/repository-checkout-unavailable",
              title: "Repository checkout unavailable",
              status: 409,
              detail:
                "Supply an explicit `outcome` or register a repository with an accessible on-disk checkout for automatic git merge-tree verification.",
            });
          }
          outcome = await assessMergeConflict(
            root,
            candidate.target_branch,
            candidate.source_branch,
          );
          if (outcome !== "stale" && !changedPaths) {
            try {
              const mergeBase = await getMergeBase(
                root,
                candidate.target_branch,
                candidate.source_branch,
              );
              changedPaths = await getChangedPaths(
                root,
                mergeBase,
                candidate.source_branch,
              );
            } catch {
              changedPaths = candidate.changed_paths;
            }
          }
          if (outcome === "conflicted" && !conflictReason) {
            conflictReason = `git merge-tree detected merge conflicts between ${candidate.source_branch} and ${candidate.target_branch}`;
          }
        }

        const result = engine.verifyIntegration({
          integrationId,
          outcome,
          changedPaths,
          conflictReason,
        });
        broadcaster.notifyNew();
        return result;
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    "/v1/integrations/:integrationId/resolve",
    { preHandler: requireScope(storage, "task:complete", { rateLimiter }) },
    async (request, reply) => {
      const { integrationId } = request.params as { integrationId: string };
      const parsed = ResolveIntegrationBody.safeParse(request.body);
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        const result = engine.resolveIntegration({
          integrationId,
          resolution: parsed.data.resolution,
          reason: parsed.data.reason,
        });
        broadcaster.notifyNew();
        return {
          candidate: result.candidate,
          invalidated_ids: result.invalidatedIds,
        };
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );
}
