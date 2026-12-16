import type {
  EventEnvelope,
  Task,
  TaskState,
  TaskAttempt,
  TaskNote,
  Message,
  ResourceClaim,
  Lease,
  ResourceType,
  ResourceMode,
  IntegrationCandidate,
  IntegrationState,
} from "@gitamesh/protocol";
import {
  taskAlreadyClaimed,
  taskNotClaimable,
  taskNotFound,
  attemptNotFound,
  resourceConflict,
  staleAttemptToken,
  invalidStateTransition,
  taskDependenciesIncomplete,
  agentNotAvailable,
  agentMissingCapabilities,
  integrationNotFound,
  integrationConflict,
} from "@gitamesh/protocol";
import type { StorageAdapter } from "./storage-adapter.js";
import {
  canTransitionTask,
  canTransitionAttempt,
  canTransitionIntegration,
  isTerminalTaskState,
} from "./state-machines.js";
import { validateResourceKey, claimsConflict } from "./resource-keys.js";
import { evaluateFanIn } from "./fan-in.js";
import { cascadeCancelChildren } from "./cancellation.js";
import { dependencyState } from "./dependencies.js";

export { validateResourceKey } from "./resource-keys.js";

export interface RequiredResource {
  resourceType: ResourceType;
  resourceKey: string;
  mode: ResourceMode;
}

export interface ClaimTaskParams {
  taskId: string;
  agentId: string;
  workspaceSessionId: string;
  requiredResources: RequiredResource[];
  leaseDurationMs?: number;
  idempotencyKey?: string;
}

export interface ClaimTaskResult {
  attempt: TaskAttempt;
  fencingToken: number;
  resourceClaims: ResourceClaim[];
  replayed: boolean;
}

export interface HeartbeatParams {
  attemptId: string;
  fencingToken: number;
  leaseDurationMs?: number;
}

export interface HeartbeatResult {
  attempt: TaskAttempt;
  resourceClaims: ResourceClaim[];
}

export interface CompleteAttemptParams {
  attemptId: string;
  fencingToken: number;
  result?: Record<string, unknown>;
}

export interface CompleteAttemptResult {
  attempt: TaskAttempt;
  task: Task;
  result: Record<string, unknown> | undefined;
  replayed: boolean;
}

export interface FailAttemptParams {
  attemptId: string;
  fencingToken: number;
  error: string;
  /** Maximum attempts before the task is escalated to `failed` instead of requeued. Default 3. */
  maxAttempts?: number;
  /** When false, escalates the task immediately to `failed` without automatic retry. Default true. */
  retryable?: boolean;
}

export interface FailAttemptResult {
  attempt: TaskAttempt;
  task: Task;
  replayed: boolean;
}

export interface ExpireStaleLeasesResult {
  expiredAttemptIds: string[];
  requeuedTaskIds: string[];
  failedTaskIds: string[];
}

export type DeadlinePolicy = "warn_only" | "auto_cancel";

export interface SweepOverdueTasksOptions {
  now?: string;
  repositoryId?: string;
  workflowId?: string;
  /** Default: "warn_only" (emits task.deadline_exceeded once per task/deadline without cancelling). */
  policy?: DeadlinePolicy;
  /** Optional recipient agent_id or "all" for an idempotent escalation message. */
  escalateTo?: string;
  /** Sender ID for escalation messages (default "system"). */
  escalateFrom?: string;
}

export interface SweepOverdueTasksResult {
  overdueTaskIds: string[];
  newlyWarnedTaskIds: string[];
  autoCancelledTaskIds: string[];
  escalationMessageIds: string[];
}

export interface RequestTaskApprovalParams {
  taskId: string;
  attemptId: string;
  fencingToken: number;
  summary: string;
  approverAgentId?: string;
  /** Default: 3_600_000 (1 hour) so worker leases stay alive during human/lead review. */
  extendLeaseDurationMs?: number;
  idempotencyKey?: string;
}

export interface RequestTaskApprovalResult {
  task: Task;
  attempt: TaskAttempt;
  replayed: boolean;
}

export interface ApproveTaskParams {
  taskId: string;
  approvedBy: string;
  /** "resume" (default) returns task to running; "complete" finishes the task & unblocks fan-in dependents. */
  mode?: "resume" | "complete";
  note?: string;
  result?: Record<string, unknown>;
  idempotencyKey?: string;
}

export interface ApproveTaskResult {
  task: Task;
  attempt: TaskAttempt | null;
  fanInChanged: Task[];
  replayed: boolean;
}

export interface RejectTaskApprovalParams {
  taskId: string;
  rejectedBy: string;
  reason: string;
  /** "rework" (default) returns to running on current attempt; "requeue" fails attempt -> queued; "cancel" cancels task. */
  disposition?: "rework" | "requeue" | "cancel";
  idempotencyKey?: string;
}

export interface RejectTaskApprovalResult {
  task: Task;
  attempt: TaskAttempt | null;
  fanInChanged: Task[];
  replayed: boolean;
}

export interface CancelTaskParams {
  taskId: string;
  reason?: string;
}

export interface CancelTaskResult {
  task: Task;
  /** Every child task (any depth) that cascaded to `cancelled` alongside it. */
  cancelledChildren: Task[];
  /**
   * Dependent tasks (`Task.dependencies` includes this task) whose status
   * changed as a result — normally to `dead_letter` via `evaluateFanIn`,
   * since a cancelled dependency can never become `completed`.
   */
  fanInChanged: Task[];
}

const DEFAULT_LEASE_DURATION_MS = 30_000;

function addMs(iso: string, ms: number): string {
  return new Date(new Date(iso).getTime() + ms).toISOString();
}

/**
 * The CoordinationEngine implements the concurrency-control invariants
 * documented in the Gitamesh spec on top of any `StorageAdapter`. It
 * contains no storage-engine-specific code; all atomicity guarantees are
 * delegated to `storage.transaction()`.
 */
export class CoordinationEngine {
  constructor(private readonly storage: StorageAdapter) {}

  // -------------------------------------------------------------------------
  claimTask(params: ClaimTaskParams): ClaimTaskResult {
    return this.storage.transaction(() => {
      if (params.idempotencyKey) {
        const cached = this.storage.lookupIdempotentResult<ClaimTaskResult>(
          `claimTask:${params.idempotencyKey}`,
        );
        if (cached) {
          return { ...cached, replayed: true };
        }
      }

      const task = this.storage.getTask(params.taskId);
      if (!task) {
        throw taskNotFound(params.taskId);
      }

      if (task.status !== "pending" && task.status !== "queued") {
        throw taskNotClaimable({
          taskId: task.task_id,
          currentStatus: task.status,
        });
      }

      const activeAttempts = this.storage.getActiveAttemptsForTask(
        task.task_id,
      );
      if (activeAttempts.length > 0) {
        throw taskAlreadyClaimed({
          taskId: task.task_id,
          existingAttemptId: activeAttempts[0]?.attempt_id,
        });
      }

      // A task whose dependencies have not met its join policy is not
      // claimable, whatever its status. Fan-in normally moves such a task
      // pending -> queued only once the policy holds, but nothing stops a
      // caller from claiming a still-`pending` task directly.
      const deps = dependencyState(this.storage, task);
      if (!deps.ready) {
        throw taskDependenciesIncomplete({
          taskId: task.task_id,
          joinPolicy: task.join_policy,
          waitingOn: deps.waitingOn,
        });
      }

      const agent = this.storage.getAgent(params.agentId);
      if (agent) {
        if (
          agent.status === "draining" ||
          agent.status === "offline" ||
          agent.status === "revoked"
        ) {
          throw agentNotAvailable({
            agentId: agent.agent_id,
            status: agent.status,
          });
        }
        if (task.required_capabilities.length > 0) {
          const deviceCaps = this.storage
            .listDevices()
            .filter(
              (d) =>
                d.agent_id === agent.agent_id &&
                (d.status === "online" || d.status === "registered"),
            )
            .flatMap((d) => d.capabilities);
          const effectiveCaps = new Set([...agent.capabilities, ...deviceCaps]);
          const missing = task.required_capabilities.filter(
            (cap) => !effectiveCaps.has(cap),
          );
          if (missing.length > 0) {
            throw agentMissingCapabilities({
              taskId: task.task_id,
              agentId: agent.agent_id,
              missingCapabilities: missing,
            });
          }
        }
      }

      // Canonicalize + validate every required resource key up front. Any
      // invalid key aborts the whole claim before anything is touched.
      const canonicalized = params.requiredResources.map((r) => ({
        ...r,
        resourceKey: validateResourceKey(r.resourceKey),
      }));

      // Check every required resource against active claims in this
      // repository AND against the other resources requested in this same
      // call (so a caller can't sidestep the check by bundling two
      // conflicting requests together). ALL-OR-NOTHING: if any one
      // conflicts, we acquire NONE of them.
      const activeClaims = this.storage.getActiveResourceClaims(
        task.repository_id,
      );

      for (let i = 0; i < canonicalized.length; i += 1) {
        const candidate = canonicalized[i]!;
        for (const existing of activeClaims) {
          if (
            claimsConflict(
              candidate.resourceKey,
              candidate.mode,
              existing.resource_key,
              existing.mode,
            )
          ) {
            throw resourceConflict({
              resourceKey: candidate.resourceKey,
              mode: candidate.mode,
              conflictingResourceKey: existing.resource_key,
            });
          }
        }
        for (let j = 0; j < canonicalized.length; j += 1) {
          if (i === j) continue;
          const other = canonicalized[j]!;
          if (
            claimsConflict(
              candidate.resourceKey,
              candidate.mode,
              other.resourceKey,
              other.mode,
            )
          ) {
            throw resourceConflict({
              resourceKey: candidate.resourceKey,
              mode: candidate.mode,
              conflictingResourceKey: other.resourceKey,
              detail: `Resource "${candidate.resourceKey}" conflicts with another resource requested in the same claim ("${other.resourceKey}").`,
            });
          }
        }
      }

      // All clear — acquire everything.
      const now = this.storage.now();
      const fencingToken = this.storage.nextFencingToken(task.repository_id);
      const attemptNumber =
        this.storage.countAttemptsForTask(task.task_id) + 1;
      const attemptId = this.storage.generateId("attempt");
      const leaseId = this.storage.generateId("lease");
      const expiresAt = addMs(
        now,
        params.leaseDurationMs ?? DEFAULT_LEASE_DURATION_MS,
      );

      const lease: Lease = {
        lease_id: leaseId,
        owner_agent_id: params.agentId,
        attempt_id: attemptId,
        status: "active",
        fencing_token: fencingToken,
        acquired_at: now,
        renewed_at: now,
        expires_at: expiresAt,
        released_at: null,
      };
      this.storage.saveLease(lease);

      // Attempt walks created -> leased -> running within this single
      // claim call (a later milestone's daemon may expose "leased" as an
      // externally observable step; for this engine, claim = immediate
      // hand-off to a running attempt).
      let attempt: TaskAttempt = {
        attempt_id: attemptId,
        task_id: task.task_id,
        agent_id: params.agentId,
        workspace_session_id: params.workspaceSessionId,
        attempt_number: attemptNumber,
        status: "created",
        lease_id: leaseId,
        fencing_token: fencingToken,
        started_at: now,
        heartbeat_at: now,
        expires_at: expiresAt,
        completed_at: null,
        error: null,
      };
      attempt = this.assertAttemptTransition(attempt, "leased");
      attempt = this.assertAttemptTransition(attempt, "running");
      this.storage.saveAttempt(attempt);

      const resourceClaims: ResourceClaim[] = canonicalized.map((r) => {
        const claim: ResourceClaim = {
          resource_claim_id: this.storage.generateId("claim"),
          repository_id: task.repository_id,
          task_id: task.task_id,
          attempt_id: attemptId,
          resource_type: r.resourceType,
          resource_key: r.resourceKey,
          mode: r.mode,
          lease_id: leaseId,
          fencing_token: fencingToken,
          expires_at: expiresAt,
        };
        this.storage.saveResourceClaim(claim);
        return claim;
      });

      let updatedTask = task;
      if (updatedTask.status === "pending") {
        updatedTask = this.assertTaskTransition(updatedTask, "queued");
      }
      updatedTask = this.assertTaskTransition(updatedTask, "claiming");
      updatedTask = this.assertTaskTransition(updatedTask, "running");
      updatedTask = { ...updatedTask, updated_at: now };
      this.storage.saveTask(updatedTask);

      this.storage.appendEvent({
        schema_version: 1,
        event_type: "task.claimed",
        occurred_at: now,
        namespace_id: this.namespaceOf(task),
        repository_id: task.repository_id,
        workflow_id: task.workflow_id,
        task_id: task.task_id,
        attempt_id: attemptId,
        agent_id: params.agentId,
        workspace_session_id: params.workspaceSessionId,
        correlation_id: null,
        causation_id: null,
        idempotency_key: params.idempotencyKey ?? null,
        payload: { fencing_token: fencingToken },
        metadata: {},
      });

      const result: ClaimTaskResult = {
        attempt,
        fencingToken,
        resourceClaims,
        replayed: false,
      };

      if (params.idempotencyKey) {
        this.storage.recordIdempotentResult(
          `claimTask:${params.idempotencyKey}`,
          result,
        );
      }

      return result;
    });
  }

