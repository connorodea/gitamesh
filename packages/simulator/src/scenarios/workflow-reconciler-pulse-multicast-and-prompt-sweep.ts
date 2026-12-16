import {
  auditStorageIntegrity,
  batchHeartbeatAgents,
  CatalystEngine,
  curateTracesIntoDataset,
  instantiateWorkflowBlueprint,
  multicastMessage,
  pulseAgentSession,
  reconcileWorkflows,
  runPromptVersionSweep,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 19: Workflow lifecycle reconciler, batch agent heartbeat, cohort
 * multicast messaging, single-call session pulse, deduplicated trace curation,
 * and Catalyst multi-version prompt A/B sweep.
 */
export const workflowReconcilerPulseMulticastAndPromptSweepScenario: Scenario = {
  name: "workflow-reconciler-pulse-multicast-and-prompt-sweep",
  title: "Workflow reconciler, batch heartbeat, cohort multicast, session pulse & prompt sweep",
  description:
    "Exercises fleet batch-heartbeat, runtime/capability multicast messaging, single-call session pulse (lease + lock renewal + unread inbox), workflow lifecycle auto-reconciler, trace curation, and prompt-version A/B ranking.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const repositoryId = "repo_sim_wave17";
    const workflowId = "wf_sim_wave17";
    let tickMs = Date.parse("2026-11-10T06:00:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const claudePeerCount = randInt(ctx.rng, 2, 5);

    ctx.storage.saveRepository({
      repository_id: repositoryId,
      namespace_id: "default",
      display_name: "Sim Wave 17 Repo",
      git_common_dir: "/tmp/sim-wave17/.git",
      default_branch: "main",
      created_at: ctx.storage.now(),
      metadata: {},
    });

    ctx.storage.saveAgent({
      agent_id: "sim-agy-lead",
      namespace_id: "default",
      display_name: "AGY Lead",
      runtime: "antigravity",
      version: "0.1.0",
      capabilities: ["code", "mesh"],
      status: "registered",
      last_heartbeat_at: ctx.storage.now(),
      metadata: {},
    });

    const claudeIds: string[] = [];
    for (let i = 1; i <= claudePeerCount; i += 1) {
      const cid = `sim-claude-${i}`;
      claudeIds.push(cid);
      ctx.storage.saveAgent({
        agent_id: cid,
        namespace_id: "default",
        display_name: `Claude Peer ${i}`,
        runtime: "claude-code",
        version: "0.1.0",
        capabilities: i === 1 ? ["code", "security"] : ["code"],
        status: "registered",
        last_heartbeat_at: ctx.storage.now(),
        metadata: {},
      });
    }

    // 1. Batch-heartbeat lead + all Claude peers in one transaction
    tickMs += 1_000;
    const batchHb = batchHeartbeatAgents(ctx.storage, {
      entries: ["sim-agy-lead", ...claudeIds],
    });
    const batchOk = batchHb.updated_count === 1 + claudePeerCount;
    record({
      action: "batchHeartbeatAgents",
      actorAgentId: "sim-agy-lead",
      outcome: batchOk ? "ok" : "error",
      detail: `updated=${batchHb.updated_count}`,
    });

    // 2. Multicast coordination message to all online claude-code peers
    tickMs += 1_000;
    const mc = multicastMessage(ctx.storage, {
      from: "sim-agy-lead",
      runtime: "claude-code",
      repositoryId,
      body: "Wave 17 DAG ready for execution",
    });
    const multicastOk =
      mc.matched_count === claudePeerCount &&
      mc.messages.length === claudePeerCount &&
      mc.conversation_id.startsWith("conv_");
    record({
      action: "multicastMessage",
      actorAgentId: "sim-agy-lead",
      outcome: multicastOk ? "ok" : "error",
      detail: `matched=${mc.matched_count}`,
    });

    // 3. Instantiate 2-step DAG, claim step 1 + lock on sim-claude-1, and pulse session
    const bp = instantiateWorkflowBlueprint(ctx.storage, {
      workflowId,
      repositoryId,
      name: "Wave 17 Pipeline",
      steps: [
        { key: "build", title: "Build Package", priority: 20 },
        { key: "verify", title: "Verify Package", depends_on_keys: ["build"] },
      ],
    });
    const buildId = bp.step_task_ids.build!;
    const verifyId = bp.step_task_ids.verify!;

    const clBuild = ctx.engine.claimTask({
      taskId: buildId,
      agentId: "sim-claude-1",
      workspaceSessionId: "ws_c1",
      leaseDurationMs: 30_000,
      requiredResources: [],
    });
    const initialExpiry = clBuild.attempt.expires_at;

    ctx.storage.savePathLock({
      lock_id: "lock_sim_w17",
      repository_id: repositoryId,
      agent_id: "sim-claude-1",
      task_id: buildId,
      paths: ["packages/core/**"],
      acquired_at: ctx.storage.now(),
      heartbeat_at: ctx.storage.now(),
      expires_at: new Date(tickMs + 30_000).toISOString(),
      released_at: null,
    });

    tickMs += 5_000;
    const pulsed = pulseAgentSession(ctx.storage, ctx.engine, {
      agentIdOrName: "sim-claude-1",
      leaseDurationMs: 120_000,
      lockTtlSeconds: 600,
      repositoryId,
    });
    const pulseOk =
      pulsed.renewed_attempt_count === 1 &&
      pulsed.renewed_lock_count === 1 &&
      pulsed.unread_message_count === 1 &&
      pulsed.renewed_attempts[0]!.expires_at > initialExpiry;
    record({
      action: "pulseAgentSession",
      actorAgentId: "sim-claude-1",
      taskId: "step:build",
      outcome: pulseOk ? "ok" : "error",
      detail: `renewedAttempts=${pulsed.renewed_attempt_count}, unread=${pulsed.unread_message_count}`,
    });

    // Complete both DAG steps and run workflow reconciler -> completed!
    ctx.engine.completeAttempt({
      attemptId: clBuild.attempt.attempt_id,
      fencingToken: clBuild.fencingToken,
      result: { ok: true },
    });
    const clVerify = ctx.engine.claimTask({
      taskId: verifyId,
      agentId: "sim-claude-2",
      workspaceSessionId: "ws_c2",
      leaseDurationMs: 30_000,
      requiredResources: [],
    });
    ctx.engine.completeAttempt({
      attemptId: clVerify.attempt.attempt_id,
      fencingToken: clVerify.fencingToken,
      result: { ok: true },
    });

    tickMs += 1_000;
    const reconciled = reconcileWorkflows(ctx.storage, { repositoryId });
    const reconcileOk =
      reconciled.changed_count === 1 &&
      ctx.storage.getWorkflow(workflowId)?.status === "completed";
    record({
      action: "reconcileWorkflows",
      actorAgentId: "sim-agy-lead",
      outcome: reconcileOk ? "ok" : "error",
      detail: `status=${ctx.storage.getWorkflow(workflowId)?.status}`,
    });

    // 4. Curate traces into a golden dataset and sweep two PromptTemplate versions
    const catalyst = new CatalystEngine(ctx.storage);
    const ds = catalyst.createDataset({
      namespaceId: "default",
      repositoryId,
      name: "sim-wave17-ds",
    });

    const tGood = catalyst.startTrace({
      namespaceId: "default",
      repositoryId,
      agentId: "sim-claude-1",
      name: "good-trace",
      input: "Format status",
    });
    catalyst.updateTrace(tGood.trace_id, {
      status: "completed",
      output: "{\"status\":\"healthy\"}",
      totalCostUsd: 0.01,
    });

    const tDupe = catalyst.startTrace({
      namespaceId: "default",
      repositoryId,
      agentId: "sim-claude-2",
      name: "dupe-trace",
      input: "  format   STATUS ",
    });
    catalyst.updateTrace(tDupe.trace_id, {
      status: "completed",
      output: "{\"status\":\"duplicate\"}",
      totalCostUsd: 0.01,
    });

    const curated = curateTracesIntoDataset(ctx.storage, ds.dataset_id, {
      traceIds: [tGood.trace_id, tDupe.trace_id],
      useOutputAsExpected: true,
    });

    catalyst.savePrompt({
      namespaceId: "default",
      repositoryId,
      name: "status-json",
      version: "v1",
      template: "Status is healthy",
    });
    catalyst.savePrompt({
      namespaceId: "default",
      repositoryId,
      name: "status-json",
      version: "v2",
      template: "{\"status\":\"healthy\"}",
    });

    const sweep = runPromptVersionSweep(ctx.storage, {
      datasetId: ds.dataset_id,
      promptName: "status-json",
      versions: ["v1", "v2"],
      metrics: [
        { name: "exact_match", threshold: { gte: 1 }, config: {} },
        { name: "json_validity", threshold: { gte: 1 }, config: {} },
      ],
    });
    const catalystOk =
      curated.promoted_count === 1 &&
      curated.skipped_reasons.duplicate === 1 &&
      sweep.winner_version === "v2" &&
      sweep.rankings[0]?.pass_rate === 1;
    record({
      action: "curateAndPromptSweep",
      actorAgentId: "sim-agy-lead",
      outcome: catalystOk ? "ok" : "error",
      detail: `promoted=${curated.promoted_count}, winner=${sweep.winner_version}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const passed =
      batchOk &&
      multicastOk &&
      pulseOk &&
      reconcileOk &&
      catalystOk &&
      integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: passed ? "pass" : "fail",
      reason: passed
        ? `Batch-heartbeated ${1 + claudePeerCount} agents, multicasted to ${claudePeerCount} Claude peers, pulsed active session, reconciled workflow to completed, curated golden trace, and ranked prompt v2 (#1).`
        : `Scenario invariant failed (batch=${batchOk}, multicast=${multicastOk}, pulse=${pulseOk}, reconcile=${reconcileOk}, catalyst=${catalystOk}, healthy=${integrity.healthy}).`,
      timeline: entries,
    };
  },
};
