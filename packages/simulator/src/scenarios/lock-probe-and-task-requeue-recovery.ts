import {
  auditStorageIntegrity,
  canonicalizePathGlob,
  instantiateWorkflowBlueprint,
  pathGlobsOverlap,
  searchMeshEntities,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 16: Advisory path-lock conflict probing, force-release recovery,
 * fatal task failure -> downstream `dead_letter` escalation -> `requeueTask`
 * transitive `dead_letter -> pending` revival -> DAG completion, and
 * cross-mesh search verification.
 */
export const lockProbeAndTaskRequeueRecoveryScenario: Scenario = {
  name: "lock-probe-and-task-requeue-recovery",
  title: "Path-lock overlap probe, force-release & DAG task-requeue revival",
  description:
    "Exercises glob overlap conflict probing, wedged lock recovery, fatal upstream failure escalating downstream tasks to dead_letter, requeueTask transitive revival, and cross-mesh search.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const repositoryId = "repo_sim_requeue";
    const workflowId = "wf_sim_requeue";
    const fixedNow = "2026-11-10T01:00:00.000Z";
    const expiresFuture = "2026-11-10T02:00:00.000Z";
    const chainDepth = randInt(ctx.rng, 2, 3);

    ctx.storage.saveRepository({
      repository_id: repositoryId,
      namespace_id: "default",
      display_name: "Sim Requeue Repo",
      git_common_dir: "/tmp/sim-requeue/.git",
      default_branch: "main",
      created_at: fixedNow,
      metadata: {},
    });

    ctx.storage.saveAgent({
      agent_id: "sim-wedged-holder",
      namespace_id: "default",
      display_name: "Wedged Holder",
      runtime: "claude-code",
      version: "0.1.0",
      capabilities: ["code"],
      status: "online",
      last_heartbeat_at: fixedNow,
      metadata: {},
    });
    ctx.storage.saveAgent({
      agent_id: "sim-recovery-worker",
      namespace_id: "default",
      display_name: "Recovery Worker",
      runtime: "antigravity",
      version: "0.1.0",
      capabilities: ["code"],
      status: "online",
      last_heartbeat_at: fixedNow,
      metadata: {},
    });

    // 1. Acquire path lock on packages/core/src and probe overlap on child file
    const heldGlob = canonicalizePathGlob("packages/core/src");
    const probeGlob = canonicalizePathGlob("packages/core/src/engine.ts");
    ctx.storage.savePathLock({
      lock_id: "lock_sim_wedged_1",
      repository_id: repositoryId,
      agent_id: "sim-wedged-holder",
      task_id: null,
      paths: [heldGlob],
      acquired_at: fixedNow,
      heartbeat_at: fixedNow,
      expires_at: expiresFuture,
      released_at: null,
    });

    const activeBeforeRelease = ctx.storage
      .listUnreleasedPathLocks(repositoryId)
      .filter((l) => l.released_at === null && l.expires_at > fixedNow);
    const detectedConflict = activeBeforeRelease.some((l) =>
      l.paths.some((p) => pathGlobsOverlap(probeGlob, p)),
    );

    record({
      action: "probePathLockConflict",
      actorAgentId: "sim-recovery-worker",
      taskId: "lock:packages/core/src",
      outcome: detectedConflict ? "ok" : "error",
      detail: `conflict=${detectedConflict} on ${probeGlob}`,
    });

    // Force-release wedged lock and verify conflict clears
    const existingLock = ctx.storage.getPathLock("lock_sim_wedged_1")!;
    ctx.storage.savePathLock({ ...existingLock, released_at: fixedNow });
    const conflictAfterForceRelease = ctx.storage
      .listUnreleasedPathLocks(repositoryId)
      .filter((l) => l.released_at === null && l.expires_at > fixedNow)
      .some((l) => l.paths.some((p) => pathGlobsOverlap(probeGlob, p)));

    record({
      action: "forceReleasePathLock",
      actorAgentId: "sim-operator",
      taskId: "lock:packages/core/src",
      outcome: !conflictAfterForceRelease ? "ok" : "error",
      detail: `conflictAfterForceRelease=${conflictAfterForceRelease}`,
    });

    // 2. Instantiate N-step sequential DAG: step_1 -> step_2 (-> step_3)
    const steps = [];
    for (let i = 1; i <= chainDepth; i += 1) {
      steps.push({
        key: `step_${i}`,
        title: `Pipeline Stage ${i} Quorum Token`,
        priority: 100 - i * 10,
        ...(i > 1 ? { depends_on_keys: [`step_${i - 1}`] } : {}),
      });
    }
    const bp = instantiateWorkflowBlueprint(ctx.storage, {
      workflowId,
      repositoryId,
      name: "Sequential Recovery Pipeline",
      steps,
    });

    // 3. Claim step_1 and fail with retryable=false -> step_1="failed", step_2="dead_letter"
    const step1Id = bp.step_task_ids.step_1!;
    const step2Id = bp.step_task_ids.step_2!;
    const claim1 = ctx.engine.claimTask({
      taskId: step1Id,
      agentId: "sim-recovery-worker",
      workspaceSessionId: "ws_sim_rec",
      leaseDurationMs: 60_000,
      requiredResources: [],
    });
    ctx.engine.failAttempt({
      attemptId: claim1.attempt.attempt_id,
      fencingToken: claim1.fencingToken,
      error: "fatal upstream outage",
      retryable: false,
    });

    const step1Failed = ctx.storage.getTask(step1Id)?.status === "failed";
    const step2DeadLettered = ctx.storage.getTask(step2Id)?.status === "dead_letter";
    record({
      action: "failAttempt(retryable=false)",
      actorAgentId: "sim-recovery-worker",
      taskId: "step:step_1",
      outcome: step1Failed && step2DeadLettered ? "ok" : "error",
      detail: `step_1=${ctx.storage.getTask(step1Id)?.status}, step_2=${ctx.storage.getTask(step2Id)?.status}`,
    });

    // 4. Requeue step_1 -> step_1="queued" AND step_2 automatically revived to "pending"!
    const req = ctx.engine.requeueTask({
      taskId: step1Id,
      requeuedBy: "sim-recovery-worker",
      reason: "Upstream outage resolved",
    });
    const revivedStep2 = ctx.storage.getTask(step2Id)?.status === "pending";
    record({
      action: "requeueTask(step_1)",
      actorAgentId: "sim-recovery-worker",
      taskId: "step:step_1",
      outcome: req.task.status === "queued" && revivedStep2 ? "ok" : "error",
      detail: `revivedDependents=${req.revivedDependents.length}, step_2=${ctx.storage.getTask(step2Id)?.status}`,
    });

    // 5. Walk all stages to completion!
    for (let i = 1; i <= chainDepth; i += 1) {
      const tid = bp.step_task_ids[`step_${i}`]!;
      const cl = ctx.engine.claimTask({
        taskId: tid,
        agentId: "sim-recovery-worker",
        workspaceSessionId: "ws_sim_rec",
        leaseDurationMs: 60_000,
        requiredResources: [],
      });
      ctx.engine.completeAttempt({
        attemptId: cl.attempt.attempt_id,
        fencingToken: cl.fencingToken,
        result: { stage: i },
      });
    }

    const finalStageId = bp.step_task_ids[`step_${chainDepth}`]!;
    const allCompleted = ctx.storage.getTask(finalStageId)?.status === "completed";

    // 6. Verify unified search finds tasks + requeue audit note
    const searchRes = searchMeshEntities(ctx.storage, {
      query: "Upstream outage resolved",
      repositoryId,
    });
    const searchFoundNote = searchRes.counts_by_type.notes === 1;

    const integrity = auditStorageIntegrity(ctx.storage);
    const passed =
      detectedConflict &&
      !conflictAfterForceRelease &&
      step1Failed &&
      step2DeadLettered &&
      revivedStep2 &&
      allCompleted &&
      searchFoundNote &&
      integrity.healthy;

    record({
      action: "verifyPipelineAndIntegrity",
      actorAgentId: "sim-recovery-worker",
      taskId: "pipeline:complete",
      outcome: passed ? "ok" : "error",
      detail: `stages=${chainDepth}, allCompleted=${allCompleted}, noteHits=${searchRes.counts_by_type.notes}, healthy=${integrity.healthy}`,
    });

    return {
      name: "lock-probe-and-task-requeue-recovery",
      title: "Path-lock overlap probe, force-release & DAG task-requeue revival",
      status: passed ? "pass" : "fail",
      reason: passed
        ? `Verified glob conflict probe + force-release, fatal failure dead_letter escalation, requeueTask transitive revival across ${chainDepth}-stage DAG, search recall, and 0 integrity violations.`
        : `Invariant failure: conflict=${detectedConflict}, cleared=${!conflictAfterForceRelease}, failed=${step1Failed}, deadLetter=${step2DeadLettered}, revived=${revivedStep2}, completed=${allCompleted}, search=${searchFoundNote}, healthy=${integrity.healthy}.`,
      timeline: entries,
    };
  },
};