  // -------------------------------------------------------------------------
  heartbeatAttempt(params: HeartbeatParams): HeartbeatResult {
    return this.storage.transaction(() => {
      const attempt = this.storage.getAttempt(params.attemptId);
      if (!attempt) {
        throw attemptNotFound(params.attemptId);
      }

      this.assertFencingTokenCurrent(attempt, params.fencingToken);

      if (attempt.status !== "leased" && attempt.status !== "running") {
        throw staleAttemptToken({
          attemptId: attempt.attempt_id,
          providedToken: params.fencingToken,
          currentToken: attempt.fencing_token,
          detail: `Attempt ${attempt.attempt_id} is in terminal status "${attempt.status}" and cannot be renewed.`,
        });
      }

      const now = this.storage.now();
      const newExpiresAt = addMs(
        now,
        params.leaseDurationMs ?? DEFAULT_LEASE_DURATION_MS,
      );

      const updatedAttempt: TaskAttempt = {
        ...attempt,
        heartbeat_at: now,
        expires_at: newExpiresAt,
      };
      this.storage.saveAttempt(updatedAttempt);

      // Atomic-with-attempt: every resource claim held by this attempt is
      // renewed to the SAME new expiry in the same transaction.
      this.storage.renewResourceClaimsForAttempt(
        attempt.attempt_id,
        newExpiresAt,
      );

      const lease = this.storage.getLeaseByAttempt(attempt.attempt_id);
      if (lease && lease.status === "active") {
        this.storage.saveLease({
          ...lease,
          renewed_at: now,
          expires_at: newExpiresAt,
        });
      }

      const heartbeatTask = this.storage.getTask(attempt.task_id);
      this.storage.appendEvent({
        schema_version: 1,
        event_type: "attempt.heartbeat",
        occurred_at: now,
        namespace_id: heartbeatTask ? this.namespaceOf(heartbeatTask) : "unknown",
        repository_id: heartbeatTask?.repository_id ?? null,
        workflow_id: heartbeatTask?.workflow_id ?? null,
        task_id: attempt.task_id,
        attempt_id: attempt.attempt_id,
        agent_id: attempt.agent_id,
        workspace_session_id: attempt.workspace_session_id,
        correlation_id: null,
        causation_id: null,
        idempotency_key: null,
        payload: { fencing_token: attempt.fencing_token },
        metadata: {},
      });

      const resourceClaims = this.storage.getResourceClaimsForAttempt(
        attempt.attempt_id,
      );

      return { attempt: updatedAttempt, resourceClaims };
    });
  }

  // -------------------------------------------------------------------------
  completeAttempt(params: CompleteAttemptParams): CompleteAttemptResult {
    return this.storage.transaction(() => {
      const attempt = this.storage.getAttempt(params.attemptId);
      if (!attempt) {
        throw attemptNotFound(params.attemptId);
      }

      // Idempotent replay: this exact attempt, already completed, called
      // again with its own (correct) fencing token. Return the stored
      // result rather than re-applying or erroring. Invariant #14.
      if (attempt.status === "completed") {
        if (params.fencingToken !== attempt.fencing_token) {
          throw staleAttemptToken({
            attemptId: attempt.attempt_id,
            providedToken: params.fencingToken,
            currentToken: attempt.fencing_token,
          });
        }
        const cached = this.storage.lookupIdempotentResult<CompleteAttemptResult>(
          `completeAttempt:${attempt.attempt_id}`,
        );
        if (cached) {
          return { ...cached, replayed: true };
        }
        // Should not normally happen (completed implies a cached result
        // was recorded), but fail closed rather than re-mutating state.
        const task = this.storage.getTask(attempt.task_id);
        if (!task) throw taskNotFound(attempt.task_id);
        return {
          attempt,
          task,
          result: params.result,
          replayed: true,
        };
      }

      this.assertFencingTokenCurrent(attempt, params.fencingToken);

      if (attempt.status === "expired") {
        throw staleAttemptToken({
          attemptId: attempt.attempt_id,
          providedToken: params.fencingToken,
          currentToken: attempt.fencing_token,
          detail: `Attempt ${attempt.attempt_id} has expired and cannot be completed.`,
        });
      }

      const updatedAttempt = this.assertAttemptTransition(
        attempt,
        "completed",
      );
      const now = this.storage.now();
      const finalAttempt: TaskAttempt = {
        ...updatedAttempt,
        completed_at: now,
        error: null,
      };
      this.storage.saveAttempt(finalAttempt);

      this.storage.releaseResourceClaimsForAttempt(attempt.attempt_id);

      const lease = this.storage.getLeaseByAttempt(attempt.attempt_id);
      if (lease) {
        this.storage.saveLease({
          ...lease,
          status: "released",
          released_at: now,
        });
      }

      const task = this.storage.getTask(attempt.task_id);
      if (!task) {
        throw taskNotFound(attempt.task_id);
      }
      const updatedTask = this.assertTaskTransition(task, "completed");
      const finalTask: Task = { ...updatedTask, updated_at: now };
      this.storage.saveTask(finalTask);

      // Fan-in: a task completing may satisfy the join_policy of any
      // OTHER task that lists it as a dependency (unblock -> queued for
      // "all"/"any"; see packages/core/src/fan-in.ts for full semantics,
      // including the documented "quorum" no-op).
      const fanInChanged = evaluateFanIn(this.storage, finalTask.task_id, now);

      const completedEvent = this.storage.appendEvent({
        schema_version: 1,
        event_type: "attempt.completed",
        occurred_at: now,
        namespace_id: this.namespaceOf(finalTask),
        repository_id: finalTask.repository_id,
        workflow_id: finalTask.workflow_id,
        task_id: finalTask.task_id,
        attempt_id: attempt.attempt_id,
        agent_id: attempt.agent_id,
        workspace_session_id: attempt.workspace_session_id,
        correlation_id: null,
        causation_id: null,
        idempotency_key: null,
        payload: { result: params.result ?? null },
        metadata: {},
      });
      // Appended after the trigger event so the log reads cause -> effect.
      this.appendFanInEvents(fanInChanged, finalTask.task_id, completedEvent.event_id, now);

      const result: CompleteAttemptResult = {
        attempt: finalAttempt,
        task: finalTask,
        result: params.result,
        replayed: false,
      };
      this.storage.recordIdempotentResult(
        `completeAttempt:${attempt.attempt_id}`,
        result,
      );
      return result;
    });
  }

