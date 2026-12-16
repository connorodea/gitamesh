import { randInt } from "../prng.js";
import { buildSimTask } from "../fixtures.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 14: human / lead-agent approval gates (`awaiting_approval`).
 *
 * Exercises:
 *  1. Stale fencing token rejection on `requestTaskApproval` (zombie worker cannot
 *     park a superseded attempt in `awaiting_approval`).
 *  2. `running -> awaiting_approval` + PRNG-selected `rework` loops
 *     (`awaiting_approval -> running -> awaiting_approval`).
 *  3. `requeue` rejection disposition (`awaiting_approval -> queued`) followed by
 *     rescue worker claim with strictly higher `fencing_token`.
 *  4. Final `approveTask({ mode: "complete" })` (`awaiting_approval -> completed`)
 *     releasing leases/claims and automatically unblocking a downstream dependent
 *     task (`pending -> queued`) via `evaluateFanIn`.
 */
export const approvalGateLifecycleScenario: Scenario = {
  name: "approval-gate-lifecycle",
  title: "Approval gate rework, requeue, fencing guard & fan-in unblock",
  description:
    "Exercises running -> awaiting_approval fencing guards, PRNG-sized rework rounds, requeue rejection to a fresh worker attempt, and final complete-mode approval unblocking downstream dependents.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const repositoryId = "repo_approval_gate";
    const workflowId = "wf_approval_gate";
    const reworkRounds = randInt(ctx.rng, 1, 2);

    const gatedTask = buildSimTask({
      taskId: "task_gated_migration",
      repositoryId,
      workflowId,
      title: "Production schema migration requiring sign-off",
    });
    const downstreamTask = buildSimTask({
      taskId: "task_post_migration_deploy",
      repositoryId,
      workflowId,
      title: "Deploy service after migration approval",
      dependencies: [gatedTask.task_id],
      joinPolicy: "all",
    });
    ctx.storage.saveTask(gatedTask);
    ctx.storage.saveTask(downstreamTask);

    // Worker 1 claims gatedTask, then crashes/expires; Worker 2 claims with higher token.
    const zombieClaim = ctx.engine.claimTask({
      taskId: gatedTask.task_id,
      agentId: "sim-approval-worker-1",
      workspaceSessionId: "ws-approval-1",
      requiredResources: [
        { resourceType: "path", resourceKey: "db/migrations/001.sql", mode: "write" },
      ],
    });
    const staleAttempt = ctx.storage.getAttempt(zombieClaim.attempt.attempt_id)!;
    ctx.storage.saveAttempt({ ...staleAttempt, expires_at: "1999-01-01T00:00:00.000Z" });
    ctx.engine.expireStaleLeases("2000-01-01T00:00:00.000Z");

    const activeClaim = ctx.engine.claimTask({
      taskId: gatedTask.task_id,
      agentId: "sim-approval-worker-2",
      workspaceSessionId: "ws-approval-2",
      requiredResources: [
        { resourceType: "path", resourceKey: "db/migrations/001.sql", mode: "write" },
      ],
    });

    // Zombie worker tries to request approval with stale fencing token -> MUST fail!
    let zombieBlocked = false;
    try {
      ctx.engine.requestTaskApproval({
        taskId: gatedTask.task_id,
        attemptId: zombieClaim.attempt.attempt_id,
        fencingToken: zombieClaim.fencingToken,
        summary: "zombie approval request",
      });
    } catch {
      zombieBlocked = true;
    }
    record({
      action: "requestTaskApproval(stale-zombie)",
      actorAgentId: "sim-approval-worker-1",
      taskId: gatedTask.task_id,
      outcome: zombieBlocked ? "error" : "ok",
      detail: zombieBlocked
        ? "stale fencing token rejected before entering awaiting_approval"
        : "UNEXPECTED: stale zombie entered awaiting_approval",
    });

    // PRNG-selected rework rounds on Worker 2
    for (let r = 1; r <= reworkRounds; r += 1) {
      ctx.engine.requestTaskApproval({
        taskId: gatedTask.task_id,
        attemptId: activeClaim.attempt.attempt_id,
        fencingToken: activeClaim.fencingToken,
        summary: `Draft #${r} ready for review`,
        approverAgentId: "sim-lead-reviewer",
      });
      record({
        action: "requestTaskApproval",
        actorAgentId: "sim-approval-worker-2",
        taskId: gatedTask.task_id,
        outcome: "ok",
        detail: `round ${r}/${reworkRounds}: task entered awaiting_approval`,
      });

      const rejected = ctx.engine.rejectTaskApproval({
        taskId: gatedTask.task_id,
        rejectedBy: "sim-lead-reviewer",
        reason: `Add rollback index check (round ${r})`,
        disposition: "rework",
      });
      record({
        action: "rejectTaskApproval(rework)",
        actorAgentId: "sim-lead-reviewer",
        taskId: gatedTask.task_id,
        outcome: "info",
        detail: `round ${r}/${reworkRounds}: returned to status=${rejected.task.status}`,
      });
    }

    // Request approval again, then reject with disposition="requeue" -> Worker 3 takes over!
    ctx.engine.requestTaskApproval({
      taskId: gatedTask.task_id,
      attemptId: activeClaim.attempt.attempt_id,
      fencingToken: activeClaim.fencingToken,
      summary: "Ready for specialist handoff",
    });
    const requeued = ctx.engine.rejectTaskApproval({
      taskId: gatedTask.task_id,
      rejectedBy: "sim-lead-reviewer",
      reason: "Reassign to DBA specialist worker",
      disposition: "requeue",
    });
    record({
      action: "rejectTaskApproval(requeue)",
      actorAgentId: "sim-lead-reviewer",
      taskId: gatedTask.task_id,
      outcome: "info",
      detail: `requeued task status=${requeued.task.status}; prior claims released`,
    });

    const specialistClaim = ctx.engine.claimTask({
      taskId: gatedTask.task_id,
      agentId: "sim-approval-worker-3",
      workspaceSessionId: "ws-approval-3",
      requiredResources: [
        { resourceType: "path", resourceKey: "db/migrations/001.sql", mode: "write" },
      ],
    });
    const fencingMonotonic = specialistClaim.fencingToken > activeClaim.fencingToken;

    ctx.engine.requestTaskApproval({
      taskId: gatedTask.task_id,
      attemptId: specialistClaim.attempt.attempt_id,
      fencingToken: specialistClaim.fencingToken,
      summary: "Final migration verified with rollback test",
      approverAgentId: "sim-lead-reviewer",
    });

    const approved = ctx.engine.approveTask({
      taskId: gatedTask.task_id,
      approvedBy: "sim-lead-reviewer",
      mode: "complete",
      note: "LGTM — ship migration",
      result: { migration_applied: true },
    });

    const downstreamAfter = ctx.storage.getTask(downstreamTask.task_id);
    const activeClaimsRemaining = ctx.storage.getActiveResourceClaims(repositoryId);

    record({
      action: "approveTask(complete)",
      actorAgentId: "sim-lead-reviewer",
      taskId: gatedTask.task_id,
      outcome: "ok",
      detail: `task=${approved.task.status}, downstream=${downstreamAfter?.status}, active_claims=${activeClaimsRemaining.length}`,
    });

    const passed =
      zombieBlocked &&
      requeued.task.status === "queued" &&
      fencingMonotonic &&
      approved.task.status === "completed" &&
      downstreamAfter?.status === "queued" &&
      activeClaimsRemaining.length === 0;

    return {
      name: "approval-gate-lifecycle",
      title: "Approval gate rework, requeue, fencing guard & fan-in unblock",
      status: passed ? "pass" : "fail",
      reason: passed
        ? `Verified stale-token rejection, ${reworkRounds} rework round(s), requeue handoff with strictly higher fencing token, and complete-mode approval releasing claims + unblocking downstream fan-in.`
        : `Invariant mismatch: zombieBlocked=${zombieBlocked}, fencingMonotonic=${fencingMonotonic}, finalStatus=${approved.task.status}, downstream=${downstreamAfter?.status}, claims=${activeClaimsRemaining.length}.`,
      timeline: entries,
    };
  },
};
