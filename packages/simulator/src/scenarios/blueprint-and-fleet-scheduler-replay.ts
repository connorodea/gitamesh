import {
  auditStorageIntegrity,
  instantiateWorkflowBlueprint,
  planTaskAssignments,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 15: Declarative DAG workflow blueprint instantiation, capability-aware
 * fleet auto-assignment (including specialist preference + online Device
 * capabilities + concurrency caps), quorum fan-in, and storage integrity audit.
 */
export const blueprintAndFleetSchedulerReplayScenario: Scenario = {
  name: "blueprint-and-fleet-scheduler-replay",
  title: "DAG blueprint instantiation, capability/device fleet routing & integrity audit",
  description:
    "Exercises cycle rejection, reverse-declared DAG blueprint instantiation with quorum fan-in, specialist vs Device-backed generalist fleet auto-assignment, and zero-violation storage integrity.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const repositoryId = "repo_sim_blueprint";
    const workflowId = "wf_sim_blueprint";
    const fixedNow = "2026-11-10T00:00:00.000Z";
    const reviewWidth = randInt(ctx.rng, 3, 4);
    const quorumCount = 2;

    ctx.storage.saveRepository({
      repository_id: repositoryId,
      namespace_id: "default",
      display_name: "Sim Blueprint Repo",
      git_common_dir: "/tmp/sim-blueprint/.git",
      default_branch: "main",
      created_at: fixedNow,
      metadata: {},
    });

    // Register Specialist ["code"] and Generalist ["code", "security"] + GPU Device ["cuda"]
    ctx.storage.saveAgent({
      agent_id: "sim-specialist-coder",
      namespace_id: "default",
      display_name: "Sim Specialist",
      runtime: "codex",
      version: "0.1.0",
      capabilities: ["code"],
      status: "online",
      last_heartbeat_at: fixedNow,
      metadata: {},
    });
    ctx.storage.saveAgent({
      agent_id: "sim-generalist-lead",
      namespace_id: "default",
      display_name: "Sim Generalist",
      runtime: "claude-code",
      version: "0.1.0",
      capabilities: ["code", "security"],
      status: "online",
      last_heartbeat_at: fixedNow,
      metadata: {},
    });
    ctx.storage.saveDevice({
      device_id: "dev_sim_gpu_1",
      namespace_id: "default",
      hostname: "sim-gpu-node",
      display_name: "Sim CUDA Worker",
      capabilities: ["cuda"],
      status: "online",
      agent_id: "sim-generalist-lead",
      last_heartbeat_at: fixedNow,
      created_at: fixedNow,
      metadata: {},
    });

    // 1. Verify cyclic blueprint is rejected atomically
    let cycleRejected = false;
    try {
      instantiateWorkflowBlueprint(ctx.storage, {
        repositoryId,
        name: "Invalid Cyclic Blueprint",
        steps: [
          { key: "x", title: "X", depends_on_keys: ["y"] },
          { key: "y", title: "Y", depends_on_keys: ["x"] },
        ],
      });
    } catch {
      cycleRejected = true;
    }
    record({
      action: "instantiateWorkflowBlueprint(cycle)",
      actorAgentId: "sim-orchestrator",
      taskId: "blueprint:cyclic",
      outcome: cycleRejected ? "error" : "ok",
      detail: cycleRejected ? "cyclic blueprint rejected with 0 leaked tasks" : "UNEXPECTED: cycle accepted",
    });

    // 2. Instantiate valid reverse-declared DAG blueprint with PRNG review fan-out + quorum gate
    const reviewKeys: string[] = [];
    const reviewSteps = [];
    for (let i = 1; i <= reviewWidth; i += 1) {
      const k = `review_${i}`;
      reviewKeys.push(k);
      reviewSteps.push({
        key: k,
        title: `Parallel Review ${i}`,
        priority: 70 - i,
        depends_on_keys: ["compile", "gpu_bench"],
        join_policy: "all" as const,
        required_capabilities: i === 1 ? ["code", "security"] : ["code"],
      });
    }

    const instantiated = instantiateWorkflowBlueprint(ctx.storage, {
      workflowId,
      repositoryId,
      name: "Release Verification DAG",
      idempotencyKey: "sim_bp_idem_1",
      steps: [
        {
          key: "ship",
          title: "Final Ship Gate",
          priority: 50,
          depends_on_keys: reviewKeys,
          join_policy: "quorum",
          quorum_count: quorumCount,
          required_capabilities: ["code"],
        },
        ...reviewSteps,
        {
          key: "gpu_bench",
          title: "CUDA Regression Kernel",
          priority: 90,
          required_capabilities: ["code", "cuda"],
        },
        {
          key: "compile",
          title: "Compile Monorepo",
          priority: 100,
          required_capabilities: ["code"],
        },
      ],
    });

    record({
      action: "instantiateWorkflowBlueprint",
      actorAgentId: "sim-orchestrator",
      taskId: "blueprint:release",
      outcome: "ok",
      detail: `created ${instantiated.tasks.length} DAG tasks (reviews=${reviewWidth}, quorum=${quorumCount})`,
    });

    // 3. Auto-assign root wave (maxConcurrentPerAgent=1):
    //    - "compile" (P100, ["code"]) MUST route to Specialist
    //    - "gpu_bench" (P90, ["code", "cuda"]) MUST route to Generalist via online Device capability!
    const rootPlan = planTaskAssignments(ctx.storage, ctx.engine, {
      repositoryId,
      workflowId,
      maxConcurrentPerAgent: 1,
      dryRun: false,
    });

    const compileAssign = rootPlan.assignments.find(
      (a) => a.task_id === instantiated.step_task_ids.compile,
    );
    const gpuAssign = rootPlan.assignments.find(
      (a) => a.task_id === instantiated.step_task_ids.gpu_bench,
    );
    const specialistMatchedCompile = compileAssign?.agent_id === "sim-specialist-coder";
    const deviceMatchedGpu = gpuAssign?.agent_id === "sim-generalist-lead";

    record({
      action: "planTaskAssignments(roots)",
      actorAgentId: "sim-orchestrator",
      taskId: "wave:roots",
      outcome: specialistMatchedCompile && deviceMatchedGpu ? "ok" : "error",
      detail: `compile->${compileAssign?.agent_id ?? "none"}, gpu_bench->${gpuAssign?.agent_id ?? "none"}`,
    });

    for (const a of rootPlan.assignments) {
      if (a.attempt_id && a.fencing_token !== null) {
        ctx.engine.completeAttempt({
          attemptId: a.attempt_id,
          fencingToken: a.fencing_token,
          result: { ok: true },
        });
      }
    }

    // 4. All `reviewWidth` review tasks should now be unblocked ("queued").
    //    Auto-assign and complete `quorumCount` (2) of them -> "ship" must unblock immediately!
    const reviewPlan = planTaskAssignments(ctx.storage, ctx.engine, {
      repositoryId,
      workflowId,
      maxConcurrentPerAgent: 1,
      limit: quorumCount,
      dryRun: false,
    });
    for (const a of reviewPlan.assignments) {
      if (a.attempt_id && a.fencing_token !== null) {
        ctx.engine.completeAttempt({
          attemptId: a.attempt_id,
          fencingToken: a.fencing_token,
          result: { approved: true },
        });
      }
    }

    const shipTaskId = instantiated.step_task_ids.ship!;
    const shipAfterQuorum = ctx.storage.getTask(shipTaskId);
    const quorumUnblockedShip = shipAfterQuorum?.status === "queued";

    record({
      action: "quorumFanIn(ship)",
      actorAgentId: "sim-orchestrator",
      taskId: "step:ship",
      outcome: quorumUnblockedShip ? "ok" : "error",
      detail: `after ${quorumCount}/${reviewWidth} reviews completed, ship.status=${shipAfterQuorum?.status}`,
    });

    // 5. Audit storage invariants at end of simulation
    const integrity = auditStorageIntegrity(ctx.storage);
    record({
      action: "auditStorageIntegrity",
      actorAgentId: "sim-orchestrator",
      taskId: "storage:integrity",
      outcome: integrity.healthy ? "ok" : "error",
      detail: `healthy=${integrity.healthy}, violations=${integrity.violations.length}`,
    });

    const passed =
      cycleRejected &&
      specialistMatchedCompile &&
      deviceMatchedGpu &&
      quorumUnblockedShip &&
      integrity.healthy;

    return {
      name: "blueprint-and-fleet-scheduler-replay",
      title: "DAG blueprint instantiation, capability/device fleet routing & integrity audit",
      status: passed ? "pass" : "fail",
      reason: passed
        ? `Verified cycle rejection, ${reviewWidth}-way reverse-declared DAG blueprint instantiation, specialist + Device-capability fleet routing, ${quorumCount}/${reviewWidth} quorum fan-in unblock, and 0 storage integrity violations.`
        : `Invariant failure: cycleRejected=${cycleRejected}, specialist=${specialistMatchedCompile}, device=${deviceMatchedGpu}, quorum=${quorumUnblockedShip}, healthy=${integrity.healthy}.`,
      timeline: entries,
    };
  },
};