  // -------------------------------------------------------------------------
  failAttempt(params: FailAttemptParams): FailAttemptResult {
    return this.storage.transaction(() => {
      const attempt = this.storage.getAttempt(params.attemptId);
      if (!attempt) {
        throw attemptNotFound(params.attemptId);
      }

      if (attempt.status === "failed") {
        const cached = this.storage.lookupIdempotentResult<FailAttemptResult>(
          `failAttempt:${attempt.attempt_id}`,
        );
        if (cached) {
          return { ...cached, replayed: true };
        }
      }

      this.assertFencingTokenCurrent(attempt, params.fencingToken);

      if (attempt.status === "expired") {
        throw staleAttemptToken({
          attemptId: attempt.attempt_id,
          providedToken: params.fencingToken,
          currentToken: attempt.fencing_token,
          detail: `Attempt ${attempt.attempt_id} has expired and cannot be failed.`,
        });
      }

      const updatedAttempt = this.assertAttemptTransition(attempt, "failed");
      const now = this.storage.now();
      const finalAttempt: TaskAttempt = {
        ...updatedAttempt,
        completed_at: now,
        error: params.error,
      };
      this.storage.saveAttempt(finalAttempt);

      this.storage.releaseResourceClaimsForAttempt(attempt.attempt_id);

      const lease = this.storage.getLeaseByAttempt(attempt.attempt_id);
      if (lease) {
        this.storage.saveLease({
          ...lease,
          status: "released",
          released_at: now,
        });
      }

      const task = this.storage.getTask(attempt.task_id);
      if (!task) {
        throw taskNotFound(attempt.task_id);
      }

      // TODO(retry-policy): this is a minimal, non-configurable-per-task
      // retry policy (fixed max attempt count). A real retry policy
      // (backoff, per-task overrides, failure-classification-aware
      // retry) is out of scope for this milestone.
      const maxAttempts = params.maxAttempts ?? 3;
      const targetTaskState =
        params.retryable === false || attempt.attempt_number >= maxAttempts
          ? "failed"
          : "queued";
      const updatedTask = this.assertTaskTransition(task, targetTaskState);
      const finalTask: Task = { ...updatedTask, updated_at: now };
      this.storage.saveTask(finalTask);

      // Fan-in: only re-evaluate dependents when this task's own retries
      // are exhausted (it escalated all the way to "failed", not merely
      // requeued to "queued" for another attempt) — that is the point at
      // which it becomes a permanently-unsatisfiable dependency for any
      // "all"/"any" policy depending on it. See packages/core/src/fan-in.ts.
      const fanInChanged =
        targetTaskState === "failed"
          ? evaluateFanIn(this.storage, finalTask.task_id, now)
          : [];

      const failedEvent = this.storage.appendEvent({
        schema_version: 1,
        event_type: "attempt.failed",
        occurred_at: now,
        namespace_id: this.namespaceOf(finalTask),
        repository_id: finalTask.repository_id,
        workflow_id: finalTask.workflow_id,
        task_id: finalTask.task_id,
        attempt_id: attempt.attempt_id,
        agent_id: attempt.agent_id,
        workspace_session_id: attempt.workspace_session_id,
        correlation_id: null,
        causation_id: null,
        idempotency_key: null,
        payload: { error: params.error },
        metadata: {},
      });
      this.appendFanInEvents(fanInChanged, finalTask.task_id, failedEvent.event_id, now);

      const result: FailAttemptResult = {
        attempt: finalAttempt,
        task: finalTask,
        replayed: false,
      };
      this.storage.recordIdempotentResult(
        `failAttempt:${attempt.attempt_id}`,
        result,
      );
      return result;
    });
  }

  // -------------------------------------------------------------------------
  /**
   * Cancels a task and cascades the consequences to its family:
   *
   *  - The task itself: validated via `assertTaskTransition` (reusing the
   *    same `canTransitionTask` state-machine predicate every other
   *    engine method uses — no second, hand-rolled check). Any active
   *    attempt on it is cancelled and its lease/resource claims released,
   *    mirroring exactly the cleanup `apps/daemon/src/routes/tasks.ts`'s
   *    `/v1/tasks/:taskId/cancel` route already performs directly via
   *    storage (that route is out of scope to modify here — see this
   *    method's own doc for the follow-up note).
   *  - Children (`Task.parent_task_id` === this task): cascaded via
   *    `cascadeCancelChildren` (`packages/core/src/cancellation.ts`),
   *    which documents its own scope guard (only `pending`/`blocked`
   *    children auto-cancel; claimed/running children are left alone) and
   *    cascades to arbitrary nesting depth.
   *  - Dependents (`Task.dependencies` includes this task): this task
   *    becoming `cancelled` is one of `evaluateFanIn`'s
   *    `NEVER_COMPLETES_STATES` (`packages/core/src/fan-in.ts`), so
   *    calling `evaluateFanIn` here — the exact same call
   *    `completeAttempt`/`failAttempt` already make — naturally escalates
   *    any dependent whose join policy can no longer be satisfied to
   *    `dead_letter`, with no second parallel mechanism needed.
   *
   * All of the above happens inside one `storage.transaction()`, and one
   * `task.cancelled` event is appended per task that actually changed
   * state (the root and every cascaded child). Every dependent that
   * `evaluateFanIn` escalates gets its own `task.dead_lettered` (or
   * `task.unblocked`) event via `appendFanInEvents`, with `causation_id`
   * pointing at the `task.cancelled` event of the dependency that
   * triggered it.
   */
  cancelTask(params: CancelTaskParams): CancelTaskResult {
    return this.storage.transaction(() => {
      const task = this.storage.getTask(params.taskId);
      if (!task) {
        throw taskNotFound(params.taskId);
      }

      const now = this.storage.now();

      // Cancel any active attempt on the task itself, mirroring the
      // daemon route's existing per-attempt cleanup exactly.
      for (const attempt of this.storage.getActiveAttemptsForTask(
        task.task_id,
      )) {
        if (canTransitionAttempt(attempt.status, "cancelled")) {
          const cancelledAttempt: TaskAttempt = {
            ...attempt,
            status: "cancelled",
            completed_at: now,
            error: params.reason ? `task cancelled: ${params.reason}` : "task cancelled",
          };
          this.storage.saveAttempt(cancelledAttempt);
          this.storage.releaseResourceClaimsForAttempt(attempt.attempt_id);
          const lease = this.storage.getLeaseByAttempt(attempt.attempt_id);
          if (lease) {
            this.storage.saveLease({
              ...lease,
              status: "released",
              released_at: now,
            });
          }
        }
      }

      const updatedTask = this.assertTaskTransition(task, "cancelled");
      const finalTask: Task = { ...updatedTask, updated_at: now };
      this.storage.saveTask(finalTask);
      const rootCancelledEvent = this.appendCancelledEvent(finalTask, now, params.reason);

      // Cascade to children (parent_task_id relation — new logic, not
      // covered by evaluateFanIn, which only understands `dependencies`).
      const cancelledChildren = cascadeCancelChildren(
        this.storage,
        finalTask.task_id,
        finalTask.repository_id,
        now,
      );
      const childCancelledEventIds = new Map<string, string>();
      for (const child of cancelledChildren) {
        childCancelledEventIds.set(
          child.task_id,
          this.appendCancelledEvent(child, now).event_id,
        );
      }

      // Cascade to dependents (dependencies relation — reuse the
      // existing fan-in reducer; `cancelled` is already one of its
      // NEVER_COMPLETES_STATES). Must run once for the root task AND
      // once per cascaded child, since each one is itself a potential
      // dependency of some other task.
      const rootFanIn = evaluateFanIn(this.storage, finalTask.task_id, now);
      this.appendFanInEvents(rootFanIn, finalTask.task_id, rootCancelledEvent.event_id, now);
      let fanInChanged: Task[] = rootFanIn;
      for (const child of cancelledChildren) {
        const childFanIn = evaluateFanIn(this.storage, child.task_id, now);
        this.appendFanInEvents(
          childFanIn,
          child.task_id,
          childCancelledEventIds.get(child.task_id) ?? null,
          now,
        );
        fanInChanged = fanInChanged.concat(childFanIn);
      }

      return { task: finalTask, cancelledChildren, fanInChanged };
    });
  }

  private appendCancelledEvent(task: Task, nowIso: string, reason?: string): EventEnvelope {
    return this.storage.appendEvent({
      schema_version: 1,
      event_type: "task.cancelled",
      occurred_at: nowIso,
      namespace_id: this.namespaceOf(task),
      repository_id: task.repository_id,
      workflow_id: task.workflow_id,
      task_id: task.task_id,
      attempt_id: null,
      agent_id: null,
      workspace_session_id: null,
      correlation_id: null,
      causation_id: null,
      idempotency_key: null,
      payload: reason ? { reason } : {},
      metadata: {},
    });
  }

  /**
   * One event per dependent task whose status `evaluateFanIn` changed:
   * `task.unblocked` (-> `queued`) or `task.dead_lettered` (->
   * `dead_letter`). Without these, fan-in transitions were silent writes
   * and event-stream subscribers (`/v1/events/stream`, the monitor UIs)
   * never learned a task had become claimable.
   */
  private appendFanInEvents(
    changed: Task[],
    triggerTaskId: string,
    causationEventId: string | null,
    nowIso: string,
  ): void {
    for (const dependent of changed) {
      this.storage.appendEvent({
        schema_version: 1,
        event_type:
          dependent.status === "dead_letter" ? "task.dead_lettered" : "task.unblocked",
        occurred_at: nowIso,
        namespace_id: this.namespaceOf(dependent),
        repository_id: dependent.repository_id,
        workflow_id: dependent.workflow_id,
        task_id: dependent.task_id,
        attempt_id: null,
        agent_id: null,
        workspace_session_id: null,
        correlation_id: null,
        causation_id: causationEventId,
        idempotency_key: null,
        payload: {
          status: dependent.status,
          join_policy: dependent.join_policy,
          trigger_task_id: triggerTaskId,
        },
        metadata: {},
      });
    }
  }

