import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createInMemorySqliteStorage,
  type SqliteStorageAdapter,
} from "@gitamesh/storage-sqlite";
import { CURRENT_SCHEMA_VERSION } from "@gitamesh/core";
import { DaemonClient } from "../../../packages/mcp-server/src/internal-client.js";
import { handleGetSchema } from "../../../packages/mcp-server/src/tools/status.js";
import { handleSweepOverdueTasks } from "../../../packages/mcp-server/src/tools/collab.js";
import * as webhooksTools from "../../../packages/mcp-server/src/tools/webhooks.js";
import * as analyticsTools from "../../../packages/mcp-server/src/tools/analytics.js";
import * as catalystTools from "../../../packages/mcp-server/src/tools/catalyst.js";
import { buildServer, type BuiltServer } from "../src/server.js";
import { mintToken, SCOPES } from "../src/auth.js";

describe("MCP Wave 5 & 6 tool handlers <-> daemon contract", () => {
  let storage: SqliteStorageAdapter;
  let built: BuiltServer;
  let client: DaemonClient;

  beforeEach(async () => {
    storage = createInMemorySqliteStorage();
    built = buildServer({
      storage,
      logger: false,
      rateLimitPerMinute: 10_000,
      webhookFetchImpl: async () =>
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    });
    await built.app.ready();
    const rawToken = mintToken(storage, [...SCOPES]).rawToken;

    const injectFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input.toString());
      const res = await built.app.inject({
        method: (init?.method ?? "GET") as "GET" | "POST" | "PATCH" | "DELETE",
        url: `${url.pathname}${url.search}`,
        headers: init?.headers as Record<string, string>,
        payload: init?.body as string | undefined,
      });
      return new Response(res.body, {
        status: res.statusCode,
        headers: { "content-type": String(res.headers["content-type"] ?? "") },
      });
    }) as typeof fetch;

    client = new DaemonClient({
      baseUrl: "http://daemon.test",
      token: rawToken,
      fetchImpl: injectFetch,
    });
  });

  afterEach(async () => {
    await built.app.close();
    storage.close();
  });

  it("executes gitamesh_get_schema, webhook tools, overdue task sweeper, analytics tools, and OTLP export/import end-to-end", async () => {
    const schema = await handleGetSchema(client);
    expect(schema).toMatchObject({
      ok: true,
      current_version: CURRENT_SCHEMA_VERSION,
      applied_version: CURRENT_SCHEMA_VERSION,
      up_to_date: true,
    });

    // Webhook MCP tools
    const createdWh = await webhooksTools.handleCreateWebhook(
      {
        url: "https://hooks.example.com/mcp",
        eventTypes: ["task.created"],
        description: "MCP webhook",
      },
      client,
    );
    expect(createdWh).toMatchObject({ ok: true });
    const whId = (
      (createdWh as { webhook: { webhook_id: string } }).webhook
    ).webhook_id;

    const listWh = await webhooksTools.handleListWebhooks({}, client);
    expect(listWh).toMatchObject({ ok: true });
    expect((listWh as { webhooks: unknown[] }).webhooks).toHaveLength(1);

    const testWh = await webhooksTools.handleTestWebhook({ webhookId: whId }, client);
    expect(testWh).toMatchObject({
      ok: true,
      delivery: { status: "delivered" },
    });

    const getWh = await webhooksTools.handleGetWebhook({ webhookId: whId }, client);
    expect(getWh).toMatchObject({ ok: true });

    const delWh = await webhooksTools.handleDeleteWebhook({ webhookId: whId }, client);
    expect(delWh).toMatchObject({ ok: true, deleted: true });

    // Overdue deadline sweep MCP tool
    storage.saveTask({
      task_id: "task_mcp_overdue",
      workflow_id: "wf_1",
      repository_id: "repo_mcp",
      parent_task_id: null,
      title: "Overdue MCP task",
      description: "",
      status: "pending",
      priority: 10,
      required_capabilities: [],
      dependencies: [],
      join_policy: "all",
      base_sha: null,
      branch: null,
      idempotency_key: null,
      deadline_at: "2020-01-01T00:00:00.000Z",
      created_at: storage.now(),
      updated_at: storage.now(),
    });
    const swept = await handleSweepOverdueTasks(
      { repositoryId: "repo_mcp", policy: "auto_cancel" },
      client,
    );
    expect(swept).toMatchObject({
      ok: true,
      auto_cancelled_task_ids: ["task_mcp_overdue"],
    });

    // Analytics MCP tools
    const proj = await analyticsTools.handleAnalyticsProject({ rebuild: false }, client);
    expect(proj).toMatchObject({ ok: true });
    const summary = await analyticsTools.handleAnalyticsSummary({ repositoryId: "repo_mcp" }, client);
    expect(summary).toMatchObject({ ok: true });
    const patterns = await analyticsTools.handleAnalyticsPatterns({ repositoryId: "repo_mcp" }, client);
    expect(patterns).toMatchObject({ ok: true });

    // Catalyst OTLP Export & Import MCP tools
    const started = await catalystTools.handleStartTrace(
      {
        name: "mcp-otlp-trace",
        repositoryId: "repo_mcp",
        tracerType: "agentic",
      },
      client,
    );
    const traceId = ((started as { trace: { trace_id: string } }).trace).trace_id;
    await catalystTools.handleRecordSpan(
      {
        traceId,
        name: "claude-sonnet-call",
        kind: "llm",
        status: "ok",
        model: "claude-sonnet-4-6",
      },
      client,
    );
    await catalystTools.handleEndTrace({ traceId, status: "completed" }, client);

    const otlpOut = await catalystTools.handleExportTraceOtlp({ traceId }, client);
    expect(otlpOut).toMatchObject({ ok: true });

    const reimported = await catalystTools.handleImportTracesOtlp(
      {
        resourceSpans: (
          otlpOut as { otlp: { resourceSpans: Record<string, unknown>[] } }
        ).otlp.resourceSpans,
        namespaceId: "imported-ns",
      },
      client,
    );
    expect(reimported).toMatchObject({ ok: true });
  });
});
