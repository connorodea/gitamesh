import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createInMemorySqliteStorage,
  type SqliteStorageAdapter,
} from "@gitamesh/storage-sqlite";
import { GitameshClient } from "../../../packages/sdk-typescript/src/index.js";
import { DaemonClient } from "../../../packages/mcp-server/src/internal-client.js";
import {
  handleAdminCompact,
  handleAdminIntegrity,
  handleAdminRestore,
} from "../../../packages/mcp-server/src/tools/status.js";
import { buildServer, type BuiltServer } from "../src/server.js";
import { mintToken, SCOPES } from "../src/auth.js";

describe("Admin Storage Maintenance (/v1/admin/integrity, /v1/admin/compact, /v1/admin/snapshot)", () => {
  let storage: SqliteStorageAdapter;
  let built: BuiltServer;
  let adminToken: string;
  let workerToken: string;
  let clockIso: string;

  beforeEach(async () => {
    clockIso = "2026-11-01T00:00:00.000Z";
    storage = createInMemorySqliteStorage();
    storage.now = () => clockIso;
    built = buildServer({
      storage,
      logger: false,
      webhookFetchImpl: async () => new Response("ok", { status: 200 }),
    });
    await built.app.ready();

    adminToken = mintToken(storage, [...SCOPES]).rawToken;
    workerToken = mintToken(
      storage,
      SCOPES.filter((s) => s !== "admin"),
    ).rawToken;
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

  it("enforces admin scope on all /v1/admin/* endpoints", async () => {
    for (const [method, url] of [
      ["GET", "/v1/admin/integrity"],
      ["POST", "/v1/admin/compact"],
      ["GET", "/v1/admin/snapshot"],
      ["POST", "/v1/admin/restore"],
    ] as const) {
      const res = await built.app.inject({
        method,
        url,
        headers: { authorization: `Bearer ${workerToken}` },
        payload: method === "POST" ? {} : undefined,
      });
      expect(res.statusCode, `expected 403 on ${method} ${url}`).toBe(403);
    }
  });

  it("audits integrity, compacts settled events while preserving unsettled subtask orchestration events, and exports secret-redacted snapshots via SDK & MCP", async () => {
    const sdk = new GitameshClient({
      baseUrl: "http://gitamesh.local",
      token: adminToken,
      fetchImpl: makeFetch(adminToken),
    });
    const mcpClient = new DaemonClient({
      baseUrl: "http://gitamesh.local",
      token: adminToken,
      fetchImpl: makeFetch(adminToken),
    });

    storage.saveRepository({
      repository_id: "repo_admin_1",
      namespace_id: "default",
      display_name: "admin-repo",
      git_common_dir: "/tmp/admin-repo/.git",
      default_branch: "main",
      created_at: clockIso,
      metadata: {},
    });

    const registered = await sdk.registerAgent({
      displayName: "Lead",
      runtime: "claude-code",
      capabilities: ["code"],
    });
    const agentId = registered.agent.agent_id;

    // Day 1: settled standalone task (with idempotency key so idempotency_keys gets populated)
    const standalone = await sdk.createTask({
      workflowId: "wf_admin",
      repositoryId: "repo_admin_1",
      title: "Standalone settled task",
      idempotencyKey: "idem_admin_1",
    });
    const claimStandalone = await sdk.claimTask(standalone.task.task_id, {
      agentId,
      workspaceSessionId: "ws_lead_1",
    });
    await sdk.completeTask(standalone.task.task_id, {
      attemptId: claimStandalone.attempt.attempt_id,
      fencingToken: claimStandalone.attempt.fencing_token,
      result: { summary: "Standalone complete" },
    });

    // Day 1: running parent task with a COMPLETED child subtask -> child event MUST remain protected until parent settles!
    const parent = await sdk.createTask({
      workflowId: "wf_admin",
      repositoryId: "repo_admin_1",
      title: "Parent orchestration",
    });
    await sdk.claimTask(parent.task.task_id, {
      agentId,
      workspaceSessionId: "ws_lead_1",
    });
    const dispatched = await sdk.dispatchSubtasks(parent.task.task_id, {
      subtasks: [
        {
          title: "Child subtask",
        },
      ],
    });
    const childClaim = await sdk.claimTask(dispatched.subtasks[0]!.task_id, {
      agentId,
      workspaceSessionId: "ws_lead_1",
    });
    await sdk.completeTask(dispatched.subtasks[0]!.task_id, {
      attemptId: childClaim.attempt.attempt_id,
      fencingToken: childClaim.attempt.fencing_token,
      result: { summary: "Child result payload for parent collectSubtaskResults" },
    });

    // Register a webhook with a signing secret (defaults to current max cursor)
    const createdWh = await built.app.inject({
      method: "POST",
      url: "/v1/webhooks",
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        url: "https://93.184.216.34/admin-test",
        secret: "whsec_never_expose_in_snapshot",
        event_types: ["*"],
      },
    });
    expect(createdWh.statusCode).toBe(201);

    // Audit integrity via SDK and MCP
    const integrity = await sdk.getAdminIntegrity();
    expect(integrity.healthy).toBe(true);
    expect(integrity.schema.up_to_date).toBe(true);
    expect(integrity.violations).toEqual([]);

    const mcpIntegrity = await handleAdminIntegrity(mcpClient);
    expect(mcpIntegrity).toMatchObject({ ok: true, healthy: true });

    // Advance clock 14 days and compact via MCP tool
    clockIso = "2026-11-15T00:00:00.000Z";
    const mcpCompact = await handleAdminCompact(
      {
        retainEventsDays: 7,
        retainIdempotencyDays: 7,
        dryRun: false,
      },
      mcpClient,
    );
    expect(mcpCompact).toMatchObject({
      ok: true,
      dry_run: false,
      protected_task_count: 2, // running parent + completed child of running parent!
    });
    expect((mcpCompact as { pruned_events: number }).pruned_events).toBeGreaterThanOrEqual(3);
    expect(
      (mcpCompact as { pruned_idempotency_keys: number }).pruned_idempotency_keys,
    ).toBeGreaterThanOrEqual(1);

    // Parent's collectSubtaskResults MUST still recover child's completion summary from task.completed event!
    const subtaskResults = await sdk.getSubtaskResults(parent.task.task_id);
    expect(subtaskResults.all_settled).toBe(true);
    expect(subtaskResults.subtasks[0]!.result).toMatchObject({
      summary: "Child result payload for parent collectSubtaskResults",
    });

    // Export portable snapshot via SDK and verify secret redaction
    const snapshot = await sdk.exportAdminSnapshot();
    expect(snapshot.format).toBe("gitamesh-portable-snapshot-v1");
    expect(snapshot.webhooks).toHaveLength(1);
    expect(snapshot.webhooks[0]!.has_secret).toBe(true);
    expect(JSON.stringify(snapshot)).not.toContain("whsec_never_expose_in_snapshot");

    // Restore snapshot into a fresh DR daemon via SDK dry-run + MCP live restore
    const drStorage = createInMemorySqliteStorage();
    const drBuilt = buildServer({ storage: drStorage, logger: false });
    await drBuilt.app.ready();
    try {
      const drToken = mintToken(drStorage, [...SCOPES]).rawToken;
      const drFetch: typeof fetch = async (input, init) => {
        const u = new URL(String(input));
        const headers: Record<string, string> = {};
        const raw = (init?.headers ?? {}) as Record<string, string>;
        for (const [k, v] of Object.entries(raw)) headers[k.toLowerCase()] = String(v);
        if (!headers.authorization) headers.authorization = `Bearer ${drToken}`;
        const res = await drBuilt.app.inject({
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

      const drSdk = new GitameshClient({
        baseUrl: "http://gitamesh.local",
        token: drToken,
        fetchImpl: drFetch,
      });
      const drMcp = new DaemonClient({
        baseUrl: "http://gitamesh.local",
        token: drToken,
        fetchImpl: drFetch,
      });

      const dryRes = await drSdk.restoreAdminSnapshot({
        snapshot: snapshot as unknown as Record<string, unknown>,
        dryRun: true,
      });
      expect(dryRes.dry_run).toBe(true);
      expect(drStorage.listTasks()).toHaveLength(0);

      const liveRes = await handleAdminRestore(
        {
          snapshot: snapshot as unknown as Record<string, unknown>,
          dryRun: false,
        },
        drMcp,
      );
      expect(liveRes).toMatchObject({
        ok: true,
        dry_run: false,
        integrity_healthy: true,
      });
      // Running parent task was safely normalized to "queued" on the DR target!
      expect(drStorage.getTask(parent.task.task_id)?.status).toBe("queued");
    } finally {
      await drBuilt.app.close();
      drStorage.close();
    }
  });
});