  // -------------------------------------------------------------------------
  expireStaleLeases(
    now?: string,
    opts?: { maxAttempts?: number },
  ): ExpireStaleLeasesResult {
    return this.storage.transaction(() => {
      const nowIso = now ?? this.storage.now();
      const maxAttempts = opts?.maxAttempts ?? 3;
      const expired = this.storage.listExpiredAttempts(nowIso);

      const expiredAttemptIds: string[] = [];
      const requeuedTaskIds: string[] = [];
      const failedTaskIds: string[] = [];

      for (const attempt of expired) {
        const updatedAttempt = this.assertAttemptTransition(
          attempt,
          "expired",
        );
        const finalAttempt: TaskAttempt = {
          ...updatedAttempt,
          completed_at: nowIso,
          error: "lease expired",
        };
        this.storage.saveAttempt(finalAttempt);
        expiredAttemptIds.push(attempt.attempt_id);

        this.storage.releaseResourceClaimsForAttempt(attempt.attempt_id);

        const lease = this.storage.getLeaseByAttempt(attempt.attempt_id);
        if (lease) {
          this.storage.saveLease({
            ...lease,
            status: "expired",
            released_at: nowIso,
          });
        }

        const task = this.storage.getTask(attempt.task_id);
        let escalatedToFailed = false;
        if (task) {
          const targetState =
            attempt.attempt_number >= maxAttempts ? "failed" : "queued";
          if (canTransitionTask(task.status, targetState)) {
            const updatedTask = this.assertTaskTransition(task, targetState);
            this.storage.saveTask({ ...updatedTask, updated_at: nowIso });
            if (targetState === "failed") {
              failedTaskIds.push(task.task_id);
              escalatedToFailed = true;
            } else {
              requeuedTaskIds.push(task.task_id);
            }
          }
        }

        const expiredEvent = this.storage.appendEvent({
          schema_version: 1,
          event_type: "attempt.expired",
          occurred_at: nowIso,
          namespace_id: this.namespaceOfTaskId(attempt.task_id),
          repository_id: task?.repository_id ?? null,
          workflow_id: task?.workflow_id ?? null,
          task_id: attempt.task_id,
          attempt_id: attempt.attempt_id,
          agent_id: attempt.agent_id,
          workspace_session_id: attempt.workspace_session_id,
          correlation_id: null,
          causation_id: null,
          idempotency_key: null,
          payload: escalatedToFailed
            ? { escalated_to_failed: true, attempt_number: attempt.attempt_number }
            : {},
          metadata: {},
        });

        if (task && escalatedToFailed) {
          const fanInChanged = evaluateFanIn(this.storage, task.task_id, nowIso);
          this.appendFanInEvents(
            fanInChanged,
            task.task_id,
            expiredEvent.event_id,
            nowIso,
          );
        }
      }

      return { expiredAttemptIds, requeuedTaskIds, failedTaskIds };
    });
  }

  /**
   * Sweeps non-settled tasks whose `deadline_at` has passed (`<= now`).
   *
   * Idempotency: `task.deadline_exceeded` events and optional escalation
   * messages are keyed by `(task_id, deadline_at)` in the durable idempotency
   * store so periodic 5s sweeps emit at most one alert per deadline (while
   * extending `deadline_at` cleanly arms a fresh alert if exceeded again).
   */
  sweepOverdueTasks(options: SweepOverdueTasksOptions = {}): SweepOverdueTasksResult {
    return this.storage.transaction(() => {
      const nowIso = options.now ?? this.storage.now();
      const nowMs = Date.parse(nowIso);
      const policy: DeadlinePolicy = options.policy ?? "warn_only";
      const candidates = this.storage.listTasks({
        repositoryId: options.repositoryId,
      });

      const settled = new Set(["completed", "failed", "cancelled", "dead_letter"]);
      const overdueTaskIds: string[] = [];
      const newlyWarnedTaskIds: string[] = [];
      const autoCancelledTaskIds: string[] = [];
      const escalationMessageIds: string[] = [];

      for (const task of candidates) {
        if (options.workflowId && task.workflow_id !== options.workflowId) continue;
        if (settled.has(task.status)) continue;
        if (!task.deadline_at) continue;
        const deadlineMs = Date.parse(task.deadline_at);
        if (!Number.isFinite(deadlineMs) || deadlineMs > nowMs) continue;

        overdueTaskIds.push(task.task_id);

        const warnKey = `deadline_warned:${task.task_id}:${task.deadline_at}`;
        if (!this.storage.lookupIdempotentResult<boolean>(warnKey)) {
          this.storage.appendEvent({
            schema_version: 1,
            event_type: "task.deadline_exceeded",
            occurred_at: nowIso,
            namespace_id: this.namespaceOf(task),
            repository_id: task.repository_id,
            workflow_id: task.workflow_id,
            task_id: task.task_id,
            attempt_id: null,
            agent_id: null,
            workspace_session_id: null,
            correlation_id: task.task_id,
            causation_id: null,
            idempotency_key: warnKey,
            payload: {
              deadline_at: task.deadline_at,
              status: task.status,
              policy,
            },
            metadata: {},
          });
          this.storage.recordIdempotentResult(warnKey, true);
          newlyWarnedTaskIds.push(task.task_id);
        }

        if (options.escalateTo) {
          const escKey = `deadline_escalated:${task.task_id}:${task.deadline_at}:${options.escalateTo}`;
          if (!this.storage.lookupIdempotentResult<string>(escKey)) {
            const msgId = this.storage.generateId("msg");
            const fromAgent = options.escalateFrom ?? "system";
            const body = `[DEADLINE EXCEEDED] Task ${task.task_id} ("${task.title}") passed deadline ${task.deadline_at} in state "${task.status}" (policy=${policy}).`;
            this.storage.appendMessage({
              message_id: msgId,
              from: fromAgent,
              to: options.escalateTo,
              repository_id: task.repository_id,
              task_id: task.task_id,
              body,
              created_at: nowIso,
              acked_by: [],
            });
            this.storage.appendEvent({
              schema_version: 1,
              event_type: "message.sent",
              occurred_at: nowIso,
              namespace_id: this.namespaceOf(task),
              repository_id: task.repository_id,
              workflow_id: task.workflow_id,
              task_id: task.task_id,
              attempt_id: null,
              agent_id: fromAgent,
              workspace_session_id: null,
              correlation_id: task.task_id,
              causation_id: null,
              idempotency_key: escKey,
              payload: {
                message_id: msgId,
                from: fromAgent,
                to: options.escalateTo,
                reason: "deadline_exceeded",
              },
              metadata: {},
            });
            this.storage.recordIdempotentResult(escKey, msgId);
            escalationMessageIds.push(msgId);
          }
        }

        if (policy === "auto_cancel") {
          this.cancelTask({
            taskId: task.task_id,
            reason: `deadline exceeded (${task.deadline_at})`,
          });
          autoCancelledTaskIds.push(task.task_id);
        }
      }

      return {
        overdueTaskIds,
        newlyWarnedTaskIds,
        autoCancelledTaskIds,
        escalationMessageIds,
      };
    });
  }

  /**
   * Transitions a `running` task into `awaiting_approval` after verifying the
   * caller holds the current fencing token, extending the attempt's lease so
   * human or lead-agent review does not trigger premature lease expiration.
   */
  requestTaskApproval(params: RequestTaskApprovalParams): RequestTaskApprovalResult {
    return this.storage.transaction(() => {
      if (params.idempotencyKey) {
        const cached = this.storage.lookupIdempotentResult<RequestTaskApprovalResult>(
          `requestTaskApproval:${params.idempotencyKey}`,
        );
        if (cached) return { ...cached, replayed: true };
      }

      const task = this.storage.getTask(params.taskId);
      if (!task) throw taskNotFound(params.taskId);
      const attempt = this.storage.getAttempt(params.attemptId);
      if (!attempt || attempt.task_id !== task.task_id) {
        throw attemptNotFound(params.attemptId);
      }

      this.assertFencingTokenCurrent(attempt, params.fencingToken);
      if (attempt.status === "expired") {
        throw staleAttemptToken({
          attemptId: attempt.attempt_id,
          providedToken: params.fencingToken,
          currentToken: attempt.fencing_token,
          detail: `Attempt ${attempt.attempt_id} has expired and cannot request approval.`,
        });
      }

      const updatedTask = this.assertTaskTransition(task, "awaiting_approval");
      const now = this.storage.now();
      const extendMs = params.extendLeaseDurationMs ?? 3_600_000;
      const newExpiresAt = new Date(Date.parse(now) + extendMs).toISOString();

      const updatedAttempt: TaskAttempt = {
        ...attempt,
        heartbeat_at: now,
        expires_at: newExpiresAt,
      };
      this.storage.saveAttempt(updatedAttempt);
      this.storage.renewResourceClaimsForAttempt(attempt.attempt_id, newExpiresAt);

      const lease = this.storage.getLeaseByAttempt(attempt.attempt_id);
      if (lease && lease.status === "active") {
        this.storage.saveLease({
          ...lease,
          renewed_at: now,
          expires_at: newExpiresAt,
        });
      }

      const finalTask: Task = { ...updatedTask, updated_at: now };
      this.storage.saveTask(finalTask);

      this.storage.appendTaskNote({
        note_id: this.storage.generateId("note"),
        task_id: finalTask.task_id,
        agent_id: attempt.agent_id,
        body: `[APPROVAL REQUESTED] ${params.summary}`,
        created_at: now,
      });

      this.storage.appendEvent({
        schema_version: 1,
        event_type: "task.approval_requested",
        occurred_at: now,
        namespace_id: this.namespaceOf(finalTask),
        repository_id: finalTask.repository_id,
        workflow_id: finalTask.workflow_id,
        task_id: finalTask.task_id,
        attempt_id: attempt.attempt_id,
        agent_id: attempt.agent_id,
        workspace_session_id: attempt.workspace_session_id,
        correlation_id: finalTask.task_id,
        causation_id: null,
        idempotency_key: params.idempotencyKey ?? null,
        payload: {
          summary: params.summary,
          fencing_token: attempt.fencing_token,
          approver_agent_id: params.approverAgentId ?? null,
        },
        metadata: {},
      });

      if (params.approverAgentId) {
        const msgId = this.storage.generateId("msg");
        this.storage.appendMessage({
          message_id: msgId,
          from: attempt.agent_id,
          to: params.approverAgentId,
          repository_id: finalTask.repository_id,
          task_id: finalTask.task_id,
          body: `[APPROVAL REQUESTED] Task ${finalTask.task_id} ("${finalTask.title}"): ${params.summary}`,
          created_at: now,
          acked_by: [],
        });
        this.storage.appendEvent({
          schema_version: 1,
          event_type: "message.sent",
          occurred_at: now,
          namespace_id: this.namespaceOf(finalTask),
          repository_id: finalTask.repository_id,
          workflow_id: finalTask.workflow_id,
          task_id: finalTask.task_id,
          attempt_id: attempt.attempt_id,
          agent_id: attempt.agent_id,
          workspace_session_id: attempt.workspace_session_id,
          correlation_id: finalTask.task_id,
          causation_id: null,
          idempotency_key: null,
          payload: { message_id: msgId, to: params.approverAgentId, reason: "approval_requested" },
          metadata: {},
        });
      }

      const out: RequestTaskApprovalResult = {
        task: finalTask,
        attempt: updatedAttempt,
        replayed: false,
      };
      if (params.idempotencyKey) {
        this.storage.recordIdempotentResult(`requestTaskApproval:${params.idempotencyKey}`, out);
      }
      return out;
    });
  }

