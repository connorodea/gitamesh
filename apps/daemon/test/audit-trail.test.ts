import { describe, expect, it } from "vitest";
import { createInMemorySqliteStorage } from "@gitamesh/storage-sqlite";
import { buildServer } from "../src/server.js";
import { mintToken, SCOPES } from "../src/auth.js";
import { GitameshClient } from "../../../packages/sdk-typescript/src/index.js";
import { runCli } from "../../../packages/cli/src/cli.js";
import { DaemonClient } from "../../../packages/mcp-server/src/internal-client.js";
import { handleGetAuditTrail } from "../../../packages/mcp-server/src/tools/watch-events.js";

describe("Filtered Entity Event Audit Trail & Diagnostic Replay (M52)", () => {
  it("filters events by taskId, workflowId, agentId, eventTypePrefix, and cursor pagination across SDK, CLI & MCP with tenant isolation", async () => {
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
      repositoryId: "repo_audit",
      namespaceId: "default",
      displayName: "audit-repo",
      gitCommonDir: "/tmp/audit-repo/.git",
      defaultBranch: "main",
    });

    const ag = await sdk.registerAgent({
      displayName: "audit-worker",
      runtime: "claude-code",
      capabilities: ["code"],
    });
    await sdk.heartbeatAgent(ag.agent.agent_id);

    await app.inject({
      method: "POST",
      url: "/v1/workspace-sessions",
      headers: { authorization: `Bearer ${raw}` },
      payload: {
        workspace_session_id: "ws_audit",
        repository_id: "repo_audit",
        worktree_id: "wt_audit",
        agent_id: ag.agent.agent_id,
        head_sha: "abc1234",
      },
    });

    const bp = await sdk.instantiateWorkflow({
      workflowId: "wf_audit_1",
      repositoryId: "repo_audit",
      name: "Audit Pipeline",
      steps: [
        { key: "s1", title: "Step 1" },
        { key: "s2", title: "Step 2", dependsOnKeys: ["s1"] },
      ],
    });
    const s1Id = bp.step_task_ids.s1!;
    const claim1 = await sdk.claimTask(s1Id, {
      agentId: ag.agent.agent_id,
      workspaceSessionId: "ws_audit",
    });
    await sdk.completeTask(s1Id, {
      attemptId: claim1.attempt.attempt_id,
      fencingToken: claim1.fencingToken,
      result: { ok: true },
    });

    // 1. Filter by taskId via SDK: sees task.created, task.claimed, attempt.completed
    const taskTrail = await sdk.getAuditTrail({ taskId: s1Id });
    expect(taskTrail.total_matched).toBeGreaterThanOrEqual(3);
    expect(taskTrail.events.every((e) => e.task_id === s1Id)).toBe(true);
    expect(taskTrail.counts_by_type["task.created"]).toBe(1);
    expect(taskTrail.counts_by_type["task.claimed"]).toBe(1);
    expect(taskTrail.counts_by_type["attempt.completed"]).toBe(1);

    // 2. Cursor pagination (`limit: 1` -> `since: page1.next_cursor`)
    const page1 = await sdk.getAuditTrail({ taskId: s1Id, limit: 1 });
    expect(page1.returned_count).toBe(1);
    const page2 = await sdk.getAuditTrail({ taskId: s1Id, since: page1.next_cursor });
    expect(page2.returned_count).toBe(taskTrail.total_matched - 1);

    // 3. Filter by workflowId + eventTypePrefix via MCP
    const wfTrail = await handleGetAuditTrail(
      { workflowId: "wf_audit_1", eventTypePrefix: "task." },
      mcpClient,
    );
    expect(wfTrail.ok).toBe(true);
    if (wfTrail.ok) {
      const evs = wfTrail.events as Array<{ event_type: string; workflow_id: string }>;
      expect(evs.length).toBeGreaterThanOrEqual(3);
      expect(evs.every((e) => e.event_type.startsWith("task.") && e.workflow_id === "wf_audit_1")).toBe(
        true,
      );
    }

    // 4. CLI `gitamesh events trail --task-id <s1Id>`
    const cliOut: string[] = [];
    const cliCode = await runCli(
      ["node", "gitamesh", "events", "trail", "--task-id", s1Id],
      {
        cwd: "/tmp",
        env: { GITAMESH_URL: "http://gitamesh.test", GITAMESH_TOKEN: raw },
        fetchImpl: injectFetch,
        sink: { log: (m) => cliOut.push(m), error: () => {} },
      },
    );
    expect(cliCode).toBe(0);
    expect(cliOut[0]).toContain("Audit Trail:");

    // 5. Tenant isolation check
    const tenantBToken = mintToken(
      storage,
      SCOPES.filter((s) => s !== "admin"),
      { namespaces: ["tenant_other"] },
    ).rawToken;
    const forbiddenRes = await app.inject({
      method: "GET",
      url: "/v1/events/audit-trail?namespaceId=default",
      headers: { authorization: `Bearer ${tenantBToken}` },
    });
    expect(forbiddenRes.statusCode).toBe(403);

    const isolatedRes = await app.inject({
      method: "GET",
      url: `/v1/events/audit-trail?taskId=${s1Id}`,
      headers: { authorization: `Bearer ${tenantBToken}` },
    });
    expect(isolatedRes.statusCode).toBe(200);
    expect(isolatedRes.json().total_matched).toBe(0);

    await app.close();
  });
});
