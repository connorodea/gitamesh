import { describe, expect, it } from "vitest";
import { createInMemorySqliteStorage } from "@gitamesh/storage-sqlite";
import { buildServer } from "../src/server.js";
import { mintToken, SCOPES } from "../src/auth.js";
import { GitameshClient } from "../../../packages/sdk-typescript/src/index.js";
import { runCli } from "../../../packages/cli/src/cli.js";
import { DaemonClient } from "../../../packages/mcp-server/src/internal-client.js";
import {
  handleCloneWorkflow,
  handleExportWorkflowBlueprint,
  handleGetWorkflowBottlenecks,
  handleReconcileWorkflows,
} from "../../../packages/mcp-server/src/tools/collab.js";

describe("Workflow Clone & Fork-Skipping-Completed Replay (M47)", () => {
  it("clones full workflow DAGs and partial skipCompleted forks with any/quorum fan-in adjustments, idempotency, SDK, and MCP", async () => {
    const storage = createInMemorySqliteStorage();
    const raw = mintToken(storage, [...SCOPES]).rawToken;

    const { app } = await buildServer({ storage, logger: false });
    await app.ready();

    const injectFetch: typeof fetch = async (input, init) => {
      const urlStr =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const url = new URL(urlStr);
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries((init?.headers ?? {}) as Record<string, string>)) {
        headers[k.toLowerCase()] = String(v);
      }
      const res = await app.inject({
        method: (init?.method ?? "GET") as "GET" | "POST" | "PATCH" | "DELETE",
        url: `${url.pathname}${url.search}`,
        headers,
        payload: typeof init?.body === "string" ? init.body : undefined,
      });
      return new Response(res.body, {
        status: res.statusCode,
        headers: { "content-type": String(res.headers["content-type"] ?? "application/json") },
      });
    };

    const sdk = new GitameshClient({
      baseUrl: "http://gitamesh.test",
      token: raw,
      fetchImpl: injectFetch,
    });

    await sdk.registerRepository({
      repositoryId: "repo_clone",
      namespaceId: "default",
      displayName: "clone-repo",
      gitCommonDir: "/tmp/clone-repo/.git",
      defaultBranch: "main",
    });

    const { agent } = await sdk.registerAgent({
      displayName: "clone-worker",
      runtime: "claude-code",
      capabilities: ["build"],
    });
    const wsRes = await app.inject({
      method: "POST",
      url: "/v1/workspace-sessions",
      headers: { authorization: `Bearer ${raw}` },
      payload: {
        workspace_session_id: "ws_clone",
        repository_id: "repo_clone",
        worktree_id: "wt_clone",
        agent_id: agent.agent_id,
        head_sha: "abc1234",
      },
    });
    expect(wsRes.statusCode).toBe(201);

    // Build a diamond + quorum + any DAG:
    //   prep_a (completed)   prep_b (failed)   prep_c (queued)
    //     ├── any_gate depends on [prep_a, prep_b] with join_policy="any"
    //     ├── quorum_gate depends on [prep_a, prep_b, prep_c] with join_policy="quorum", quorum_count=2
    //     └── final_all depends on [prep_a, prep_c] with join_policy="all"
    const instantiated = await sdk.instantiateWorkflow({
      workflowId: "wf_src",
      repositoryId: "repo_clone",
      name: "Release Pipeline",
      version: "2.1.0",
      steps: [
        { key: "prep_a", title: "Build Core", priority: 10 },
        { key: "prep_b", title: "Lint Suite", priority: 8 },
        { key: "prep_c", title: "Typecheck", priority: 7 },
        {
          key: "any_gate",
          title: "Fast Smoke Notify",
          dependsOnKeys: ["prep_a", "prep_b"],
          joinPolicy: "any",
        },
        {
          key: "quorum_gate",
          title: "Quorum Canary",
          dependsOnKeys: ["prep_a", "prep_b", "prep_c"],
          joinPolicy: "quorum",
          quorumCount: 2,
        },
        {
          key: "final_all",
          title: "Publish Package",
          dependsOnKeys: ["prep_a", "prep_c"],
          joinPolicy: "all",
        },
      ],
    });

    const prepAId = instantiated.step_task_ids.prep_a!;
    const prepBId = instantiated.step_task_ids.prep_b!;
    const anyGateId = instantiated.step_task_ids.any_gate!;
    const quorumGateId = instantiated.step_task_ids.quorum_gate!;
    const finalAllId = instantiated.step_task_ids.final_all!;

    // Complete prep_a and fail prep_b (non-retryable)
    const claimA = await sdk.claimTask(prepAId, {
      agentId: agent.agent_id,
      workspaceSessionId: "ws_clone",
    });
    await sdk.completeTask(prepAId, {
      attemptId: claimA.attempt.attempt_id,
      fencingToken: claimA.fencingToken,
      result: { ok: true },
    });

    const claimB = await sdk.claimTask(prepBId, {
      agentId: agent.agent_id,
      workspaceSessionId: "ws_clone",
    });
    await sdk.failTask(prepBId, {
      attemptId: claimB.attempt.attempt_id,
      fencingToken: claimB.fencingToken,
      error: "lint failed",
      retryable: false,
    });

    // 1. Full clone (skipCompleted = false): all 6 tasks cloned, fresh DAG statuses
    const fullClone = await sdk.cloneWorkflow(
      "wf_src",
      { workflowId: "wf_full_clone", name: "Release Pipeline Full Clone" },
      { idempotencyKey: "clone-full-1" },
    );
    expect(fullClone.replayed).toBe(false);
    expect(fullClone.workflow.workflow_id).toBe("wf_full_clone");
    expect(fullClone.tasks).toHaveLength(6);
    expect(fullClone.skipped_task_ids).toHaveLength(0);

    // Idempotent replay check
    const replayedFull = await sdk.cloneWorkflow(
      "wf_src",
      { workflowId: "wf_full_clone", name: "Release Pipeline Full Clone" },
      { idempotencyKey: "clone-full-1" },
    );
    expect(replayedFull.replayed).toBe(true);
    expect(replayedFull.workflow.workflow_id).toBe("wf_full_clone");

    // 2. Partial fork skipping completed (skipCompleted = true):
    // prep_a was completed -> skipped!
    // Surviving: prep_b, prep_c, any_gate, quorum_gate, final_all (5 tasks)
    const partialFork = await sdk.cloneWorkflow("wf_src", {
      workflowId: "wf_partial_fork",
      skipCompleted: true,
    });
    expect(partialFork.skipped_task_ids).toEqual([prepAId]);
    expect(partialFork.tasks).toHaveLength(5);

    const byTitle = new Map(partialFork.tasks.map((t) => [t.title, t]));
    const forkedPrepB = byTitle.get("Lint Suite")!;
    const forkedPrepC = byTitle.get("Typecheck")!;
    const forkedAny = byTitle.get("Fast Smoke Notify")!;
    const forkedQuorum = byTitle.get("Quorum Canary")!;
    const forkedFinal = byTitle.get("Publish Package")!;

    // Roots start fresh as queued
    expect(forkedPrepB.status).toBe("queued");
    expect(forkedPrepC.status).toBe("queued");

    // any_gate had prep_a completed in source -> immediately satisfied & queued with [] deps!
    expect(forkedAny.task_id).toBe(partialFork.cloned_task_map[anyGateId]);
    expect(forkedAny.dependencies).toEqual([]);
    expect(forkedAny.status).toBe("queued");

    // quorum_gate needed 2 of [prep_a, prep_b, prep_c]; prep_a already completed -> needs 1 of [forkedPrepB, forkedPrepC]
    expect(forkedQuorum.task_id).toBe(partialFork.cloned_task_map[quorumGateId]);
    expect(forkedQuorum.dependencies).toEqual([forkedPrepB.task_id, forkedPrepC.task_id]);
    expect(forkedQuorum.quorum_count).toBe(1);
    expect(forkedQuorum.status).toBe("blocked");

    // final_all needed [prep_a, prep_c]; prep_a completed -> now only depends on [forkedPrepC]
    expect(forkedFinal.task_id).toBe(partialFork.cloned_task_map[finalAllId]);
    expect(forkedFinal.dependencies).toEqual([forkedPrepC.task_id]);
    expect(forkedFinal.status).toBe("blocked");

    // Completing forkedPrepC in the forked workflow satisfies BOTH quorum_gate (1 of 2 remaining) AND final_all!
    const claimForkC = await sdk.claimTask(forkedPrepC.task_id, {
      agentId: agent.agent_id,
      workspaceSessionId: "ws_clone",
    });
    await sdk.completeTask(forkedPrepC.task_id, {
      attemptId: claimForkC.attempt.attempt_id,
      fencingToken: claimForkC.fencingToken,
      result: { ok: true },
    });

    const refreshedQuorum = await sdk.getTask(forkedQuorum.task_id);
    const refreshedFinal = await sdk.getTask(forkedFinal.task_id);
    expect(refreshedQuorum.task.status).toBe("queued");
    expect(refreshedFinal.task.status).toBe("queued");

    // 3. MCP tool gitamesh_clone_workflow parity check + 404 check
    const mcpClient = new DaemonClient({
      baseUrl: "http://gitamesh.test",
      token: raw,
      fetchImpl: injectFetch,
    });
    const mcpClone = await handleCloneWorkflow(
      {
        workflowId: "wf_src",
        newWorkflowId: "wf_mcp_clone",
        name: "MCP Cloned Workflow",
        skipCompleted: true,
      },
      mcpClient,
    );
    expect(mcpClone.ok).toBe(true);
    if (mcpClone.ok) {
      expect((mcpClone.workflow as { workflow_id: string }).workflow_id).toBe("wf_mcp_clone");
    }

    const notFoundRes = await app.inject({
      method: "POST",
      url: "/v1/workflows/wf_does_not_exist/clone",
      headers: { authorization: `Bearer ${raw}` },
      payload: {},
    });
    expect(notFoundRes.statusCode).toBe(404);

    // 4. Reverse-export full blueprint & omitCompleted blueprint and verify round-trip DAG isomorphism (M50)
    const exportedFull = await sdk.exportWorkflowBlueprint("wf_src");
    expect(exportedFull.source_workflow_id).toBe("wf_src");
    expect(exportedFull.steps).toHaveLength(6);

    const roundTrip = await sdk.instantiateWorkflow({
      workflowId: "wf_roundtrip",
      repositoryId: "repo_clone",
      name: `${exportedFull.name} Roundtrip`,
      version: exportedFull.version,
      steps: exportedFull.steps.map((s) => ({
        key: s.key,
        title: s.title,
        priority: s.priority,
        dependsOnKeys: s.depends_on_keys,
        joinPolicy: s.join_policy,
        quorumCount: s.quorum_count,
      })),
    });
    expect(roundTrip.tasks).toHaveLength(6);

    const exportedPartial = await handleExportWorkflowBlueprint(
      { workflowId: "wf_src", omitCompleted: true },
      mcpClient,
    );
    expect(exportedPartial.ok).toBe(true);
    if (exportedPartial.ok) {
      expect((exportedPartial.steps as unknown[]).length).toBe(5);
      expect((exportedPartial.omitted_task_ids as string[])).toEqual([prepAId]);
    }

    const cliOut: string[] = [];
    const cliCode = await runCli(
      ["node", "gitamesh", "workflow", "export", "wf_src", "--omit-completed"],
      {
        cwd: "/tmp",
        env: { GITAMESH_URL: "http://gitamesh.test", GITAMESH_TOKEN: raw },
        fetchImpl: injectFetch,
        sink: { log: (m) => cliOut.push(m), error: () => {} },
      },
    );
    expect(cliCode).toBe(0);
    const cliDoc = JSON.parse(cliOut.join("\n"));
    expect(cliDoc.steps).toHaveLength(5);

    const tenantBToken = mintToken(
      storage,
      SCOPES.filter((s) => s !== "admin"),
      { namespaces: ["tenant_other"] },
    ).rawToken;
    const forbiddenExport = await app.inject({
      method: "GET",
      url: "/v1/workflows/wf_src/blueprint",
      headers: { authorization: `Bearer ${tenantBToken}` },
    });
    expect(forbiddenExport.statusCode).toBe(403);

    // 5. Workflow lifecycle reconciler (M58): implicit workflow promotion, completed settlement, requeue back to active, MCP & CLI
    const implicitTask = await sdk.createTask({
      repositoryId: "repo_clone",
      workflowId: "wf_implicit_done",
      title: "Single Implicit Task",
    });
    const clImplicit = await sdk.claimTask(implicitTask.task.task_id, {
      agentId: agent.agent_id,
      workspaceSessionId: "ws_clone",
    });
    await sdk.completeTask(implicitTask.task.task_id, {
      attemptId: clImplicit.attempt.attempt_id,
      fencingToken: clImplicit.fencingToken,
      result: { ok: true },
    });

    const dryRec = await sdk.reconcileWorkflow("wf_implicit_done", { dryRun: true });
    expect(dryRec.dry_run).toBe(true);
    expect(dryRec.changed).toBe(true);
    expect(dryRec.workflow.status).toBe("completed");
    expect(storage.getWorkflow("wf_implicit_done")).toBeUndefined();

    const liveRec = await sdk.reconcileWorkflow("wf_implicit_done");
    expect(liveRec.changed).toBe(true);
    expect(liveRec.workflow.status).toBe("completed");
    expect(liveRec.workflow.completed_at).not.toBeNull();
    expect(storage.getWorkflow("wf_implicit_done")?.status).toBe("completed");

    // Adding a new queued task transitions wf_implicit_done back to active upon bulk reconcile!
    await sdk.createTask({
      repositoryId: "repo_clone",
      workflowId: "wf_implicit_done",
      title: "Follow-up Task",
    });
    const mcpBulk = await handleReconcileWorkflows(
      { repositoryId: "repo_clone", dryRun: false },
      mcpClient,
    );
    expect(mcpBulk).toMatchObject({ ok: true });
    expect(storage.getWorkflow("wf_implicit_done")?.status).toBe("active");
    expect(storage.getWorkflow("wf_implicit_done")?.completed_at).toBeNull();

    const cliRecOut: string[] = [];
    const cliRecCode = await runCli(
      ["node", "gitamesh", "workflow", "reconcile", "--repository-id", "repo_clone"],
      {
        cwd: "/tmp",
        env: { GITAMESH_URL: "http://gitamesh.test", GITAMESH_TOKEN: raw },
        fetchImpl: injectFetch,
        sink: { log: (m) => cliRecOut.push(m), error: () => {} },
      },
    );
    expect(cliRecCode).toBe(0);
    expect(cliRecOut[0]).toContain("Reconciled");

    // 7. Critical-Path Bottleneck & Slack-Time Analyzer (M72: GET /v1/workflows/:id/bottlenecks)
    // Instantiate a diamond + multi-step critical path workflow:
    //   step_root (done) -> step_crit_1 -> step_crit_2 -> step_join
    //                    -> step_fast_branch -----------^
    // Here step_crit_1 -> step_crit_2 -> step_join has remaining span 3 (total_slack = 0),
    // whereas step_fast_branch only needs 1 step before step_join (at ES=2), so step_fast_branch has total_slack = 1!
    const cpmBp = await sdk.instantiateWorkflow({
      repositoryId: "repo_clone",
      workflowId: "wf_cpm_test",
      name: "CPM Bottleneck Test",
      steps: [
        { key: "step_root", title: "Root Setup", priority: 10 },
        {
          key: "step_crit_1",
          title: "Critical Step 1",
          priority: 9,
          dependsOnKeys: ["step_root"],
        },
        {
          key: "step_crit_2",
          title: "Critical Step 2",
          priority: 8,
          dependsOnKeys: ["step_crit_1"],
        },
        {
          key: "step_fast_branch",
          title: "Fast Parallel Side Branch",
          priority: 5,
          dependsOnKeys: ["step_root"],
        },
        {
          key: "step_join",
          title: "Final Release Gate",
          priority: 10,
          dependsOnKeys: ["step_crit_2", "step_fast_branch"],
        },
      ],
    });
    const rootId = cpmBp.step_task_ids.step_root!;
    const crit1Id = cpmBp.step_task_ids.step_crit_1!;
    const crit2Id = cpmBp.step_task_ids.step_crit_2!;
    const fastId = cpmBp.step_task_ids.step_fast_branch!;
    const joinId = cpmBp.step_task_ids.step_join!;

    // Complete step_root so step_crit_1 and step_fast_branch become ready
    const clRoot = await sdk.claimTask(rootId, {
      agentId: agent.agent_id,
      workspaceSessionId: "ws_clone",
    });
    await sdk.completeTask(rootId, {
      attemptId: clRoot.attempt.attempt_id,
      fencingToken: clRoot.fencingToken,
      result: { ok: true },
    });

    const cpm = await sdk.getWorkflowBottlenecks("wf_cpm_test");
    expect(cpm.all_settled).toBe(false);
    expect(cpm.project_remaining_span).toBe(3);
    expect(cpm.parallelism_width).toBe(2);
    expect(cpm.critical_path_task_ids).toEqual([crit1Id, crit2Id, joinId]);
    expect(cpm.ready_critical_task_ids).toEqual([crit1Id]);
    expect(cpm.top_bottlenecks[0]!.task_id).toBe(crit1Id);

    const fastNode = cpm.schedule.find((n) => n.task_id === fastId)!;
    expect(fastNode.is_on_critical_path).toBe(false);
    expect(fastNode.earliest_start).toBe(0);
    expect(fastNode.latest_start).toBe(1);
    expect(fastNode.total_slack).toBe(1);
    expect(fastNode.free_slack).toBe(1);

    const mcpCpm = await handleGetWorkflowBottlenecks(
      { workflowId: "wf_cpm_test" },
      mcpClient,
    );
    expect(mcpCpm).toMatchObject({
      ok: true,
      project_remaining_span: 3,
      critical_path_task_ids: [crit1Id, crit2Id, joinId],
    });

    const cliBotOut: string[] = [];
    const cliBotCode = await runCli(
      ["node", "gitamesh", "workflow", "bottlenecks", "wf_cpm_test"],
      {
        cwd: "/tmp",
        env: { GITAMESH_URL: "http://gitamesh.test", GITAMESH_TOKEN: raw },
        fetchImpl: injectFetch,
        sink: { log: (m) => cliBotOut.push(m), error: () => {} },
      },
    );
    expect(cliBotCode).toBe(0);
    expect(cliBotOut.join("\n")).toContain("remaining_span=3");
    expect(cliBotOut.join("\n")).toContain(crit1Id);

    await app.close();
  });
});