  /**
   * Approves a task currently in `awaiting_approval`, either resuming execution
   * (`mode: "resume"`) or finalizing completion & fan-in (`mode: "complete"`).
   */
  approveTask(params: ApproveTaskParams): ApproveTaskResult {
    return this.storage.transaction(() => {
      if (params.idempotencyKey) {
        const cached = this.storage.lookupIdempotentResult<ApproveTaskResult>(
          `approveTask:${params.idempotencyKey}`,
        );
        if (cached) return { ...cached, replayed: true };
      }

      const task = this.storage.getTask(params.taskId);
      if (!task) throw taskNotFound(params.taskId);
      const mode = params.mode ?? "resume";
      if (task.status !== "awaiting_approval") {
        throw invalidStateTransition({
          entity: "Task",
          entityId: task.task_id,
          from: task.status,
          to: mode === "complete" ? "completed" : "running",
          detail: `Task ${task.task_id} is "${task.status}", not "awaiting_approval".`,
        });
      }

      const now = this.storage.now();
      const activeAttempt =
        this.storage.listActiveAttempts().find((a) => a.task_id === task.task_id) ?? null;

      let finalTask: Task;
      let finalAttempt: TaskAttempt | null = activeAttempt;
      let fanInChanged: Task[] = [];

      if (mode === "complete") {
        if (activeAttempt) {
          const completedAttempt: TaskAttempt = {
            ...this.assertAttemptTransition(activeAttempt, "completed"),
            completed_at: now,
            error: null,
          };
          this.storage.saveAttempt(completedAttempt);
          this.storage.releaseResourceClaimsForAttempt(activeAttempt.attempt_id);
          const lease = this.storage.getLeaseByAttempt(activeAttempt.attempt_id);
          if (lease) {
            this.storage.saveLease({
              ...lease,
              status: "released",
              released_at: now,
            });
          }
          finalAttempt = completedAttempt;
        }
        finalTask = {
          ...this.assertTaskTransition(task, "completed"),
          updated_at: now,
        };
        this.storage.saveTask(finalTask);
        fanInChanged = evaluateFanIn(this.storage, finalTask.task_id, now);
      } else {
        finalTask = {
          ...this.assertTaskTransition(task, "running"),
          updated_at: now,
        };
        this.storage.saveTask(finalTask);
      }

      this.storage.appendTaskNote({
        note_id: this.storage.generateId("note"),
        task_id: finalTask.task_id,
        agent_id: params.approvedBy,
        body: `[APPROVED (${mode.toUpperCase()})]${params.note ? ` ${params.note}` : ""}`,
        created_at: now,
      });

      const approvedEvent = this.storage.appendEvent({
        schema_version: 1,
        event_type: "task.approved",
        occurred_at: now,
        namespace_id: this.namespaceOf(finalTask),
        repository_id: finalTask.repository_id,
        workflow_id: finalTask.workflow_id,
        task_id: finalTask.task_id,
        attempt_id: finalAttempt?.attempt_id ?? null,
        agent_id: params.approvedBy,
        workspace_session_id: finalAttempt?.workspace_session_id ?? null,
        correlation_id: finalTask.task_id,
        causation_id: null,
        idempotency_key: params.idempotencyKey ?? null,
        payload: {
          approved_by: params.approvedBy,
          mode,
          note: params.note ?? null,
          result: params.result ?? null,
        },
        metadata: {},
      });

      if (mode === "complete") {
        if (finalAttempt) {
          this.storage.appendEvent({
            schema_version: 1,
            event_type: "attempt.completed",
            occurred_at: now,
            namespace_id: this.namespaceOf(finalTask),
            repository_id: finalTask.repository_id,
            workflow_id: finalTask.workflow_id,
            task_id: finalTask.task_id,
            attempt_id: finalAttempt.attempt_id,
            agent_id: finalAttempt.agent_id,
            workspace_session_id: finalAttempt.workspace_session_id,
            correlation_id: finalTask.task_id,
            causation_id: approvedEvent.event_id,
            idempotency_key: null,
            payload: { result: params.result ?? null, approved_by: params.approvedBy },
            metadata: {},
          });
        }
        this.appendFanInEvents(fanInChanged, finalTask.task_id, approvedEvent.event_id, now);
      }

      const out: ApproveTaskResult = {
        task: finalTask,
        attempt: finalAttempt,
        fanInChanged,
        replayed: false,
      };
      if (params.idempotencyKey) {
        this.storage.recordIdempotentResult(`approveTask:${params.idempotencyKey}`, out);
      }
      return out;
    });
  }

  /**
   * Rejects a task currently in `awaiting_approval` with `"rework"` (keep active
   * attempt & return to `"running"`), `"requeue"` (release attempt & return to
   * `"queued"`), or `"cancel"` (cancel task + cascade).
   */
  rejectTaskApproval(params: RejectTaskApprovalParams): RejectTaskApprovalResult {
    return this.storage.transaction(() => {
      if (params.idempotencyKey) {
        const cached = this.storage.lookupIdempotentResult<RejectTaskApprovalResult>(
          `rejectTaskApproval:${params.idempotencyKey}`,
        );
        if (cached) return { ...cached, replayed: true };
      }

      const task = this.storage.getTask(params.taskId);
      if (!task) throw taskNotFound(params.taskId);
      const disposition = params.disposition ?? "rework";
      if (task.status !== "awaiting_approval") {
        throw invalidStateTransition({
          entity: "Task",
          entityId: task.task_id,
          from: task.status,
          to: disposition === "cancel" ? "cancelled" : disposition === "requeue" ? "queued" : "running",
          detail: `Task ${task.task_id} is "${task.status}", not "awaiting_approval".`,
        });
      }

      const now = this.storage.now();
      const activeAttempt =
        this.storage.listActiveAttempts().find((a) => a.task_id === task.task_id) ?? null;

      this.storage.appendTaskNote({
        note_id: this.storage.generateId("note"),
        task_id: task.task_id,
        agent_id: params.rejectedBy,
        body: `[APPROVAL REJECTED (${disposition.toUpperCase()})] ${params.reason}`,
        created_at: now,
      });

      let finalTask: Task;
      let finalAttempt: TaskAttempt | null = activeAttempt;
      let fanInChanged: Task[] = [];

      if (disposition === "cancel") {
        const cancelled = this.cancelTask({
          taskId: task.task_id,
          reason: `approval rejected by ${params.rejectedBy}: ${params.reason}`,
        });
        finalTask = cancelled.task;
        fanInChanged = cancelled.fanInChanged;
        finalAttempt = activeAttempt ? (this.storage.getAttempt(activeAttempt.attempt_id) ?? null) : null;
      } else if (disposition === "requeue") {
        if (activeAttempt) {
          const failedAttempt: TaskAttempt = {
            ...this.assertAttemptTransition(activeAttempt, "failed"),
            completed_at: now,
            error: `approval rejected: ${params.reason}`,
          };
          this.storage.saveAttempt(failedAttempt);
          this.storage.releaseResourceClaimsForAttempt(activeAttempt.attempt_id);
          const lease = this.storage.getLeaseByAttempt(activeAttempt.attempt_id);
          if (lease) {
            this.storage.saveLease({
              ...lease,
              status: "released",
              released_at: now,
            });
          }
          finalAttempt = failedAttempt;
        }
        finalTask = {
          ...this.assertTaskTransition(task, "queued"),
          updated_at: now,
        };
        this.storage.saveTask(finalTask);
      } else {
        finalTask = {
          ...this.assertTaskTransition(task, "running"),
          updated_at: now,
        };
        this.storage.saveTask(finalTask);
      }

      this.storage.appendEvent({
        schema_version: 1,
        event_type: "task.approval_rejected",
        occurred_at: now,
        namespace_id: this.namespaceOf(finalTask),
        repository_id: finalTask.repository_id,
        workflow_id: finalTask.workflow_id,
        task_id: finalTask.task_id,
        attempt_id: finalAttempt?.attempt_id ?? null,
        agent_id: params.rejectedBy,
        workspace_session_id: finalAttempt?.workspace_session_id ?? null,
        correlation_id: finalTask.task_id,
        causation_id: null,
        idempotency_key: params.idempotencyKey ?? null,
        payload: {
          rejected_by: params.rejectedBy,
          reason: params.reason,
          disposition,
        },
        metadata: {},
      });

      const out: RejectTaskApprovalResult = {
        task: finalTask,
        attempt: finalAttempt,
        fanInChanged,
        replayed: false,
      };
      if (params.idempotencyKey) {
        this.storage.recordIdempotentResult(`rejectTaskApproval:${params.idempotencyKey}`, out);
      }
      return out;
    });
  }

  // -------------------------------------------------------------------------
  // Internal helpers
  // -------------------------------------------------------------------------

