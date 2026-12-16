import { describe, expect, it } from "vitest";

import { createInMemorySqliteStorage } from "@gitamesh/storage-sqlite";
import { GitameshClient } from "../../../packages/sdk-typescript/src/index.js";
import { DaemonClient } from "../../../packages/mcp-server/src/internal-client.js";
import {
  handleGetAgentDigest,
  handleGetConversationThread,
} from "../../../packages/mcp-server/src/tools/collab.js";
import { mintToken } from "../src/auth.js";
import { buildServer } from "../src/server.js";

function createInjectFetch(app: Awaited<ReturnType<typeof buildServer>>["app"]) {
  return async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const urlStr =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const u = new URL(urlStr);
    const res = await app.inject({
      method: (init?.method ?? "GET") as "GET" | "POST" | "PATCH" | "DELETE",
      url: u.pathname + u.search,
      headers: init?.headers as Record<string, string> | undefined,
      payload: typeof init?.body === "string" ? init.body : undefined,
    });
    return new Response(res.body, {
      status: res.statusCode,
      headers: res.headers as Record<string, string>,
    });
  };
}

describe("Agent wakeup digest & conversation thread reconstruction", () => {
  it("computes single-call agent digests with tenant isolation and reconstructs reply trees", async () => {
    const storage = createInMemorySqliteStorage();
    const adminToken = mintToken(storage, ["admin"]).rawToken;
    const otherTenantToken = mintToken(storage, ["repository:read", "task:read"], {
      namespaces: ["other_ns"],
    }).rawToken;
    const server = await buildServer({ storage, logger: false });
    const fetchImpl = createInjectFetch(server.app);

    const sdk = new GitameshClient({
      baseUrl: "http://gitamesh.test",
      token: adminToken,
      fetchImpl,
    });
    const otherTenantSdk = new GitameshClient({
      baseUrl: "http://gitamesh.test",
      token: otherTenantToken,
      fetchImpl,
    });
    const mcpClient = new DaemonClient({
      baseUrl: "http://gitamesh.test",
      token: adminToken,
      fetchImpl,
    });

    await sdk.registerRepository({
      repositoryId: "repo_digest",
      displayName: "repo-digest",
      gitCommonDir: "/tmp/repo-digest/.git",
      defaultBranch: "main",
    });

    const claude = await sdk.registerAgent({
      displayName: "claude-lead",
      runtime: "claude-code",
    });
    const agy = await sdk.registerAgent({
      displayName: "agy-worker",
      runtime: "antigravity",
    });

    // Send a 3-message reply chain + 1 broadcast from agy
    const rootMsg = await sdk.sendMessage({
      from: claude.agent.agent_id,
      to: agy.agent.agent_id,
      repositoryId: "repo_digest",
      conversationId: "conv_wave10",
      body: "Can you take the digest endpoint?",
    });
    const reply1 = await sdk.sendMessage({
      from: agy.agent.agent_id,
      to: claude.agent.agent_id,
      repositoryId: "repo_digest",
      replyToId: rootMsg.message.message_id,
      body: "Claimed and implementing now!",
    });
    const reply2 = await sdk.sendMessage({
      from: claude.agent.agent_id,
      to: agy.agent.agent_id,
      repositoryId: "repo_digest",
      replyToId: reply1.message.message_id,
      body: "Awesome, ship when green.",
    });

    // Active task claimed by agy, plus 1 awaiting_approval task and 1 overdue task
    const activeTask = await sdk.createTask({
      workflowId: "wf_digest",
      repositoryId: "repo_digest",
      title: "Active claimed task",
    });
    await sdk.claimTask(activeTask.task.task_id, {
      agentId: agy.agent.agent_id,
      workspaceSessionId: "ws_agy",
      leaseDurationMs: 600_000,
    });

    const approvalTask = await sdk.createTask({
      workflowId: "wf_digest",
      repositoryId: "repo_digest",
      title: "Needs review",
    });
    const approvalClaim = await sdk.claimTask(approvalTask.task.task_id, {
      agentId: claude.agent.agent_id,
      workspaceSessionId: "ws_claude",
      leaseDurationMs: 600_000,
    });
    await sdk.requestTaskApproval(approvalTask.task.task_id, {
      attemptId: approvalClaim.attempt.attempt_id,
      fencingToken: approvalClaim.fencingToken,
      summary: "Ready for lead sign-off",
    });

    await sdk.createTask({
      workflowId: "wf_digest",
      repositoryId: "repo_digest",
      title: "Past deadline task",
      deadlineAt: "2020-01-01T00:00:00.000Z",
    });

    await sdk.acquireLock({
      agentId: agy.agent.agent_id,
      repositoryId: "repo_digest",
      paths: ["apps/daemon/src/routes/agents.ts"],
      ttlSeconds: 600,
    });

    // Query digest by display_name!
    const digest = await sdk.getAgentDigest("agy-worker", { repositoryId: "repo_digest" });
    expect(digest.agent.agent_id).toBe(agy.agent.agent_id);
    expect(digest.counts).toEqual({
      unread_messages: 2, // rootMsg + reply2 (reply1 was sent BY agy)
      active_tasks: 1,
      awaiting_approval_tasks: 1,
      held_locks: 1,
      overdue_tasks: 1,
    });

    // Cross-tenant token cannot read default-namespace agent digest
    await expect(otherTenantSdk.getAgentDigest(agy.agent.agent_id)).rejects.toThrow();

    // Reconstruct thread by explicit conversation_id AND transitive reply_to_id!
    const byConv = await sdk.getConversationThread("conv_wave10");
    expect(byConv.message_count).toBe(3);
    expect(byConv.participants).toEqual(
      [claude.agent.agent_id, agy.agent.agent_id].sort(),
    );
    expect(byConv.root_ids).toEqual([rootMsg.message.message_id]);
    expect(byConv.children_by_message_id[rootMsg.message.message_id]).toEqual([
      reply1.message.message_id,
    ]);
    expect(byConv.children_by_message_id[reply1.message.message_id]).toEqual([
      reply2.message.message_id,
    ]);

    // Also works when passing the root message_id directly!
    const byRootMsg = await handleGetConversationThread(
      { conversationId: rootMsg.message.message_id },
      mcpClient,
    );
    expect(byRootMsg).toMatchObject({ ok: true, message_count: 3 });

    const mcpDigest = await handleGetAgentDigest({ agentId: agy.agent.agent_id }, mcpClient);
    expect(mcpDigest).toMatchObject({
      ok: true,
      counts: { unread_messages: 2, active_tasks: 1, held_locks: 1 },
    });

    await expect(sdk.getConversationThread("conv_does_not_exist")).rejects.toThrow();

    await server.app.close();
    storage.close();
  });
});
