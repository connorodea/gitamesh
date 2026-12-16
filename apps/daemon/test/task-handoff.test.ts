import { describe, expect, it } from "vitest";
import { createInMemorySqliteStorage } from "@gitamesh/storage-sqlite";
import { buildServer } from "../src/server.js";
import { mintToken, SCOPES } from "../src/auth.js";
import { GitameshClient } from "../../../packages/sdk-typescript/src/index.js";
import { runCli } from "../../../packages/cli/src/cli.js";
import { DaemonClient } from "../../../packages/mcp-server/src/internal-client.js";
import { handleHandoffTask } from "../../../packages/mcp-server/src/tools/collab.js";

describe("Atomic Multi-Agent Task Handoff Bundle (M54)", () => {
  it("atomically yields active lease, releases held path locks, appends handoff note, messages recipient, and allows peer claim across SDK, CLI & MCP", async () => {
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
    const mcpClient = new DaemonClient({
      baseUrl: "http://gitamesh.test",
      token: raw,
      fetchImpl: injectFetch,
    });

    await sdk.registerRepository({
      repositoryId: "repo_ho",
      namespaceId: "default",
      displayName: "handoff-repo",
      gitCommonDir: "/tmp/handoff-repo/.git",
      defaultBranch: "main",
    });

    const agy = await sdk.registerAgent({
      displayName: "agy-planner",
      runtime: "antigravity",
      capabilities: ["code"],
    });
    const claude = await sdk.registerAgent({
      displayName: "claude-implementer",
      runtime: "claude-code",
      capabilities: ["code"],
    });
    await sdk.heartbeatAgent(agy.agent.agent_id);
    await sdk.heartbeatAgent(claude.agent.agent_id);

    for (const [wsId, agentId] of [
      ["ws_agy", agy.agent.agent_id],
      ["ws_claude", claude.agent.agent_id],
    ] as const) {
      await app.inject({
        method: "POST",
        url: "/v1/workspace-sessions",
        headers: { authorization: `Bearer ${raw}` },
        payload: {
          workspace_session_id: wsId,
          repository_id: "repo_ho",
          worktree_id: `wt_${wsId}`,
          agent_id: agentId,
          head_sha: "111aaaa",
        },
      });
    }

    const created = await sdk.createTask({
      repositoryId: "repo_ho",
      workflowId: "wf_ho",
      title: "Implement OAuth PKCEVerifier",
    });
    const taskId = created.task.task_id;

    const claimed = await sdk.claimTask(taskId, {
      agentId: agy.agent.agent_id,
      workspaceSessionId: "ws_agy",
      leaseDurationMs: 120_000,
    });
    const heldLock = await sdk.acquireLock({
      agentId: agy.agent.agent_id,
      repositoryId: "repo_ho",
      taskId,
      paths: ["src/auth/**"],
      ttlSeconds: 1200,
    });

    // Non-owner cannot hand off an actively leased task -> 409
    await expect(
      sdk.handoffTask(taskId, {
        fromAgentId: claude.agent.agent_id,
        toAgentId: agy.agent.agent_id,
        summary: "hijack attempt",
      }),
    ).rejects.toThrow();

    // 1. Atomic SDK handoff from agy -> claude (with idempotency check)
    const handed = await sdk.handoffTask(
      taskId,
      {
        fromAgentId: agy.agent.agent_id,
        toAgentId: claude.agent.agent_id,
        attemptId: claimed.attempt.attempt_id,
        fencingToken: claimed.fencingToken,
        summary: "Schema & test fixtures written on feat/pkce; wire token exchange endpoint.",
        nextSteps: ["Implement exchangeCodeForTokens in src/auth/pkce.ts", "Run vitest auth suite"],
        branch: "feat/pkce",
      },
      { idempotencyKey: "ho-key-1" },
    );
    expect(handed.replayed).toBe(false);
    expect(handed.task.status).toBe("queued");
    expect(handed.task.branch).toBe("feat/pkce");
    expect(handed.yielded_attempt_id).toBe(claimed.attempt.attempt_id);
    expect(handed.released_lock_ids).toEqual([heldLock.lock.lock_id]);

    const replayed = await sdk.handoffTask(
      taskId,
      {
        fromAgentId: agy.agent.agent_id,
        toAgentId: claude.agent.agent_id,
        summary: "Schema & test fixtures written on feat/pkce; wire token exchange endpoint.",
      },
      { idempotencyKey: "ho-key-1" },
    );
    expect(replayed.replayed).toBe(true);

    // Claude immediately sees the unread handoff message in its digest AND can claim the task + lock!
    const claudeDigest = await sdk.getAgentDigest(claude.agent.agent_id);
    expect(claudeDigest.counts.unread_messages).toBe(1);
    expect(claudeDigest.unread_messages[0]!.body).toContain("Next steps:");

    const claudeClaim = await sdk.claimTask(taskId, {
      agentId: claude.agent.agent_id,
      workspaceSessionId: "ws_claude",
    });
    expect(claudeClaim.attempt.status).toBe("running");

    // 2. MCP handoff back from claude -> agy + CLI handoff verification
    const mcpBack = await handleHandoffTask(
      {
        taskId,
        fromAgentId: claude.agent.agent_id,
        toAgentId: agy.agent.agent_id,
        summary: "Token exchange implemented; ready for final review.",
      },
      mcpClient,
    );
    expect(mcpBack).toMatchObject({ ok: true, yielded_attempt_id: claudeClaim.attempt.attempt_id });

    const cliOut: string[] = [];
    const cliCode = await runCli(
      [
        "node",
        "gitamesh",
        "task",
        "handoff",
        taskId,
        "--from",
        agy.agent.agent_id,
        "--to",
        claude.agent.agent_id,
        "--summary",
        "Approved, merge when ready",
      ],
      {
        cwd: "/tmp",
        env: { GITAMESH_URL: "http://gitamesh.test", GITAMESH_TOKEN: raw },
        fetchImpl: injectFetch,
        sink: { log: (m) => cliOut.push(m), error: () => {} },
      },
    );
    expect(cliCode).toBe(0);
    expect(cliOut[0]).toContain("Handed off");

    await app.close();
  });
});
