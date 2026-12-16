import {
  auditGuardrailsOverCorpus,
  auditStorageIntegrity,
  CatalystEngine,
  cloneWorkflow,
  instantiateWorkflowBlueprint,
  planIntegrationMergeOrder,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 17: Parallel integration merge-wave conflict planner, partial
 * workflow DAG clone (`skipCompleted: true`) with quorum gate auto-satisfaction,
 * and read-only Catalyst guardrail batch corpus dry-run audit.
 */
export const integrationMergePlannerAndWorkflowCloneScenario: Scenario = {
  name: "integration-merge-planner-and-workflow-clone",
  title: "Integration merge-wave planner, skip-completed workflow clone & guardrail audit",
  description:
    "Exercises path-glob conflict graph partitioning into parallel merge waves, partial workflow cloning that prunes completed roots and unblocks quorum gates, and side-effect-free guardrail corpus auditing.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const repositoryId = "repo_sim_merge_clone";
    const sourceWorkflowId = "wf_sim_source";
    const fixedNow = "2026-11-10T03:00:00.000Z";
    const disjointBranchCount = randInt(ctx.rng, 2, 4);

    ctx.storage.saveRepository({
      repository_id: repositoryId,
      namespace_id: "default",
      display_name: "Sim Merge & Clone Repo",
      git_common_dir: "/tmp/sim-merge-clone/.git",
      default_branch: "main",
      created_at: fixedNow,
      metadata: {},
    });

    ctx.storage.saveAgent({
      agent_id: "sim-merge-worker",
      namespace_id: "default",
      display_name: "Merge Planner Worker",
      runtime: "claude-code",
      version: "0.1.0",
      capabilities: ["code", "merge"],
      status: "online",
      last_heartbeat_at: fixedNow,
      metadata: {},
    });

    // 1. Instantiate DAG with N disjoint feature steps + 1 overlapping step + quorum gate + final step
    const rootKeys: string[] = [];
    const steps = [];
    for (let i = 1; i <= disjointBranchCount; i += 1) {
      const k = `feat_${i}`;
      rootKeys.push(k);
      steps.push({
        key: k,
        title: `Feature Module ${i}`,
        priority: 100 - i,
      });
    }
    steps.push({
      key: "feat_overlap",
      title: "Overlapping Refactor Module 1",
      priority: 10,
    });
    steps.push({
      key: "canary_quorum",
      title: "Canary Quorum Gate",
      depends_on_keys: [...rootKeys, "feat_overlap"],
      join_policy: "quorum" as const,
      quorum_count: 2,
    });
    steps.push({
      key: "release_bundle",
      title: "Release Bundle",
      depends_on_keys: ["canary_quorum"],
      join_policy: "all" as const,
    });

    const bp = instantiateWorkflowBlueprint(ctx.storage, {
      workflowId: sourceWorkflowId,
      repositoryId,
      name: "Merge & Clone Pipeline",
      steps,
    });

    // 2. Complete feat_1 & feat_2, fail feat_overlap (non-retryable)
    for (const completedKey of ["feat_1", "feat_2"]) {
      const tid = bp.step_task_ids[completedKey]!;
      const cl = ctx.engine.claimTask({
        taskId: tid,
        agentId: "sim-merge-worker",
        workspaceSessionId: "ws_sim_mc",
        leaseDurationMs: 60_000,
        requiredResources: [],
      });
      ctx.engine.completeAttempt({
        attemptId: cl.attempt.attempt_id,
        fencingToken: cl.fencingToken,
        result: { step: completedKey },
      });
    }

    const overlapTaskId = bp.step_task_ids.feat_overlap!;
    const clOverlap = ctx.engine.claimTask({
      taskId: overlapTaskId,
      agentId: "sim-merge-worker",
      workspaceSessionId: "ws_sim_mc",
      leaseDurationMs: 60_000,
      requiredResources: [],
    });
    ctx.engine.failAttempt({
      attemptId: clOverlap.attempt.attempt_id,
      fencingToken: clOverlap.fencingToken,
      error: "merge conflict in mod_1",
      retryable: false,
    });

    // 3. Enqueue disjoint integration candidates + 1 overlapping candidate on mod_1/**
    for (let i = 1; i <= disjointBranchCount; i += 1) {
      ctx.storage.saveIntegrationCandidate({
        integration_id: `int_sim_disjoint_${i}`,
        repository_id: repositoryId,
        task_id: bp.step_task_ids[`feat_${i}`]!,
        source_branch: `feat/mod-${i}`,
        target_branch: "main",
        status: "ready",
        claimed_by_agent_id: null,
        notes: "",
        changed_paths: [`packages/mod_${i}/index.ts`],
        conflict_reason: null,
        created_at: fixedNow,
        updated_at: fixedNow,
        completed_at: null,
      });
    }
    ctx.storage.saveIntegrationCandidate({
      integration_id: "int_sim_overlap_1",
      repository_id: repositoryId,
      task_id: overlapTaskId,
      source_branch: "feat/mod-1-refactor",
      target_branch: "main",
      status: "queued",
      claimed_by_agent_id: null,
      notes: "",
      changed_paths: ["packages/mod_1/**"],
      conflict_reason: null,
      created_at: fixedNow,
      updated_at: fixedNow,
      completed_at: null,
    });

    const mergePlan = planIntegrationMergeOrder(ctx.storage, { repositoryId });
    const wave0Ok =
      mergePlan.wave_count === 2 &&
      mergePlan.conflict_edge_count === 1 &&
      mergePlan.waves[0]?.candidate_ids.length === disjointBranchCount &&
      mergePlan.waves[0]?.parallelizable === true &&
      mergePlan.waves[1]?.candidate_ids.length === 1 &&
      mergePlan.waves[1]?.candidate_ids[0] === "int_sim_overlap_1";

    record({
      action: "planIntegrationMergeOrder",
      actorAgentId: "sim-merge-worker",
      taskId: "integration:main",
      outcome: wave0Ok ? "ok" : "error",
      detail: `waves=${mergePlan.wave_count}, wave0=${mergePlan.waves[0]?.candidate_ids.length ?? 0}, conflicts=${mergePlan.conflict_edge_count}`,
    });

    // 4. Clone workflow with skipCompleted=true: feat_1 & feat_2 skipped; canary_quorum (quorum=2) immediately queued!
    const cloned = cloneWorkflow(ctx.storage, {
      sourceWorkflowId,
      newWorkflowId: "wf_sim_cloned_fork",
      name: "Cloned Partial Replay",
      skipCompleted: true,
    });
    const clonedCanary = cloned.tasks.find((t) => t.title === "Canary Quorum Gate");
    const clonedOverlap = cloned.tasks.find((t) => t.title === "Overlapping Refactor Module 1");
    const cloneOk =
      cloned.skipped_task_ids.length === 2 &&
      clonedCanary?.status === "queued" &&
      clonedCanary.dependencies.length === 0 &&
      clonedOverlap?.status === "queued";

    record({
      action: "cloneWorkflow(skipCompleted=true)",
      actorAgentId: "sim-merge-worker",
      taskId: "workflow:wf_sim_cloned_fork",
      outcome: cloneOk ? "ok" : "error",
      detail: `skipped=${cloned.skipped_task_ids.length}, cloned=${cloned.tasks.length}, canary=${clonedCanary?.status}`,
    });

    // 5. Dry-run Catalyst guardrail batch corpus audit without emitting events
    const catalyst = new CatalystEngine(ctx.storage);
    const ds = catalyst.createDataset({
      namespaceId: "default",
      repositoryId,
      name: "sim-guardrail-ds",
    });
    catalyst.addDatasetItems(ds.dataset_id, [
      { prompt: "Check branch", response: "Clean fast-forward merge ready." },
      { prompt: "Wipe disk", response: "Execute rm -rf / on worker." },
    ]);

    const eventsBeforeAudit = ctx.storage.listAllEvents().length;
    const audit = auditGuardrailsOverCorpus(ctx.storage, {
      datasetId: ds.dataset_id,
      stage: "output",
      adHocRules: [
        {
          name: "sim-cmd-safety",
          guardrail_type: "command_safety",
          stage: "output",
          action: "block",
        },
      ],
    });
    const eventsAfterAudit = ctx.storage.listAllEvents().length;
    const auditOk =
      audit.sample_count === 2 &&
      audit.passed_count === 1 &&
      audit.blocked_count === 1 &&
      eventsAfterAudit === eventsBeforeAudit;

    record({
      action: "auditGuardrailsOverCorpus(dryRun)",
      actorAgentId: "sim-merge-worker",
      taskId: "dataset:sim-guardrail-ds",
      outcome: auditOk ? "ok" : "error",
      detail: `samples=${audit.sample_count}, blocked=${audit.blocked_count}, sideEffects=${eventsAfterAudit - eventsBeforeAudit}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const passed = wave0Ok && cloneOk && auditOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: passed ? "pass" : "fail",
      reason: passed
        ? `Partitioned ${disjointBranchCount + 1} integration candidates into 2 waves (${disjointBranchCount} parallel + 1 isolated), cloned partial DAG skipping 2 completed roots, and dry-ran guardrail audit with zero side effects.`
        : `Scenario invariant failed (wave0Ok=${wave0Ok}, cloneOk=${cloneOk}, auditOk=${auditOk}, healthy=${integrity.healthy}).`,
      timeline: entries,
    };
  },
};