  private assertFencingTokenCurrent(
    attempt: TaskAttempt,
    providedToken: number,
  ): void {
    if (attempt.fencing_token !== providedToken) {
      throw staleAttemptToken({
        attemptId: attempt.attempt_id,
        providedToken,
        currentToken: attempt.fencing_token,
      });
    }
  }

  private assertAttemptTransition(
    attempt: TaskAttempt,
    to: TaskAttempt["status"],
  ): TaskAttempt {
    if (!canTransitionAttempt(attempt.status, to)) {
      throw invalidStateTransition({
        entity: "TaskAttempt",
        entityId: attempt.attempt_id,
        from: attempt.status,
        to,
      });
    }
    return { ...attempt, status: to };
  }

  private assertTaskTransition(task: Task, to: Task["status"]): Task {
    if (!canTransitionTask(task.status, to)) {
      throw invalidStateTransition({
        entity: "Task",
        entityId: task.task_id,
        from: task.status,
        to,
      });
    }
    return { ...task, status: to };
  }

  private namespaceOf(task: Task): string {
    // Tasks don't carry namespace_id directly (it lives on Repository/
    // Agent); for event-envelope purposes we scope by repository_id,
    // which is sufficient for this milestone's single-tenant-per-repo
    // assumption. A later milestone threads namespace_id through
    // explicitly once multi-tenancy lands in the daemon.
    return task.repository_id;
  }

  private namespaceOfTaskId(taskId: string): string {
    const task = this.storage.getTask(taskId);
    return task ? task.repository_id : "unknown";
  }

  // -------------------------------------------------------------------------
  // Integration candidate queue
  // -------------------------------------------------------------------------

  enqueueIntegration(params: {
    repositoryId: string;
    taskId: string;
    sourceBranch: string;
    targetBranch: string;
    notes?: string;
    changedPaths?: string[];
    idempotencyKey?: string;
  }): { candidate: IntegrationCandidate; replayed: boolean } {
    return this.storage.transaction(() => {
      if (params.idempotencyKey) {
        const cached = this.storage.lookupIdempotentResult<{
          candidate: IntegrationCandidate;
          replayed: boolean;
        }>(`enqueueIntegration:${params.idempotencyKey}`);
        if (cached) {
          return { ...cached, replayed: true };
        }
      }

      const task = this.storage.getTask(params.taskId);
      if (!task) {
        throw taskNotFound(params.taskId);
      }
      if (task.repository_id !== params.repositoryId) {
        throw invalidStateTransition({
          entity: "IntegrationCandidate",
          entityId: params.taskId,
          from: "none",
          to: "queued",
          detail: `Task ${params.taskId} belongs to repository ${task.repository_id}, not ${params.repositoryId}.`,
        });
      }

      const now = this.storage.now();
      const candidate: IntegrationCandidate = {
        integration_id: this.storage.generateId("integ"),
        repository_id: params.repositoryId,
        task_id: params.taskId,
        source_branch: params.sourceBranch,
        target_branch: params.targetBranch,
        status: "queued",
        claimed_by_agent_id: null,
        notes: params.notes ?? "",
        changed_paths: params.changedPaths ?? [],
        conflict_reason: null,
        created_at: now,
        updated_at: now,
        completed_at: null,
      };
      this.storage.saveIntegrationCandidate(candidate);
      this.storage.appendEvent({
        schema_version: 1,
        event_type: "integration.enqueued",
        occurred_at: now,
        namespace_id: candidate.repository_id,
        repository_id: candidate.repository_id,
        workflow_id: task.workflow_id,
        task_id: candidate.task_id,
        attempt_id: null,
        agent_id: null,
        workspace_session_id: null,
        correlation_id: null,
        causation_id: null,
        idempotency_key: params.idempotencyKey ?? null,
        payload: {
          integration_id: candidate.integration_id,
          source_branch: candidate.source_branch,
          target_branch: candidate.target_branch,
        },
        metadata: {},
      });

      const result = { candidate, replayed: false };
      if (params.idempotencyKey) {
        this.storage.recordIdempotentResult(
          `enqueueIntegration:${params.idempotencyKey}`,
          result,
        );
      }
      return result;
    });
  }

  claimIntegration(params: {
    integrationId: string;
    agentId: string;
  }): { candidate: IntegrationCandidate } {
    return this.storage.transaction(() => {
      const candidate = this.storage.getIntegrationCandidate(params.integrationId);
      if (!candidate) {
        throw integrationNotFound(params.integrationId);
      }

      const activeOnTarget = this.storage
        .listIntegrationCandidates({ repositoryId: candidate.repository_id })
        .find(
          (other) =>
            other.integration_id !== candidate.integration_id &&
            other.target_branch === candidate.target_branch &&
            (other.status === "claimed" || other.status === "verifying"),
        );
      if (activeOnTarget) {
        throw integrationConflict({
          integrationId: candidate.integration_id,
          repositoryId: candidate.repository_id,
          targetBranch: candidate.target_branch,
          conflictingIntegrationId: activeOnTarget.integration_id,
        });
      }

      const updated = this.assertIntegrationTransition(candidate, "claimed");
      const now = this.storage.now();
      const saved: IntegrationCandidate = {
        ...updated,
        claimed_by_agent_id: params.agentId,
        updated_at: now,
      };
      this.storage.saveIntegrationCandidate(saved);
      this.storage.appendEvent({
        schema_version: 1,
        event_type: "integration.claimed",
        occurred_at: now,
        namespace_id: saved.repository_id,
        repository_id: saved.repository_id,
        workflow_id: null,
        task_id: saved.task_id,
        attempt_id: null,
        agent_id: params.agentId,
        workspace_session_id: null,
        correlation_id: null,
        causation_id: null,
        idempotency_key: null,
        payload: {
          integration_id: saved.integration_id,
          target_branch: saved.target_branch,
        },
        metadata: {},
      });
      return { candidate: saved };
    });
  }

  verifyIntegration(params: {
    integrationId: string;
    outcome: "ready" | "conflicted" | "stale" | "failed";
    changedPaths?: string[];
    conflictReason?: string | null;
  }): { candidate: IntegrationCandidate } {
    return this.storage.transaction(() => {
      const candidate = this.storage.getIntegrationCandidate(params.integrationId);
      if (!candidate) {
        throw integrationNotFound(params.integrationId);
      }

      const changedPaths = params.changedPaths ?? candidate.changed_paths;
      let finalOutcome: "ready" | "conflicted" | "stale" | "failed" = params.outcome;
      let conflictReason = params.conflictReason ?? null;

      if (finalOutcome === "ready" && changedPaths.length > 0) {
        const overlappingReady = this.storage
          .listIntegrationCandidates({
            repositoryId: candidate.repository_id,
            status: "ready",
          })
          .find(
            (other) =>
              other.integration_id !== candidate.integration_id &&
              other.target_branch === candidate.target_branch &&
              other.changed_paths.some((p) => changedPaths.includes(p)),
          );
        if (overlappingReady) {
          finalOutcome = "conflicted";
          conflictReason =
            conflictReason ??
            `Overlapping changed_paths with ready integration ${overlappingReady.integration_id}`;
        }
      }

      let current = candidate;
      if (current.status === "queued" && (finalOutcome === "ready" || finalOutcome === "conflicted")) {
        current = this.assertIntegrationTransition(current, "claimed");
      }
      if (current.status === "claimed" && finalOutcome !== "stale") {
        current = this.assertIntegrationTransition(current, "verifying");
      }
      current = this.assertIntegrationTransition(current, finalOutcome);

      const now = this.storage.now();
      const saved: IntegrationCandidate = {
        ...current,
        changed_paths: changedPaths,
        conflict_reason: finalOutcome === "conflicted" || finalOutcome === "failed" ? conflictReason : null,
        updated_at: now,
      };
      this.storage.saveIntegrationCandidate(saved);
      this.storage.appendEvent({
        schema_version: 1,
        event_type: "integration.verified",
        occurred_at: now,
        namespace_id: saved.repository_id,
        repository_id: saved.repository_id,
        workflow_id: null,
        task_id: saved.task_id,
        attempt_id: null,
        agent_id: saved.claimed_by_agent_id,
        workspace_session_id: null,
        correlation_id: null,
        causation_id: null,
        idempotency_key: null,
        payload: {
          integration_id: saved.integration_id,
          status: saved.status,
          changed_paths: saved.changed_paths,
          conflict_reason: saved.conflict_reason,
        },
        metadata: {},
      });
      return { candidate: saved };
    });
  }

  resolveIntegration(params: {
    integrationId: string;
    resolution: "integrated" | "rejected" | "queued";
    reason?: string;
  }): { candidate: IntegrationCandidate; invalidatedIds: string[] } {
    return this.storage.transaction(() => {
      const candidate = this.storage.getIntegrationCandidate(params.integrationId);
      if (!candidate) {
        throw integrationNotFound(params.integrationId);
      }

      const updated = this.assertIntegrationTransition(candidate, params.resolution);
      const now = this.storage.now();
      const isTerminal =
        params.resolution === "integrated" || params.resolution === "rejected";
      const saved: IntegrationCandidate = {
        ...updated,
        claimed_by_agent_id:
          params.resolution === "queued" ? null : candidate.claimed_by_agent_id,
        conflict_reason:
          params.resolution === "rejected"
            ? (params.reason ?? candidate.conflict_reason)
            : params.resolution === "queued"
              ? null
              : candidate.conflict_reason,
        updated_at: now,
        completed_at: isTerminal ? now : null,
      };
      this.storage.saveIntegrationCandidate(saved);

      const invalidatedIds: string[] = [];
      if (params.resolution === "integrated") {
        const siblings = this.storage.listIntegrationCandidates({
          repositoryId: saved.repository_id,
          status: "ready",
        });
        for (const other of siblings) {
          if (other.integration_id === saved.integration_id) continue;
          if (other.target_branch !== saved.target_branch) continue;
          const overlaps =
            saved.changed_paths.length === 0 ||
            other.changed_paths.length === 0 ||
            other.changed_paths.some((p) => saved.changed_paths.includes(p));
          if (overlaps && canTransitionIntegration(other.status, "stale")) {
            const staled: IntegrationCandidate = {
              ...other,
              status: "stale",
              conflict_reason: `Superseded by integrated candidate ${saved.integration_id}`,
              updated_at: now,
            };
            this.storage.saveIntegrationCandidate(staled);
            invalidatedIds.push(other.integration_id);
            this.storage.appendEvent({
              schema_version: 1,
              event_type: "integration.invalidated",
              occurred_at: now,
              namespace_id: staled.repository_id,
              repository_id: staled.repository_id,
              workflow_id: null,
              task_id: staled.task_id,
              attempt_id: null,
              agent_id: null,
              workspace_session_id: null,
              correlation_id: null,
              causation_id: null,
              idempotency_key: null,
              payload: {
                integration_id: staled.integration_id,
                superseded_by: saved.integration_id,
              },
              metadata: {},
            });
          }
        }
      }

      this.storage.appendEvent({
        schema_version: 1,
        event_type: "integration.resolved",
        occurred_at: now,
        namespace_id: saved.repository_id,
        repository_id: saved.repository_id,
        workflow_id: null,
        task_id: saved.task_id,
        attempt_id: null,
        agent_id: saved.claimed_by_agent_id,
        workspace_session_id: null,
        correlation_id: null,
        causation_id: null,
        idempotency_key: null,
        payload: {
          integration_id: saved.integration_id,
          resolution: params.resolution,
          reason: params.reason ?? null,
          invalidated_ids: invalidatedIds,
        },
        metadata: {},
      });

      return { candidate: saved, invalidatedIds };
    });
  }

