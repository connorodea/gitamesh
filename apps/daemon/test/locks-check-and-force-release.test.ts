import { describe, expect, it } from "vitest";

import { createInMemorySqliteStorage } from "@gitamesh/storage-sqlite";
import { GitameshClient } from "../../../packages/sdk-typescript/src/index.js";
import { DaemonClient } from "../../../packages/mcp-server/src/internal-client.js";
import {
  handleCheckLocks,
  handleForceReleaseLock,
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

describe("Advisory path lock dry-run conflict probe & admin force-release", () => {
  it("probes glob overlaps without side effects and force-releases wedged locks with audit events", async () => {
    const storage = createInMemorySqliteStorage();
    const adminToken = mintToken(storage, ["admin"]).rawToken;
    const workerToken = mintToken(storage, ["repository:read", "task:claim"]).rawToken;
    const server = await buildServer({ storage, logger: false });
    const fetchImpl = createInjectFetch(server.app);

    const adminSdk = new GitameshClient({
      baseUrl: "http://gitamesh.test",
      token: adminToken,
      fetchImpl,
    });
    const workerSdk = new GitameshClient({
      baseUrl: "http://gitamesh.test",
      token: workerToken,
      fetchImpl,
    });
    const mcpClient = new DaemonClient({
      baseUrl: "http://gitamesh.test",
      token: adminToken,
      fetchImpl,
    });

    await adminSdk.registerRepository({
      repositoryId: "repo_locks",
      displayName: "repo-locks",
      gitCommonDir: "/tmp/repo-locks/.git",
      defaultBranch: "main",
    });
    const agentA = await adminSdk.registerAgent({
      displayName: "claude-holder",
      runtime: "claude-code",
    });
    const agentB = await adminSdk.registerAgent({
      displayName: "agy-prober",
      runtime: "antigravity",
    });

    const acquired = await adminSdk.acquireLock({
      agentId: agentA.agent.agent_id,
      repositoryId: "repo_locks",
      paths: ["packages/core/src"],
      ttlSeconds: 600,
    });

    // Non-overlapping path check -> conflict: false
    const cleanCheck = await workerSdk.checkLockConflicts({
      repositoryId: "repo_locks",
      paths: ["packages/cli/src/index.ts"],
      agentId: agentB.agent.agent_id,
    });
    expect(cleanCheck.conflict).toBe(false);
    expect(cleanCheck.conflicting_locks).toHaveLength(0);

    // Holder checking its own path -> conflict: false
    const selfCheck = await workerSdk.checkLockConflicts({
      repositoryId: "repo_locks",
      paths: ["packages/core/src/engine.ts"],
      agentId: agentA.agent.agent_id,
    });
    expect(selfCheck.conflict).toBe(false);

    // Peer checking overlapping child file -> conflict: true with exact overlap details
    const conflictCheck = await workerSdk.checkLockConflicts({
      repositoryId: "repo_locks",
      paths: ["packages/core/src/engine.ts"],
      agentId: agentB.agent.agent_id,
    });
    expect(conflictCheck.conflict).toBe(true);
    expect(conflictCheck.conflicting_locks).toHaveLength(1);
    expect(conflictCheck.conflicting_locks[0]?.lock_id).toBe(acquired.lock.lock_id);
    expect(conflictCheck.conflicting_locks[0]?.holder_display_name).toBe("claude-holder");
    expect(conflictCheck.conflicting_locks[0]?.requested_path).toBe("packages/core/src/engine.ts");

    // Verify MCP check_locks wrapper agrees and no extra lock was persisted
    const mcpCheck = await handleCheckLocks(
      {
        repositoryId: "repo_locks",
        paths: ["packages/core/**"],
      },
      mcpClient,
    );
    expect(mcpCheck).toMatchObject({ ok: true, conflict: true });
    expect((await adminSdk.listLocks({ repositoryId: "repo_locks" })).locks).toHaveLength(1);

    // Non-admin cannot force-release
    await expect(
      workerSdk.forceReleaseLock(acquired.lock.lock_id, { reason: "unauthorized attempt" }),
    ).rejects.toThrow();

    // Admin force-releases via MCP tool and emits lock.force_released event
    const forced = await handleForceReleaseLock(
      {
        lockId: acquired.lock.lock_id,
        reason: "wedged session crashed on ttys099",
      },
      mcpClient,
    );
    expect(forced.ok).toBe(true);
    if (forced.ok) {
      expect(forced.reason).toBe("wedged session crashed on ttys099");
    }

    // Subsequent force-release returns 409 lock-already-released
    await expect(
      adminSdk.forceReleaseLock(acquired.lock.lock_id, { reason: "duplicate" }),
    ).rejects.toThrow();

    // Peer agentB can now acquire the freed path immediately
    const reacquired = await adminSdk.acquireLock({
      agentId: agentB.agent.agent_id,
      repositoryId: "repo_locks",
      paths: ["packages/core/src/engine.ts"],
      ttlSeconds: 300,
    });
    expect(reacquired.lock.agent_id).toBe(agentB.agent.agent_id);

    const events = await adminSdk.listEvents({ repositoryId: "repo_locks", limit: 20 });
    const forceEvent = events.events.find((e) => e.event_type === "lock.force_released");
    expect(forceEvent).toBeDefined();
    expect(forceEvent?.payload).toMatchObject({
      lock_id: acquired.lock.lock_id,
      previous_holder: agentA.agent.agent_id,
      reason: "wedged session crashed on ttys099",
    });

    await server.app.close();
    storage.close();
  });
});
