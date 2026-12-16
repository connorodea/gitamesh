import { describe, expect, it } from "vitest";

import { createInMemorySqliteStorage } from "@gitamesh/storage-sqlite";
import { GitameshClient } from "../../../packages/sdk-typescript/src/index.js";
import { runCli } from "../../../packages/cli/src/cli.js";
import { DaemonClient } from "../../../packages/mcp-server/src/internal-client.js";
import { handleAnalyticsScorecard } from "../../../packages/mcp-server/src/tools/analytics.js";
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

describe("Agent fleet SLA, reliability & Catalyst cost scorecard (GET /v1/analytics/scorecard)", () => {
  it("computes per-agent attempt SLAs, collaboration stats, and Catalyst token/USD efficiency with tenant isolation", async () => {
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
      repositoryId: "repo_score",
      namespaceId: "default",
      displayName: "repo-score",
      gitCommonDir: "/tmp/repo-score/.git",
      defaultBranch: "main",
    });

    const claude = await sdk.registerAgent({
      displayName: "claude-ace",
      runtime: "claude-code",
      capabilities: ["code"],
    });
    await sdk.heartbeatAgent(claude.agent.agent_id);

    const agy = await sdk.registerAgent({
      displayName: "agy-flaky",
      runtime: "antigravity",
      capabilities: ["code"],
    });
    await sdk.heartbeatAgent(agy.agent.agent_id);

    // Claude completes 2 tasks cleanly
    for (const title of ["Task C1", "Task C2"]) {
      const t = await sdk.createTask({
        workflowId: "wf_score",
        repositoryId: "repo_score",
        title,
      });
      const cl = await sdk.claimTask(t.task.task_id, {
        agentId: claude.agent.agent_id,
        workspaceSessionId: "ws_c",
        leaseDurationMs: 60_000,
      });
      await sdk.completeTask(t.task.task_id, {
        attemptId: cl.attempt.attempt_id,
        fencingToken: cl.fencingToken,
      });
    }

    // Agy fails 1 attempt
    const tFail = await sdk.createTask({
      workflowId: "wf_score",
      repositoryId: "repo_score",
      title: "Task F1",
    });
    const clFail = await sdk.claimTask(tFail.task.task_id, {
      agentId: agy.agent.agent_id,
      workspaceSessionId: "ws_a",
      leaseDurationMs: 60_000,
    });
    await sdk.failTask(tFail.task.task_id, {
      attemptId: clFail.attempt.attempt_id,
      fencingToken: clFail.fencingToken,
      error: "compiler crash",
      retryable: false,
    });

    // Claude sends a message to Agy (unread for Agy)
    await sdk.sendMessage({
      from: claude.agent.agent_id,
      to: agy.agent.agent_id,
      repositoryId: "repo_score",
      body: "Check compiler crash log",
    });

    // Record a Catalyst trace with token/cost on Claude
    const tr = await sdk.startTrace({
      namespace_id: "default",
      repository_id: "repo_score",
      agent_id: claude.agent.agent_id,
      name: "Claude task execution",
    });
    await sdk.updateTrace(tr.trace.trace_id, {
      status: "completed",
      token_usage: { prompt_tokens: 1000, completion_tokens: 500, total_tokens: 1500 },
      total_cost_usd: 0.06,
    });

    const report = await sdk.getAgentScorecard({ repositoryId: "repo_score" });
    expect(report.fleet_totals).toMatchObject({
      agent_count: 2,
      online_agent_count: 2,
      total_completed_attempts: 2,
      total_failed_attempts: 1,
      total_tokens: 1500,
      total_cost_usd: 0.06,
    });

    // Claude ranks #1 with 2 completed attempts, 1.0 success_rate, $0.03/completed attempt
    expect(report.agents[0]?.agent_id).toBe(claude.agent.agent_id);
    expect(report.agents[0]?.attempts.success_rate).toBe(1);
    expect(report.agents[0]?.catalyst.cost_per_completed_attempt_usd).toBe(0.03);
    expect(report.agents[0]?.reliability_score).toBe(100);

    // Agy has 0 completed, 1 failed, 1 unread message
    expect(report.agents[1]?.agent_id).toBe(agy.agent.agent_id);
    expect(report.agents[1]?.attempts.success_rate).toBe(0);
    expect(report.agents[1]?.collaboration.unread_inbox_count).toBe(1);
    expect(report.agents[1]?.reliability_score).toBe(0);

    // Filter by runtime via MCP
    const mcpClaudeOnly = await handleAnalyticsScorecard(
      { runtime: "claude-code" },
      mcpClient,
    );
    expect(mcpClaudeOnly).toMatchObject({
      ok: true,
      fleet_totals: { agent_count: 1 },
    });

    // Tenant B sees zero default-namespace agents
    const tenantBReport = await tenantBSdk.getAgentScorecard();
    expect(tenantBReport.fleet_totals.agent_count).toBe(0);

    // CLI scorecard table
    const cliLogs: string[] = [];
    const cliCode = await runCli(
      ["node", "gitamesh", "analytics", "scorecard", "--repository-id", "repo_score"],
      {
        cwd: "/tmp",
        env: { GITAMESH_URL: "http://gitamesh.test", GITAMESH_TOKEN: adminToken },
        fetchImpl: adminFetch,
        sink: { log: (m) => cliLogs.push(m), error: () => {} },
      },
    );
    expect(cliCode).toBe(0);
    expect(cliLogs[0]).toContain("Fleet scorecard: agents=2/2 online");

    await server.app.close();
    storage.close();
  });
});
