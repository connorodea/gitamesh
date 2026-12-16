import { GitameshError } from "@gitamesh/protocol";
import { buildSimTask } from "../fixtures.js";
import { describeError } from "./error-detail.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 9: conflicting integration candidates.
 *
 * Exercises `CoordinationEngine`'s `IntegrationCandidate` queue invariants:
 *   1. Mutual exclusion while claiming/verifying against the same
 *      `(repository_id, target_branch)` (`409 integration-conflict`).
 *   2. Overlapping `changed_paths` conflict detection when a second candidate
 *      attempts to verify `"ready"` against an already-`"ready"` candidate
 *      touching the same file (`status -> "conflicted"`).
 *   3. Sibling `"ready"` candidate invalidation (`ready -> stale`) when an
 *      earlier candidate integrates onto the shared target branch.
 */
export const integrationCandidatesSkippedScenario: Scenario = {
  name: "integration-candidates-skipped",
  title: "Conflicting integration candidates",
  description:
    "Verifies target-branch claim serialization, overlapping changed_paths conflict detection, and sibling invalidation on integration.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const repositoryId = "repo_integ_sim";

    const taskA = buildSimTask({
      taskId: "task_integ_a",
      repositoryId,
      workflowId: "wf_integ",
      title: "Feature A",
    });
    const taskB = buildSimTask({
      taskId: "task_integ_b",
      repositoryId,
      workflowId: "wf_integ",
      title: "Feature B (overlapping file)",
    });
    const taskC = buildSimTask({
      taskId: "task_integ_c",
      repositoryId,
      workflowId: "wf_integ",
      title: "Feature C (disjoint file, then superseded)",
    });
    ctx.storage.saveTask(taskA);
    ctx.storage.saveTask(taskB);
    ctx.storage.saveTask(taskC);

    const { candidate: candA } = ctx.engine.enqueueIntegration({
      repositoryId,
      taskId: taskA.task_id,
      sourceBranch: "feat/a",
      targetBranch: "main",
      changedPaths: ["src/shared.ts", "src/a.ts"],
    });
    const { candidate: candB } = ctx.engine.enqueueIntegration({
      repositoryId,
      taskId: taskB.task_id,
      sourceBranch: "feat/b",
      targetBranch: "main",
      changedPaths: ["src/shared.ts", "src/b.ts"],
    });
    const { candidate: candC } = ctx.engine.enqueueIntegration({
      repositoryId,
      taskId: taskC.task_id,
      sourceBranch: "feat/c",
      targetBranch: "main",
      changedPaths: [],
    });

    // 1. Claim A, then verify B cannot claim simultaneously on "main"
    ctx.engine.claimIntegration({ integrationId: candA.integration_id, agentId: "sim-agent-1" });
    record({
      action: "claimIntegration (A)",
      actorAgentId: "sim-agent-1",
      taskId: taskA.task_id,
      outcome: "ok",
      detail: "claimed feat/a targeting main",
    });

    let concurrentClaimBlocked = false;
    try {
      ctx.engine.claimIntegration({ integrationId: candB.integration_id, agentId: "sim-agent-2" });
      record({
        action: "claimIntegration (B while A claimed)",
        actorAgentId: "sim-agent-2",
        taskId: taskB.task_id,
        outcome: "error",
        detail: "UNEXPECTED: concurrent claim on same target_branch succeeded",
      });
    } catch (err) {
      if (err instanceof GitameshError && err.status === 409) {
        concurrentClaimBlocked = true;
        record({
          action: "claimIntegration (B while A claimed)",
          actorAgentId: "sim-agent-2",
          taskId: taskB.task_id,
          outcome: "ok",
          detail: `correctly serialized with 409 (${err.type})`,
        });
      } else {
        record({
          action: "claimIntegration (B while A claimed)",
          outcome: "error",
          detail: describeError(err),
        });
      }
    }

    // 2. Verify A -> ready (frees claim lock on main), then verify B -> auto-conflicted due to src/shared.ts overlap!
    const verifiedA = ctx.engine.verifyIntegration({
      integrationId: candA.integration_id,
      outcome: "ready",
    });
    const verifiedB = ctx.engine.verifyIntegration({
      integrationId: candB.integration_id,
      outcome: "ready",
    });
    record({
      action: "verifyIntegration (A ready, B overlapping)",
      outcome: "info",
      detail: `A=${verifiedA.candidate.status}, B=${verifiedB.candidate.status} (shared path src/shared.ts)`,
    });

    // 3. Verify C -> ready (empty changed_paths), then integrate A -> C invalidated to stale!
    ctx.engine.verifyIntegration({
      integrationId: candC.integration_id,
      outcome: "ready",
    });
    const resolvedA = ctx.engine.resolveIntegration({
      integrationId: candA.integration_id,
      resolution: "integrated",
    });
    const cAfter = ctx.storage.getIntegrationCandidate(candC.integration_id);
    record({
      action: "resolveIntegration (A integrated)",
      outcome: "ok",
      detail: `A=${resolvedA.candidate.status}, invalidatedCount=${resolvedA.invalidatedIds.length}, C=${cAfter?.status}`,
    });

    const pass =
      concurrentClaimBlocked &&
      verifiedA.candidate.status === "ready" &&
      verifiedB.candidate.status === "conflicted" &&
      resolvedA.candidate.status === "integrated" &&
      resolvedA.invalidatedIds.includes(candC.integration_id) &&
      cAfter?.status === "stale";

    return {
      name: "integration-candidates-skipped",
      title: "Conflicting integration candidates",
      status: pass ? "pass" : "fail",
      reason: pass
        ? "Verified target-branch claim mutual exclusion (409), overlapping changed_paths auto-conflict detection, and sibling ready -> stale invalidation on integration."
        : `concurrentClaimBlocked=${concurrentClaimBlocked}, A=${verifiedA.candidate.status}, B=${verifiedB.candidate.status}, C=${cAfter?.status}`,
      timeline: entries,
    };
  },
};