  requeueTask(params: {
    taskId: string;
    requeuedBy?: string | null;
    reason?: string;
    priority?: number;
    deadlineAt?: string | null;
    forceTerminal?: boolean;
    idempotencyKey?: string;
  }): {
    task: Task;
    previousStatus: TaskState;
    revivedDependents: Task[];
    replayed: boolean;
  } {
    return this.storage.transaction(() => {
      if (params.idempotencyKey) {
        const cached = this.storage.lookupIdempotentResult<{
          task: Task;
          previousStatus: TaskState;
          revivedDependents: Task[];
          replayed: boolean;
        }>(`requeueTask:${params.idempotencyKey}`);
        if (cached) return { ...cached, replayed: true };
      }

      const task = this.storage.getTask(params.taskId);
      if (!task) throw taskNotFound(params.taskId);

      const previousStatus = task.status;
      if (previousStatus === "failed" || previousStatus === "blocked") {
        this.assertTaskTransition(task, "queued");
      } else if (
        (previousStatus === "cancelled" || previousStatus === "dead_letter") &&
        params.forceTerminal
      ) {
        // Explicit operator rescue of cancelled/dead_letter task without altering TASK_TRANSITIONS.
      } else {
        throw invalidStateTransition({
          entity: "Task",
          entityId: task.task_id,
          from: previousStatus,
          to: "queued",
          detail:
            previousStatus === "cancelled" || previousStatus === "dead_letter"
              ? `Task ${task.task_id} is in terminal state "${previousStatus}"; pass force_terminal=true to rescue it.`
              : `Task ${task.task_id} cannot be requeued from state "${previousStatus}".`,
        });
      }

      // Defensive guard: never requeue if an active attempt somehow exists.
      if (this.storage.getActiveAttemptsForTask(task.task_id).length > 0) {
        throw invalidStateTransition({
          entity: "Task",
          entityId: task.task_id,
          from: previousStatus,
          to: "queued",
          detail: `Task ${task.task_id} still has an active attempt.`,
        });
      }

      const now = this.storage.now();
      const updated: Task = {
        ...task,
        status: "queued",
        ...(params.priority !== undefined ? { priority: params.priority } : {}),
        ...(params.deadlineAt !== undefined ? { deadline_at: params.deadlineAt } : {}),
        updated_at: now,
      };
      this.storage.saveTask(updated);

      const changes: Record<string, { old: unknown; new: unknown }> = {
        status: { old: previousStatus, new: "queued" },
      };
      if (params.priority !== undefined && params.priority !== task.priority) {
        changes.priority = { old: task.priority, new: params.priority };
      }
      if (params.deadlineAt !== undefined && params.deadlineAt !== task.deadline_at) {
        changes.deadline_at = { old: task.deadline_at, new: params.deadlineAt };
      }
      this.storage.appendTaskRevision({
        revision_id: this.storage.generateId("rev"),
        task_id: updated.task_id,
        changed_by: params.requeuedBy ?? null,
        changed_at: now,
        changes,
      });

      if (params.reason) {
        this.storage.appendTaskNote({
          note_id: this.storage.generateId("note"),
          task_id: updated.task_id,
          agent_id: params.requeuedBy ?? "operator",
          body: `[REQUEUED from ${previousStatus}] ${params.reason}`,
          created_at: now,
        });
      }

      this.storage.appendEvent({
        schema_version: 1,
        event_type: "task.requeued",
        occurred_at: now,
        namespace_id: this.namespaceOf(updated),
        repository_id: updated.repository_id,
        workflow_id: updated.workflow_id,
        task_id: updated.task_id,
        attempt_id: null,
        agent_id: params.requeuedBy ?? null,
        workspace_session_id: null,
        correlation_id: updated.task_id,
        causation_id: null,
        idempotency_key: params.idempotencyKey ?? null,
        payload: {
          previous_status: previousStatus,
          reason: params.reason ?? null,
          force_terminal: Boolean(params.forceTerminal),
        },
        metadata: {},
      });

      // Revive transitive dependents that were escalated to `dead_letter` solely
      // because of upstream dependency failure (attempt count === 0) and whose
      // dependencies are now potentially satisfiable again.
      const revivedDependents: Task[] = [];
      const neverCompletes = new Set<TaskState>(["failed", "cancelled", "dead_letter"]);
      let progress = true;
      while (progress) {
        progress = false;
        for (const candidate of this.storage.listTasks({
          repositoryId: updated.repository_id,
        })) {
          if (candidate.status !== "dead_letter") continue;
          if (candidate.dependencies.length === 0) continue;
          if (this.storage.countAttemptsForTask(candidate.task_id) > 0) continue;

          const depStatuses = candidate.dependencies.map(
            (depId) => this.storage.getTask(depId)?.status,
          );
          const hasUnrecoverable = depStatuses.some(
            (s) => s !== undefined && neverCompletes.has(s),
          );
          const allDone =
            depStatuses.length > 0 && depStatuses.every((s) => s === "completed");
          const anyDone = depStatuses.some((s) => s === "completed");

          let canRevive = false;
          let targetState: TaskState = "pending";
          if (candidate.join_policy === "all") {
            if (!hasUnrecoverable) {
              canRevive = true;
              targetState = allDone ? "queued" : "pending";
            }
          } else if (candidate.join_policy === "any") {
            const allDead = depStatuses.every(
              (s) => s !== undefined && neverCompletes.has(s),
            );
            if (!allDead) {
              canRevive = true;
              targetState = anyDone ? "queued" : "pending";
            }
          } else if (
            candidate.join_policy === "quorum" &&
            typeof candidate.quorum_count === "number" &&
            candidate.quorum_count > 0
          ) {
            const deadCount = depStatuses.filter(
              (s) => s !== undefined && neverCompletes.has(s),
            ).length;
            if (depStatuses.length - deadCount >= candidate.quorum_count) {
              const completedCount = depStatuses.filter((s) => s === "completed").length;
              canRevive = true;
              targetState =
                completedCount >= candidate.quorum_count ? "queued" : "pending";
            }
          }

          if (canRevive) {
            const revived: Task = {
              ...candidate,
              status: targetState,
              updated_at: now,
            };
            this.storage.saveTask(revived);
            revivedDependents.push(revived);
            this.storage.appendEvent({
              schema_version: 1,
              event_type: "task.revived",
              occurred_at: now,
              namespace_id: this.namespaceOf(revived),
              repository_id: revived.repository_id,
              workflow_id: revived.workflow_id,
              task_id: revived.task_id,
              attempt_id: null,
              agent_id: params.requeuedBy ?? null,
              workspace_session_id: null,
              correlation_id: updated.task_id,
              causation_id: null,
              idempotency_key: null,
              payload: {
                revived_by_task_id: updated.task_id,
                new_status: targetState,
              },
              metadata: {},
            });
            progress = true;
          }
        }
      }

      const out = {
        task: updated,
        previousStatus,
        revivedDependents,
        replayed: false,
      };
      if (params.idempotencyKey) {
        this.storage.recordIdempotentResult(`requeueTask:${params.idempotencyKey}`, out);
      }
      return out;
    });
  }

  retryFailedTasks(params: {
    repositoryId?: string;
    authorizedRepositoryIds?: string[];
    workflowId?: string;
    includeCancelled?: boolean;
    includeDeadLetter?: boolean;
    requeuedBy?: string | null;
    reason?: string;
    limit?: number;
    dryRun?: boolean;
    idempotencyKey?: string;
  }): {
    dry_run: boolean;
    matched_count: number;
    requeued_count: number;
    tasks: Task[];
    replayed: boolean;
  } {
    return this.storage.transaction(() => {
      if (!params.dryRun && params.idempotencyKey) {
        const cached = this.storage.lookupIdempotentResult<{
          dry_run: boolean;
          matched_count: number;
          requeued_count: number;
          tasks: Task[];
          replayed: boolean;
        }>(`retryFailedTasks:${params.idempotencyKey}`);
        if (cached) return { ...cached, replayed: true };
      }

      const authSet = params.authorizedRepositoryIds
        ? new Set(params.authorizedRepositoryIds)
        : null;
      const eligibleStatuses = new Set<TaskState>(["failed"]);
      if (params.includeCancelled) eligibleStatuses.add("cancelled");
      if (params.includeDeadLetter) eligibleStatuses.add("dead_letter");

      const candidates = this.storage
        .listTasks({ repositoryId: params.repositoryId })
        .filter((t) => {
          if (authSet && !authSet.has(t.repository_id)) return false;
          if (params.workflowId && t.workflow_id !== params.workflowId) return false;
          return eligibleStatuses.has(t.status);
        })
        .sort((a, b) => {
          if (b.priority !== a.priority) return b.priority - a.priority;
          return a.created_at.localeCompare(b.created_at);
        })
        .slice(0, Math.max(1, Math.min(500, params.limit ?? 100)));

      if (params.dryRun) {
        return {
          dry_run: true,
          matched_count: candidates.length,
          requeued_count: 0,
          tasks: candidates,
          replayed: false,
        };
      }

      const requeued: Task[] = [];
      for (const candidate of candidates) {
        const res = this.requeueTask({
          taskId: candidate.task_id,
          requeuedBy: params.requeuedBy ?? null,
          reason: params.reason ?? "Bulk workflow retry-failed",
          forceTerminal:
            candidate.status === "cancelled" || candidate.status === "dead_letter",
        });
        requeued.push(res.task);
      }

      const out = {
        dry_run: false,
        matched_count: candidates.length,
        requeued_count: requeued.length,
        tasks: requeued,
        replayed: false,
      };
      if (params.idempotencyKey) {
        this.storage.recordIdempotentResult(`retryFailedTasks:${params.idempotencyKey}`, out);
      }
      return out;
    });
  }

