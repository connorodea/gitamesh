import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createInMemorySqliteStorage,
  type SqliteStorageAdapter,
} from "@gitamesh/storage-sqlite";
import { buildServer, type BuiltServer } from "../src/server.js";
import { mintToken, SCOPES } from "../src/auth.js";
import { verifyWebhookSignature } from "../src/webhooks.js";
import { DaemonClient } from "../../../packages/mcp-server/src/internal-client.js";
import {
  handleGetWebhookHealth,
  handleRedriveAllWebhooks,
  handleRedriveWebhook,
} from "../../../packages/mcp-server/src/tools/webhooks.js";
import { GitameshClient } from "../../../packages/sdk-typescript/src/index.js";
import { runCli } from "../../../packages/cli/src/cli.js";

describe("Signed Outbound Webhooks (/v1/webhooks): SSRF guard, HMAC-SHA256, retry/dead-letter & tenant isolation", () => {
  let storage: SqliteStorageAdapter;
  let built: BuiltServer;
  let adminToken: string;
  let receivedRequests: Array<{
    url: string;
    headers: Record<string, string>;
    body: string;
  }>;
  let nextResponseStatus: number;

  beforeEach(async () => {
    receivedRequests = [];
    nextResponseStatus = 200;
    storage = createInMemorySqliteStorage();

    const mockWebhookFetch: typeof fetch = async (input, init) => {
      const hdrs: Record<string, string> = {};
      const rawHeaders = (init?.headers ?? {}) as Record<string, string>;
      for (const [k, v] of Object.entries(rawHeaders)) {
        hdrs[k.toLowerCase()] = String(v);
      }
      receivedRequests.push({
        url: String(input),
        headers: hdrs,
        body: String(init?.body ?? ""),
      });
      return new Response(JSON.stringify({ received: true }), {
        status: nextResponseStatus,
        headers: { "content-type": "application/json" },
      });
    };

    built = buildServer({
      storage,
      logger: false,
      webhookFetchImpl: mockWebhookFetch,
      allowLoopbackWebhooks: false,
    });
    await built.app.ready();
    adminToken = mintToken(storage, [...SCOPES]).rawToken;
  });

  afterEach(async () => {
    await built.app.close();
    storage.close();
  });

  it("blocks private, loopback, link-local, metadata, IPv4-mapped IPv6, and credentialed URLs (SSRF defense)", async () => {
    const blockedUrls = [
      "http://127.0.0.1:9000/hook",
      "http://localhost:8787/v1/tokens",
      "http://169.254.169.254/latest/meta-data/iam",
      "http://10.0.0.42/internal",
      "http://172.16.5.1/internal",
      "http://192.168.1.10/router",
      "http://[::1]:8080/hook",
      "http://[::ffff:127.0.0.1]/hook",
      "https://metadata.google.internal/computeMetadata/v1/",
      "https://admin:secret@hooks.example.com/ingest",
      "ftp://hooks.example.com/ingest",
    ];

    for (const badUrl of blockedUrls) {
      const res = await built.app.inject({
        method: "POST",
        url: "/v1/webhooks",
        headers: { authorization: `Bearer ${adminToken}` },
        payload: { url: badUrl },
      });
      expect(res.statusCode, `expected ${badUrl} to be rejected`).toBe(400);
    }
  });

  it("delivers HMAC-SHA256 signed events, redacts secrets on read, retries failures, dead-letters after max_attempts, and enforces tenant isolation", async () => {
    // Register tenant-a and tenant-b repositories
    await built.app.inject({
      method: "POST",
      url: "/v1/repositories",
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        namespace_id: "tenant-a",
        display_name: "Repo A",
        git_common_dir: "/tmp/wh-repo-a/.git",
        default_branch: "main",
        metadata: { local_repository_id: "repo_wh_a" },
      },
    });
    await built.app.inject({
      method: "POST",
      url: "/v1/repositories",
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        namespace_id: "tenant-b",
        display_name: "Repo B",
        git_common_dir: "/tmp/wh-repo-b/.git",
        default_branch: "main",
        metadata: { local_repository_id: "repo_wh_b" },
      },
    });

    // Create webhook scoped to tenant-a and task.created events, max_attempts=2
    const createRes = await built.app.inject({
      method: "POST",
      url: "/v1/webhooks",
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        namespace_id: "tenant-a",
        url: "https://hooks.example.com/tenant-a",
        event_types: ["task.created"],
        max_attempts: 2,
        description: "Tenant A task notifications",
      },
    });
    expect(createRes.statusCode).toBe(201);
    const created = createRes.json() as {
      webhook: { webhook_id: string; secret?: string; has_secret: boolean };
      signing_secret: string;
    };
    expect(created.signing_secret).toMatch(/^whsec_/);
    expect(created.webhook.secret).toBeUndefined();
    expect(created.webhook.has_secret).toBe(true);

    // List redacts secret AND isolates across tenant-scoped tokens
    const tenantBToken = mintToken(
      storage,
      ["repository:read", "repository:write", "events:read"],
      { namespaces: ["tenant-b"] },
    ).rawToken;

    const listForB = await built.app.inject({
      method: "GET",
      url: "/v1/webhooks",
      headers: { authorization: `Bearer ${tenantBToken}` },
    });
    expect(listForB.statusCode).toBe(200);
    expect(listForB.json().webhooks).toHaveLength(0);

    const getForB = await built.app.inject({
      method: "GET",
      url: `/v1/webhooks/${created.webhook.webhook_id}`,
      headers: { authorization: `Bearer ${tenantBToken}` },
    });
    expect(getForB.statusCode).toBe(403);

    // Emit a tenant-b task (must NOT trigger tenant-a webhook) and a tenant-a task (MUST trigger!)
    await built.app.inject({
      method: "POST",
      url: "/v1/tasks",
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { repository_id: "repo_wh_b", title: "Tenant B secret task" },
    });
    await built.app.inject({
      method: "POST",
      url: "/v1/tasks",
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { repository_id: "repo_wh_a", title: "Tenant A visible task" },
    });

    await built.app.inject({
      method: "POST",
      url: "/v1/webhooks/dispatch",
      headers: { authorization: `Bearer ${adminToken}` },
    });

    expect(receivedRequests).toHaveLength(1);
    const req = receivedRequests[0]!;
    expect(req.headers["x-gitamesh-event"]).toBe("task.created");
    const ts = Number(req.headers["x-gitamesh-timestamp"]);
    const sig = req.headers["x-gitamesh-signature-256"]!;
    expect(verifyWebhookSignature(created.signing_secret, ts, req.body, sig)).toBe(true);
    expect(verifyWebhookSignature("wrong_secret", ts, req.body, sig)).toBe(false);
    expect(JSON.parse(req.body).payload.title).toBe("Tenant A visible task");

    // Test retry -> dead-letter lifecycle when remote endpoint returns 502
    nextResponseStatus = 502;
    await built.app.inject({
      method: "POST",
      url: "/v1/tasks",
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { repository_id: "repo_wh_a", title: "Task while endpoint down" },
    });
    await built.app.inject({
      method: "POST",
      url: "/v1/webhooks/dispatch",
      headers: { authorization: `Bearer ${adminToken}` },
    });

    const inspect1 = await built.app.inject({
      method: "GET",
      url: `/v1/webhooks/${created.webhook.webhook_id}`,
      headers: { authorization: `Bearer ${adminToken}` },
    });
    const retryingRow = (
      inspect1.json() as {
        deliveries: Array<{ delivery_id: string; status: string; attempt_count: number }>;
      }
    ).deliveries.find((d) => d.status === "retrying");
    expect(retryingRow).toBeDefined();
    expect(retryingRow!.attempt_count).toBe(1);

    // Fast-forward next_attempt_at so the retry fires immediately on next dispatch -> dead_letter (max_attempts=2)
    const rawDelivery = storage.getWebhookDelivery(retryingRow!.delivery_id)!;
    storage.saveWebhookDelivery({
      ...rawDelivery,
      next_attempt_at: "1999-01-01T00:00:00.000Z",
    });

    const flush2 = await built.app.inject({
      method: "POST",
      url: "/v1/webhooks/dispatch",
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(flush2.json().dead_letter).toBe(1);

    const metricsRes = await built.app.inject({
      method: "GET",
      url: "/metrics",
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(metricsRes.body).toContain('gitamesh_webhook_deliveries_total{outcome="delivered"} 1');
    expect(metricsRes.body).toContain('gitamesh_webhook_deliveries_total{outcome="failed"} 1');
    expect(metricsRes.body).toContain('gitamesh_webhook_deliveries_total{outcome="dead_letter"} 1');

    // Cross-tenant token cannot redrive tenant-a webhook
    const crossTenantToken = mintToken(
      storage,
      SCOPES.filter((s) => s !== "admin"),
      { namespaces: ["tenant-b"] },
    ).rawToken;
    const forbiddenRedrive = await built.app.inject({
      method: "POST",
      url: `/v1/webhooks/${created.webhook.webhook_id}/redrive`,
      headers: { authorization: `Bearer ${crossTenantToken}` },
      payload: {},
    });
    expect(forbiddenRedrive.statusCode).toBe(403);

    // Endpoint recovers (200 OK) -> redrive dead-lettered delivery via MCP tool!
    nextResponseStatus = 200;
    const mcpClient = new DaemonClient({
      baseUrl: "http://127.0.0.1:8787",
      token: adminToken,
      fetchImpl: async (input, init) => {
        const u = new URL(String(input));
        const res = await built.app.inject({
          method: (init?.method ?? "GET") as "GET" | "POST" | "PATCH" | "DELETE",
          url: u.pathname + u.search,
          headers: init?.headers as Record<string, string>,
          payload: typeof init?.body === "string" ? init.body : undefined,
        });
        return new Response(res.body, {
          status: res.statusCode,
          headers: {
            "content-type": String(res.headers["content-type"] ?? "application/json"),
          },
        });
      },
    });
    const redriven = await handleRedriveWebhook(
      { webhookId: created.webhook.webhook_id, flushNow: true },
      mcpClient,
    );
    expect(redriven).toMatchObject({
      ok: true,
      webhook_id: created.webhook.webhook_id,
      redriven_count: 1,
      flush_result: { delivered: 1, dead_letter: 0 },
    });

    // Delete cleans up subscription and ledger
    const delRes = await built.app.inject({
      method: "DELETE",
      url: `/v1/webhooks/${created.webhook.webhook_id}`,
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.json()).toEqual({
      webhook_id: created.webhook.webhook_id,
      deleted: true,
    });
  });

  it("summarizes fleet-wide webhook health (cursor lag, dead-letter/retry counts) and bulk-redrives dead-lettered deliveries across webhooks with tenant isolation (HTTP, SDK, CLI, MCP)", async () => {
    const injectFetch: typeof fetch = async (input, init) => {
      const u = new URL(String(input));
      const res = await built.app.inject({
        method: (init?.method ?? "GET") as "GET" | "POST" | "PATCH" | "DELETE",
        url: u.pathname + u.search,
        headers: init?.headers as Record<string, string>,
        payload: typeof init?.body === "string" ? init.body : undefined,
      });
      return new Response(res.body, {
        status: res.statusCode,
        headers: {
          "content-type": String(res.headers["content-type"] ?? "application/json"),
        },
      });
    };

    const sdk = new GitameshClient({
      baseUrl: "http://127.0.0.1:8787",
      token: adminToken,
      fetchImpl: injectFetch,
    });
    const mcpClient = new DaemonClient({
      baseUrl: "http://127.0.0.1:8787",
      token: adminToken,
      fetchImpl: injectFetch,
    });

    await sdk.registerRepository({
      namespaceId: "tenant-alpha",
      displayName: "Alpha Repo",
      gitCommonDir: "/tmp/wh-alpha/.git",
      defaultBranch: "main",
      metadata: { local_repository_id: "repo_wh_alpha" },
    });
    await sdk.registerRepository({
      namespaceId: "tenant-beta",
      displayName: "Beta Repo",
      gitCommonDir: "/tmp/wh-beta/.git",
      defaultBranch: "main",
      metadata: { local_repository_id: "repo_wh_beta" },
    });

    // Create 2 webhooks in tenant-alpha (maxAttempts=1 so first 503 immediately dead-letters) and 1 disabled webhook in tenant-beta
    const wh1 = await sdk.createWebhook({
      namespaceId: "tenant-alpha",
      url: "https://hooks.example.com/alpha-1",
      eventTypes: ["task.created"],
      maxAttempts: 1,
    });
    const wh2 = await sdk.createWebhook({
      namespaceId: "tenant-alpha",
      url: "https://hooks.example.com/alpha-2",
      eventTypes: ["task.created"],
      maxAttempts: 1,
    });
    await sdk.createWebhook({
      namespaceId: "tenant-beta",
      url: "https://hooks.example.com/beta-disabled",
      enabled: false,
    });

    // Endpoint fails with 503 when task is created -> both alpha webhooks dead-letter their delivery
    nextResponseStatus = 503;
    await sdk.createTask({
      repositoryId: "repo_wh_alpha",
      title: "Alpha webhook test task",
    });
    await sdk.dispatchWebhooks();

    const unhealthyReport = await sdk.getWebhookHealth();
    expect(unhealthyReport.fleet_healthy).toBe(false);
    expect(unhealthyReport.totals).toMatchObject({
      total_webhooks: 3,
      enabled_webhooks: 2,
      disabled_webhooks: 1,
      unhealthy_webhooks: 2,
      dead_letter_deliveries: 2,
      fleet_success_rate: 0,
    });

    // Tenant-beta token only sees tenant-beta webhook in health & redrive-all
    const betaToken = mintToken(
      storage,
      ["repository:read", "repository:write", "events:read"],
      { namespaces: ["tenant-beta"] },
    ).rawToken;
    const betaHealthRes = await built.app.inject({
      method: "GET",
      url: "/v1/webhooks/health",
      headers: { authorization: `Bearer ${betaToken}` },
    });
    expect(betaHealthRes.statusCode).toBe(200);
    expect(betaHealthRes.json().totals.total_webhooks).toBe(1);
    expect(betaHealthRes.json().totals.dead_letter_deliveries).toBe(0);

    // Dry-run redrive-all via CLI
    const cliLogs: string[] = [];
    const code1 = await runCli(
      [
        "node",
        "gitamesh",
        "webhook",
        "redrive-all",
        "--namespace-id",
        "tenant-alpha",
        "--dry-run",
        "--json",
      ],
      {
        cwd: "/tmp",
        env: { GITAMESH_URL: "http://127.0.0.1:8787", GITAMESH_TOKEN: adminToken },
        fetchImpl: injectFetch,
        sink: { log: (l) => cliLogs.push(l), error: (l) => cliLogs.push(l) },
      },
    );
    expect(code1).toBe(0);
    const dryRunParsed = JSON.parse(cliLogs.join("\n"));
    expect(dryRunParsed).toMatchObject({
      dry_run: true,
      evaluated_webhook_count: 2,
      redriven_webhook_count: 2,
      total_redriven_deliveries: 2,
      flush_result: null,
    });

    // Endpoint recovers (200 OK) -> live redrive-all via MCP tool!
    nextResponseStatus = 200;
    const mcpRedriveAll = await handleRedriveAllWebhooks(
      {
        namespaceId: "tenant-alpha",
        includeRetrying: false,
        limitPerWebhook: 50,
        flushNow: true,
        dryRun: false,
      },
      mcpClient,
    );
    expect(mcpRedriveAll).toMatchObject({
      ok: true,
      dry_run: false,
      evaluated_webhook_count: 2,
      redriven_webhook_count: 2,
      total_redriven_deliveries: 2,
      flush_result: {
        delivered: 2,
        dead_letter: 0,
      },
    });

    // Verify fleet is now healthy via MCP tool & CLI `webhook health`
    const mcpHealth = await handleGetWebhookHealth(
      { namespaceId: "tenant-alpha", enabledOnly: true },
      mcpClient,
    );
    expect(mcpHealth).toMatchObject({
      ok: true,
      fleet_healthy: true,
      totals: {
        total_webhooks: 2,
        healthy_webhooks: 2,
        unhealthy_webhooks: 0,
        delivered_deliveries: 2,
        dead_letter_deliveries: 0,
        fleet_success_rate: 1,
      },
    });

    const cliHealthLogs: string[] = [];
    const code2 = await runCli(
      [
        "node",
        "gitamesh",
        "webhook",
        "health",
        "--namespace-id",
        "tenant-alpha",
      ],
      {
        cwd: "/tmp",
        env: { GITAMESH_URL: "http://127.0.0.1:8787", GITAMESH_TOKEN: adminToken },
        fetchImpl: injectFetch,
        sink: { log: (l) => cliHealthLogs.push(l), error: (l) => cliHealthLogs.push(l) },
      },
    );
    expect(code2).toBe(0);
    expect(cliHealthLogs.join("\n")).toContain("Webhook Fleet Health: HEALTHY");
    expect(cliHealthLogs.join("\n")).toContain(wh1.webhook.webhook_id);
    expect(cliHealthLogs.join("\n")).toContain(wh2.webhook.webhook_id);
  });
});
