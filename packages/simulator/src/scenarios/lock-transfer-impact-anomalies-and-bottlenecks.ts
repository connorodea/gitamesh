import {
  analyzeTaskImpact,
  analyzeWorkflowBottlenecks,
  auditStorageIntegrity,
  CatalystEngine,
  detectTraceAnomalies,
  instantiateWorkflowBlueprint,
  releaseAgentPathLocks,
  transferPathLock,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 20: Atomic lock ownership transfer & bulk release, task dependency
 * blast-radius impact analysis (`all` / `any` / `quorum`), workflow CPM
 * critical-path & slack-time bottleneck analysis, and statistical/structural
 * Catalyst trace anomaly detection.
 */
export const lockTransferImpactAnomaliesAndBottlenecksScenario: Scenario = {
  name: "lock-transfer-impact-anomalies-and-bottlenecks",
  title: "Atomic lock transfer, DAG impact blast radius, CPM bottlenecks & trace anomalies",
  description:
    "Exercises zero-gap atomic lock transfer, bulk agent lock release, downstream DAG impact analysis across all/any/quorum fan-in, Critical Path Method (CPM) slack & bottleneck ranking, and Catalyst statistical/structural trace outlier detection.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const repositoryId = "repo_sim_wave19";
    const workflowId = "wf_sim_wave19";
    let tickMs = Date.parse("2026-11-10T06:15:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const normalTraceCount = randInt(ctx.rng, 6, 9);

    ctx.storage.saveRepository({
      repository_id: repositoryId,
      namespace_id: "default",
      display_name: "Sim Wave 19 Repo",
      git_common_dir: "/tmp/sim-wave19/.git",
      default_branch: "main",
      created_at: ctx.storage.now(),
      metadata: {},
    });

    ctx.storage.saveAgent({
      agent_id: "sim-w19-agy",
      namespace_id: "default",
      display_name: "AGY Worker",
      runtime: "antigravity",
      version: "0.1.0",
      capabilities: ["code", "mesh"],
      status: "online",
      last_heartbeat_at: ctx.storage.now(),
      metadata: {},
    });
    ctx.storage.saveAgent({
      agent_id: "sim-w19-claude",
      namespace_id: "default",
      display_name: "Claude Worker",
      runtime: "claude-code",
      version: "0.1.0",
      capabilities: ["code", "review"],
      status: "online",
      last_heartbeat_at: ctx.storage.now(),
      metadata: {},
    });

    // 1. Instantiate a multi-branch DAG with critical path + slack branch + any/quorum joins
    const bp = instantiateWorkflowBlueprint(ctx.storage, {
      workflowId,
      repositoryId,
      name: "Wave 19 CPM & Impact DAG",
      steps: [
        { key: "root_primary", title: "Primary Root", priority: 10 },
        { key: "root_backup", title: "Backup Root", priority: 6 },
        {
          key: "strict_crit_1",
          title: "Strict Critical Step 1",
          priority: 9,
          depends_on_keys: ["root_primary"],
          join_policy: "all",
        },
        {
          key: "strict_crit_2",
          title: "Strict Critical Step 2",
          priority: 8,
          depends_on_keys: ["strict_crit_1"],
          join_policy: "all",
        },
        {
          key: "any_survivor",
          title: "Resilient Any Step",
          priority: 5,
          depends_on_keys: ["root_primary", "root_backup"],
          join_policy: "any",
        },
        {
          key: "quorum_gate",
          title: "Quorum 1-of-2 Gate",
          priority: 7,
          depends_on_keys: ["strict_crit_2", "any_survivor"],
          join_policy: "quorum",
          quorum_count: 1,
        },
      ],
    });

    const rootPrimaryId = bp.step_task_ids.root_primary!;
    const strictCrit1Id = bp.step_task_ids.strict_crit_1!;
    const strictCrit2Id = bp.step_task_ids.strict_crit_2!;

    // 2. Acquire 2 advisory locks on sim-w19-agy, transfer one atomically to sim-w19-claude, then bulk release
    ctx.storage.savePathLock({
      lock_id: "lock_sim_w19_1",
      repository_id: repositoryId,
      agent_id: "sim-w19-agy",
      task_id: rootPrimaryId,
      paths: ["packages/core/**"],
      acquired_at: ctx.storage.now(),
      heartbeat_at: ctx.storage.now(),
      expires_at: new Date(tickMs + 600_000).toISOString(),
      released_at: null,
    });
    ctx.storage.savePathLock({
      lock_id: "lock_sim_w19_2",
      repository_id: repositoryId,
      agent_id: "sim-w19-agy",
      task_id: rootPrimaryId,
      paths: ["apps/daemon/**"],
      acquired_at: ctx.storage.now(),
      heartbeat_at: ctx.storage.now(),
      expires_at: new Date(tickMs + 600_000).toISOString(),
      released_at: null,
    });

    tickMs += 1_000;
    const xfer = transferPathLock(ctx.storage, {
      lockId: "lock_sim_w19_1",
      fromAgentId: "sim-w19-agy",
      toAgentId: "sim-w19-claude",
      ttlSeconds: 900,
    });
    const xferOk =
      xfer.from_agent_id === "sim-w19-agy" &&
      xfer.to_agent_id === "sim-w19-claude" &&
      xfer.lock.agent_id === "sim-w19-claude";
    record({
      action: "transferPathLock",
      actorAgentId: "sim-w19-agy",
      taskId: "step:root_primary",
      outcome: xferOk ? "ok" : "error",
      detail: `from=${xfer.from_agent_id}, to=${xfer.to_agent_id}`,
    });

    // 3. Analyze downstream DAG impact of root_primary before releasing locks
    const impact = analyzeTaskImpact(ctx.storage, rootPrimaryId);
    const impactOk =
      impact.transitive_dependent_count === 4 &&
      impact.will_dead_letter_count === 2 && // strict_crit_1 and strict_crit_2 doom, while any_survivor & quorum_gate survive via root_backup!
      impact.alternate_path_survivor_count === 2 &&
      impact.active_lock_ids.length === 2;
    record({
      action: "analyzeTaskImpact",
      actorAgentId: "sim-w19-claude",
      taskId: "step:root_primary",
      outcome: impactOk ? "ok" : "error",
      detail: `transitive=${impact.transitive_dependent_count}, deadLetter=${impact.will_dead_letter_count}, survivors=${impact.alternate_path_survivor_count}`,
    });

    // 4. Analyze CPM workflow bottlenecks & slack times
    const cpm = analyzeWorkflowBottlenecks(ctx.storage, workflowId);
    const cpmOk =
      cpm.project_remaining_span === 4 &&
      cpm.critical_path_task_ids.includes(rootPrimaryId) &&
      cpm.critical_path_task_ids.includes(strictCrit1Id) &&
      cpm.critical_path_task_ids.includes(strictCrit2Id) &&
      cpm.ready_critical_task_ids.includes(rootPrimaryId);
    record({
      action: "analyzeWorkflowBottlenecks",
      actorAgentId: "sim-w19-agy",
      outcome: cpmOk ? "ok" : "error",
      detail: `span=${cpm.project_remaining_span}, criticalCount=${cpm.critical_path_task_ids.length}`,
    });

    // 5. Release all locks held by both agents
    tickMs += 1_000;
    const relAgy = releaseAgentPathLocks(ctx.storage, {
      agentIdOrName: "sim-w19-agy",
      repositoryId,
    });
    const relClaude = releaseAgentPathLocks(ctx.storage, {
      agentIdOrName: "sim-w19-claude",
      repositoryId,
    });
    const relOk = relAgy.released_count === 1 && relClaude.released_count === 1;
    record({
      action: "releaseAgentPathLocks",
      actorAgentId: "sim-w19-claude",
      outcome: relOk ? "ok" : "error",
      detail: `released=${relAgy.released_count + relClaude.released_count}`,
    });

    // 6. Seed normal traces + 1 latency/token/tool-retry outlier trace and run detectTraceAnomalies
    const catalyst = new CatalystEngine(ctx.storage);
    for (let i = 1; i <= normalTraceCount; i += 1) {
      const tr = catalyst.startTrace({
        namespaceId: "default",
        repositoryId,
        agentId: "sim-w19-agy",
        name: `normal-trace-${i}`,
      });
      catalyst.recordSpan(tr.trace_id, {
        name: "llm-step",
        spanKind: "llm",
        status: "ok",
        startedAt: "2026-11-10T06:15:00.000Z",
        endedAt: "2026-11-10T06:15:00.100Z",
        tokenUsage: { prompt_tokens: 80, completion_tokens: 40, total_tokens: 120 },
        costUsd: 0.001,
        output: "Normal response",
      });
      ctx.storage.saveTrace({
        ...ctx.storage.getTrace(tr.trace_id)!,
        status: "completed",
        output: "Normal response",
        started_at: "2026-11-10T06:15:00.000Z",
        ended_at: "2026-11-10T06:15:00.100Z",
        duration_ms: 100,
      });
    }

    const outlierTr = catalyst.startTrace({
      namespaceId: "default",
      repositoryId,
      agentId: "sim-w19-claude",
      name: "runaway-outlier-trace",
    });
    for (let s = 1; s <= 5; s += 1) {
      catalyst.recordSpan(outlierTr.trace_id, {
        name: "retry_shell_cmd",
        spanKind: "tool",
        status: "error",
        startedAt: "2026-11-10T06:15:01.000Z",
        endedAt: "2026-11-10T06:15:05.000Z",
        tokenUsage: { prompt_tokens: 4_000, completion_tokens: 2_000, total_tokens: 6_000 },
        costUsd: 0.25,
        error: "Command timed out",
      });
    }
    ctx.storage.saveTrace({
      ...ctx.storage.getTrace(outlierTr.trace_id)!,
      status: "failed",
      started_at: "2026-11-10T06:15:00.000Z",
      ended_at: "2026-11-10T06:15:25.000Z",
      duration_ms: 25_000,
    });

    const anomalies = detectTraceAnomalies(ctx.storage, { repositoryId });
    const anomOk =
      anomalies.scanned_trace_count === normalTraceCount + 1 &&
      anomalies.anomalous_trace_count === 1 &&
      anomalies.anomalies[0]!.trace_id === outlierTr.trace_id &&
      anomalies.anomalies[0]!.kinds.includes("latency_outlier") &&
      anomalies.anomalies[0]!.kinds.includes("tool_retry_storm");
    record({
      action: "detectTraceAnomalies",
      actorAgentId: "sim-w19-claude",
      outcome: anomOk ? "ok" : "error",
      detail: `scanned=${anomalies.scanned_trace_count}, anomalous=${anomalies.anomalous_trace_count}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allPassed =
      xferOk && impactOk && cpmOk && relOk && anomOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allPassed ? "pass" : "fail",
      reason: allPassed
        ? `Transferred lock atomically, verified DAG impact (2 dead-letter / 2 any-quorum survivors), computed CPM span=4, and isolated 1 runaway trace across ${normalTraceCount + 1} traces with 0 integrity violations.`
        : `Wave 19 scenario invariant failed (xfer=${xferOk}, impact=${impactOk}, cpm=${cpmOk}, rel=${relOk}, anom=${anomOk}, integrity=${integrity.healthy}).`,
      timeline: entries,
    };
  },
};
