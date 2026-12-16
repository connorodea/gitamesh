import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createInMemorySqliteStorage,
  type SqliteStorageAdapter,
} from "@gitamesh/storage-sqlite";
import { GitameshClient } from "../../../packages/sdk-typescript/src/index.js";
import { runCli } from "../../../packages/cli/src/cli.js";
import { DaemonClient } from "../../../packages/mcp-server/src/internal-client.js";
import { handleGetWorkflowDag } from "../../../packages/mcp-server/src/tools/collab.js";
import { buildServer, type BuiltServer } from "../src/server.js";
import { mintToken, SCOPES } from "../src/auth.js";

describe("Workflow DAG Critical-Path Analyzer & Progress Rollup (GET /v1/workflows/:id/dag)", () => {
  let storage: SqliteStorageAdapter;
  let built: BuiltServer;
  let adminToken: string;

  beforeEach(async () => {
    storage = createInMemorySqliteStorage();
    built = buildServer({ storage, logger: false });
    await built.app.ready();
    adminToken = mintToken(storage, [...SCOPES]).rawToken;

    storage.saveRepository({
      repository_id: "repo_dag_1",
      namespace_id: "tenant-dag",
      display_name: "dag-repo",
      git_common_dir: "/tmp/dag-repo/.git",
      default_branch: "main",
      created_at: storage.now(),
      metadata: {},
    });
  });

  afterEach(async () => {
    await built.app.close();
    storage.close();
  });

  function makeFetch(token: string): typeof fetch {
    return async (input, init) => {
      const u = new URL(String(input));
      const headers: Record<string, string> = {};
      const raw = (init?.headers ?? {}) as Record<string, string>;
      for (const [k, v] of Object.entries(raw)) headers[k.toLowerCase()] = String(v);
      if (!headers.authorization) headers.authorization = `Bearer ${token}`;
      const res = await built.app.inject({
        method: (init?.method ?? "GET") as "GET" | "POST" | "PATCH" | "DELETE",
        url: u.pathname + u.search,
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
  }

  it("computes topological levels, critical-path chain, bottleneck ranking, and completion % as tasks progress across SDK, CLI & MCP", async () => {
    const sdk = new GitameshClient({
      baseUrl: "http://127.0.0.1:8787",
      token: adminToken,
      fetchImpl: makeFetch(adminToken),
    });

    // Asymmetric DAG:
    //   root (depth 0)
    //     ├── fast_branch (depth 1) ───────────────┐
    //     └── deep_1 (depth 1) -> deep_2 (depth 2) ┴─> final_ship (depth 3)
    const bp = await sdk.instantiateWorkflow({
      repositoryId: "repo_dag_1",
      name: "Asymmetric DAG",
      steps: [
        { key: "root", title: "Root Setup", priority: 100 },
        { key: "fast_branch", title: "Fast Lint", dependsOnKeys: ["root"], priority: 80 },
        { key: "deep_1", title: "Integration Prep", dependsOnKeys: ["root"], priority: 90 },
        { key: "deep_2", title: "E2E Matrix", dependsOnKeys: ["deep_1"], priority: 85 },
        {
          key: "final_ship",
          title: "Publish Release",
          dependsOnKeys: ["fast_branch", "deep_2"],
          priority: 95,
        },
      ],
    });

    const wfId = bp.workflow.workflow_id;
    const ids = bp.step_task_ids;

    const initialDag = await sdk.getWorkflowDag(wfId);
    expect(initialDag.max_depth).toBe(3);
    expect(initialDag.completion_percent).toBe(0);
    expect(initialDag.all_settled).toBe(false);
    expect(initialDag.counts).toMatchObject({
      total: 5,
      ready: 1,
      blocked: 4,
      completed: 0,
    });
    expect(initialDag.remaining_critical_path).toEqual([
      ids.root,
      ids.deep_1,
      ids.deep_2,
      ids.final_ship,
    ]);
    // Root blocks all 4 downstream tasks transitively
    expect(initialDag.bottleneck_tasks[0]).toMatchObject({
      task_id: ids.root,
      transitive_dependents_count: 4,
    });

    // Complete root -> critical path shrinks to [deep_1, deep_2, final_ship], completion=20%
    const reg = await sdk.registerAgent({
      displayName: "DAG Runner",
      runtime: "codex",
      capabilities: ["code"],
    });
    const claimRoot = await sdk.claimTask(ids.root!, {
      agentId: reg.agent.agent_id,
      workspaceSessionId: "ws_dag",
    });
    await sdk.completeTask(ids.root!, {
      attemptId: claimRoot.attempt.attempt_id,
      fencingToken: claimRoot.attempt.fencing_token,
    });

    const mcpClient = new DaemonClient({
      baseUrl: "http://127.0.0.1:8787",
      token: adminToken,
      fetchImpl: makeFetch(adminToken),
    });
    const midDag = await handleGetWorkflowDag({ workflowId: wfId }, mcpClient);
    expect(midDag).toMatchObject({
      ok: true,
      completion_percent: 20,
      remaining_critical_path: [ids.deep_1, ids.deep_2, ids.final_ship],
    });

    // CLI workflow dag
    const cliLogs: string[] = [];
    const cliExit = await runCli(["node", "gitamesh", "workflow", "dag", wfId], {
      cwd: "/tmp",
      env: { GITAMESH_URL: "http://127.0.0.1:8787", GITAMESH_TOKEN: adminToken },
      fetchImpl: makeFetch(adminToken),
      sink: { log: (m) => cliLogs.push(m), error: () => {} },
    });
    expect(cliExit).toBe(0);
    expect(cliLogs[0]).toContain("completion=20%");

    // Cross-tenant 403 check
    const otherTenantToken = mintToken(
      storage,
      SCOPES.filter((s) => s !== "admin"),
      { namespaces: ["tenant-other"] },
    ).rawToken;
    const forbidden = await built.app.inject({
      method: "GET",
      url: `/v1/workflows/${wfId}/dag`,
      headers: { authorization: `Bearer ${otherTenantToken}` },
    });
    expect(forbidden.statusCode).toBe(403);
  });
});
