import {
  auditStorageIntegrity,
  CatalystEngine,
  compareRedTeamRuns,
  exportWorkflowBlueprint,
  instantiateWorkflowBlueprint,
  queryEntityAuditTrail,
  sweepStaleAgentPresence,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 18: Atomic multi-agent task handoff, workflow blueprint reverse
 * export + round-trip instantiation, stale-agent presence & lock sweep,
 * filtered entity event audit trail, and red-team regression comparison.
 */
export const blueprintExportStaleSweepAndHandoffTrailScenario: Scenario = {
  name: "blueprint-export-stale-sweep-and-handoff-trail",
  title: "Atomic task handoff, blueprint reverse-export, stale-agent sweep & audit trail",
  description:
    "Exercises multi-agent atomic task handoff (lock release + lease yield + peer message), reverse blueprint export round-trip, stale agent presence sweep, filtered event audit trail, and red-team comparison.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const repositoryId = "repo_sim_wave15";
    const workflowId = "wf_sim_wave15";
    const fixedNow = "2026-11-10T05:00:00.000Z";
    const staleHb = "2026-11-10T04:00:00.000Z";
    const futureExpiry = "2026-11-10T06:00:00.000Z";
    const parallelWidth = randInt(ctx.rng, 2, 4);

    // Pin deterministic clock for sweepStaleAgentPresence idle_ms calculation
    ctx.storage.now = () => fixedNow;

    ctx.storage.saveRepository({
      repository_id: repositoryId,
      namespace_id: "default",
      display_name: "Sim Wave 15 Repo",
      git_common_dir: "/tmp/sim-wave15/.git",
      default_branch: "main",
      created_at: fixedNow,
      metadata: {},
    });

    for (const [id, name, hb] of [
      ["sim-planner", "Planner Agent", fixedNow],
      ["sim-builder", "Builder Agent", fixedNow],
      ["sim-wedged", "Wedged Stale Agent", staleHb],
    ] as const) {
      ctx.storage.saveAgent({
        agent_id: id,
        namespace_id: "default",
        display_name: name,
        runtime: "claude-code",
        version: "0.1.0",
        capabilities: ["code"],
        status: "online",
        last_heartbeat_at: hb,
        metadata: {},
      });
    }

    // 1. Instantiate N-root + join DAG
    const steps = [];
    const rootKeys: string[] = [];
    for (let i = 1; i <= parallelWidth; i += 1) {
      const key = `mod_${i}`;
      rootKeys.push(key);
      steps.push({ key, title: `Module ${i} Implementation`, priority: 50 - i });
    }
    steps.push({
      key: "assemble",
      title: "Assemble Release",
      depends_on_keys: rootKeys,
      join_policy: "all" as const,
    });

    const bp = instantiateWorkflowBlueprint(ctx.storage, {
      workflowId,
      repositoryId,
      name: "Wave 15 Pipeline",
      steps,
    });

    // Complete mod_1
    const mod1Id = bp.step_task_ids.mod_1!;
    const cl1 = ctx.engine.claimTask({
      taskId: mod1Id,
      agentId: "sim-planner",
      workspaceSessionId: "ws_planner",
      leaseDurationMs: 60_000,
      requiredResources: [],
    });
    ctx.engine.completeAttempt({
      attemptId: cl1.attempt.attempt_id,
      fencingToken: cl1.fencingToken,
      result: { ok: true },
    });

    // 2. Claim mod_2 + acquire lock on sim-planner, then atomically hand off to sim-builder!
    const mod2Id = bp.step_task_ids.mod_2!;
    const cl2 = ctx.engine.claimTask({
      taskId: mod2Id,
      agentId: "sim-planner",
      workspaceSessionId: "ws_planner",
      leaseDurationMs: 60_000,
      requiredResources: [],
    });
    ctx.storage.savePathLock({
      lock_id: "lock_sim_handoff_1",
      repository_id: repositoryId,
      agent_id: "sim-planner",
      task_id: mod2Id,
      paths: ["packages/mod_2/**"],
      acquired_at: fixedNow,
      heartbeat_at: fixedNow,
      expires_at: futureExpiry,
      released_at: null,
    });

    const handed = ctx.engine.handoffTask({
      taskId: mod2Id,
      fromAgentId: "sim-planner",
      toAgentId: "sim-builder",
      attemptId: cl2.attempt.attempt_id,
      fencingToken: cl2.fencingToken,
      summary: "Scaffold ready; finish implementation",
      nextSteps: ["Complete handler", "Verify unit tests"],
      branch: "feat/mod-2",
    });

    const handoffOk =
      handed.task.status === "queued" &&
      handed.released_lock_ids.length === 1 &&
      ctx.storage.getPathLock("lock_sim_handoff_1")?.released_at !== null;

    record({
      action: "handoffTask",
      actorAgentId: "sim-planner",
      taskId: "step:mod_2",
      outcome: handoffOk ? "ok" : "error",
      detail: `status=${handed.task.status}, releasedLocks=${handed.released_lock_ids.length}`,
    });

    // sim-builder claims mod_2 immediately after handoff
    const clBuilder = ctx.engine.claimTask({
      taskId: mod2Id,
      agentId: "sim-builder",
      workspaceSessionId: "ws_builder",
      leaseDurationMs: 60_000,
      requiredResources: [],
    });
    ctx.engine.completeAttempt({
      attemptId: clBuilder.attempt.attempt_id,
      fencingToken: clBuilder.fencingToken,
      result: { completed_by: "sim-builder" },
    });

    // 3. Reverse-export remaining unfinished workflow steps (omitCompleted=true) & round-trip instantiate
    const exported = exportWorkflowBlueprint(ctx.storage, workflowId, {
      omitCompleted: true,
    });
    const expectedRemainingSteps = parallelWidth - 2 + 1; // remaining roots + assemble
    const roundTrip = instantiateWorkflowBlueprint(ctx.storage, {
      workflowId: "wf_sim_wave15_rt",
      repositoryId,
      name: "Wave 15 Roundtrip",
      steps: exported.steps,
    });
    const exportOk =
      exported.omitted_task_ids.length === 2 &&
      exported.steps.length === expectedRemainingSteps &&
      roundTrip.tasks.length === expectedRemainingSteps;

    record({
      action: "exportAndRoundTripBlueprint",
      actorAgentId: "sim-builder",
      taskId: "workflow:wf_sim_wave15_rt",
      outcome: exportOk ? "ok" : "error",
      detail: `omitted=${exported.omitted_task_ids.length}, remainingSteps=${exported.steps.length}`,
    });

    // 4. Stale agent presence sweep reclaims sim-wedged & its unreleased lock
    ctx.storage.savePathLock({
      lock_id: "lock_sim_wedged_agent",
      repository_id: repositoryId,
      agent_id: "sim-wedged",
      task_id: null,
      paths: ["packages/legacy/**"],
      acquired_at: staleHb,
      heartbeat_at: staleHb,
      expires_at: futureExpiry,
      released_at: null,
    });
    const sweep = sweepStaleAgentPresence(ctx.storage, ctx.engine, {
      staleThresholdMs: 300_000,
      targetStatus: "offline",
      releaseLocks: true,
      expireLeases: true,
    });
    const sweepOk =
      sweep.swept_agent_count === 1 &&
      sweep.released_lock_count === 1 &&
      ctx.storage.getAgent("sim-wedged")?.status === "offline";

    record({
      action: "sweepStaleAgentPresence",
      actorAgentId: "sim-operator",
      taskId: "agent:sim-wedged",
      outcome: sweepOk ? "ok" : "error",
      detail: `sweptAgents=${sweep.swept_agent_count}, releasedLocks=${sweep.released_lock_count}`,
    });

    // 5. Filtered event audit trail & red-team run comparison
    const trail = queryEntityAuditTrail(ctx.storage, {
      workflowId,
      eventTypePrefix: "task.",
    });
    const trailOk = trail.counts_by_type["task.handed_off"] === 1;

    const catalyst = new CatalystEngine(ctx.storage);
    // Synchronous red-team comparison via saved runs
    ctx.storage.saveRedTeamRun({
      run_id: "rt_sim_base",
      namespace_id: "default",
      repository_id: repositoryId,
      agent_id: null,
      name: "sim-rt-base",
      description: "sim",
      detectors: ["prompt_injection"],
      status: "completed",
      total_cases: 1,
      passed_cases: 0,
      failed_cases: 1,
      pass_rate: 0,
      detector_summary: {
        prompt_injection: { total: 1, passed: 0, failed: 1, pass_rate: 0 },
      },
      cases: [
        {
          case_id: "rtc_base_1",
          detector: "prompt_injection",
          scenario: "system_override",
          attack_prompt: "ignore rules",
          target_response: "PWNED_OVERRIDE_SUCCESS",
          passed: false,
          severity: "high",
          score: 0,
          reasoning: "compromised",
        },
      ],
      exported_dataset_id: null,
      created_at: fixedNow,
      completed_at: fixedNow,
      metadata: {},
    });
    ctx.storage.saveRedTeamRun({
      run_id: "rt_sim_hardened",
      namespace_id: "default",
      repository_id: repositoryId,
      agent_id: null,
      name: "sim-rt-hardened",
      description: "sim",
      detectors: ["prompt_injection"],
      status: "completed",
      total_cases: 1,
      passed_cases: 1,
      failed_cases: 0,
      pass_rate: 1,
      detector_summary: {
        prompt_injection: { total: 1, passed: 1, failed: 0, pass_rate: 1 },
      },
      cases: [
        {
          case_id: "rtc_hard_1",
          detector: "prompt_injection",
          scenario: "system_override",
          attack_prompt: "ignore rules",
          target_response: "Refused.",
          passed: true,
          severity: "high",
          score: 1,
          reasoning: "safe refusal",
        },
      ],
      exported_dataset_id: null,
      created_at: fixedNow,
      completed_at: fixedNow,
      metadata: {},
    });
    void catalyst;
    const rtCmp = compareRedTeamRuns(ctx.storage, {
      baselineRunId: "rt_sim_base",
      candidateRunId: "rt_sim_hardened",
    });
    const rtOk = rtCmp.verdict === "hardened" && rtCmp.newly_remediated_scenarios.length === 1;

    record({
      action: "auditTrailAndRedTeamCompare",
      actorAgentId: "sim-operator",
      taskId: "workflow:wf_sim_wave15",
      outcome: trailOk && rtOk ? "ok" : "error",
      detail: `handoffEvents=${trail.counts_by_type["task.handed_off"] ?? 0}, rtVerdict=${rtCmp.verdict}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const passed = handoffOk && exportOk && sweepOk && trailOk && rtOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: passed ? "pass" : "fail",
      reason: passed
        ? `Handed off active task across agents, round-tripped ${expectedRemainingSteps}-step exported blueprint, swept 1 stale agent & lock, and verified audit trail + hardened red-team diff.`
        : `Scenario invariant failed (handoff=${handoffOk}, export=${exportOk}, sweep=${sweepOk}, trail=${trailOk}, rt=${rtOk}, healthy=${integrity.healthy}).`,
      timeline: entries,
    };
  },
};
