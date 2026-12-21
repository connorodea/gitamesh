import fs from "node:fs";
import { z } from "zod";
import type { FastifyInstance } from "fastify";
import type { Task, TaskAttempt, TaskNote, TaskRevision } from "@gitamesh/protocol";
import { GitameshError, TASK_UPDATABLE_FIELDS } from "@gitamesh/protocol";
import {
  CoordinationEngine,
  analyzeTaskImpact,
  assertValidDependencies,
  auditTaskDependencies,
  currentProgressAttempt,
  dependencyState,
  taskNotFound as taskNotFoundError,
  invalidStateTransition,
  dependenciesChanged,
  planTaskAssignments,
} from "@gitamesh/core";
import type { StorageAdapter } from "@gitamesh/core";
import { isBaseShaStale, resolveAndValidateResourceKey } from "@gitamesh/git-adapter";
import { requireScope } from "../auth.js";
import { getAuthorizedRepositoryIds } from "../tenant.js";
import { resolveRepositoryWorktreeRoot } from "./repositories.js";
import { sendError } from "../problem.js";
import { checkRepository, emitEvent, requireAgent, sendInvalidRequest, withWarnings } from "../collab.js";
import type { UnregisteredRepositoryPolicy } from "../collab.js";
import { getIdempotencyKey, withIdempotency } from "../idempotency.js";
import type { EventBroadcaster } from "../events-bus.js";
import type { Metrics } from "../metrics.js";
import type { RateLimiter } from "../rate-limit.js";
import type { AgentRunner } from "../agent-runner.js";

const RunTaskBody = z.object({
  agent_id: z.string().min(1).optional(),
  cwd: z.string().min(1).optional(),
  wait: z.boolean().default(false),
});

const PlanAssignmentsBody = z
  .object({
    repository_id: z.string().min(1).optional(),
    workflow_id: z.string().min(1).optional(),
    max_concurrent_per_agent: z.number().int().min(1).max(50).optional(),
    limit: z.number().int().min(1).max(200).optional(),
    lease_duration_ms: z.number().int().positive().max(86_400_000).optional(),
    dry_run: z.boolean().default(true),
  })
  .strict();

const RequeueTaskBody = z
  .object({
    requeued_by: z.string().min(1).optional(),
    reason: z.string().min(1).max(4000).optional(),
    priority: z.number().optional(),
    deadline_at: z.string().datetime().nullable().optional(),
    force_terminal: z.boolean().default(false),
  })
  .strict();

const RetryFailedTasksBody = z
  .object({
    repository_id: z.string().min(1).optional(),
    workflow_id: z.string().min(1).optional(),
    include_cancelled: z.boolean().default(false),
    include_dead_letter: z.boolean().default(false),
    requeued_by: z.string().min(1).optional(),
    reason: z.string().min(1).max(4000).optional(),
    limit: z.number().int().min(1).max(500).optional(),
    dry_run: z.boolean().default(false),
  })
  .strict();

const CreateTaskBody = z.object({
  repository_id: z.string().min(1),
  workflow_id: z.string().default("wf_default"),
  parent_task_id: z.string().nullable().default(null),
  title: z.string().min(1),
  description: z.string().default(""),
  priority: z.number().default(0),
  required_capabilities: z.array(z.string()).default([]),
  dependencies: z.array(z.string()).default([]),
  join_policy: z.enum(["all", "any", "quorum"]).default("all"),
  quorum_count: z.number().int().positive().nullable().optional(),
  base_sha: z.string().nullable().default(null),
  branch: z.string().nullable().default(null),
  deadline_at: z.string().datetime().nullable().default(null),
});

const UpdateTaskBody = z
  .object({
    title: z.string().min(1).optional(),
    description: z.string().optional(),
    priority: z.number().optional(),
    branch: z.string().nullable().optional(),
    base_sha: z.string().nullable().optional(),
    dependencies: z.array(z.string().min(1)).optional(),
    quorum_count: z.number().int().positive().nullable().optional(),
    deadline_at: z.string().datetime().nullable().optional(),
    /**
     * Compare-and-set for `dependencies`: the set the caller last read. If it
     * differs from the current one the edit is refused with 409, so a stale
     * read cannot overwrite a concurrent edit. Compared as a set.
     */
    expected_dependencies: z.array(z.string().min(1)).optional(),
    /** Agent id recorded on the revision as who made the change. */
    updated_by: z.string().min(1).optional(),
  })
  .strict()
  .refine((body) => body.expected_dependencies === undefined || body.dependencies !== undefined, {
    message: "expected_dependencies is only valid together with dependencies",
    path: ["expected_dependencies"],
  });

const ProgressBody = z
  .object({
    attemptId: z.string().min(1),
    fencingToken: z.number().int().nonnegative(),
    summary: z.string().trim().min(1).max(8_000),
    phase: z.enum(["working", "blocked", "verifying", "ready_for_review"]),
    evidence: z.array(z.string().trim().min(1).max(2_000)).max(20).default([]),
  })
  .strict();

const ProgressQuery = z.object({
  since: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});

const sameSet = (a: readonly string[], b: readonly string[]): boolean => {
  const left = [...new Set(a)].sort();
  const right = [...new Set(b)].sort();
  return left.length === right.length && left.every((id, i) => id === right[i]);
};

