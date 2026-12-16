import { describe, expect, it } from "vitest";
import { createInMemorySqliteStorage } from "@gitamesh/storage-sqlite";
import { buildServer } from "../src/server.js";
import { mintToken, SCOPES } from "../src/auth.js";
import { GitameshClient } from "../../../packages/sdk-typescript/src/index.js";
import { runCli } from "../../../packages/cli/src/cli.js";
import { DaemonClient } from "../../../packages/mcp-server/src/internal-client.js";
import {
  handleReleaseAllLocks,
  handleTransferLock,
} from "../../../packages/mcp-server/src/tools/collab.js";

describe("Bulk Path-Lock Release & Zero-Gap Atomic Lock Ownership Transfer (M66)", () => {
  it("transfers lock ownership atomically without contention gap and bulk-releases locks across SDK, MCP & CLI with dry-run and tenant isolation", async () => {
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
      repositoryId: "repo_lt",
      namespaceId: "default",
      displayName: "lock-transfer-repo",
      gitCommonDir: "/tmp/lt/.git",
      defaultBranch: "main",
    });

    const agy = await sdk.registerAgent({
      displayName: "agy-holder",
      runtime: "antigravity",
      capabilities: ["code"],
    });
    const claude = await sdk.registerAgent({
      displayName: "claude-receiver",
      runtime: "claude-code",
      capabilities: ["code"],
    });
    const intruder = await sdk.registerAgent({
      displayName: "intruder-agent",
      runtime: "codex",
      capabilities: ["code"],
    });

    const l1 = await sdk.acquireLock({
      agentId: agy.agent.agent_id,
      repositoryId: "repo_lt",
      paths: ["packages/core/**"],
      ttlSeconds: 300,
    });
    const l2 = await sdk.acquireLock({
      agentId: agy.agent.agent_id,
      repositoryId: "repo_lt",
      paths: ["apps/daemon/**"],
      ttlSeconds: 300,
    });

    // 1. Non-holder cannot transfer lock -> 403
    await expect(
      sdk.transferLock(l1.lock.lock_id, {
        fromAgentId: claude.agent.agent_id,
        toAgentId: intruder.agent.agent_id,
      }),
    ).rejects.toThrow();

    // 2. Zero-gap atomic transfer via SDK: agy -> claude (with idempotency)
    const transferred = await sdk.transferLock(
      l1.lock.lock_id,
      {
        fromAgentId: "agy-holder",
        toAgentId: "claude-receiver",
        ttlSeconds: 1800,
      },
      { idempotencyKey: "xfer-idem-1" },
    );
    expect(transferred.replayed).toBe(false);
    expect(transferred.previous_lock_id).toBe(l1.lock.lock_id);
    expect(transferred.lock.lock_id).toMatch(/^lock_/);
    expect(transferred.lock.agent_id).toBe(claude.agent.agent_id);
    expect(transferred.lock.holder_display_name).toBe("claude-receiver");

    // Intruder still cannot acquire overlapping path immediately after transfer!
    await expect(
      sdk.acquireLock({
        agentId: intruder.agent.agent_id,
        repositoryId: "repo_lt",
        paths: ["packages/core/src/engine.ts"],
      }),
    ).rejects.toThrow();

    // Transfer back via MCP: claude -> agy
    const mcpBack = await handleTransferLock(
      {
        lockId: transferred.lock.lock_id,
        fromAgentId: claude.agent.agent_id,
        toAgentId: agy.agent.agent_id,
      },
      mcpClient,
    );
    expect(mcpBack).toMatchObject({
      ok: true,
      to_agent_id: agy.agent.agent_id,
    });
    const backLockId = (mcpBack as { lock: { lock_id: string } }).lock.lock_id;

    // CLI `gitamesh lock transfer`
    const cliXferLogs: string[] = [];
    const cliXferExit = await runCli(
      [
        "node",
        "gitamesh",
        "lock",
        "transfer",
        backLockId,
        "--from",
        agy.agent.agent_id,
        "--to",
        claude.agent.agent_id,
      ],
      {
        cwd: "/tmp",
        env: { GITAMESH_URL: "http://gitamesh.test", GITAMESH_TOKEN: raw },
        fetchImpl: injectFetch,
        sink: { log: (m) => cliXferLogs.push(m), error: () => {} },
      },
    );
    expect(cliXferExit).toBe(0);
    expect(cliXferLogs[0]).toContain(`Transferred lock ${backLockId}`);

    // Acquire a second lock for claude so claude holds 2 locks, then dry-run & live release-all!
    await sdk.acquireLock({
      agentId: claude.agent.agent_id,
      repositoryId: "repo_lt",
      paths: ["packages/cli/**"],
      ttlSeconds: 300,
    });

    const dryRel = await handleReleaseAllLocks(
      {
        agentId: claude.agent.agent_id,
        repositoryId: "repo_lt",
        dryRun: true,
      },
      mcpClient,
    );
    expect(dryRel).toMatchObject({ ok: true, dry_run: true, released_count: 2 });
    expect((await sdk.listLocks({ agentId: claude.agent.agent_id })).locks).toHaveLength(2);

    const liveRel = await sdk.releaseAllLocks({
      agentId: claude.agent.agent_id,
      repositoryId: "repo_lt",
    });
    expect(liveRel.released_count).toBe(2);
    expect((await sdk.listLocks({ agentId: claude.agent.agent_id })).locks).toHaveLength(0);
    // agy's l2 lock remains untouched!
    expect((await sdk.listLocks({ agentId: agy.agent.agent_id })).locks).toHaveLength(1);
    expect((await sdk.listLocks({ agentId: agy.agent.agent_id })).locks[0]?.lock_id).toBe(
      l2.lock.lock_id,
    );

    // CLI `gitamesh lock release-all` on agy
    const cliRelLogs: string[] = [];
    const cliRelExit = await runCli(
      [
        "node",
        "gitamesh",
        "lock",
        "release-all",
        "--agent-id",
        agy.agent.agent_id,
      ],
      {
        cwd: "/tmp",
        env: { GITAMESH_URL: "http://gitamesh.test", GITAMESH_TOKEN: raw },
        fetchImpl: injectFetch,
        sink: { log: (m) => cliRelLogs.push(m), error: () => {} },
      },
    );
    expect(cliRelExit).toBe(0);
    expect(cliRelLogs[0]).toContain("Released 1 lock(s)");

    // Cross-tenant isolation -> 403
    const otherTenantToken = mintToken(
      storage,
      SCOPES.filter((s) => s !== "admin"),
      { namespaces: ["tenant-other"] },
    ).rawToken;
    const forbidden = await app.inject({
      method: "POST",
      url: "/v1/locks/release-all",
      headers: { authorization: `Bearer ${otherTenantToken}` },
      payload: { agent_id: agy.agent.agent_id },
    });
    expect(forbidden.statusCode).toBe(403);

    await app.close();
  });
});
