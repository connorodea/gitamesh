import { describe, expect, it } from "vitest";
import { createInMemorySqliteStorage } from "@gitamesh/storage-sqlite";
import { buildServer } from "../src/server.js";
import { mintToken, SCOPES } from "../src/auth.js";
import { GitameshClient } from "../../../packages/sdk-typescript/src/index.js";
import { runCli } from "../../../packages/cli/src/cli.js";
import { DaemonClient } from "../../../packages/mcp-server/src/internal-client.js";
import { handleMulticastMessage } from "../../../packages/mcp-server/src/tools/collab.js";

describe("Capability & Runtime Cohort Multicast Messaging (M63)", () => {
  it("atomically multicasts threaded messages to runtime/capability/explicit cohorts across SDK, MCP & CLI with dry-run, idempotency, and tenant isolation", async () => {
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
      repositoryId: "repo_mc",
      namespaceId: "default",
      displayName: "multicast-repo",
      gitCommonDir: "/tmp/mc/.git",
      defaultBranch: "main",
    });

    const agySender = await sdk.registerAgent({
      displayName: "agy-lead",
      runtime: "antigravity",
      capabilities: ["code", "mesh"],
    });
    const claude1 = await sdk.registerAgent({
      displayName: "claude-s1",
      runtime: "claude-code",
      capabilities: ["code", "security"],
    });
    const claude2 = await sdk.registerAgent({
      displayName: "claude-s2",
      runtime: "claude-code",
      capabilities: ["code", "ui"],
    });
    const claudeOffline = await sdk.registerAgent({
      displayName: "claude-offline",
      runtime: "claude-code",
      capabilities: ["code"],
    });
    await sdk.batchHeartbeatAgents({
      agentIds: [
        agySender.agent.agent_id,
        claude1.agent.agent_id,
        claude2.agent.agent_id,
      ],
    });
    // Leave claudeOffline in "registered" (not online)

    // 1. Dry-run preview for runtime="claude-code" (onlineOnly defaults to true -> matches claude1 & claude2, excludes claudeOffline & sender)
    const dry = await sdk.multicastMessage({
      from: "agy-lead",
      runtime: "claude-code",
      repositoryId: "repo_mc",
      body: "Wave 17 reloaded on :8787",
      dryRun: true,
    });
    expect(dry.dry_run).toBe(true);
    expect(dry.matched_count).toBe(2);
    expect(dry.recipient_agent_ids.sort()).toEqual(
      [claude1.agent.agent_id, claude2.agent.agent_id].sort(),
    );
    expect(storage.listMessages({ repositoryId: "repo_mc" })).toHaveLength(0);

    // 2. Live multicast with idempotency key + conversation thread reconstruction
    const sent = await sdk.multicastMessage(
      {
        from: agySender.agent.agent_id,
        runtime: "claude-code",
        repositoryId: "repo_mc",
        body: "Wave 17 reloaded on :8787 — check new MCP tools!",
      },
      { idempotencyKey: "mc-idem-1" },
    );
    expect(sent.replayed).toBe(false);
    expect(sent.matched_count).toBe(2);
    expect(sent.conversation_id).toMatch(/^conv_/);
    expect(sent.messages).toHaveLength(2);

    const replay = await sdk.multicastMessage(
      {
        from: agySender.agent.agent_id,
        runtime: "claude-code",
        repositoryId: "repo_mc",
        body: "Wave 17 reloaded on :8787 — check new MCP tools!",
      },
      { idempotencyKey: "mc-idem-1" },
    );
    expect(replay.replayed).toBe(true);
    expect(storage.listMessages({ repositoryId: "repo_mc" })).toHaveLength(2);

    // Reconstruct the multicast thread via GET /v1/conversations/:conversationId
    const thread = await sdk.getConversationThread(sent.conversation_id);
    expect(thread.message_count).toBe(2);
    expect(thread.participants.sort()).toEqual(
      [agySender.agent.agent_id, claude1.agent.agent_id, claude2.agent.agent_id].sort(),
    );

    // 3. Capability filter via MCP (`capabilities: ["security"]` -> matches only claude1)
    const mcpSec = await handleMulticastMessage(
      {
        from: agySender.agent.agent_id,
        capabilities: ["security"],
        repositoryId: "repo_mc",
        body: "Please audit token scope boundary.",
      },
      mcpClient,
    );
    expect(mcpSec).toMatchObject({
      ok: true,
      matched_count: 1,
      recipient_agent_ids: [claude1.agent.agent_id],
    });

    // 4. CLI `gitamesh msg multicast` with explicit `--to-agent` including offline peer
    const cliLogs: string[] = [];
    const cliCode = await runCli(
      [
        "node",
        "gitamesh",
        "msg",
        "multicast",
        "--from",
        agySender.agent.agent_id,
        "--to-agent",
        "claude-offline",
        "--to-agent",
        "nonexistent-peer",
        "--repository-id",
        "repo_mc",
        "--body",
        "Wakeup note for offline Claude",
      ],
      {
        cwd: "/tmp",
        env: { GITAMESH_URL: "http://gitamesh.test", GITAMESH_TOKEN: raw },
        fetchImpl: injectFetch,
        sink: { log: (m) => cliLogs.push(m), error: () => {} },
      },
    );
    expect(cliCode).toBe(0);
    expect(cliLogs[0]).toContain("matched 1 recipient(s)");

    // 5. Missing selector -> 400; cross-tenant token -> 403
    const badRes = await app.inject({
      method: "POST",
      url: "/v1/messages/multicast",
      headers: { authorization: `Bearer ${raw}` },
      payload: { from: agySender.agent.agent_id, body: "No selector" },
    });
    expect(badRes.statusCode).toBe(400);

    const otherTenantToken = mintToken(
      storage,
      SCOPES.filter((s) => s !== "admin"),
      { namespaces: ["tenant-other"] },
    ).rawToken;
    const forbiddenRes = await app.inject({
      method: "POST",
      url: "/v1/messages/multicast",
      headers: { authorization: `Bearer ${otherTenantToken}` },
      payload: {
        from: agySender.agent.agent_id,
        runtime: "claude-code",
        repository_id: "repo_mc",
        body: "Cross-tenant attempt",
      },
    });
    expect(forbiddenRes.statusCode).toBe(403);

    await app.close();
  });
});
