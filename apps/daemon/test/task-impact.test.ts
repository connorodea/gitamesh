import { describe, expect, it } from "vitest";
import { createInMemorySqliteStorage } from "@gitamesh/storage-sqlite";
import { buildServer } from "../src/server.js";
import { mintToken, SCOPES } from "../src/auth.js";
import { GitameshClient } from "../../../packages/sdk-typescript/src/index.js";
import { runCli } from "../../../packages/cli/src/cli.js";
import { DaemonClient } from "../../../packages/mcp-server/src/internal-client.js";
import {
  handleAuditTaskDependencies,
  handleGetTaskImpact,
} from "../../../packages/mcp-server/src/tools/collab.js";

describe("Task Dependency Impact & Downstream Blast-Radius Analyzer (M67)", () => {
  it("computes transitive blast radius across all/any/quorum join policies, child subtasks, and active agent locks across SDK, MCP & CLI", async () => {
    const storage = createInMemorySqliteStorage();
    const raw = mintToken(storage, [...SCOPES]).rawToken;

    const { app } = buildServer({ storage, logger: false });
    await app.ready();

    const injectFetch: typeof fetch = async (input, init) => {
      const urlStr =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      const url = new URL(urlStr);
      const headers: Record<string, string> = {};
      if (init?.headers) {
        const h = new Headers(init.headers);
        h.forEach((v, k) => {
          headers[k] = v;
        });
      }
      const res = await app.inject({
        method: (init?.method ?? "GET") as "GET" | "POST" | "PATCH" | "DELETE",
        url: `${url.pathname}${url.search}`,
        headers,
        payload: init?.body ? String(init.body) : undefined,
      });
      return new Response(res.body, {
        status: res.statusCode,
        headers: {
          "content-type": String(res.headers["content-type"] ?? "application/json"),
        },
      });
    };

    const sdk = new GitameshClient({
      baseUrl: "http://gitamesh.test",
      token: raw,
      fetchImpl: injectFetch,
    });
    const mcpClient = new DaemonClient({
      baseUrl: "http://gitamesh.test",
      token: raw,
      fetchImpl: injectFetch,
    });

    await sdk.registerRepository({
      repositoryId: "repo_imp",
      namespaceId: "default",
      displayName: "impact-repo",
      gitCommonDir: "/tmp/imp/.git",
      defaultBranch: "main",
    });

    const agy = await sdk.registerAgent({
      displayName: "agy-owner",
      runtime: "antigravity",
      capabilities: ["code"],
    });
    await sdk.heartbeatAgent(agy.agent.agent_id);

    await app.inject({
      method: "POST",
      url: "/v1/workspace-sessions",
      headers: { authorization: `Bearer ${raw}` },
      payload: {
        workspace_session_id: "ws_imp",
        repository_id: "repo_imp",
        worktree_id: "wt_imp",
        agent_id: agy.agent.agent_id,
        head_sha: "abc1234",
      },
    });

    /*
     * DAG topology:
     *   root_a, root_b, root_c
     *   join_all    depends on [root_a, root_b]          (join_policy="all")       -> WILL dead_letter if root_a cancelled!
     *   join_any    depends on [root_a, root_b]          (join_policy="any")       -> HAS alternate path (root_b)!
     *   join_quorum depends on [root_a, root_b, root_c]  (join_policy="quorum", 2) -> HAS alternate paths (root_b + root_c = 2 >= 2)!
     *   final_ship  depends on [join_all]                (join_policy="all")       -> transitively WILL dead_letter (distance=2)!
     */
    const bp = await sdk.instantiateWorkflow({
      workflowId: "wf_imp",
      repositoryId: "repo_imp",
      name: "Impact Analysis DAG",
      steps: [
        { key: "root_a", title: "Root A" },
        { key: "root_b", title: "Root B" },
        { key: "root_c", title: "Root C" },
        {
          key: "join_all",
          title: "Strict Join All",
          dependsOnKeys: ["root_a", "root_b"],
          joinPolicy: "all",
        },
        {
          key: "join_any",
          title: "Resilient Join Any",
          dependsOnKeys: ["root_a", "root_b"],
          joinPolicy: "any",
        },
        {
          key: "join_quorum",
          title: "Quorum 2-of-3 Join",
          dependsOnKeys: ["root_a", "root_b", "root_c"],
          joinPolicy: "quorum",
          quorumCount: 2,
        },
        {
          key: "final_ship",
          title: "Final Release Gate",
          dependsOnKeys: ["join_all"],
          joinPolicy: "all",
        },
      ],
    });

    const rootAId = bp.step_task_ids.root_a!;
    const joinAllId = bp.step_task_ids.join_all!;
    const joinAnyId = bp.step_task_ids.join_any!;
    const joinQuorumId = bp.step_task_ids.join_quorum!;
    const finalShipId = bp.step_task_ids.final_ship!;

    // Claim root_a + attach a child subtask + acquire a path lock on root_a
    await sdk.claimTask(rootAId, {
      agentId: agy.agent.agent_id,
      workspaceSessionId: "ws_imp",
      leaseDurationMs: 120_000,
    });
    const childRes = await app.inject({
      method: "POST",
      url: "/v1/tasks",
      headers: { authorization: `Bearer ${raw}` },
      payload: {
        workflow_id: "wf_imp",
        repository_id: "repo_imp",
        parent_task_id: rootAId,
        title: "Child Subtask of Root A",
      },
    });
    expect(childRes.statusCode).toBe(201);
    const lock = await sdk.acquireLock({
      agentId: agy.agent.agent_id,
      repositoryId: "repo_imp",
      taskId: rootAId,
      paths: ["packages/core/**"],
      ttlSeconds: 600,
    });

    const impact = await sdk.getTaskImpact(rootAId);
    expect(impact.owner_agent_id).toBe(agy.agent.agent_id);
    expect(impact.child_subtask_ids).toHaveLength(1);
    expect(impact.direct_dependent_count).toBe(3);
    expect(impact.transitive_dependent_count).toBe(4);
    expect(impact.will_dead_letter_count).toBe(2); // join_all + final_ship
    expect(impact.alternate_path_survivor_count).toBe(2); // join_any + join_quorum
    expect(impact.max_downstream_depth).toBe(2);
    expect(impact.affected_agent_ids).toEqual([agy.agent.agent_id]);
    expect(impact.active_lock_ids).toEqual([lock.lock.lock_id]);

    const byTask = new Map(impact.downstream_dependents.map((d) => [d.task_id, d]));
    expect(byTask.get(joinAllId)?.cancellation_disposition).toBe("will_dead_letter");
    expect(byTask.get(finalShipId)?.cancellation_disposition).toBe("will_dead_letter");
    expect(byTask.get(finalShipId)?.distance).toBe(2);
    expect(byTask.get(joinAnyId)?.cancellation_disposition).toBe("has_alternate_paths");
    expect(byTask.get(joinQuorumId)?.cancellation_disposition).toBe("has_alternate_paths");
    expect(byTask.get(joinQuorumId)?.surviving_possible_deps).toBe(2);

    // MCP tool check on final_ship (upstream_dependency_count = 3: join_all, root_a, root_b!)
    const mcpFinal = await handleGetTaskImpact({ taskId: finalShipId }, mcpClient);
    expect(mcpFinal).toMatchObject({
      ok: true,
      upstream_dependency_count: 3,
      transitive_dependent_count: 0,
    });

    // CLI `gitamesh task impact`
    const cliLogs: string[] = [];
    const cliExit = await runCli(
      ["node", "gitamesh", "task", "impact", rootAId],
      {
        cwd: "/tmp",
        env: { GITAMESH_URL: "http://gitamesh.test", GITAMESH_TOKEN: raw },
        fetchImpl: injectFetch,
        sink: { log: (m) => cliLogs.push(m), error: () => {} },
      },
    );
    expect(cliExit).toBe(0);
    expect(cliLogs[0]).toContain("will_dead_letter=2, alternate_survivors=2");

    // Cross-tenant isolation -> 403
    const otherTenantToken = mintToken(
      storage,
      SCOPES.filter((s) => s !== "admin"),
      { namespaces: ["tenant-other"] },
    ).rawToken;
    const forbidden = await app.inject({
      method: "GET",
      url: `/v1/tasks/${rootAId}/impact`,
      headers: { authorization: `Bearer ${otherTenantToken}` },
    });
    expect(forbidden.statusCode).toBe(403);

    // M74: Task Dependency Graph Cycle, Dangling-Edge & Stranded-Ready Auditor + Auto-Repair (POST /v1/tasks/audit-dependencies)
    const nowIso = storage.now();
    // Seed 4 corrupted task states in workflow "wf_audit_deps" directly into storage:
    // 1. Cycle: cyc_1 <-> cyc_2
    // 2. Dangling: task_dangling -> "task_nonexistent_999"
    // 3. Stranded ready-blocked + self-dependency + invalid quorum: task_stranded_ready (depends on completed rootAId + itself, quorum=5)
    // 4. Stranded doomed-blocked: task_stranded_doomed (depends on failed task_failed_up)
    const failedUp = await sdk.createTask({
      repositoryId: "repo_impact",
      workflowId: "wf_audit_deps",
      title: "Upstream Failed Task",
    });
    storage.saveTask({
      ...failedUp.task,
      status: "failed",
      updated_at: nowIso,
    });
    storage.saveTask({
      ...failedUp.task,
      task_id: "task_cyc_1",
      workflow_id: "wf_audit_deps",
      title: "Cycle Node 1",
      status: "blocked",
      dependencies: ["task_cyc_2"],
    });
    storage.saveTask({
      ...failedUp.task,
      task_id: "task_cyc_2",
      workflow_id: "wf_audit_deps",
      title: "Cycle Node 2",
      status: "blocked",
      dependencies: ["task_cyc_1"],
    });
    storage.saveTask({
      ...failedUp.task,
      task_id: "task_dangling",
      workflow_id: "wf_audit_deps",
      title: "Dangling Dep Node",
      status: "blocked",
      dependencies: ["task_missing_999"],
    });
    // Mark rootAId completed so task_stranded_ready's dependency is satisfied once self-dep & quorum are repaired!
    storage.saveTask({
      ...storage.getTask(rootAId)!,
      status: "completed",
      updated_at: nowIso,
    });
    storage.saveTask({
      ...failedUp.task,
      task_id: "task_stranded_ready",
      workflow_id: "wf_audit_deps",
      title: "Stranded Ready Blocked Task",
      status: "blocked",
      dependencies: [rootAId, "task_stranded_ready"],
      join_policy: "quorum",
      quorum_count: 5,
    });
    storage.saveTask({
      ...failedUp.task,
      task_id: "task_stranded_doomed",
      workflow_id: "wf_audit_deps",
      title: "Stranded Doomed Blocked Task",
      status: "blocked",
      dependencies: [failedUp.task.task_id],
      join_policy: "all",
    });

    // Dry-run audit via SDK
    const dryAudit = await sdk.auditTaskDependencies({
      workflowId: "wf_audit_deps",
      autoRepair: true,
      dryRun: true,
    });
    expect(dryAudit.healthy).toBe(false);
    expect(dryAudit.dry_run).toBe(true);
    expect(dryAudit.counts_by_kind).toEqual({
      self_dependency: 1,
      dangling_dependency: 1,
      circular_dependency: 2,
      invalid_quorum_threshold: 1,
      stranded_ready_blocked: 1,
      stranded_doomed_blocked: 1,
    });
    expect(dryAudit.repaired_count).toBe(4);
    expect(storage.getTask("task_stranded_ready")?.status).toBe("blocked");
    expect(storage.getTask("task_stranded_doomed")?.status).toBe("blocked");

    // Live auto-repair via MCP tool!
    const liveAudit = await handleAuditTaskDependencies(
      {
        workflowId: "wf_audit_deps",
        autoRepair: true,
        dryRun: false,
        idempotencyKey: "audit-deps-1",
      },
      mcpClient,
    );
    expect(liveAudit).toMatchObject({
      ok: true,
      repaired_count: 4,
      replayed: false,
    });
    expect(storage.getTask("task_stranded_ready")?.status).toBe("queued");
    expect(storage.getTask("task_stranded_ready")?.dependencies).toEqual([rootAId]);
    expect(storage.getTask("task_stranded_ready")?.quorum_count).toBe(1);
    expect(storage.getTask("task_stranded_doomed")?.status).toBe("dead_letter");

    // CLI `gitamesh task audit-deps`
    const cliAuditLogs: string[] = [];
    const cliAuditExit = await runCli(
      ["node", "gitamesh", "task", "audit-deps", "--workflow-id", "wf_audit_deps"],
      {
        cwd: "/tmp",
        env: { GITAMESH_URL: "http://gitamesh.test", GITAMESH_TOKEN: raw },
        fetchImpl: injectFetch,
        sink: { log: (m) => cliAuditLogs.push(m), error: () => {} },
      },
    );
    expect(cliAuditExit).toBe(0);
    expect(cliAuditLogs[0]).toContain("Task Dependency Audit: ISSUES FOUND");

    await app.close();
  });
});