const SweepOverdueBody = z
  .object({
    repository_id: z.string().min(1).optional(),
    workflow_id: z.string().min(1).optional(),
    policy: z.enum(["warn_only", "auto_cancel"]).default("warn_only"),
    escalate_to: z.string().min(1).optional(),
    escalate_from: z.string().min(1).optional(),
    now: z.string().datetime().optional(),
  })
  .strict();

const RequestApprovalBody = z
  .object({
    attempt_id: z.string().min(1),
    fencing_token: z.number().int().nonnegative(),
    summary: z.string().trim().min(1).max(8_000),
    approver_agent_id: z.string().min(1).optional(),
    extend_lease_duration_ms: z.number().int().positive().max(86_400_000).optional(),
  })
  .strict();

const ApproveTaskBody = z
  .object({
    approved_by: z.string().min(1),
    mode: z.enum(["resume", "complete"]).default("resume"),
    note: z.string().max(8_000).optional(),
    result: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

const RejectApprovalBody = z
  .object({
    rejected_by: z.string().min(1),
    reason: z.string().trim().min(1).max(8_000),
    disposition: z.enum(["rework", "requeue", "cancel"]).default("rework"),
  })
  .strict();

const AddNoteBody = z.object({
  agent_id: z.string().min(1),
  body: z.string().min(1).max(65_536),
});

const HandoffTaskBody = z
  .object({
    namespace_id: z.string().min(1).optional(),
    from_agent_id: z.string().min(1),
    to_agent_id: z.string().min(1),
    summary: z.string().trim().min(1).max(16_000),
    next_steps: z.array(z.string().trim().min(1)).max(50).optional(),
    attempt_id: z.string().min(1).optional(),
    fencing_token: z.number().int().nonnegative().optional(),
    release_locks: z.boolean().optional().default(true),
    branch: z.string().nullable().optional(),
    base_sha: z.string().nullable().optional(),
  })
  .strict();

const AuditTaskDependenciesBody = z
  .object({
    namespace_id: z.string().min(1).optional(),
    repository_id: z.string().min(1).optional(),
    workflow_id: z.string().min(1).optional(),
    auto_repair: z.boolean().default(false),
    dry_run: z.boolean().default(false),
  })
  .strict();

/** Statuses in which a task is still waiting to be picked up. */
const WAITING_STATUSES: ReadonlySet<Task["status"]> = new Set(["pending", "queued", "blocked"]);

interface TaskOwner {
  agent_id: string;
  display_name: string;
  attempt_id: string;
  heartbeat_at: string;
  expires_at: string;
}

/**
 * A task as the list/show routes return it: the stored record plus who
 * holds it and whether its dependencies let it be claimed. `readiness` is
 * null once the task is no longer waiting (running, completed, ...).
 */
interface TaskView extends Task {
  owner: TaskOwner | null;
  readiness: "ready" | "blocked" | null;
  blocked_by: string[];
}

function describeTasks(storage: StorageAdapter, tasks: Task[]): TaskView[] {
  const attemptByTask = new Map<string, TaskAttempt>();
  for (const attempt of storage.listActiveAttempts()) {
    attemptByTask.set(attempt.task_id, attempt);
  }
  return tasks.map((task) => {
    const attempt = attemptByTask.get(task.task_id);
    const owner: TaskOwner | null = attempt
      ? {
          agent_id: attempt.agent_id,
          display_name: storage.getAgent(attempt.agent_id)?.display_name ?? attempt.agent_id,
          attempt_id: attempt.attempt_id,
          heartbeat_at: attempt.heartbeat_at,
          expires_at: attempt.expires_at,
        }
      : null;
    if (!WAITING_STATUSES.has(task.status)) {
      return { ...task, owner, readiness: null, blocked_by: [] };
    }
    const deps = dependencyState(storage, task);
    return {
      ...task,
      owner,
      readiness: deps.ready ? "ready" : "blocked",
      blocked_by: deps.ready ? [] : deps.waitingOn.map((dep) => dep.task_id),
    };
  });
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

const RequiredResourceSchema = z.object({
  resourceType: z.enum([
    "repository",
    "worktree",
    "branch",
    "path",
    "symbol",
    "integration_target",
    "custom",
  ]),
  resourceKey: z.string().min(1),
  mode: z.enum(["read", "write", "exclusive"]),
});

const ClaimBody = z.object({
  agentId: z.string().min(1),
  workspaceSessionId: z.string().min(1),
  requiredResources: z.array(RequiredResourceSchema).default([]),
  leaseDurationMs: z.number().int().positive().optional(),
});

const CancelBody = z.object({
  reason: z.string().optional(),
});

const HeartbeatBody = z.object({
  attemptId: z.string().min(1),
  fencingToken: z.number().int().nonnegative(),
  leaseDurationMs: z.number().int().positive().optional(),
});

const CompleteBody = z.object({
  attemptId: z.string().min(1),
  fencingToken: z.number().int().nonnegative(),
  result: z.record(z.string(), z.unknown()).optional(),
});

const FailBody = z.object({
  attemptId: z.string().min(1),
  fencingToken: z.number().int().nonnegative(),
  error: z.string().min(1),
  retryable: z.boolean().optional(),
  maxAttempts: z.number().int().positive().optional(),
});

function isClaimConflict(err: unknown): boolean {
  const type = (err as { type?: string } | undefined)?.type ?? "";
  return (
    type.includes("resource-conflict") ||
    type.includes("task-already-claimed") ||
    type.includes("task-not-claimable")
  );
}

export function registerTaskRoutes(
  app: FastifyInstance,
  storage: StorageAdapter,
  engine: CoordinationEngine,
  broadcaster: EventBroadcaster,
  metrics: Metrics,
  rateLimiter: RateLimiter,
  repositoryPolicy: UnregisteredRepositoryPolicy = "warn",
  agentRunner?: AgentRunner,
): void {
  app.post(
    "/v1/tasks",
    { preHandler: requireScope(storage, "task:create", { rateLimiter }) },
    async (request, reply) => {
      const parsed = CreateTaskBody.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).type("application/problem+json").send({
          type: "https://gitamesh.dev/problems/invalid-request",
          title: "Invalid request body",
          status: 400,
          detail: parsed.error.message,
        });
      }
      const idempotencyKey = getIdempotencyKey(request);
      let warnings: ReturnType<typeof checkRepository>;
      try {
        warnings = checkRepository(storage, parsed.data.repository_id, repositoryPolicy);
        assertValidDependencies(storage, {
          repositoryId: parsed.data.repository_id,
          dependencies: parsed.data.dependencies,
        });
      } catch (err) {
        return sendError(reply, err);
      }
      const { result: task, replayed } = withIdempotency<Task>(
        storage,
        "createTask",
        idempotencyKey,
        () => {
          const now = storage.now();
          const created: Task = {
            task_id: storage.generateId("task"),
            workflow_id: parsed.data.workflow_id,
            repository_id: parsed.data.repository_id,
            parent_task_id: parsed.data.parent_task_id,
            title: parsed.data.title,
            description: parsed.data.description,
            status: "pending",
            priority: parsed.data.priority,
            required_capabilities: parsed.data.required_capabilities,
            dependencies: parsed.data.dependencies,
            join_policy: parsed.data.join_policy,
            ...(parsed.data.quorum_count != null ? { quorum_count: parsed.data.quorum_count } : {}),
            base_sha: parsed.data.base_sha,
            branch: parsed.data.branch,
            idempotency_key: idempotencyKey ?? null,
            deadline_at: parsed.data.deadline_at,
            created_at: now,
            updated_at: now,
          };
          storage.saveTask(created);
          storage.appendEvent({
            schema_version: 1,
            event_type: "task.created",
            occurred_at: now,
            namespace_id: created.repository_id,
            repository_id: created.repository_id,
            workflow_id: created.workflow_id,
            task_id: created.task_id,
            attempt_id: null,
            agent_id: null,
            workspace_session_id: null,
            correlation_id: null,
            causation_id: null,
            idempotency_key: idempotencyKey ?? null,
            payload: { title: created.title },
            metadata: {},
          });
          return created;
        },
      );
      if (!replayed) broadcaster.notifyNew();
      for (const warning of warnings) request.log.warn(warning, "write names an unregistered repository");
      reply.code(201);
      return withWarnings({ task, replayed }, warnings);
    },
  );

  app.get(
    "/v1/tasks",
    { preHandler: requireScope(storage, "task:read") },
    async (request) => {
      const query = request.query as {
        repositoryId?: string;
        status?: string;
        /** Only tasks this agent currently holds. */
        agentId?: string;
        /** "true": only tasks nobody holds that are still waiting to be claimed. */
        unclaimed?: string;
      };
      let tasks = describeTasks(
        storage,
        storage.listTasks({ repositoryId: query.repositoryId, status: query.status }),
      );
      if (query.agentId) {
        tasks = tasks.filter((task) => task.owner?.agent_id === query.agentId);
      }
      if (query.unclaimed === "true") {
        tasks = tasks.filter((task) => task.owner === null && WAITING_STATUSES.has(task.status));
      }
      return { tasks };
    },
  );

  app.get(
    "/v1/tasks/:taskId",
    { preHandler: requireScope(storage, "task:read") },
    async (request, reply) => {
      const { taskId } = request.params as { taskId: string };
      const task = storage.getTask(taskId);
      if (!task) return sendError(reply, taskNotFoundError(taskId));
      return {
        task: describeTasks(storage, [task])[0],
        notes: storage.listTaskNotes(taskId),
        revisions: storage.listTaskRevisions(taskId),
      };
    },
  );

  app.patch(
    "/v1/tasks/:taskId",
    { preHandler: requireScope(storage, "task:create", { rateLimiter }) },
    async (request, reply) => {
      const { taskId } = request.params as { taskId: string };
      const parsed = UpdateTaskBody.safeParse(request.body);
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        const result = storage.transaction(() => {
          const task = storage.getTask(taskId);
          if (!task) throw taskNotFoundError(taskId);
          if (parsed.data.updated_by) requireAgent(storage, parsed.data.updated_by);
          if (parsed.data.expected_dependencies && !sameSet(parsed.data.expected_dependencies, task.dependencies)) {
            throw dependenciesChanged({
              taskId,
              expected: parsed.data.expected_dependencies,
              current: task.dependencies,
            });
          }

          const changes: TaskRevision["changes"] = {};
          const updated: Task = { ...task };
          for (const field of TASK_UPDATABLE_FIELDS) {
            const next = parsed.data[field];
            if (next === undefined) continue;
            const prevComparable = field === "quorum_count" ? (task.quorum_count ?? null) : task[field];
            const nextComparable = field === "quorum_count" ? (next ?? null) : next;
            if (sameValue(prevComparable, nextComparable)) continue;
            changes[field] = { old: prevComparable, new: nextComparable };
            if (field === "quorum_count" && next === null) {
              delete updated.quorum_count;
            } else {
              (updated as Record<string, unknown>)[field] = next;
            }
          }
          if (Object.keys(changes).length === 0) {
            return { task, revision: null };
          }

          if (changes.dependencies || changes.quorum_count) {
            if (!WAITING_STATUSES.has(task.status)) {
              throw invalidStateTransition({
                entity: "Task",
                entityId: taskId,
                from: task.status,
                to: task.status,
                detail: `Task ${taskId} is "${task.status}"; dependencies can change only while a task is pending, queued or blocked.`,
              });
            }
            if (changes.dependencies) {
              assertValidDependencies(storage, {
                taskId,
                repositoryId: task.repository_id,
                dependencies: updated.dependencies,
              });
            }
          }

          const now = storage.now();
          let autoUnblocked = false;
          if (
            (changes.dependencies || changes.quorum_count) &&
            updated.status === "blocked" &&
            dependencyState(storage, updated).ready
          ) {
            updated.status = "queued";
            autoUnblocked = true;
          }
          updated.updated_at = now;
          storage.saveTask(updated);
          const revision: TaskRevision = {
            revision_id: storage.generateId("rev"),
            task_id: taskId,
            changed_by: parsed.data.updated_by ?? null,
            changed_at: now,
            changes,
          };
          storage.appendTaskRevision(revision);
          emitEvent(storage, {
            event_type: "task.updated",
            namespace_id: task.repository_id,
            repository_id: task.repository_id,
            workflow_id: task.workflow_id,
            task_id: taskId,
            agent_id: revision.changed_by,
            payload: { revision_id: revision.revision_id, fields: Object.keys(changes) },
          });
          if (autoUnblocked) {
            emitEvent(storage, {
              event_type: "task.unblocked",
              namespace_id: task.repository_id,
              repository_id: task.repository_id,
              workflow_id: task.workflow_id,
              task_id: taskId,
              agent_id: revision.changed_by,
              payload: { status: updated.status, join_policy: updated.join_policy },
            });
          }
          return { task: updated, revision };
        });
        if (result.revision) broadcaster.notifyNew();
        return { task: describeTasks(storage, [result.task])[0], revision: result.revision };
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    "/v1/tasks/:taskId/notes",
    { preHandler: requireScope(storage, "task:claim", { rateLimiter }) },
    async (request, reply) => {
      const { taskId } = request.params as { taskId: string };
      const parsed = AddNoteBody.safeParse(request.body);
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        const note = storage.transaction(() => {
          const task = storage.getTask(taskId);
          if (!task) throw taskNotFoundError(taskId);
          requireAgent(storage, parsed.data.agent_id);
          const created: TaskNote = {
            note_id: storage.generateId("note"),
            task_id: taskId,
            agent_id: parsed.data.agent_id,
            body: parsed.data.body,
            created_at: storage.now(),
          };
          storage.appendTaskNote(created);
          emitEvent(storage, {
            event_type: "task.note_added",
            namespace_id: task.repository_id,
            repository_id: task.repository_id,
            workflow_id: task.workflow_id,
            task_id: taskId,
            agent_id: created.agent_id,
            payload: { note_id: created.note_id },
          });
          return created;
        });
        broadcaster.notifyNew();
        reply.code(201);
        return { note };
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.get(
    "/v1/tasks/:taskId/staleness",
    { preHandler: requireScope(storage, "task:read") },
    async (request, reply) => {
      const { taskId } = request.params as { taskId: string };
      const query = request.query as { branch?: string };
      const task = storage.getTask(taskId);
      if (!task) return sendError(reply, taskNotFoundError(taskId));
      const repo = storage.getRepository(task.repository_id);
      const targetBranch = query.branch ?? task.branch ?? repo?.default_branch ?? "main";
      if (!task.base_sha) {
        return {
          task_id: task.task_id,
          base_sha: null,
          branch: targetBranch,
          stale: false,
          reason: "no_base_sha_recorded",
        };
      }
      if (!repo) {
        return {
          task_id: task.task_id,
          base_sha: task.base_sha,
          branch: targetBranch,
          stale: false,
          reason: "repository_unregistered",
        };
      }
      const worktreeRoot = resolveRepositoryWorktreeRoot(repo);
      if (!fs.existsSync(worktreeRoot)) {
        return {
          task_id: task.task_id,
          base_sha: task.base_sha,
          branch: targetBranch,
          stale: false,
          reason: "checkout_unavailable",
        };
      }
      try {
        const stale = await isBaseShaStale(worktreeRoot, task.base_sha, targetBranch);
        return {
          task_id: task.task_id,
          base_sha: task.base_sha,
          branch: targetBranch,
          stale,
          reason: stale ? "diverged_from_branch_tip" : "ancestor_or_equal_to_tip",
        };
      } catch (err) {
        return reply.code(400).type("application/problem+json").send({
          type: "https://gitamesh.dev/problems/git-operation-failed",
          title: "Git staleness check failed",
          status: 400,
          detail: err instanceof Error ? err.message : String(err),
        });
      }
    },
  );

  app.post(
    "/v1/tasks/:taskId/claim",
    { preHandler: requireScope(storage, "task:claim", { rateLimiter }) },
    async (request, reply) => {
      const { taskId } = request.params as { taskId: string };
      const parsed = ClaimBody.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).type("application/problem+json").send({
          type: "https://gitamesh.dev/problems/invalid-request",
          title: "Invalid request body",
          status: 400,
          detail: parsed.error.message,
        });
      }
      const idempotencyKey = getIdempotencyKey(request);
      try {
        const taskForRepo = storage.getTask(taskId);
        if (taskForRepo && parsed.data.requiredResources.length > 0) {
          const repo = storage.getRepository(taskForRepo.repository_id);
          const worktreeRoot = repo ? resolveRepositoryWorktreeRoot(repo) : null;
          if (worktreeRoot && fs.existsSync(worktreeRoot)) {
            for (const resource of parsed.data.requiredResources) {
              if (resource.resourceType === "path") {
                await resolveAndValidateResourceKey(worktreeRoot, resource.resourceKey);
              }
            }
          }
        }
        const result = engine.claimTask({
          taskId,
          agentId: parsed.data.agentId,
          workspaceSessionId: parsed.data.workspaceSessionId,
          requiredResources: parsed.data.requiredResources,
          leaseDurationMs: parsed.data.leaseDurationMs,
          idempotencyKey,
        });
        if (!result.replayed) broadcaster.notifyNew();
        return result;
      } catch (err) {
        if (isClaimConflict(err)) metrics.incrementClaimConflicts();
        return sendError(reply, err);
      }
    },
  );

  app.post(
    "/v1/tasks/:taskId/progress",
    {
      config: { autoTenantNamespace: false },
      preHandler: requireScope(storage, "task:claim", { rateLimiter }),
    },
    async (request, reply) => {
      const { taskId } = request.params as { taskId: string };
      const parsed = ProgressBody.safeParse(request.body);
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        const { result, replayed } = storage.transaction(() =>
          withIdempotency(storage, `task-progress:${taskId}`, getIdempotencyKey(request), () => {
            const attempt = currentProgressAttempt(
              storage,
              taskId,
              parsed.data.attemptId,
              parsed.data.fencingToken,
            );
            const task = storage.getTask(taskId)!;
            return storage.appendEvent({
              schema_version: 1,
              event_type: "task.progress",
              occurred_at: storage.now(),
              namespace_id: task.repository_id,
              repository_id: task.repository_id,
              workflow_id: task.workflow_id,
              task_id: taskId,
              attempt_id: attempt.attempt_id,
              agent_id: attempt.agent_id,
              workspace_session_id: attempt.workspace_session_id,
              correlation_id: null,
              causation_id: null,
              idempotency_key: getIdempotencyKey(request) ?? null,
              payload: {
                summary: parsed.data.summary,
                phase: parsed.data.phase,
                evidence: parsed.data.evidence,
              },
              metadata: {},
            });
          }),
        );
        if (!replayed) broadcaster.notifyNew();
        reply.code(201);
        return { progress: result, replayed };
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.get(
    "/v1/tasks/:taskId/progress",
    { preHandler: requireScope(storage, "task:read") },
    async (request, reply) => {
      const { taskId } = request.params as { taskId: string };
      const parsed = ProgressQuery.safeParse(request.query);
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const task = storage.getTask(taskId);
      if (!task) return sendError(reply, taskNotFoundError(taskId));
      // The cursor advances over every scanned event, matching or not, so a
      // caller never re-reads or skips events between pages.
      const page = storage.listEventsSince(parsed.data.since, {
        repositoryId: task.repository_id,
        limit: parsed.data.limit,
      });
      return {
        events: page.events.filter((e) => e.task_id === taskId && e.event_type === "task.progress"),
        nextCursor: page.nextCursor,
      };
    },
  );

  function assertAttemptBelongsToTask(taskId: string, attemptId: string): void {
    const task = storage.getTask(taskId);
    if (!task) throw taskNotFoundError(taskId);
    const attempt = storage.getAttempt(attemptId);
    if (attempt && attempt.task_id !== taskId) {
      throw new GitameshError({
        type: "https://gitamesh.dev/problems/attempt-task-mismatch",
        title: "Attempt belongs to a different task",
        status: 409,
        detail: `Attempt ${attemptId} belongs to task ${attempt.task_id}, not ${taskId}.`,
        extensions: { task_id: taskId, attempt_id: attemptId, attempt_task_id: attempt.task_id },
      });
    }
  }

  app.post(
    "/v1/tasks/:taskId/heartbeat",
    { preHandler: requireScope(storage, "task:claim", { rateLimiter }) },
    async (request, reply) => {
      const { taskId } = request.params as { taskId: string };
      const parsed = HeartbeatBody.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).type("application/problem+json").send({
          type: "https://gitamesh.dev/problems/invalid-request",
          title: "Invalid request body",
          status: 400,
          detail: parsed.error.message,
        });
      }
      try {
        assertAttemptBelongsToTask(taskId, parsed.data.attemptId);
        const result = engine.heartbeatAttempt(parsed.data);
        broadcaster.notifyNew();
        return result;
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    "/v1/tasks/:taskId/complete",
    { preHandler: requireScope(storage, "task:complete", { rateLimiter }) },
    async (request, reply) => {
      const { taskId } = request.params as { taskId: string };
      const parsed = CompleteBody.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).type("application/problem+json").send({
          type: "https://gitamesh.dev/problems/invalid-request",
          title: "Invalid request body",
          status: 400,
          detail: parsed.error.message,
        });
      }
      try {
        assertAttemptBelongsToTask(taskId, parsed.data.attemptId);
        const result = engine.completeAttempt(parsed.data);
        if (!result.replayed) broadcaster.notifyNew();
        return result;
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    "/v1/tasks/:taskId/fail",
    { preHandler: requireScope(storage, "task:complete", { rateLimiter }) },
    async (request, reply) => {
      const { taskId } = request.params as { taskId: string };
      const parsed = FailBody.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).type("application/problem+json").send({
          type: "https://gitamesh.dev/problems/invalid-request",
          title: "Invalid request body",
          status: 400,
          detail: parsed.error.message,
        });
      }
      try {
        assertAttemptBelongsToTask(taskId, parsed.data.attemptId);
        const result = engine.failAttempt(parsed.data);
        if (!result.replayed) broadcaster.notifyNew();
        return result;
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    "/v1/tasks/:taskId/cancel",
    { preHandler: requireScope(storage, "task:complete", { rateLimiter }) },
    async (request, reply) => {
      const { taskId } = request.params as { taskId: string };
      const parsed = CancelBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        const reason = parsed.data.reason?.trim() || undefined;
        if (agentRunner) {
          for (const attempt of storage.getActiveAttemptsForTask(taskId)) {
            agentRunner.abortExecution(
              attempt.agent_id,
              reason ? `Task ${taskId} cancelled: ${reason}` : `Task ${taskId} cancelled`,
            );
          }
        }
        const result = engine.cancelTask({ taskId, reason });
        broadcaster.notifyNew();
        return {
          task: result.task,
          cancelled_children: result.cancelledChildren,
          fan_in_changed: result.fanInChanged,
        };
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    "/v1/tasks/:taskId/run",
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
      const { taskId } = request.params as { taskId: string };
      const parsed = RunTaskBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);

      const task = storage.getTask(taskId);
      if (!task) return sendError(reply, taskNotFoundError(taskId));

      const activeAttempts = storage.getActiveAttemptsForTask(taskId);
      let activeAttempt = activeAttempts[0];
      let targetAgentId = parsed.data.agent_id ?? activeAttempt?.agent_id;

      if (!targetAgentId) {
        const onlineAgents = storage
          .listAgents()
          .filter(
            (a) =>
              (a.status === "online" || a.status === "registered") &&
              task.required_capabilities.every((cap) => a.capabilities.includes(cap)),
          );
        targetAgentId = onlineAgents[0]?.agent_id;
      }

      if (!targetAgentId) {
        return reply.code(409).type("application/problem+json").send({
          type: "https://gitamesh.dev/problems/no-online-agents",
          title: "No online agents available",
          status: 409,
          detail: "Register or resume at least one online agent before running a task.",
        });
      }

      try {
        if (!activeAttempt && WAITING_STATUSES.has(task.status)) {
          const claimed = engine.claimTask({
            taskId: task.task_id,
            agentId: targetAgentId,
            workspaceSessionId: `ws_${Date.now()}`,
            requiredResources: [],
          });
          activeAttempt = claimed.attempt;
        }

        const promptParts = [`Execute Task [${task.task_id}]: ${task.title}`];
        if (task.description) {
          promptParts.push(`Description: ${task.description}`);
        }
        const execution = await agentRunner.executePrompt({
          agentId: targetAgentId,
          prompt: promptParts.join("\n"),
          cwd: parsed.data.cwd,
          repositoryId: task.repository_id,
          taskId: task.task_id,
          attemptId: activeAttempt?.attempt_id ?? null,
          fencingToken: activeAttempt?.fencing_token ?? null,
          replyTo: "all",
          waitForCompletion: parsed.data.wait,
        });
        reply.code(parsed.data.wait ? 200 : 202);
        return {
          agent_id: targetAgentId,
          task: describeTasks(storage, [storage.getTask(taskId)!])[0],
          execution,
        };
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    "/v1/tasks/sweep-overdue",
    {
      preHandler: requireScope(storage, "task:create", {
        rateLimiter,
        additionalAcceptedScopes: ["task:complete"],
      }),
    },
    async (request, reply) => {
      const parsed = SweepOverdueBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        const repoIds =
          parsed.data.repository_id !== undefined
            ? [parsed.data.repository_id]
            : request.authNamespaces
              ? getAuthorizedRepositoryIds(storage, request.authNamespaces)
              : [undefined];

        const aggregated = {
          overdue_task_ids: [] as string[],
          newly_warned_task_ids: [] as string[],
          auto_cancelled_task_ids: [] as string[],
          escalation_message_ids: [] as string[],
        };

        for (const repoId of repoIds) {
          const out = engine.sweepOverdueTasks({
            repositoryId: repoId,
            workflowId: parsed.data.workflow_id,
            policy: parsed.data.policy,
            escalateTo: parsed.data.escalate_to,
            escalateFrom: parsed.data.escalate_from,
            now: parsed.data.now,
          });
          aggregated.overdue_task_ids.push(...out.overdueTaskIds);
          aggregated.newly_warned_task_ids.push(...out.newlyWarnedTaskIds);
          aggregated.auto_cancelled_task_ids.push(...out.autoCancelledTaskIds);
          aggregated.escalation_message_ids.push(...out.escalationMessageIds);
        }

        const totalEscalated =
          aggregated.newly_warned_task_ids.length +
          aggregated.auto_cancelled_task_ids.length;
        if (totalEscalated > 0 || aggregated.escalation_message_ids.length > 0) {
          metrics.incrementDeadlineEscalations(
            Math.max(aggregated.newly_warned_task_ids.length, aggregated.auto_cancelled_task_ids.length),
          );
          broadcaster.notifyNew();
        }

        return aggregated;
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    "/v1/tasks/plan-assignments",
    {
      preHandler: requireScope(storage, "task:claim", {
        rateLimiter,
        additionalAcceptedScopes: ["task:read"],
      }),
    },
    async (request, reply) => {
      const parsed = PlanAssignmentsBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        const authorizedRepoIds = request.authNamespaces
          ? getAuthorizedRepositoryIds(storage, request.authNamespaces)
          : undefined;
        const result = planTaskAssignments(storage, engine, {
          repositoryId: parsed.data.repository_id,
          workflowId: parsed.data.workflow_id,
          authorizedRepositoryIds: authorizedRepoIds,
          maxConcurrentPerAgent: parsed.data.max_concurrent_per_agent,
          limit: parsed.data.limit,
          leaseDurationMs: parsed.data.lease_duration_ms,
          dryRun: parsed.data.dry_run,
          idempotencyKey: getIdempotencyKey(request),
        });
        if (!parsed.data.dry_run && !result.replayed && result.assignments.length > 0) {
          broadcaster.notifyNew();
        }
        return result;
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    "/v1/tasks/:taskId/request-approval",
    {
      preHandler: requireScope(storage, "task:claim", {
        rateLimiter,
        additionalAcceptedScopes: ["task:complete"],
      }),
    },
    async (request, reply) => {
      const { taskId } = request.params as { taskId: string };
      const parsed = RequestApprovalBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        const out = engine.requestTaskApproval({
          taskId,
          attemptId: parsed.data.attempt_id,
          fencingToken: parsed.data.fencing_token,
          summary: parsed.data.summary,
          approverAgentId: parsed.data.approver_agent_id,
          extendLeaseDurationMs: parsed.data.extend_lease_duration_ms,
          idempotencyKey: getIdempotencyKey(request),
        });
        if (!out.replayed) broadcaster.notifyNew();
        return out;
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    "/v1/tasks/:taskId/approve",
    {
      preHandler: requireScope(storage, "task:create", {
        rateLimiter,
        additionalAcceptedScopes: ["task:complete"],
      }),
    },
    async (request, reply) => {
      const { taskId } = request.params as { taskId: string };
      const parsed = ApproveTaskBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        const out = engine.approveTask({
          taskId,
          approvedBy: parsed.data.approved_by,
          mode: parsed.data.mode,
          note: parsed.data.note,
          result: parsed.data.result,
          idempotencyKey: getIdempotencyKey(request),
        });
        if (!out.replayed) broadcaster.notifyNew();
        return {
          task: out.task,
          attempt: out.attempt,
          fan_in_changed: out.fanInChanged,
          replayed: out.replayed,
        };
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    "/v1/tasks/:taskId/reject",
    {
      preHandler: requireScope(storage, "task:create", {
        rateLimiter,
        additionalAcceptedScopes: ["task:complete"],
      }),
    },
    async (request, reply) => {
      const { taskId } = request.params as { taskId: string };
      const parsed = RejectApprovalBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        const out = engine.rejectTaskApproval({
          taskId,
          rejectedBy: parsed.data.rejected_by,
          reason: parsed.data.reason,
          disposition: parsed.data.disposition,
          idempotencyKey: getIdempotencyKey(request),
        });
        if (!out.replayed) broadcaster.notifyNew();
        return {
          task: out.task,
          attempt: out.attempt,
          fan_in_changed: out.fanInChanged,
          replayed: out.replayed,
        };
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    "/v1/tasks/retry-failed",
    {
      preHandler: requireScope(storage, "task:create", {
        rateLimiter,
        additionalAcceptedScopes: ["task:claim"],
      }),
    },
    async (request, reply) => {
      const parsed = RetryFailedTasksBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        const authorizedRepositoryIds =
          request.authNamespaces && !parsed.data.repository_id
            ? getAuthorizedRepositoryIds(storage, request.authNamespaces)
            : undefined;
        const out = engine.retryFailedTasks({
          repositoryId: parsed.data.repository_id,
          ...(authorizedRepositoryIds ? { authorizedRepositoryIds } : {}),
          workflowId: parsed.data.workflow_id,
          includeCancelled: parsed.data.include_cancelled,
          includeDeadLetter: parsed.data.include_dead_letter,
          requeuedBy: parsed.data.requeued_by,
          reason: parsed.data.reason,
          limit: parsed.data.limit,
          dryRun: parsed.data.dry_run,
          idempotencyKey: getIdempotencyKey(request),
        });
        if (!out.dry_run && out.requeued_count > 0 && !out.replayed) {
          broadcaster.notifyNew();
        }
        return out;
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    "/v1/tasks/:taskId/requeue",
    {
      preHandler: requireScope(storage, "task:create", {
        rateLimiter,
        additionalAcceptedScopes: ["task:claim"],
      }),
    },
    async (request, reply) => {
      const { taskId } = request.params as { taskId: string };
      const parsed = RequeueTaskBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        const out = engine.requeueTask({
          taskId,
          requeuedBy: parsed.data.requeued_by,
          reason: parsed.data.reason,
          priority: parsed.data.priority,
          deadlineAt: parsed.data.deadline_at,
          forceTerminal: parsed.data.force_terminal,
          idempotencyKey: getIdempotencyKey(request),
        });
        if (!out.replayed) broadcaster.notifyNew();
        return {
          task: out.task,
          previous_status: out.previousStatus,
          revived_dependents: out.revivedDependents,
          replayed: out.replayed,
        };
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    "/v1/tasks/:taskId/handoff",
    {
      preHandler: requireScope(storage, "task:claim", {
        rateLimiter,
        additionalAcceptedScopes: ["task:create"],
      }),
    },
    async (request, reply) => {
      const { taskId } = request.params as { taskId: string };
      const parsed = HandoffTaskBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);

      const existingTask = storage.getTask(taskId);
      if (existingTask && request.authNamespaces && request.authNamespaces.length > 0) {
        const allowedRepos = new Set(
          getAuthorizedRepositoryIds(storage, request.authNamespaces),
        );
        if (!allowedRepos.has(existingTask.repository_id)) {
          return reply.code(403).type("application/problem+json").send({
            type: "https://gitamesh.dev/problems/tenant-forbidden",
            title: "Forbidden for tenant namespace",
            status: 403,
            detail: `Token is not authorized to hand off task ${taskId}.`,
          });
        }
      }

      try {
        const out = engine.handoffTask({
          taskId,
          fromAgentId: parsed.data.from_agent_id,
          toAgentId: parsed.data.to_agent_id,
          summary: parsed.data.summary,
          nextSteps: parsed.data.next_steps,
          attemptId: parsed.data.attempt_id,
          fencingToken: parsed.data.fencing_token,
          releaseLocks: parsed.data.release_locks,
          branch: parsed.data.branch,
          baseSha: parsed.data.base_sha,
          idempotencyKey: getIdempotencyKey(request),
        });
        if (!out.replayed) broadcaster.notifyNew();
        return out;
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.get(
    "/v1/tasks/:taskId/impact",
    {
      preHandler: requireScope(storage, "task:read", {
        additionalAcceptedScopes: ["repository:read"],
      }),
    },
    async (request, reply) => {
      const { taskId } = request.params as { taskId: string };
      const existingTask = storage.getTask(taskId);
      if (existingTask && request.authNamespaces && request.authNamespaces.length > 0) {
        const allowedRepos = new Set(
          getAuthorizedRepositoryIds(storage, request.authNamespaces),
        );
        if (!allowedRepos.has(existingTask.repository_id)) {
          return reply.code(403).type("application/problem+json").send({
            type: "https://gitamesh.dev/problems/tenant-forbidden",
            title: "Forbidden for tenant namespace",
            status: 403,
            detail: `Token is not authorized to inspect task ${taskId}.`,
          });
        }
      }
      try {
        return analyzeTaskImpact(storage, taskId);
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    "/v1/tasks/audit-dependencies",
    {
      preHandler: requireScope(storage, "task:read", {
        rateLimiter,
        additionalAcceptedScopes: ["task:create", "repository:read"],
      }),
    },
    async (request, reply) => {
      const parsed = AuditTaskDependenciesBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        const authorizedRepositoryIds =
          request.authNamespaces && request.authNamespaces.length > 0
            ? getAuthorizedRepositoryIds(storage, request.authNamespaces)
            : undefined;
        const out = auditTaskDependencies(storage, {
          repositoryId: parsed.data.repository_id,
          workflowId: parsed.data.workflow_id,
          autoRepair: parsed.data.auto_repair,
          dryRun: parsed.data.dry_run,
          ...(authorizedRepositoryIds ? { authorizedRepositoryIds } : {}),
          idempotencyKey: getIdempotencyKey(request),
        });
        if (out.auto_repair && !out.dry_run && out.repaired_count > 0 && !out.replayed) {
          broadcaster.notifyNew();
        }
        return out;
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );
}
