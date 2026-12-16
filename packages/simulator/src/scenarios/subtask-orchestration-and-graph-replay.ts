import {
  GraphAnalyticsEngine,
  collectSubtaskResults,
  dispatchSubtasks,
} from "@gitamesh/core";
import { pick, randInt } from "../prng.js";
import { buildSimTask } from "../fixtures.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 13: async subtask orchestration + property-graph crash-replay.
 *
 * Exercises two Wave 4/5 subsystems together against real SQLite storage:
 *  1. `dispatchSubtasks` + worker claim/fail-retry/complete + straggler
 *     `cancelTask` + `collectSubtaskResults` fan-in aggregation.
 *  2. `GraphAnalyticsEngine` cursor-checkpointed projection across a
 *     simulated mid-projection crash (`beforeCheckpoint` throw), clean
 *     replay, and `rebuildGraph()` equivalence + temporal handoff-loop
 *     detection.
 *
 * Determinism note: timeline entries deliberately reference fixed parent
 * IDs and deterministic child indices/counts rather than `storage.generateId`
 * strings so two in-process runs with the same PRNG seed produce identical
 * timelines.
 */
export const subtaskOrchestrationAndGraphReplayScenario: Scenario = {
  name: "subtask-orchestration-and-graph-replay",
  title: "Async subtask fan-out/fan-in and graph projector crash-replay",
  description:
    "Dispatches PRNG-sized child subtasks under a parent, exercises retry + straggler cancellation + collectSubtaskResults, then verifies GraphAnalyticsEngine rollback on mid-checkpoint crash and exact equivalence between incremental replay and rebuildGraph().",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const repositoryId = "repo_orch_graph";
    const workflowId = "wf_orch_graph";

    // PRNG-selected subtask count in [3, 5] so different seeds exercise
    // different fan-out widths while staying fast for 100-seed fuzzing.
    const subtaskCount = randInt(ctx.rng, 3, 5);
    const workerIds = ["sim-orch-worker-1", "sim-orch-worker-2", "sim-orch-worker-3"];

    for (const workerId of workerIds) {
      ctx.storage.saveAgent({
        agent_id: workerId,
        namespace_id: "default",
        display_name: workerId,
        runtime: "simulator",
        version: "0.1.0",
        capabilities: ["typescript"],
        status: "online",
        last_heartbeat_at: "2026-01-01T00:00:00.000Z",
        metadata: {},
      });
    }

    const parentTask = buildSimTask({
      taskId: "task_orch_parent",
      repositoryId,
      workflowId,
      title: "Parent orchestrator task",
    });
    ctx.storage.saveTask(parentTask);

    const specs = Array.from({ length: subtaskCount }, (_, i) => ({
      title: `Subtask shard #${i}`,
      priority: 50 + i,
    }));

    const dispatched = ctx.storage.transaction(() =>
      dispatchSubtasks(ctx.storage, {
        parentTaskId: parentTask.task_id,
        subtasks: specs,
        idempotencyKey: "sim-orch-dispatch-1",
      }),
    );

    record({
      action: "dispatchSubtasks",
      actorAgentId: workerIds[0]!,
      taskId: parentTask.task_id,
      outcome: "ok",
      detail: `dispatched ${dispatched.subtasks.length} child subtasks`,
    });

    const initialSummary = collectSubtaskResults(ctx.storage, parentTask.task_id);
    const initialRunningOk =
      initialSummary.total === subtaskCount &&
      !initialSummary.all_settled &&
      initialSummary.outcome === "running";

    // Child 0: worker 1 claims and fails transiently; worker 2 reclaims and completes.
    const child0 = dispatched.subtasks[0]!;
    const firstClaim0 = ctx.engine.claimTask({
      taskId: child0.task_id,
      agentId: workerIds[0]!,
      workspaceSessionId: `ws-${workerIds[0]!}`,
      requiredResources: [],
    });
    ctx.engine.failAttempt({
      attemptId: firstClaim0.attempt.attempt_id,
      fencingToken: firstClaim0.fencingToken,
      error: "transient rate limit on shard 0",
      maxAttempts: 2,
    });
    record({
      action: "failAttempt(retryable)",
      actorAgentId: workerIds[0]!,
      taskId: parentTask.task_id,
      outcome: "info",
      detail: "shard #0 failed attempt 1 and requeued for retry",
    });

    const rescueClaim0 = ctx.engine.claimTask({
      taskId: child0.task_id,
      agentId: workerIds[1]!,
      workspaceSessionId: `ws-${workerIds[1]!}`,
      requiredResources: [],
    });
    ctx.engine.completeAttempt({
      attemptId: rescueClaim0.attempt.attempt_id,
      fencingToken: rescueClaim0.fencingToken,
      result: { shard: 0, recovered: true },
    });
    record({
      action: "completeAttempt(rescued)",
      actorAgentId: workerIds[1]!,
      taskId: parentTask.task_id,
      outcome: "ok",
      detail: "shard #0 completed on attempt 2",
    });

    // Middle children 1 .. subtaskCount - 2: complete normally.
    for (let i = 1; i < subtaskCount - 1; i += 1) {
      const child = dispatched.subtasks[i]!;
      const chosenWorker = pick(ctx.rng, workerIds);
      const claim = ctx.engine.claimTask({
        taskId: child.task_id,
        agentId: chosenWorker,
        workspaceSessionId: `ws-${chosenWorker}`,
        requiredResources: [],
      });
      ctx.engine.completeAttempt({
        attemptId: claim.attempt.attempt_id,
        fencingToken: claim.fencingToken,
        result: { shard: i, recovered: false },
      });
      record({
        action: "completeAttempt",
        actorAgentId: chosenWorker,
        taskId: parentTask.task_id,
        outcome: "ok",
        detail: `shard #${i} completed`,
      });
    }

    // Last child: claimed by straggler, then cancelled by orchestrator.
    const straggler = dispatched.subtasks[subtaskCount - 1]!;
    ctx.engine.claimTask({
      taskId: straggler.task_id,
      agentId: workerIds[2]!,
      workspaceSessionId: `ws-${workerIds[2]!}`,
      requiredResources: [],
    });
    ctx.engine.cancelTask({
      taskId: straggler.task_id,
      reason: "quorum satisfied; cancelling straggler shard",
    });
    record({
      action: "cancelTask(straggler)",
      actorAgentId: workerIds[0]!,
      taskId: parentTask.task_id,
      outcome: "ok",
      detail: `straggler shard #${subtaskCount - 1} cancelled cleanly`,
    });

    const finalSummary = collectSubtaskResults(ctx.storage, parentTask.task_id);
    const shard0Summary = finalSummary.subtasks[0];
    const orchestrationOk =
      initialRunningOk &&
      finalSummary.all_settled &&
      finalSummary.total === subtaskCount &&
      finalSummary.succeeded === subtaskCount - 1 &&
      finalSummary.cancelled === 1 &&
      finalSummary.failed === 0 &&
      finalSummary.outcome === "partial" &&
      shard0Summary?.result?.shard === 0 &&
      shard0Summary?.error === "transient rate limit on shard 0";

    // Append deterministic time-ordered handoff messages (`worker 1 -> worker 2 -> worker 1`)
    // so GraphAnalyticsEngine exercises both message graph projection and temporal handoff loops.
    const analytics = new GraphAnalyticsEngine(ctx.storage);
    const ingested = analytics.ingestMessages([
      {
        source_ref: "sim-handoff-1",
        from: workerIds[0]!,
        to: workerIds[1]!,
        repository_id: repositoryId,
        task_id: child0.task_id,
        conversation_id: "conv_sim_orch",
        body: "Please take over shard #0 after rate-limit backoff.",
        created_at: "2026-01-01T00:01:00.000Z",
      },
    ]);
    const firstMsgId = ingested.messages[0]!.message_id;
    ctx.storage.ackMessage(firstMsgId, workerIds[1]!, "2026-01-01T00:01:02.000Z");

    analytics.ingestMessages([
      {
        source_ref: "sim-handoff-2",
        from: workerIds[1]!,
        to: workerIds[0]!,
        repository_id: repositoryId,
        task_id: child0.task_id,
        conversation_id: "conv_sim_orch",
        reply_to_id: firstMsgId,
        body: "Shard #0 rescued and completed.",
        created_at: "2026-01-01T00:01:05.000Z",
      },
    ]);

    // Simulate a crash right before checkpoint commit: transaction must roll back cleanly.
    let crashedAsExpected = false;
    try {
      analytics.syncProjection({
        beforeCheckpoint: () => {
          throw new Error("simulated crash before graph checkpoint commit");
        },
      });
    } catch {
      crashedAsExpected = true;
    }
    const freshnessAfterCrash = analytics.getFreshness();
    const rollbackOk =
      crashedAsExpected && freshnessAfterCrash.last_applied_cursor === 0;

    record({
      action: "syncProjection(crash-before-checkpoint)",
      taskId: parentTask.task_id,
      outcome: rollbackOk ? "ok" : "error",
      detail: `checkpoint rolled back to cursor=${freshnessAfterCrash.last_applied_cursor}`,
    });

    // Replay incremental projection to completion, then compare with a full rebuildGraph().
    const replaySync = analytics.syncProjection();
    const afterReplay = analytics.queryGraph({
      repositoryId,
      autoSync: false,
      limit: 2_000,
    });
    const rebuildSync = analytics.rebuildGraph();
    const afterRebuild = analytics.queryGraph({
      repositoryId,
      autoSync: false,
      limit: 2_000,
    });

    const replayNodeLabels = afterReplay.nodes.map((n) => n.label).sort();
    const rebuildNodeLabels = afterRebuild.nodes.map((n) => n.label).sort();
    const replayEdgeTypes = afterReplay.edges.map((e) => e.edge_type).sort();
    const rebuildEdgeTypes = afterRebuild.edges.map((e) => e.edge_type).sort();

    const summaryReport = analytics.computeSummary({ repositoryId });
    const patternsReport = analytics.analyzePatterns({ repositoryId });

    const graphReplayOk =
      rollbackOk &&
      replaySync.last_applied_cursor > 0 &&
      replaySync.last_applied_cursor === rebuildSync.last_applied_cursor &&
      JSON.stringify(replayNodeLabels) === JSON.stringify(rebuildNodeLabels) &&
      JSON.stringify(replayEdgeTypes) === JSON.stringify(rebuildEdgeTypes) &&
      summaryReport.task_outcomes.retry_attempts >= 1 &&
      summaryReport.reply_latency.sample_count === 1 &&
      patternsReport.temporal_handoff_loops.loops.length === 1;

    record({
      action: "rebuildGraph(equivalence-check)",
      taskId: parentTask.task_id,
      outcome: graphReplayOk ? "ok" : "error",
      detail: `nodes=${afterRebuild.nodes.length}, edges=${afterRebuild.edges.length}, loops=${patternsReport.temporal_handoff_loops.loops.length}`,
    });

    const passed = orchestrationOk && graphReplayOk;

    return {
      name: "subtask-orchestration-and-graph-replay",
      title: "Async subtask fan-out/fan-in and graph projector crash-replay",
      status: passed ? "pass" : "fail",
      reason: passed
        ? `Dispatched ${subtaskCount} subtasks (1 retried+rescued, ${subtaskCount - 2} direct completions, 1 cancelled straggler -> partial fan-in) and verified atomic graph projector crash-rollback + exact equivalence between incremental replay and rebuildGraph().`
        : `Invariant mismatch: orchestrationOk=${orchestrationOk}, rollbackOk=${rollbackOk}, graphReplayOk=${graphReplayOk}.`,
      timeline: entries,
    };
  },
};
