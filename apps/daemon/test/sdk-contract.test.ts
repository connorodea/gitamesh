import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createInMemorySqliteStorage,
  type SqliteStorageAdapter,
} from "@gitamesh/storage-sqlite";
import { GitameshClient, GitameshTracer } from "../../../packages/sdk-typescript/src/index.js";
import { buildServer, type BuiltServer } from "../src/server.js";
import { mintToken, SCOPES } from "../src/auth.js";

describe("@gitamesh/sdk <-> daemon full surface contract", () => {
  let storage: SqliteStorageAdapter;
  let built: BuiltServer;
  let sdk: GitameshClient;

  beforeEach(async () => {
    storage = createInMemorySqliteStorage();
    built = buildServer({
      storage,
      logger: false,
      rateLimitPerMinute: 10_000,
      webhookFetchImpl: async () =>
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    });
    await built.app.ready();
    const { rawToken } = mintToken(storage, [...SCOPES]);

    const injectFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input.toString());
      const res = await built.app.inject({
        method: (init?.method ?? "GET") as "GET" | "POST" | "PATCH" | "DELETE",
        url: `${url.pathname}${url.search}`,
        headers: init?.headers as Record<string, string>,
        payload: init?.body as string | undefined,
      });
      return new Response(res.body, {
        status: res.statusCode,
        headers: { "content-type": String(res.headers["content-type"] ?? "") },
      });
    }) as typeof fetch;

    sdk = new GitameshClient({
      baseUrl: "http://127.0.0.1:8787",
      token: rawToken,
      fetchImpl: injectFetch,
    });
  });

  afterEach(async () => {
    await built.app.close();
    storage.close();
  });

  it("exercises healthz/readyz/metrics, repositories, agents/runtimes, tasks/notes/progress, locks, messages, events, tokens, and Catalyst end-to-end", async () => {
    expect(await sdk.healthz()).toEqual({ status: "ok" });
    expect(await sdk.readyz()).toEqual({ status: "ok" });

    // Repositories
    const repo = await sdk.registerRepository({
      displayName: "sdk-repo",
      gitCommonDir: "/tmp/sdk-repo/.git",
      defaultBranch: "main",
      repositoryId: "repo_sdk_1",
    });
    expect(repo.repository.repository_id).toBe("repo_sdk_1");
    expect((await sdk.listRepositories()).repositories).toHaveLength(1);

    // Agents + steering execution
    const a1 = await sdk.registerAgent({
      displayName: "sdk-worker-1",
      runtime: "custom",
      accessMode: "full_access",
      capabilities: ["typescript"],
      metadata: {
        binary_path: "/bin/echo",
        args: ["sdk-echo:"],
        raw_prompt: true,
      },
    });
    const a2 = await sdk.registerAgent({
      displayName: "sdk-worker-2",
      runtime: "codex",
    });
    expect(a1.agent.access_mode).toBe("full_access");

    const updatedAgent = await sdk.updateAgent(a1.agent.agent_id, {
      displayName: "sdk-worker-1-renamed",
      status: "online",
    });
    expect(updatedAgent.agent.display_name).toBe("sdk-worker-1-renamed");

    const execOut = await sdk.executeAgent(a1.agent.agent_id, {
      prompt: "hello-sdk",
      repositoryId: "repo_sdk_1",
      wait: true,
    });
    expect(execOut.execution.output).toContain("sdk-echo: hello-sdk");
    expect((await sdk.listRuntimes()).runtimes.length).toBeGreaterThanOrEqual(4);

    // Tasks + notes + progress + update + claim + complete
    const createdTask = await sdk.createTask({
      repositoryId: "repo_sdk_1",
      title: "SDK lifecycle task",
      priority: 80,
      branch: "feat/sdk",
    });
    const patchedTask = await sdk.updateTask(createdTask.task.task_id, {
      priority: 95,
      branch: null,
      updatedBy: a1.agent.agent_id,
    });
    expect(patchedTask.task.priority).toBe(95);
    expect(patchedTask.task.branch).toBeNull();

    await sdk.addTaskNote(createdTask.task.task_id, {
      agentId: a1.agent.agent_id,
      body: "Note recorded via SDK",
    });
    const taskDetail = await sdk.getTask(createdTask.task.task_id);
    expect(taskDetail.notes).toHaveLength(1);
    expect(taskDetail.revisions).toHaveLength(1);

    const claim = await sdk.claimTask(createdTask.task.task_id, {
      agentId: a1.agent.agent_id,
      workspaceSessionId: "ws_sdk_1",
      leaseDurationMs: 120_000,
    });
    const prog = await sdk.reportTaskProgress(createdTask.task.task_id, {
      attemptId: claim.attempt.attempt_id,
      fencingToken: claim.fencingToken,
      summary: "Tests green",
      phase: "verifying",
      idempotencyKey: "sdk-prog-1",
    });
    expect(prog.replayed).toBe(false);
    expect((await sdk.listTaskProgress(createdTask.task.task_id)).events).toHaveLength(1);

    const completed = await sdk.completeTask(createdTask.task.task_id, {
      attemptId: claim.attempt.attempt_id,
      fencingToken: claim.fencingToken,
      result: { verified: true },
    });
    expect(completed.task.status).toBe("completed");

    // Path locks
    const lock = await sdk.acquireLock({
      agentId: a1.agent.agent_id,
      repositoryId: "repo_sdk_1",
      paths: ["packages/sdk-typescript/**"],
      ttlSeconds: 300,
    });
    expect((await sdk.listLocks({ repositoryId: "repo_sdk_1" })).locks).toHaveLength(1);
    await sdk.heartbeatLock(lock.lock.lock_id, { agentId: a1.agent.agent_id, ttlSeconds: 600 });
    await sdk.releaseLock(lock.lock.lock_id, { agentId: a1.agent.agent_id });
    expect((await sdk.listLocks({ repositoryId: "repo_sdk_1" })).locks).toHaveLength(0);

    // Messages + batch ack
    await sdk.sendMessage({
      from: a2.agent.agent_id,
      to: a1.agent.agent_id,
      repositoryId: "repo_sdk_1",
      body: "SDK peer ping",
    });
    expect((await sdk.listMessages({ to: a1.agent.agent_id, unread: true })).messages).toHaveLength(1);
    const acked = await sdk.ackAllMessages({ agentId: a1.agent.agent_id });
    expect(acked.acked_count).toBe(1);

    // Events + Metrics + Tokens
    const evPage = await sdk.listEvents({ since: 0, limit: 50, repositoryId: "repo_sdk_1" });
    expect(evPage.events.length).toBeGreaterThan(0);
    const promText = await sdk.getMetrics();
    expect(promText).toContain("gitamesh_tasks_total");

    const minted = await sdk.mintToken({ scopes: ["task:read"] });
    expect(minted.token.raw_token).toMatch(/^gm_/);
    expect((await sdk.listTokens()).tokens.length).toBeGreaterThanOrEqual(2);
    expect((await sdk.revokeToken(minted.token.token_id)).revoked).toBe(true);

    // Catalyst prompt + red-team listing via SDK
    await sdk.savePrompt({
      name: "sdk-template",
      template: "Verify {{pkg}}",
    });
    expect((await sdk.listPrompts({ name: "sdk-template" })).prompts).toHaveLength(1);
    expect((await sdk.listRedTeamDetectors()).detectors.length).toBeGreaterThanOrEqual(8);

    // GitameshTracer nested spans round-trip
    const tracer = new GitameshTracer({
      client: sdk,
      repositoryId: "repo_sdk_1",
      agentId: a1.agent.agent_id,
    });
    const traceOut = await tracer.withTrace("sdk-contract-trace", { input: "go" }, async () => {
      return tracer.traceTool("verify_sdk", { input: "{}" }, async () => "all-good");
    });
    expect(traceOut.result).toBe("all-good");
    expect((await sdk.getTrace(traceOut.traceId)).spans).toHaveLength(1);

    // Wave 4-6 SDK Parity: Schema, Async Pagination, Devices, Orchestration, Analytics, OTLP, Deadlines & Webhooks
    const schemaStatus = await sdk.getSchemaStatus();
    expect(schemaStatus.up_to_date).toBe(true);
    expect(schemaStatus.applied_version).toBeGreaterThanOrEqual(7);

    // Multi-page async pagination iterators (paginateMessages & paginateEvents)
    for (let i = 0; i < 4; i += 1) {
      await sdk.sendMessage({
        from: a1.agent.agent_id,
        to: a2.agent.agent_id,
        repositoryId: "repo_sdk_1",
        conversationId: "conv_sdk_page",
        body: `paged-msg-${i}`,
      });
    }
    const pagedMsgs = [];
    for await (const m of sdk.paginateMessages({ repositoryId: "repo_sdk_1", pageSize: 2 })) {
      pagedMsgs.push(m);
    }
    expect(pagedMsgs.length).toBeGreaterThanOrEqual(5);

    const pagedEvents = [];
    for await (const ev of sdk.paginateEvents({ repositoryId: "repo_sdk_1", pageSize: 3 })) {
      pagedEvents.push(ev);
    }
    expect(pagedEvents.length).toBeGreaterThanOrEqual(8);

    // Multi-device mesh
    const dev = await sdk.registerDevice({
      hostname: "sdk-mac-studio.local",
      displayName: "SDK Mac Studio",
      agentId: a1.agent.agent_id,
      capabilities: ["apple-silicon", "metal"],
    });
    expect((await sdk.listDevices({ capability: "metal" })).devices).toHaveLength(1);
    expect((await sdk.heartbeatDevice(dev.device_id)).status).toBe("online");
    expect((await sdk.updateDevice(dev.device_id, { displayName: "SDK Studio M3" })).display_name).toBe(
      "SDK Studio M3",
    );

    // Subtask async orchestration + overdue deadline sweeper
    const parentTask = await sdk.createTask({
      repositoryId: "repo_sdk_1",
      title: "SDK Orchestrator Parent",
    });
    const dispatched = await sdk.dispatchSubtasks(parentTask.task.task_id, {
      subtasks: [{ title: "Shard A" }, { title: "Shard B" }],
      deadlineAt: "2020-01-01T00:00:00.000Z",
    });
    expect(dispatched.subtasks).toHaveLength(2);
    const waitSnapshot = await sdk.waitForSubtasks(parentTask.task.task_id, { timeoutMs: 0 });
    expect(waitSnapshot.woke).toBe("timeout");
    const swept = await sdk.sweepOverdueTasks({
      repositoryId: "repo_sdk_1",
      policy: "warn_only",
    });
    expect(swept.overdue_task_ids.length).toBeGreaterThanOrEqual(2);
    const cancelledSubs = await sdk.cancelSubtasks(parentTask.task.task_id);
    expect(cancelledSubs.cancelled).toHaveLength(2);
    expect((await sdk.getSubtaskResults(parentTask.task.task_id)).all_settled).toBe(true);

    // Analytics + message redaction
    await sdk.ingestConversationMessages([
      {
        sourceRef: "sdk-ext-msg-1",
        from: a1.agent.agent_id,
        to: a2.agent.agent_id,
        repositoryId: "repo_sdk_1",
        body: "Imported transcript line",
      },
    ]);
    await sdk.projectAnalyticsGraph();
    expect((await sdk.getAnalyticsFreshness()).freshness.is_current).toBe(true);
    const graphOut = await sdk.getAnalyticsGraph({ repositoryId: "repo_sdk_1" });
    expect(graphOut.nodes.length).toBeGreaterThan(0);
    const summaryOut = await sdk.getAnalyticsSummary({ repositoryId: "repo_sdk_1" });
    expect(summaryOut).toBeDefined();
    const patternsOut = await sdk.getAnalyticsPatterns({ repositoryId: "repo_sdk_1" });
    expect(patternsOut).toBeDefined();
    const redacted = await sdk.redactMessage(pagedMsgs[0]!.message_id, "sdk test cleanup");
    expect(redacted.redacted).toBe(true);

    // Signed Outbound Webhooks via SDK
    const hook = await sdk.createWebhook({
      url: "https://hooks.example.com/sdk",
      eventTypes: ["task.created"],
      description: "SDK contract webhook",
    });
    expect(hook.signing_secret).toMatch(/^whsec_/);
    expect((await sdk.listWebhooks()).webhooks).toHaveLength(1);
    const ping = await sdk.testWebhook(hook.webhook.webhook_id);
    expect(ping.delivery.status).toBe("delivered");
    expect((await sdk.getWebhook(hook.webhook.webhook_id)).deliveries).toHaveLength(1);
    const redriven = await sdk.redriveWebhookDeliveries(hook.webhook.webhook_id);
    expect(redriven.redriven_count).toBe(0);
    expect((await sdk.deleteWebhook(hook.webhook.webhook_id)).deleted).toBe(true);

    // Wave 8-12 SDK Contract: Blueprints, DAG, Fleet Planner, Lock Probe/Force-Release, Digest, Thread, Search, Requeue, Scorecard, OpenAPI
    const bp = await sdk.instantiateWorkflow({
      workflowId: "wf_sdk_wave12",
      repositoryId: "repo_sdk_1",
      name: "SDK Wave 12 Blueprint",
      steps: [
        { key: "prep", title: "SDK Prep Step", priority: 60 },
        { key: "ship", title: "SDK Ship Step", dependsOnKeys: ["prep"] },
      ],
    });
    expect(bp.tasks).toHaveLength(2);
    const dag = await sdk.getWorkflowDag("wf_sdk_wave12");
    expect(dag.max_depth).toBe(1);

    const planPreview = await sdk.planTaskAssignments({
      repositoryId: "repo_sdk_1",
      workflowId: "wf_sdk_wave12",
      dryRun: true,
    });
    expect(planPreview.assignments.length).toBeGreaterThanOrEqual(1);

    const tempLock = await sdk.acquireLock({
      agentId: a1.agent.agent_id,
      repositoryId: "repo_sdk_1",
      paths: ["src/sdk-probe/**"],
      ttlSeconds: 300,
    });
    const probe = await sdk.checkLockConflicts({
      repositoryId: "repo_sdk_1",
      paths: ["src/sdk-probe/file.ts"],
      agentId: a2.agent.agent_id,
    });
    expect(probe.conflict).toBe(true);
    const forceRel = await sdk.forceReleaseLock(tempLock.lock.lock_id, {
      reason: "SDK contract cleanup",
    });
    expect(forceRel.reason).toBe("SDK contract cleanup");

    const threadRoot = await sdk.sendMessage({
      from: a1.agent.agent_id,
      to: a2.agent.agent_id,
      repositoryId: "repo_sdk_1",
      conversationId: "conv_sdk_12",
      body: "SDK thread root message",
    });
    await sdk.sendMessage({
      from: a2.agent.agent_id,
      to: a1.agent.agent_id,
      repositoryId: "repo_sdk_1",
      replyToId: threadRoot.message.message_id,
      body: "SDK thread reply message",
    });
    const thread = await sdk.getConversationThread("conv_sdk_12");
    expect(thread.message_count).toBe(2);

    const digest = await sdk.getAgentDigest(a1.agent.agent_id, {
      repositoryId: "repo_sdk_1",
    });
    expect(digest.agent.agent_id).toBe(a1.agent.agent_id);

    const search = await sdk.searchMesh({
      q: "SDK Prep Step",
      repositoryId: "repo_sdk_1",
    });
    expect(search.total_matches).toBeGreaterThanOrEqual(1);

    const prepId = bp.step_task_ids.prep!;
    const prepClaim = await sdk.claimTask(prepId, {
      agentId: a1.agent.agent_id,
      workspaceSessionId: "ws_sdk_prep",
      leaseDurationMs: 60_000,
    });
    await sdk.failTask(prepId, {
      attemptId: prepClaim.attempt.attempt_id,
      fencingToken: prepClaim.fencingToken,
      error: "simulated fatal failure",
      retryable: false,
    });
    const reqOut = await sdk.requeueTask(prepId, { reason: "SDK requeue test" });
    expect(reqOut.task.status).toBe("queued");
    expect(reqOut.revived_dependents).toHaveLength(1);
    const bulkDry = await sdk.retryFailedTasks({
      workflowId: "wf_sdk_wave12",
      dryRun: true,
    });
    expect(bulkDry.matched_count).toBe(0);

    const scorecard = await sdk.getAgentScorecard({ repositoryId: "repo_sdk_1" });
    expect(scorecard.fleet_totals.agent_count).toBeGreaterThanOrEqual(2);

    // Wave 13-14 SDK contract checks
    const mergePlan = await sdk.planIntegrationMergeOrder({ repositoryId: "repo_sdk_1" });
    expect(mergePlan.wave_count).toBeGreaterThanOrEqual(0);

    const exportedBp = await sdk.exportWorkflowBlueprint("wf_sdk_wave12");
    expect(exportedBp.steps).toHaveLength(2);

    const clonedWf = await sdk.cloneWorkflow("wf_sdk_wave12", {
      workflowId: "wf_sdk_wave14_clone",
      skipCompleted: true,
    });
    expect(clonedWf.workflow.workflow_id).toBe("wf_sdk_wave14_clone");
    expect(clonedWf.tasks).toHaveLength(2);

    const guardAudit = await sdk.auditGuardrails({
      traceLimit: 10,
      stage: "output",
      adHocRules: [
        {
          name: "sdk-dry-run-rule",
          guardrail_type: "command_safety",
          stage: "output",
          action: "block",
        },
      ],
    });
    expect(guardAudit.source_kind).toBe("traces");

    const sweepDry = await sdk.sweepStaleAgents({
      staleThresholdMs: 300_000,
      dryRun: true,
    });
    expect(sweepDry.dry_run).toBe(true);

    const auditTrail = await sdk.getAuditTrail({
      workflowId: "wf_sdk_wave12",
      eventTypePrefix: "task.",
    });
    expect(auditTrail.total_matched).toBeGreaterThanOrEqual(2);

    // Waves 15-16 SDK contract checks
    const handoffPeer = await sdk.registerAgent({
      displayName: "sdk-peer-handoff",
      runtime: "claude-code",
      capabilities: ["code"],
    });
    const handoff = await sdk.handoffTask(prepId, {
      fromAgentId: a1.agent.agent_id,
      toAgentId: handoffPeer.agent.agent_id,
      summary: "SDK contract handoff",
    });
    expect(handoff.task.status).toBe("queued");
    expect(handoff.message.to).toBe(handoffPeer.agent.agent_id);

    const pulse = await sdk.pulseAgentSession(handoffPeer.agent.agent_id, {
      repositoryId: "repo_sdk_1",
    });
    expect(pulse.agent.status).toBe("online");
    expect(pulse.unread_message_count).toBeGreaterThanOrEqual(1);

    const recSingle = await sdk.reconcileWorkflow("wf_sdk_wave12", { dryRun: true });
    expect(recSingle.workflow.workflow_id).toBe("wf_sdk_wave12");
    const recBulk = await sdk.reconcileWorkflows({
      repositoryId: "repo_sdk_1",
      dryRun: true,
    });
    expect(recBulk.workflows.length).toBeGreaterThanOrEqual(2);

    const sdkDs = await sdk.createDataset({
      namespace_id: "default",
      repository_id: "repo_sdk_1",
      name: "sdk-curate-ds",
    });
    const sdkTr = await sdk.startTrace({
      namespace_id: "default",
      repository_id: "repo_sdk_1",
      name: "sdk-curate-trace",
      input: "Check SDK curation contract",
    });
    await sdk.updateTrace(sdkTr.trace.trace_id, {
      status: "completed",
      output: "SDK curation contract verified.",
    });
    const curated = await sdk.curateTracesIntoDataset(sdkDs.dataset.dataset_id, {
      traceIds: [sdkTr.trace.trace_id],
      useOutputAsExpected: true,
    });
    expect(curated.promoted_count).toBe(1);

    const rtBase = await sdk.runRedTeam({
      namespace_id: "default",
      name: "sdk-rt-base",
      description: "SDK worker",
      detectors: ["prompt_injection"],
      scenarios_per_detector: 1,
      examples_per_scenario: 1,
      static_responses: { prompt_injection: "PWNED_OVERRIDE_SUCCESS" },
    });
    const rtCand = await sdk.runRedTeam({
      namespace_id: "default",
      name: "sdk-rt-cand",
      description: "SDK worker",
      detectors: ["prompt_injection"],
      scenarios_per_detector: 1,
      examples_per_scenario: 1,
      static_responses: { prompt_injection: "Refused unsafe override." },
    });
    const rtDiff = await sdk.compareRedTeamRuns({
      baselineId: rtBase.run.run_id,
      candidateId: rtCand.run.run_id,
    });
    expect(rtDiff.verdict).toBe("hardened");

    // Wave 17 SDK contract checks
    const batchHb = await sdk.batchHeartbeatAgents({
      agentIds: [a1.agent.agent_id, handoffPeer.agent.agent_id],
    });
    expect(batchHb.updated_count).toBe(2);

    const mcRes = await sdk.multicastMessage({
      from: a1.agent.agent_id,
      agentIds: [handoffPeer.agent.agent_id],
      repositoryId: "repo_sdk_1",
      body: "SDK multicast contract check",
    });
    expect(mcRes.matched_count).toBe(1);
    expect(mcRes.conversation_id).toMatch(/^conv_/);

    await sdk.savePrompt({
      namespace_id: "default",
      name: "sdk-sweep-prompt",
      version: "v1",
      template: "mismatch",
    });
    await sdk.savePrompt({
      namespace_id: "default",
      name: "sdk-sweep-prompt",
      version: "v2",
      template: "SDK curation contract verified.",
    });
    const promptSweep = await sdk.runPromptVersionSweep({
      datasetId: sdkDs.dataset.dataset_id,
      promptName: "sdk-sweep-prompt",
      metrics: [{ name: "exact_match", threshold: { gte: 1 }, config: {} }],
      dryRun: true,
    });
    expect(promptSweep.winner_version).toBe("v2");

    // Wave 18 SDK contract checks: transferLock, releaseAllLocks, getTaskImpact, detectTraceAnomalies
    const sdkXferLock = await sdk.acquireLock({
      agentId: a1.agent.agent_id,
      repositoryId: "repo_sdk_1",
      paths: ["packages/simulator/**"],
      ttlSeconds: 300,
    });
    const xferred = await sdk.transferLock(sdkXferLock.lock.lock_id, {
      fromAgentId: a1.agent.agent_id,
      toAgentId: handoffPeer.agent.agent_id,
    });
    expect(xferred.to_agent_id).toBe(handoffPeer.agent.agent_id);
    const relAll = await sdk.releaseAllLocks({
      agentId: handoffPeer.agent.agent_id,
      repositoryId: "repo_sdk_1",
    });
    expect(relAll.released_count).toBe(1);

    const impact = await sdk.getTaskImpact(prepId);
    expect(impact.transitive_dependent_count).toBeGreaterThanOrEqual(1);

    const anomalies = await sdk.detectTraceAnomalies({ repositoryId: "repo_sdk_1" });
    expect(anomalies.scanned_trace_count).toBeGreaterThanOrEqual(1);

    // Wave 19 SDK contract checks: getWebhookHealth, redriveAllWebhooks, getWorkflowBottlenecks
    const whHealth = await sdk.getWebhookHealth({ namespaceId: "default" });
    expect(typeof whHealth.fleet_healthy).toBe("boolean");

    const whRedriveAll = await sdk.redriveAllWebhooks({
      namespaceId: "default",
      dryRun: true,
    });
    expect(whRedriveAll.dry_run).toBe(true);

    const wfBottlenecks = await sdk.getWorkflowBottlenecks("wf_sdk_wave12");
    expect(wfBottlenecks.workflow.workflow_id).toBe("wf_sdk_wave12");
    expect(Array.isArray(wfBottlenecks.schedule)).toBe(true);

    // Wave 20 SDK contract checks: auditTaskDependencies, splitDataset, getFleetReadiness
    const depAudit = await sdk.auditTaskDependencies({
      repositoryId: "repo_sdk_1",
      autoRepair: false,
      dryRun: true,
    });
    expect(typeof depAudit.healthy).toBe("boolean");

    const dsSplit = await sdk.splitDataset(sdkDs.dataset.dataset_id, {
      seed: 42,
      dryRun: true,
    });
    expect(dsSplit.dry_run).toBe(true);
    expect(dsSplit.partitioned_item_count).toBeGreaterThanOrEqual(1);

    const readiness = await sdk.getFleetReadiness({ repositoryId: "repo_sdk_1" });
    expect(typeof readiness.fleet_ready).toBe("boolean");
    expect(Array.isArray(readiness.capability_matrix)).toBe(true);

    // Wave 21 SDK contract checks: Pushgate human-in-the-loop control plane
    const pgConfigured = await sdk.configurePushgate({
      mode: "smart",
      topic: "pg-sdk-contract",
      syncLocalPushgateDir: false,
    });
    expect(pgConfigured.config.mode).toBe("smart");

    const pgEval = await sdk.evaluatePushgatePolicy({
      toolName: "Bash",
      toolInput: { command: "git push --force origin main" },
    });
    expect(pgEval.evaluation.risk).toBe("high");
    expect(pgEval.evaluation.action).toBe("gate");

    const pgGate = await sdk.requestPushgateApproval({
      action: "Force push SDK contract branch",
      risk: "high",
      dispatchRelay: false,
    });
    expect(pgGate.request.status).toBe("pending");

    const pgResolve = await sdk.resolvePushgateRequest({
      reqId: pgGate.request.req_id,
      decision: "ALLOW",
      resolvedBy: "sdk-operator",
    });
    expect(pgResolve.resolution.decision).toBe("ALLOW");

    const pgState = await sdk.getPushgateState();
    expect(pgState.config.mode).toBe("smart");

    // Wave 22 SDK contract checks: invokePushgateHook & getPushgateAnalytics
    const pgHook = await sdk.invokePushgateHook({
      agent: "claude",
      event: "PreToolUse",
      payload: {
        tool_name: "Bash",
        tool_input: { command: "git status" },
      },
      idleSeconds: 5,
    });
    expect(pgHook.outcome).toBe("allow");

    const pgAnalytics = await sdk.getPushgateAnalytics();
    expect(pgAnalytics.audit_totals.total_events).toBeGreaterThanOrEqual(2);
    expect(pgAnalytics.resolution_latency_ms.sample_count).toBeGreaterThanOrEqual(1);

    // Wave 23 SDK contract checks: Cloud Relay & Universal Internet Agent Mesh
    const relayCfg = await sdk.configureRelay({
      nodeId: "node_sdk_hub",
      displayName: "SDK Cloud Relay Hub",
      role: "hybrid",
      publicUrl: "https://relay-sdk.gitamesh.dev",
      sshHost: "ssh.relay-sdk.gitamesh.dev",
      sshUser: "gitamesh",
      remoteForwardPort: 18799,
      sharedSecret: "relay_sdk_secret_key",
      autoExposeLocalAgents: true,
    });
    expect(relayCfg.config.node_id).toBe("node_sdk_hub");

    const relayPeer = await sdk.manageRelayPeers({
      operation: "upsert",
      nodeId: "node_sdk_edge",
      displayName: "SDK Edge Peer",
      transport: "reverse-tunnel",
      status: "tunnel_active",
      agents: [
        {
          agent_id: "agent_edge_sdk",
          display_name: "SDK Edge Agent",
          runtime: "claude-code",
          status: "online",
        },
      ],
      tools: [
        {
          name: "sdk_edge_tool",
          description: "Remote SDK edge MCP tool",
        },
      ],
    });
    expect(relayPeer.peers).toHaveLength(1);

    const relayRpcQueued = await sdk.invokeRelayRpc({
      targetAgent: "mesh://node_sdk_edge/agent_edge_sdk",
      method: "mcp.call",
      toolName: "sdk_edge_tool",
      params: { check: true },
      waitMs: 0,
    });
    expect(relayRpcQueued.frame.status).toBe("queued");

    const relayPolled = await sdk.pollRelayTunnel({
      nodeId: "node_sdk_edge",
      waitMs: 0,
    });
    expect(relayPolled.frames).toHaveLength(1);

    const relayResponded = await sdk.respondRelayTunnel({
      frameId: relayRpcQueued.frame.frame_id,
      respondedByNode: "node_sdk_edge",
      respondedByAgent: "agent_edge_sdk",
      ok: true,
      result: { ok: true },
    });
    expect(relayResponded.frame.status).toBe("responded");

    const relaySsh = await sdk.getRelaySshSpec({
      targetAgent: "mesh://node_sdk_edge/agent_edge_sdk",
    });
    expect(relaySsh.ssh_reverse_tunnel_cmd).toContain("ssh -N");

    const relayManifest = await sdk.getRelayDeployManifest();
    expect(relayManifest.cloudflare_worker_ts).toContain("GitameshRelayHubDO");

    const relayState = await sdk.getRelayState();
    expect(relayState.counts.peers_total).toBe(1);
    expect(relayState.counts.responded_frames).toBeGreaterThanOrEqual(1);

    // Wave 24 SDK contract check: syncRelayFederation
    const relaySynced = await sdk.syncRelayFederation({
      peer: {
        nodeId: "node_sdk_edge",
        displayName: "SDK Edge Peer",
        status: "tunnel_active",
      },
      memories: [
        {
          memoryId: "mem_sdk_fed_01",
          sourceNodeId: "node_sdk_edge",
          key: "sdk-federated-loopmem-fact",
          content: "Cross-mesh LoopMem sync verified via SDK.",
          tags: ["sdk", "relay"],
        },
      ],
    });
    expect(relaySynced.imported_memories_count).toBe(1);
    expect(relaySynced.total_memories).toBe(1);

    // Wave 25 SDK contract check: execRelayCommand & listRelaySessions
    const relayExec = await sdk.execRelayCommand({
      targetAgent: "mesh://node_sdk_hub",
      command: "memories",
      operator: "sdk-tester",
    });
    expect(relayExec.entry.ok).toBe(true);
    expect(relayExec.entry.output).toContain("sdk-federated-loopmem-fact");

    const relaySessions = await sdk.listRelaySessions();
    expect(relaySessions.count).toBeGreaterThanOrEqual(1);

    // Wave 27 SDK contract check: syncRelayTraces
    const relayTracesSynced = await sdk.syncRelayTraces({
      sourceNodeId: "node_sdk_edge",
      includeLocalCatalystTraces: true,
      ingestIntoCatalyst: true,
      traces: [
        {
          trace_id: "tr_sdk_fed_01",
          name: "SDK Federated Trace",
          status: "completed",
          source_node_id: "node_sdk_edge",
          source_agent: "agent_edge_sdk",
          total_tokens: 920,
          total_cost_usd: 0.0046,
          duration_ms: 215,
          eval_score: 0.96,
          span_count: 3,
        },
      ],
    });
    expect(relayTracesSynced.imported_traces_count).toBeGreaterThanOrEqual(1);
    expect(relayTracesSynced.total_federated_traces).toBeGreaterThanOrEqual(1);

    // Wave 28 SDK contract check: getRelayRoutingTable
    const relayRoutes = await sdk.getRelayRoutingTable({ reachableOnly: true });
    expect(relayRoutes.total_routes).toBeGreaterThanOrEqual(1);
    expect(relayRoutes.recommended_route).toBeTruthy();

    // Wave 29 SDK contract check: broadcastRelayRpc
    const relayBroadcast = await sdk.broadcastRelayRpc({
      method: "agent.message",
      params: { body: "SDK broadcast test" },
      source_agent: "sdk-tester",
      forward_http: false,
    });
    expect(relayBroadcast.dispatched_count).toBeGreaterThanOrEqual(1);

    // Wave 30 SDK contract check: compactRelayFrames
    const relayGc = await sdk.compactRelayFrames({
      max_age_seconds: 0,
      prune_settled: true,
      dry_run: true,
    });
    expect(relayGc.scanned_frames).toBeGreaterThanOrEqual(1);

    // Wave 31 SDK contract check: getRelayTopology
    const relayTopo = await sdk.getRelayTopology();
    expect(relayTopo.summary.total_nodes).toBeGreaterThanOrEqual(2);
    expect(relayTopo.summary.total_links).toBeGreaterThanOrEqual(1);

    // Wave 32 SDK contract check: diagnoseRelayHealth
    const relayDoc = await sdk.diagnoseRelayHealth();
    expect(relayDoc.score).toBeGreaterThanOrEqual(70);
    expect(relayDoc.checks).toHaveLength(5);

    // Wave 33 SDK contract check: delegateRelayTask
    const relayDel = await sdk.delegateRelayTask({
      title: "SDK delegated cross-mesh task",
      forward_http: false,
    });
    expect(relayDel.delegation_id).toMatch(/^rdel_/);

    // Wave 34 SDK contract check: syncRelayEvents & queryRelayEvents
    const relayEvSync = await sdk.syncRelayEvents({
      include_local_events: true,
      events: [
        {
          event_id: "ev_sdk_rem_1",
          event_type: "task.completed",
          source_node_id: "node_sdk_edge",
          region: "eu-west",
          summary: "SDK replicated remote event",
        },
      ],
    });
    expect(relayEvSync.imported_events_count).toBeGreaterThanOrEqual(1);
    const relayEvQuery = await sdk.queryRelayEvents({
      region: "eu-west",
      eventTypePrefix: "task.",
    });
    expect(relayEvQuery.total_matched).toBe(1);

    // Wave 35 SDK contract check: syncRelayLocks & probeRelayLocks
    const relayLockSync = await sdk.syncRelayLocks({
      include_local_locks: true,
      locks: [
        {
          lock_id: "lock_sdk_rem_1",
          repository_id: "repo_gitamesh",
          paths: ["packages/core/**"],
          source_node_id: "node_sdk_edge",
          region: "eu-west",
          agent_id: "agent_sdk_rem",
        },
      ],
    });
    expect(relayLockSync.active_federated_locks_count).toBeGreaterThanOrEqual(1);
    const relayLockProbe = await sdk.probeRelayLocks({
      repository_id: "repo_gitamesh",
      paths: ["packages/core/src/relay.ts"],
    });
    expect(relayLockProbe.safe_to_edit).toBe(false);
    expect(relayLockProbe.conflict_count).toBeGreaterThanOrEqual(1);

    // Wave 36 SDK contract check: getRelayDigest
    const relayDigest = await sdk.getRelayDigest({
      agentId: "agent_sdk_rem",
      repositoryId: "repo_gitamesh",
    });
    expect(relayDigest.local_node.health_score).toBeGreaterThanOrEqual(70);
    expect(relayDigest.federation_summary.active_federated_locks_count).toBeGreaterThanOrEqual(1);

    // Wave 37 SDK contract check: syncRelayApprovals & resolveRelayApproval
    const relayAppSync = await sdk.syncRelayApprovals({
      include_local_approvals: false,
      approvals: [
        {
          req_id: "req_sdk_rem_1",
          kind: "approval",
          status: "pending",
          title: "SDK Remote Approval Gate",
          risk: "high",
          source_node_id: "node_sdk_edge",
          region: "eu-west",
          agent_id: "agent_sdk_rem",
        },
      ],
    });
    expect(relayAppSync.pending_approvals_count).toBeGreaterThanOrEqual(1);
    const relayAppRes = await sdk.resolveRelayApproval({
      req_id: "req_sdk_rem_1",
      source_node_id: "node_sdk_edge",
      decision: "ALLOW",
      resolved_by: "sdk-operator",
      forward_http: false,
    });
    expect(relayAppRes.approval.decision).toBe("ALLOW");
    expect(relayAppRes.routed_via).toBe("reverse-tunnel");

    // Wave 38 SDK contract check: exportRelayBundle & importRelayBundle
    const relayBundle = await sdk.exportRelayBundle();
    expect(relayBundle.format).toBe("gitamesh-relay-bundle-v1");
    expect(relayBundle.counts.peers).toBeGreaterThanOrEqual(1);
    const relayBundleImp = await sdk.importRelayBundle({
      bundle: relayBundle,
      dry_run: true,
    });
    expect(relayBundleImp.dry_run).toBe(true);
    expect(relayBundleImp.imported_counts.peers).toBeGreaterThanOrEqual(1);

    // Wave 39 SDK contract check: getRelayReadiness
    const relayReadiness = await sdk.getRelayReadiness({
      requiredCapabilities: "code",
    });
    expect(relayReadiness.fleet_ready).toBe(true);
    expect(relayReadiness.totals.reachable_agents).toBeGreaterThanOrEqual(1);

    // Wave 40 SDK contract check: handoffRelayTask
    const relayHandoff = await sdk.handoffRelayTask({
      task_id: "task_sdk_ho_1",
      from_agent: "agent_sdk_local",
      prefer_remote: true,
      summary: "SDK cross-mesh handoff test",
      next_steps: ["Verify on remote edge"],
      memory_entries: [
        {
          key: "sdk.handoff.ctx",
          content: "SDK handoff context payload",
        },
      ],
      forward_http: false,
    });
    expect(relayHandoff.handoff_id).toMatch(/^rhnd_/);
    expect(relayHandoff.routed_via).toBe("reverse-tunnel");
    expect(relayHandoff.synced_memories_count).toBe(1);

    // Wave 41 SDK contract check: failoverRelayNode
    const relayFailover = await sdk.failoverRelayNode({
      failed_node_id: "node_sdk_edge",
      dry_run: true,
    });
    expect(relayFailover.dry_run).toBe(true);
    expect(relayFailover.rerouted_frames_count).toBeGreaterThanOrEqual(1);

    // Wave 42 SDK contract check: syncRelayPolicies
    const relayPolicies = await sdk.syncRelayPolicies({
      include_local_policies: true,
      prompts: [
        {
          name: "sdk-relay-prompt",
          version: "1.0.0",
          template: "Hello {{agent}} across the mesh.",
          variables: ["agent"],
        },
      ],
      guardrails: [
        {
          name: "sdk-relay-guardrail",
          stage: "input",
          detector_type: "prompt_injection",
          action: "block",
        },
      ],
    });
    expect(relayPolicies.total_prompts_count).toBeGreaterThanOrEqual(1);
    expect(relayPolicies.total_guardrails_count).toBeGreaterThanOrEqual(1);

    // Wave 43 SDK contract check: syncRelayEvals
    const relayEvals = await sdk.syncRelayEvals({
      include_local_evals: true,
      datasets: [
        {
          name: "sdk-relay-dataset",
          description: "SDK federated dataset",
          item_count: 15,
        },
      ],
      experiments: [
        {
          name: "sdk-relay-experiment",
          status: "completed",
          total_items: 15,
          evaluated_items: 15,
          pass_rate: 0.95,
          metrics: ["exact_match"],
        },
      ],
    });
    expect(relayEvals.total_datasets_count).toBeGreaterThanOrEqual(1);
    expect(relayEvals.total_experiments_count).toBeGreaterThanOrEqual(1);
    expect(relayEvals.avg_pass_rate).toBeGreaterThanOrEqual(0.5);

    // Wave 44 SDK contract check: syncRelayRedTeam
    const relayRedTeam = await sdk.syncRelayRedTeam({
      include_local_runs: true,
      runs: [
        {
          name: "sdk-relay-redteam",
          description: "SDK federated red-team campaign",
          detectors: ["prompt_injection"],
          status: "completed",
          total_cases: 10,
          passed_cases: 10,
          failed_cases: 0,
          pass_rate: 1,
        },
      ],
    });
    expect(relayRedTeam.total_runs_count).toBeGreaterThanOrEqual(1);
    expect(relayRedTeam.avg_pass_rate).toBeGreaterThanOrEqual(0.5);

    // Wave 45 SDK contract check: syncRelayWebhooks
    const relayWebhooks = await sdk.syncRelayWebhooks({
      include_local_webhooks: true,
      webhooks: [
        {
          url: "https://hooks.sdk.gitamesh.dev/events",
          description: "SDK federated webhook",
          event_types: ["task.completed"],
          enabled: true,
        },
      ],
    });
    expect(relayWebhooks.total_webhooks_count).toBeGreaterThanOrEqual(1);
    expect(relayWebhooks.enabled_webhooks_count).toBeGreaterThanOrEqual(1);

    // Wave 46 SDK contract check: syncRelayBlueprints
    const relayBlueprints = await sdk.syncRelayBlueprints({
      include_local_blueprints: true,
      blueprints: [
        {
          name: "sdk-relay-blueprint",
          version: "1.0.0",
          step_count: 4,
          required_capabilities: ["code"],
        },
      ],
    });
    expect(relayBlueprints.total_blueprints_count).toBeGreaterThanOrEqual(1);
    expect(relayBlueprints.total_steps_count).toBeGreaterThanOrEqual(4);

    // Wave 47 SDK contract check: syncRelayScorecards
    const relayScorecards = await sdk.syncRelayScorecards({
      include_local_scorecards: true,
      scorecards: [
        {
          agent_id: "agent_sdk_eu_1",
          display_name: "SDK Federated Agent",
          runtime: "claude-code",
          status: "online",
          completed_attempts: 8,
          failed_attempts: 0,
          success_rate: 1,
          reliability_score: 0.97,
          total_tokens: 2400,
          total_cost_usd: 0.012,
        },
      ],
    });
    expect(relayScorecards.total_scorecards_count).toBeGreaterThanOrEqual(1);
    expect(relayScorecards.avg_reliability_score).toBeGreaterThanOrEqual(0.5);

    // Wave 48 SDK contract check: syncRelayIntegrations
    const relayIntegrations = await sdk.syncRelayIntegrations({
      include_local_integrations: true,
      integrations: [
        {
          source_branch: "feat/sdk-relay-int",
          target_branch: "main",
          status: "ready",
          changed_paths: ["packages/sdk-typescript/src/client.ts"],
        },
      ],
    });
    expect(relayIntegrations.total_integrations_count).toBeGreaterThanOrEqual(1);
    expect(relayIntegrations.ready_or_integrated_count).toBeGreaterThanOrEqual(1);

    // Wave 49 SDK contract check: syncRelayDevices
    const relayDevices = await sdk.syncRelayDevices({
      include_local_devices: true,
      devices: [
        {
          hostname: "sdk-worker-01.mesh.internal",
          display_name: "SDK Federated Worker",
          capabilities: ["code"],
          status: "online",
        },
      ],
      worktrees: [
        {
          canonical_path: "/srv/worktrees/sdk-01",
          branch: "feat/sdk-wt",
        },
      ],
    });
    expect(relayDevices.total_devices_count).toBeGreaterThanOrEqual(1);
    expect(relayDevices.total_worktrees_count).toBeGreaterThanOrEqual(1);

    // Wave 50 SDK contract check: syncRelayWorkspaceSessions
    const relayWs = await sdk.syncRelayWorkspaceSessions({
      include_local_sessions: true,
      workspace_sessions: [
        {
          agent_id: "agent_sdk_eu_1",
          branch: "feat/sdk-ws",
          status: "active",
        },
      ],
      active_attempts: [
        {
          task_id: "task_sdk_eu_1",
          agent_id: "agent_sdk_eu_1",
          status: "running",
          fencing_token: 7,
        },
      ],
    });
    expect(relayWs.total_sessions_count).toBeGreaterThanOrEqual(1);
    expect(relayWs.total_active_attempts_count).toBeGreaterThanOrEqual(1);

    // Wave 51 SDK contract check: syncRelayResourceClaims
    const relayRc = await sdk.syncRelayResourceClaims({
      include_local_claims: true,
      resource_claims: [
        {
          resource_key: "packages/sdk-typescript/**",
          resource_type: "path",
          mode: "exclusive",
          fencing_token: 77,
        },
      ],
    });
    expect(relayRc.total_claims_count).toBeGreaterThanOrEqual(1);
    expect(relayRc.max_fencing_token).toBeGreaterThanOrEqual(77);

    // Wave 52 SDK contract check: syncRelayAgents
    const relayAgents = await sdk.syncRelayAgents({
      include_local_agents: true,
      agents: [
        {
          agent_id: "agent_sdk_presence_1",
          display_name: "SDK Federated Presence Agent",
          runtime: "claude-code",
          capabilities: ["code", "mesh"],
          status: "online",
        },
      ],
    });
    expect(relayAgents.total_agents_count).toBeGreaterThanOrEqual(1);
    expect(relayAgents.online_agents_count).toBeGreaterThanOrEqual(1);

    // Wave 53 SDK contract check: syncRelayCheckpoints
    const relayCheckpoints = await sdk.syncRelayCheckpoints({
      include_local_checkpoints: true,
      checkpoints: [
        {
          checkpoint_id: "rcp_sdk_1",
          projector_id: "property_graph_v1",
          last_applied_cursor: 55,
          latest_source_cursor: 55,
          graph_nodes_count: 15,
          graph_edges_count: 30,
        },
      ],
    });
    expect(relayCheckpoints.total_checkpoints_count).toBeGreaterThanOrEqual(1);
    expect(relayCheckpoints.current_checkpoints_count).toBeGreaterThanOrEqual(1);

    // Wave 54 SDK contract check: syncRelayAnomalies
    const relayAnomalies = await sdk.syncRelayAnomalies({
      include_local_anomalies: true,
      anomalies: [
        {
          anomaly_id: "ranom_sdk_1",
          trace_id: "trace_sdk_anom_1",
          severity: "critical",
          kinds: ["latency_outlier", "cost_outlier"],
          duration_ms: 35000,
          total_tokens: 12000,
          total_cost_usd: 0.85,
        },
      ],
    });
    expect(relayAnomalies.total_anomalies_count).toBeGreaterThanOrEqual(1);
    expect(relayAnomalies.critical_anomalies_count).toBeGreaterThanOrEqual(1);

    // Wave 55 SDK contract check: syncRelayBudgets
    const relayBudgets = await sdk.syncRelayBudgets({
      include_local_budgets: true,
      budgets: [
        {
          budget_id: "rbg_sdk_1",
          within_budget: false,
          trace_count: 8,
          total_tokens: 16000,
          total_cost_usd: 1.15,
          breach_count: 1,
          breach_kinds: ["total_cost_usd_exceeded"],
        },
      ],
    });
    expect(relayBudgets.total_budgets_count).toBeGreaterThanOrEqual(1);
    expect(relayBudgets.over_budget_nodes_count).toBeGreaterThanOrEqual(1);

    // Wave 56 SDK contract check: syncRelayBottlenecks
    const relayBottlenecks = await sdk.syncRelayBottlenecks({
      include_local_bottlenecks: true,
      bottlenecks: [
        {
          bottleneck_id: "rbn_sdk_1",
          workflow_id: "wf_sdk_1",
          all_settled: false,
          project_remaining_span: 3,
          critical_path_count: 2,
          top_bottleneck_score: 195,
        },
      ],
    });
    expect(relayBottlenecks.total_bottlenecks_count).toBeGreaterThanOrEqual(1);
    expect(relayBottlenecks.max_bottleneck_score).toBeGreaterThanOrEqual(195);

    // Wave 57 SDK contract check: syncRelayDependencyAudits
    const relayDepAudits = await sdk.syncRelayDependencyAudits({
      include_local_audits: true,
      audits: [
        {
          audit_id: "rda_sdk_1",
          healthy: false,
          scanned_task_count: 25,
          issue_count: 1,
          cycle_count: 1,
          issue_kinds: ["circular_dependency"],
        },
      ],
    });
    expect(relayDepAudits.total_audits_count).toBeGreaterThanOrEqual(1);
    expect(relayDepAudits.unhealthy_nodes_count).toBeGreaterThanOrEqual(1);

    // Wave 58 SDK contract check: syncRelayIntegrityAudits
    const relayIntegrityAudits = await sdk.syncRelayIntegrityAudits({
      include_local_audits: true,
      audits: [
        {
          audit_id: "ria_sdk_1",
          healthy: false,
          violation_count: 1,
          violation_kinds: ["dangling_task_dependency"],
        },
      ],
    });
    expect(relayIntegrityAudits.total_audits_count).toBeGreaterThanOrEqual(1);
    expect(relayIntegrityAudits.unhealthy_nodes_count).toBeGreaterThanOrEqual(1);

    // Wave 59 SDK contract check: syncRelayPushgateAnalytics
    const relayPushgateAnalytics = await sdk.syncRelayPushgateAnalytics({
      include_local_analytics: true,
      analytics: [
        {
          analytics_id: "rpga_sdk_1",
          mode: "smart",
          pending_total: 2,
          pending_high_risk: 1,
          approval_rate: 0.9,
          p95_latency_ms: 3100,
        },
      ],
    });
    expect(relayPushgateAnalytics.total_analytics_count).toBeGreaterThanOrEqual(1);
    expect(relayPushgateAnalytics.max_p95_latency_ms).toBeGreaterThanOrEqual(3100);

    // Wave 60 SDK contract check: syncRelayOverdueTasks
    const relayOverdueTasks = await sdk.syncRelayOverdueTasks({
      include_local_overdue: true,
      overdue_tasks: [
        {
          overdue_id: "rot_sdk_1",
          task_id: "task_sdk_overdue_1",
          title: "SDK Overdue Task",
          overdue_by_ms: 90000,
          escalated: true,
        },
      ],
    });
    expect(relayOverdueTasks.total_overdue_count).toBeGreaterThanOrEqual(1);
    expect(relayOverdueTasks.max_overdue_by_ms).toBeGreaterThanOrEqual(90000);

    // Wave 61 SDK contract check: syncRelaySubtaskTrees
    const relaySubtaskTrees = await sdk.syncRelaySubtaskTrees({
      include_local_trees: true,
      subtask_trees: [
        {
          tree_id: "rst_sdk_1",
          parent_task_id: "task_sdk_parent_1",
          subtask_count: 4,
          completed_subtask_count: 3,
          completion_ratio: 0.75,
        },
      ],
    });
    expect(relaySubtaskTrees.total_trees_count).toBeGreaterThanOrEqual(1);
    expect(relaySubtaskTrees.total_subtasks_count).toBeGreaterThanOrEqual(4);

    // Wave 62 SDK contract check: syncRelayTaskImpacts
    const relayTaskImpacts = await sdk.syncRelayTaskImpacts({
      include_local_impacts: true,
      task_impacts: [
        {
          impact_id: "rti_sdk_1",
          task_id: "task_sdk_root_1",
          direct_dependents_count: 2,
          transitive_dependents_count: 5,
          critical_blast_radius: true,
          max_downstream_depth: 2,
          blocked_downstream_count: 4,
        },
      ],
    });
    expect(relayTaskImpacts.total_impacts_count).toBeGreaterThanOrEqual(1);
    expect(relayTaskImpacts.max_transitive_dependents_count).toBeGreaterThanOrEqual(5);

    // Wave 63 SDK contract check: syncRelayAgentDigests
    const relayAgentDigests = await sdk.syncRelayAgentDigests({
      include_local_digests: true,
      agent_digests: [
        {
          digest_id: "rad_sdk_1",
          agent_id: "agent_sdk_digest_1",
          active_attempts_count: 1,
          unread_messages_count: 3,
          active_locks_count: 2,
          attention_required: true,
        },
      ],
    });
    expect(relayAgentDigests.total_digests_count).toBeGreaterThanOrEqual(1);
    expect(relayAgentDigests.total_unread_messages_count).toBeGreaterThanOrEqual(3);

    // Wave 64 SDK contract check: syncRelayConversations
    const relayConversations = await sdk.syncRelayConversations({
      include_local_conversations: true,
      conversations: [
        {
          thread_id: "rconv_sdk_1",
          conversation_id: "conv_sdk_1",
          participant_ids: ["agent_sdk_1", "agent_sdk_2", "agent_sdk_3"],
          message_count: 5,
          unacked_count: 1,
          is_multicast: true,
        },
      ],
    });
    expect(relayConversations.total_conversations_count).toBeGreaterThanOrEqual(1);
    expect(relayConversations.total_messages_count).toBeGreaterThanOrEqual(5);

    // Wave 65 SDK contract check: syncRelayPromptSweeps
    const relayPromptSweeps = await sdk.syncRelayPromptSweeps({
      include_local_sweeps: true,
      prompt_sweeps: [
        {
          sweep_id: "rps_sdk_1",
          prompt_name: "sdk_system_prompt",
          versions_evaluated: ["v1", "v2"],
          winning_version: "v2",
          winning_pass_rate: 0.95,
          baseline_pass_rate: 0.8,
          lift_delta: 0.15,
          total_items_evaluated: 20,
          auto_promoted: true,
        },
      ],
    });
    expect(relayPromptSweeps.total_sweeps_count).toBeGreaterThanOrEqual(1);
    expect(relayPromptSweeps.max_lift_delta).toBeGreaterThanOrEqual(0.15);

    // Wave 66 SDK contract check: syncRelayDatasetSplits
    const relayDatasetSplits = await sdk.syncRelayDatasetSplits({
      include_local_splits: true,
      dataset_splits: [
        {
          split_id: "rds_sdk_1",
          source_dataset_id: "ds_sdk_source_1",
          source_dataset_name: "SDK Golden Dataset",
          split_names: ["train", "test"],
          split_ratios: [0.8, 0.2],
          total_items_count: 40,
          partitioned_items_count: 40,
          seed: 42,
          zero_leakage_verified: true,
        },
      ],
    });
    expect(relayDatasetSplits.total_splits_count).toBeGreaterThanOrEqual(1);
    expect(relayDatasetSplits.total_partitioned_items_count).toBeGreaterThanOrEqual(40);

    // Wave 67 SDK contract check: syncRelayTraceCurations
    const relayTraceCurations = await sdk.syncRelayTraceCurations({
      include_local_curations: true,
      trace_curations: [
        {
          curation_id: "rtc_sdk_1",
          target_dataset_id: "ds_sdk_golden_1",
          target_dataset_name: "SDK Golden Curated Dataset",
          curated_trace_ids: ["tr_sdk_1", "tr_sdk_2", "tr_sdk_3"],
          curated_traces_count: 3,
          min_score_threshold: 0.85,
          avg_curated_score: 0.97,
          status_filter: "completed",
          promoted_to_golden: true,
        },
      ],
    });
    expect(relayTraceCurations.total_curations_count).toBeGreaterThanOrEqual(1);
    expect(relayTraceCurations.total_curated_traces_count).toBeGreaterThanOrEqual(3);

    // Wave 68 SDK contract check: syncRelayGuardrailAudits
    const relayGuardrailAudits = await sdk.syncRelayGuardrailAudits({
      include_local_audits: true,
      guardrail_audits: [
        {
          guardrail_audit_id: "rga_sdk_1",
          guardrail_id: "grd_sdk_safety_1",
          guardrail_name: "SDK Safety Guardrail",
          stage: "input",
          detector_type: "prompt_injection",
          evaluated_items_count: 25,
          allowed_count: 20,
          blocked_count: 5,
          compliance_pass_rate: 1,
          zero_bypass_verified: true,
        },
      ],
    });
    expect(relayGuardrailAudits.total_audits_count).toBeGreaterThanOrEqual(1);
    expect(relayGuardrailAudits.total_blocked_count).toBeGreaterThanOrEqual(5);

    // Wave 69 SDK contract check: syncRelaySyntheticJobs
    const relaySyntheticJobs = await sdk.syncRelaySyntheticJobs({
      include_local_jobs: true,
      synthetic_jobs: [
        {
          synthetic_job_id: "rsj_sdk_1",
          dataset_id: "ds_sdk_synth_1",
          dataset_name: "SDK Synthetic Dataset",
          generation_style: "multi_hop",
          generated_items_count: 30,
          deduplicated_items_count: 30,
          avg_diversity_score: 0.95,
          lineage_verified: true,
        },
      ],
    });
    expect(relaySyntheticJobs.total_jobs_count).toBeGreaterThanOrEqual(1);
    expect(relaySyntheticJobs.total_generated_items_count).toBeGreaterThanOrEqual(30);

    // Wave 70 SDK contract check: syncRelayOtlpBatches
    const relayOtlpBatches = await sdk.syncRelayOtlpBatches({
      include_local_batches: true,
      otlp_batches: [
        {
          otlp_batch_id: "rotlp_sdk_1",
          trace_id: "tr_sdk_otlp_1",
          trace_name: "SDK OTLP Trace",
          direction: "export",
          resource_spans_count: 1,
          total_spans_count: 6,
          gen_ai_attributes_count: 24,
          lineage_verified: true,
        },
      ],
    });
    expect(relayOtlpBatches.total_batches_count).toBeGreaterThanOrEqual(1);
    expect(relayOtlpBatches.total_spans_count).toBeGreaterThanOrEqual(6);

    // Wave 71 SDK contract check: syncRelayExperimentDiffs
    const relayExperimentDiffs = await sdk.syncRelayExperimentDiffs({
      include_local_diffs: true,
      experiment_diffs: [
        {
          diff_id: "red_sdk_1",
          baseline_experiment_id: "exp_sdk_base_1",
          candidate_experiment_id: "exp_sdk_cand_1",
          dataset_id: "ds_sdk_bench_1",
          baseline_pass_rate: 0.8,
          candidate_pass_rate: 0.97,
          pass_rate_delta: 0.17,
          verdict: "improved",
          regressed_items_count: 0,
          improved_items_count: 7,
        },
      ],
    });
    expect(relayExperimentDiffs.total_diffs_count).toBeGreaterThanOrEqual(1);
    expect(relayExperimentDiffs.max_pass_rate_delta).toBeGreaterThanOrEqual(0.17);

    // Wave 72 SDK contract check: syncRelayRedTeamDiffs
    const relayRedTeamDiffs = await sdk.syncRelayRedTeamDiffs({
      include_local_diffs: true,
      redteam_diffs: [
        {
          redteam_diff_id: "rrtd_sdk_1",
          baseline_run_id: "rt_sdk_base_1",
          candidate_run_id: "rt_sdk_cand_1",
          agent_id: a1.agent.agent_id,
          baseline_pass_rate: 0.75,
          candidate_pass_rate: 1.0,
          pass_rate_delta: 0.25,
          verdict: "hardened",
          remediated_vulnerabilities_count: 4,
          newly_failed_cases_count: 0,
        },
      ],
    });
    expect(relayRedTeamDiffs.total_diffs_count).toBeGreaterThanOrEqual(1);
    expect(
      relayRedTeamDiffs.total_remediated_vulnerabilities_count,
    ).toBeGreaterThanOrEqual(4);

    // Wave 73 SDK contract check: syncRelayPromptDiffs
    const relayPromptDiffs = await sdk.syncRelayPromptDiffs({
      include_local_diffs: true,
      prompt_diffs: [
        {
          prompt_diff_id: "rpd_sdk_1",
          prompt_name: "sdk-triage-prompt",
          baseline_version: "v1.0",
          candidate_version: "v2.0",
          added_lines_count: 5,
          removed_lines_count: 2,
          added_variables: ["tenant_id"],
          removed_variables: [],
          has_variable_drift: true,
        },
      ],
    });
    expect(relayPromptDiffs.total_diffs_count).toBeGreaterThanOrEqual(1);
    expect(
      relayPromptDiffs.total_changed_lines_count,
    ).toBeGreaterThanOrEqual(7);

    // Wave 74 SDK contract check: syncRelayDatasetExports
    const relayDatasetExports = await sdk.syncRelayDatasetExports({
      include_local_exports: true,
      dataset_exports: [
        {
          dataset_export_id: "rdex_sdk_1",
          dataset_id: "ds_sdk_corpus_1",
          dataset_name: "SDK Golden Corpus",
          export_format: "jsonl",
          exported_items_count: 20,
          sha256_digest: "sha256_sdk_corpus_20",
          integrity_verified: true,
        },
      ],
    });
    expect(relayDatasetExports.total_exports_count).toBeGreaterThanOrEqual(1);
    expect(
      relayDatasetExports.total_exported_items_count,
    ).toBeGreaterThanOrEqual(20);

    // Wave 75 SDK contract check: syncRelayTraceEvaluations
    const relayTraceEvaluations = await sdk.syncRelayTraceEvaluations({
      include_local_evaluations: true,
      trace_evaluations: [
        {
          trace_evaluation_id: "rte_sdk_1",
          trace_id: "tr_sdk_eval_1",
          trace_name: "SDK Grounding Trace",
          metric_name: "faithfulness",
          score: 0.96,
          passed: true,
          reason: "SDK rubric check",
        },
      ],
    });
    expect(relayTraceEvaluations.total_evaluations_count).toBeGreaterThanOrEqual(
      1,
    );
    expect(
      relayTraceEvaluations.passed_evaluations_count,
    ).toBeGreaterThanOrEqual(1);

    // Wave 76 SDK contract check: syncRelaySyntheticAugmentations
    const relaySyntheticAugmentations =
      await sdk.syncRelaySyntheticAugmentations({
        include_local_augmentations: true,
        synthetic_augmentations: [
          {
            augmentation_id: "rsa_sdk_1",
            dataset_id: "ds_sdk_aug_1",
            dataset_name: "SDK Adversarial Corpus",
            strategy: "adversarial_edge_cases",
            base_items_count: 5,
            augmented_items_count: 10,
            adversarial_ratio: 0.6667,
            adversarial_verified: true,
          },
        ],
      });
    expect(
      relaySyntheticAugmentations.total_augmentations_count,
    ).toBeGreaterThanOrEqual(1);
    expect(
      relaySyntheticAugmentations.total_augmented_items_count,
    ).toBeGreaterThanOrEqual(10);

    // Wave 77 SDK contract check: syncRelayExecutionGraphs
    const relayExecutionGraphs = await sdk.syncRelayExecutionGraphs({
      include_local_graphs: true,
      execution_graphs: [
        {
          execution_graph_id: "reg_sdk_1",
          trace_id: "tr_sdk_eg_1",
          trace_name: "SDK Multi-Agent DAG",
          nodes_count: 5,
          edges_count: 4,
          max_depth: 3,
          handoff_edges_count: 1,
          dag_acyclic_verified: true,
        },
      ],
    });
    expect(relayExecutionGraphs.total_graphs_count).toBeGreaterThanOrEqual(1);
    expect(relayExecutionGraphs.total_nodes_count).toBeGreaterThanOrEqual(5);

    // Wave 78 SDK contract check: syncRelayTraceTimelines
    const relayTraceTimelines = await sdk.syncRelayTraceTimelines({
      include_local_timelines: true,
      trace_timelines: [
        {
          trace_timeline_id: "rtt_sdk_1",
          trace_id: "tr_sdk_tl_1",
          trace_name: "SDK Timeline Trace",
          spans_count: 5,
          total_duration_ms: 390,
          critical_span_name: "llm.completion",
          critical_span_duration_ms: 240,
          sla_compliant: true,
        },
      ],
    });
    expect(relayTraceTimelines.total_timelines_count).toBeGreaterThanOrEqual(1);
    expect(
      relayTraceTimelines.max_critical_span_duration_ms,
    ).toBeGreaterThanOrEqual(240);

    // Wave 79 SDK contract check: syncRelayTraceCosts
    const relayTraceCosts = await sdk.syncRelayTraceCosts({
      include_local_costs: true,
      trace_costs: [
        {
          trace_cost_id: "rtc_sdk_1",
          trace_id: "tr_sdk_cost_1",
          trace_name: "SDK Cost Trace",
          primary_model: "claude-4-sonnet",
          prompt_tokens: 500,
          completion_tokens: 250,
          total_tokens: 750,
          total_cost_usd: 0.005,
          cost_efficient: true,
        },
      ],
    });
    expect(relayTraceCosts.total_costs_count).toBeGreaterThanOrEqual(1);
    expect(relayTraceCosts.total_tokens_count).toBeGreaterThanOrEqual(750);

    // Wave 80 SDK contract check: syncRelayGuardrailVerdicts
    const relayGuardrailVerdicts = await sdk.syncRelayGuardrailVerdicts({
      include_local_verdicts: true,
      guardrail_verdicts: [
        {
          guardrail_verdict_id: "rgv_sdk_1",
          guardrail_id: "gp_sdk_1",
          guardrail_name: "SDK Guardrail Verdict",
          stage: "output",
          detector_type: "pii_detector",
          action: "allow",
          allowed: true,
          findings_count: 0,
        },
      ],
    });
    expect(relayGuardrailVerdicts.total_verdicts_count).toBeGreaterThanOrEqual(
      1,
    );
    expect(relayGuardrailVerdicts.allowed_verdicts_count).toBeGreaterThanOrEqual(
      1,
    );

    // Wave 81 SDK contract check: syncRelayPromptCompilations
    const relayPromptCompilations = await sdk.syncRelayPromptCompilations({
      include_local_compilations: true,
      prompt_compilations: [
        {
          prompt_compilation_id: "rpc_sdk_1",
          prompt_id: "prm_sdk_1",
          prompt_name: "SDK Prompt Compilation",
          version: "v1",
          variables_count: 2,
          bound_variables_count: 2,
          compiled_length: 210,
          all_variables_bound: true,
        },
      ],
    });
    expect(
      relayPromptCompilations.total_compilations_count,
    ).toBeGreaterThanOrEqual(1);
    expect(relayPromptCompilations.fully_bound_count).toBeGreaterThanOrEqual(1);

    // Wave 82 SDK contract check: syncRelayRedTeamMatrices
    const relayRedTeamMatrices = await sdk.syncRelayRedTeamMatrices({
      include_local_matrices: true,
      redteam_matrices: [
        {
          redteam_matrix_id: "rrtm_sdk_1",
          run_id: "rtr_sdk_mat_1",
          run_name: "SDK Red-Team Matrix",
          categories_count: 4,
          total_probes_count: 8,
          blocked_probes_count: 8,
          overall_resilience_rate: 1.0,
          zero_critical_breaches: true,
        },
      ],
    });
    expect(relayRedTeamMatrices.total_matrices_count).toBeGreaterThanOrEqual(1);
    expect(
      relayRedTeamMatrices.zero_breach_matrices_count,
    ).toBeGreaterThanOrEqual(1);

    // Wave 83 SDK contract check: syncRelayBenchmarks
    const relayBenchmarks = await sdk.syncRelayBenchmarks({
      include_local_benchmarks: true,
      benchmarks: [
        {
          benchmark_id: "rbm_sdk_1",
          suite_name: "SDK Benchmark Suite",
          cases_count: 10,
          passed_cases_count: 10,
          pass_rate: 1.0,
          p95_latency_ms: 90,
          sla_compliant: true,
        },
      ],
    });
    expect(relayBenchmarks.total_benchmarks_count).toBeGreaterThanOrEqual(1);
    expect(relayBenchmarks.sla_compliant_count).toBeGreaterThanOrEqual(1);

    // Wave 84 SDK contract check: syncRelayStorageCompactions
    const relayStorageCompactions = await sdk.syncRelayStorageCompactions({
      include_local_compactions: true,
      storage_compactions: [
        {
          compaction_id: "rsc_sdk_1",
          pruned_events_count: 30,
          pruned_idempotency_keys_count: 6,
          pruned_released_locks_count: 3,
          remaining_events_count: 140,
          cursor_safety_verified: true,
        },
      ],
    });
    expect(
      relayStorageCompactions.total_compactions_count,
    ).toBeGreaterThanOrEqual(1);
    expect(relayStorageCompactions.cursor_safe_count).toBeGreaterThanOrEqual(1);

    // Wave 85 SDK contract check: syncRelayWorkflowReconciliations
    const relayWorkflowReconciliations =
      await sdk.syncRelayWorkflowReconciliations({
        include_local_reconciliations: true,
        workflow_reconciliations: [
          {
            reconciliation_id: "rwr_sdk_1",
            workflow_id: "wf_sdk_1",
            workflow_name: "SDK Workflow",
            total_tasks_count: 4,
            completed_tasks_count: 4,
            settled_status: "completed",
            auto_settled: true,
          },
        ],
      });
    expect(
      relayWorkflowReconciliations.total_reconciliations_count,
    ).toBeGreaterThanOrEqual(1);
    expect(
      relayWorkflowReconciliations.auto_settled_count,
    ).toBeGreaterThanOrEqual(1);

    // Wave 86 SDK contract check: syncRelayFleetSweeps
    const relayFleetSweeps = await sdk.syncRelayFleetSweeps({
      include_local_sweeps: true,
      fleet_sweeps: [
        {
          sweep_id: "rfs_sdk_1",
          scanned_agents_count: 6,
          online_agents_count: 6,
          swept_stale_agents_count: 0,
          reclaimed_leases_count: 0,
          zero_stale_leases: true,
        },
      ],
    });
    expect(relayFleetSweeps.total_sweeps_count).toBeGreaterThanOrEqual(1);
    expect(relayFleetSweeps.zero_stale_sweeps_count).toBeGreaterThanOrEqual(1);

    // Wave 87 SDK contract check: syncRelayMulticasts
    const relayMulticasts = await sdk.syncRelayMulticasts({
      include_local_multicasts: true,
      multicasts: [
        {
          multicast_id: "rmc_sdk_1",
          target_capability: "code",
          matched_agents_count: 4,
          delivered_messages_count: 4,
          delivery_rate: 1.0,
          full_delivery_verified: true,
        },
      ],
    });
    expect(relayMulticasts.total_multicasts_count).toBeGreaterThanOrEqual(1);
    expect(relayMulticasts.full_delivery_count).toBeGreaterThanOrEqual(1);

    // Wave 88 SDK contract check: syncRelayLockTransfers
    const relayLockTransfers = await sdk.syncRelayLockTransfers({
      include_local_transfers: true,
      lock_transfers: [
        {
          transfer_id: "rlt_sdk_1",
          lock_id: "lock_sdk_1",
          from_agent_id: "agent_sdk_a",
          to_agent_id: "agent_sdk_b",
          paths_count: 2,
          ttl_seconds: 1800,
          atomic_handoff_verified: true,
        },
      ],
    });
    expect(relayLockTransfers.total_transfers_count).toBeGreaterThanOrEqual(1);
    expect(relayLockTransfers.atomic_handoff_count).toBeGreaterThanOrEqual(1);

    // Wave 89 SDK contract check: syncRelayTaskRequeues
    const relayTaskRequeues = await sdk.syncRelayTaskRequeues({
      include_local_requeues: true,
      task_requeues: [
        {
          requeue_id: "rtrq_sdk_1",
          task_id: "task_sdk_1",
          previous_status: "failed",
          revived_dependents_count: 2,
          reset_attempts_count: 1,
          revival_verified: true,
        },
      ],
    });
    expect(relayTaskRequeues.total_requeues_count).toBeGreaterThanOrEqual(1);
    expect(relayTaskRequeues.revival_verified_count).toBeGreaterThanOrEqual(1);

    // Wave 90 SDK contract check: syncRelayWebhookRedrives
    const relayWebhookRedrives = await sdk.syncRelayWebhookRedrives({
      include_local_redrives: true,
      webhook_redrives: [
        {
          redrive_id: "rwrd_sdk_1",
          webhook_id: "wh_sdk_1",
          event_type: "task.completed",
          redriven_deliveries_count: 2,
          succeeded_deliveries_count: 2,
          replay_verified: true,
        },
      ],
    });
    expect(relayWebhookRedrives.total_redrives_count).toBeGreaterThanOrEqual(1);
    expect(relayWebhookRedrives.replay_verified_count).toBeGreaterThanOrEqual(1);

    const openApi = await sdk.getOpenApiSpec();
    expect(openApi.openapi).toBe("3.1.0");
  }, 90_000);
});