  handoffTask(params: {
    taskId: string;
    fromAgentId: string;
    toAgentId: string;
    summary: string;
    nextSteps?: string[];
    attemptId?: string;
    fencingToken?: number;
    releaseLocks?: boolean;
    branch?: string | null;
    baseSha?: string | null;
    idempotencyKey?: string;
  }): {
    task: Task;
    yielded_attempt_id: string | null;
    released_lock_ids: string[];
    note: TaskNote;
    message: Message;
    replayed: boolean;
  } {
    return this.storage.transaction(() => {
      if (params.idempotencyKey) {
        const cached = this.storage.lookupIdempotentResult<{
          task: Task;
          yielded_attempt_id: string | null;
          released_lock_ids: string[];
          note: TaskNote;
          message: Message;
        }>(`handoffTask:${params.idempotencyKey}`);
        if (cached) {
          return { ...cached, replayed: true };
        }
      }

      const task = this.storage.getTask(params.taskId);
      if (!task) throw taskNotFound(params.taskId);
      if (isTerminalTaskState(task.status)) {
        throw invalidStateTransition({
          entity: "Task",
          entityId: task.task_id,
          from: task.status,
          to: "queued",
          detail: `Cannot hand off settled task ${task.task_id} (status=${task.status}).`,
        });
      }

      const now = this.storage.now();
      const activeAttempts = this.storage.getActiveAttemptsForTask(task.task_id);
      let yieldedAttemptId: string | null = null;

      if (activeAttempts.length > 0) {
        const active = activeAttempts[0]!;
        if (params.attemptId && params.attemptId !== active.attempt_id) {
          throw attemptNotFound(params.attemptId);
        }
        if (params.fencingToken !== undefined && params.fencingToken !== active.fencing_token) {
          throw staleAttemptToken({
            attemptId: active.attempt_id,
            providedToken: params.fencingToken,
            currentToken: active.fencing_token,
          });
        }
        if (active.agent_id !== params.fromAgentId) {
          throw invalidStateTransition({
            entity: "Task",
            entityId: task.task_id,
            from: task.status,
            to: "queued",
            detail: `Task ${task.task_id} is currently leased by ${active.agent_id}, not ${params.fromAgentId}.`,
          });
        }

        const cancelledAttempt: TaskAttempt = {
          ...active,
          status: "cancelled",
          completed_at: now,
          error: `Handed off from ${params.fromAgentId} to ${params.toAgentId}`,
        };
        this.storage.saveAttempt(cancelledAttempt);

        const lease = this.storage.getLeaseByAttempt(active.attempt_id);
        if (lease && lease.status === "active") {
          this.storage.saveLease({
            ...lease,
            status: "released",
            released_at: now,
          });
        }
        this.storage.releaseResourceClaimsForAttempt(active.attempt_id);
        yieldedAttemptId = active.attempt_id;
      } else if (params.attemptId) {
        throw attemptNotFound(params.attemptId);
      }

      const releaseLocks = params.releaseLocks ?? true;
      const releasedLockIds: string[] = [];
      if (releaseLocks) {
        const otherActiveAttemptsInRepo = this.storage
          .listActiveAttempts()
          .some((a) => {
            if (a.agent_id !== params.fromAgentId) return false;
            const t = this.storage.getTask(a.task_id);
            return t?.repository_id === task.repository_id;
          });

        for (const lock of this.storage.listUnreleasedPathLocks(task.repository_id)) {
          if (lock.released_at !== null) continue;
          if (lock.agent_id !== params.fromAgentId) continue;
          const matchesTask = lock.task_id === task.task_id;
          const matchesTasklessRepoLock =
            lock.task_id === null && !otherActiveAttemptsInRepo;
          if (!matchesTask && !matchesTasklessRepoLock) continue;

          this.storage.savePathLock({
            ...lock,
            released_at: now,
          });
          releasedLockIds.push(lock.lock_id);
          this.storage.appendEvent({
            schema_version: 1,
            event_type: "lock.released",
            occurred_at: now,
            namespace_id: this.namespaceOf(task),
            repository_id: task.repository_id,
            workflow_id: task.workflow_id,
            task_id: task.task_id,
            attempt_id: yieldedAttemptId,
            agent_id: params.fromAgentId,
            workspace_session_id: null,
            correlation_id: task.task_id,
            causation_id: null,
            idempotency_key: null,
            payload: {
              lock_id: lock.lock_id,
              paths: lock.paths,
              reason: `handoff_to:${params.toAgentId}`,
            },
            metadata: {},
          });
        }
      }

      const depReady = dependencyState(this.storage, task).ready;
      const nextStatus: TaskState = depReady ? "queued" : "blocked";
      const updatedTask: Task = {
        ...task,
        status: nextStatus,
        ...(params.branch !== undefined ? { branch: params.branch } : {}),
        ...(params.baseSha !== undefined ? { base_sha: params.baseSha } : {}),
        updated_at: now,
      };
      this.storage.saveTask(updatedTask);

      const changes: Record<string, { old: unknown; new: unknown }> = {};
      if (updatedTask.status !== task.status) {
        changes.status = { old: task.status, new: updatedTask.status };
      }
      if (params.branch !== undefined && params.branch !== task.branch) {
        changes.branch = { old: task.branch, new: params.branch };
      }
      if (params.baseSha !== undefined && params.baseSha !== task.base_sha) {
        changes.base_sha = { old: task.base_sha, new: params.baseSha };
      }
      if (Object.keys(changes).length > 0) {
        this.storage.appendTaskRevision({
          revision_id: this.storage.generateId("rev"),
          task_id: updatedTask.task_id,
          changed_by: params.fromAgentId,
          changed_at: now,
          changes,
        });
      }

      const nextStepsBlock =
        params.nextSteps && params.nextSteps.length > 0
          ? `\nNext steps:\n${params.nextSteps.map((s, idx) => `${idx + 1}. ${s}`).join("\n")}`
          : "";
      const handoffBody = `[HANDOFF ${params.fromAgentId} -> ${params.toAgentId}] ${params.summary.trim()}${nextStepsBlock}`;

      const note: TaskNote = {
        note_id: this.storage.generateId("note"),
        task_id: updatedTask.task_id,
        agent_id: params.fromAgentId,
        body: handoffBody,
        created_at: now,
      };
      this.storage.appendTaskNote(note);

      const message: Message = {
        message_id: this.storage.generateId("msg"),
        from: params.fromAgentId,
        to: params.toAgentId,
        repository_id: updatedTask.repository_id,
        task_id: updatedTask.task_id,
        body: handoffBody,
        created_at: now,
        acked_by: [],
      };
      this.storage.appendMessage(message);
      this.storage.appendEvent({
        schema_version: 1,
        event_type: "message.sent",
        occurred_at: now,
        namespace_id: this.namespaceOf(updatedTask),
        repository_id: updatedTask.repository_id,
        workflow_id: updatedTask.workflow_id,
        task_id: updatedTask.task_id,
        attempt_id: yieldedAttemptId,
        agent_id: params.fromAgentId,
        workspace_session_id: null,
        correlation_id: updatedTask.task_id,
        causation_id: null,
        idempotency_key: null,
        payload: {
          message_id: message.message_id,
          from: message.from,
          to: message.to,
          handoff: true,
        },
        metadata: {},
      });

      this.storage.appendEvent({
        schema_version: 1,
        event_type: "task.handed_off",
        occurred_at: now,
        namespace_id: this.namespaceOf(updatedTask),
        repository_id: updatedTask.repository_id,
        workflow_id: updatedTask.workflow_id,
        task_id: updatedTask.task_id,
        attempt_id: yieldedAttemptId,
        agent_id: params.fromAgentId,
        workspace_session_id: null,
        correlation_id: updatedTask.task_id,
        causation_id: null,
        idempotency_key: params.idempotencyKey ?? null,
        payload: {
          from_agent_id: params.fromAgentId,
          to_agent_id: params.toAgentId,
          yielded_attempt_id: yieldedAttemptId,
          released_lock_ids: releasedLockIds,
          next_steps: params.nextSteps ?? [],
        },
        metadata: {},
      });

      const coreOut = {
        task: updatedTask,
        yielded_attempt_id: yieldedAttemptId,
        released_lock_ids: releasedLockIds,
        note,
        message,
      };
      if (params.idempotencyKey) {
        this.storage.recordIdempotentResult(`handoffTask:${params.idempotencyKey}`, coreOut);
      }
      return { ...coreOut, replayed: false };
    });
  }

  private assertIntegrationTransition(
    candidate: IntegrationCandidate,
    to: IntegrationState,
  ): IntegrationCandidate {
    if (!canTransitionIntegration(candidate.status, to)) {
      throw invalidStateTransition({
        entity: "IntegrationCandidate",
        entityId: candidate.integration_id,
        from: candidate.status,
        to,
      });
    }
    return { ...candidate, status: to };
  }
}
