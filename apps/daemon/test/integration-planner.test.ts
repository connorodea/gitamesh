import { describe, expect, it } from "vitest";

import { createInMemorySqliteStorage } from "@gitamesh/storage-sqlite";
import { GitameshClient } from "../../../packages/sdk-typescript/src/index.js";
import { runCli } from "../../../packages/cli/src/cli.js";
import { DaemonClient } from "../../../packages/mcp-server/src/internal-client.js";
import { handlePlanIntegrations } from "../../../packages/mcp-server/src/tools/enqueue-integration.js";
import { mintToken, SCOPES } from "../src/auth.js";
import { buildServer } from "../src/server.js";

function createInjectFetch(
  app: Awaited<ReturnType<typeof buildServer>>["app"],
  fallbackToken?: string,
) {
  return async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const urlStr =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const u = new URL(urlStr);
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries((init?.headers ?? {}) as Record<string, string>)) {
      headers[k.toLowerCase()] = String(v);
    }
    if (!headers.authorization && fallbackToken) {
      headers.authorization = `Bearer ${fallbackToken}`;
    }
    const res = await app.inject({
      method: (init?.method ?? "GET") as "GET" | "POST" | "PATCH" | "DELETE",
      url: u.pathname + u.search,
      headers,
      payload: typeof init?.body === "string" ? init.body : undefined,
    });
    return new Response(res.body, {
      status: res.statusCode,
      headers: {
        "content-type": String(res.headers["content-type"] ?? "application/json"),
      },
    });
  };
}

describe("Integration queue conflict matrix & parallel merge-wave planner (GET /v1/integrations/plan-merge-order)", () => {
  it("batches non-overlapping integration candidates into parallel waves and isolates overlapping globs", async () => {
    const storage = createInMemorySqliteStorage();
    const adminToken = mintToken(storage, [...SCOPES]).rawToken;
    const tenantBToken = mintToken(
      storage,
      SCOPES.filter((s) => s !== "admin"),
      { namespaces: ["tenant_b"] },
    ).rawToken;

    const server = await buildServer({ storage, logger: false });
    const adminFetch = createInjectFetch(server.app, adminToken);
    const tenantBFetch = createInjectFetch(server.app, tenantBToken);

    const sdk = new GitameshClient({
      baseUrl: "http://gitamesh.test",
      token: adminToken,
      fetchImpl: adminFetch,
    });
    const tenantBSdk = new GitameshClient({
      baseUrl: "http://gitamesh.test",
      token: tenantBToken,
      fetchImpl: tenantBFetch,
    });
    const mcpClient = new DaemonClient({
      baseUrl: "http://gitamesh.test",
      token: adminToken,
      fetchImpl: adminFetch,
    });

    await sdk.registerRepository({
      repositoryId: "repo_merge",
      namespaceId: "default",
      displayName: "repo-merge",
      gitCommonDir: "/tmp/repo-merge/.git",
      defaultBranch: "main",
    });

    const tA = await sdk.createTask({
      workflowId: "wf_merge",
      repositoryId: "repo_merge",
      title: "Core engine refactor",
      priority: 90,
      branch: "feat/core-engine",
    });
    const tB = await sdk.createTask({
      workflowId: "wf_merge",
      repositoryId: "repo_merge",
      title: "CLI formatting polish",
      priority: 80,
      branch: "feat/cli-polish",
    });
    const tC = await sdk.createTask({
      workflowId: "wf_merge",
      repositoryId: "repo_merge",
      title: "Core scheduler tweak",
      priority: 70,
      branch: "feat/core-scheduler",
    });

    const cA = await sdk.enqueueIntegration({
      repositoryId: "repo_merge",
      taskId: tA.task.task_id,
      sourceBranch: "feat/core-engine",
      targetBranch: "main",
      changedPaths: ["packages/core/src/engine.ts"],
    });
    const cB = await sdk.enqueueIntegration({
      repositoryId: "repo_merge",
      taskId: tB.task.task_id,
      sourceBranch: "feat/cli-polish",
      targetBranch: "main",
      changedPaths: ["packages/cli/src/output.ts"],
    });
    const cC = await sdk.enqueueIntegration({
      repositoryId: "repo_merge",
      taskId: tC.task.task_id,
      sourceBranch: "feat/core-scheduler",
      targetBranch: "main",
      changedPaths: ["packages/core/**"],
    });

    const plan = await sdk.planIntegrationMergeOrder({ repositoryId: "repo_merge" });
    expect(plan.total_candidates).toBe(3);
    expect(plan.conflict_edge_count).toBe(1); // cA <> cC overlap on packages/core
    expect(plan.wave_count).toBe(2);

    // Wave 0 runs cA + cB in parallel; Wave 1 runs cC after cA
    expect(plan.waves[0]?.parallelizable).toBe(true);
    expect(plan.waves[0]?.candidate_ids).toEqual([
      cA.candidate.integration_id,
      cB.candidate.integration_id,
    ]);
    expect(plan.waves[1]?.parallelizable).toBe(false);
    expect(plan.waves[1]?.candidate_ids).toEqual([cC.candidate.integration_id]);

    // MCP wrapper
    const mcpPlan = await handlePlanIntegrations(
      { repositoryId: "repo_merge", targetBranch: "main" },
      mcpClient,
    );
    expect(mcpPlan).toMatchObject({ ok: true, wave_count: 2 });

    // Tenant B sees zero default-namespace integration candidates
    const tenantBPlan = await tenantBSdk.planIntegrationMergeOrder();
    expect(tenantBPlan.total_candidates).toBe(0);

    // CLI output
    const cliLogs: string[] = [];
    const cliCode = await runCli(
      ["node", "gitamesh", "integration", "plan", "--repository-id", "repo_merge"],
      {
        cwd: "/tmp",
        env: { GITAMESH_URL: "http://gitamesh.test", GITAMESH_TOKEN: adminToken },
        fetchImpl: adminFetch,
        sink: { log: (m) => cliLogs.push(m), error: () => {} },
      },
    );
    expect(cliCode).toBe(0);
    expect(cliLogs[0]).toContain("candidates=3, conflicts=1, waves=2");

    await server.app.close();
    storage.close();
  });
});
