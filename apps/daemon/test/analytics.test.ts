import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createFileSqliteStorage } from "@gitamesh/storage-sqlite";
import type { SqliteStorageAdapter } from "@gitamesh/storage-sqlite";
import { runCli } from "../../../packages/cli/src/cli.js";
import { DaemonClient } from "../../../packages/mcp-server/src/internal-client.js";
import * as analyticsMcp from "../../../packages/mcp-server/src/tools/analytics.js";
import { GitameshClient } from "../../../packages/sdk-typescript/src/index.js";
import { buildServer, type BuiltServer } from "../src/server.js";
import { mintToken, SCOPES } from "../src/auth.js";

let tmpDir: string;
let dbPath: string;
let storage: SqliteStorageAdapter;
let built: BuiltServer;
let rawToken: string;

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "gitamesh-analytics-"));
  dbPath = path.join(tmpDir, "analytics.db");
  storage = createFileSqliteStorage(dbPath);
  built = buildServer({ storage, logger: false, rateLimitPerMinute: 10_000 });
  rawToken = mintToken(storage, [...SCOPES]).rawToken;
  storage.saveRepository({
    repository_id: "repo_analytics",
    namespace_id: "default",
    display_name: "repo_analytics",
    git_common_dir: "/tmp/repo_analytics/.git",
    default_branch: "main",
    created_at: "2026-11-09T09:00:00.000Z",
    metadata: {},
  });
});

afterEach(async () => {
  await built.app.close();
  storage.close();
  await fs.rm(tmpDir, { recursive: true, force: true });
});

function makeInjectFetch(srv: BuiltServer): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input.toString());
    const res = await srv.app.inject({
      method: (init?.method ?? "GET") as "GET" | "POST" | "PATCH",
      url: `${url.pathname}${url.search}`,
      headers: init?.headers as Record<string, string>,
      payload: init?.body as string | undefined,
    });
    return new Response(res.body, {
      status: res.statusCode,
      headers: { "content-type": String(res.headers["content-type"] ?? "") },
    });
  }) as typeof fetch;
}

describe("Conversation & Coordination Analytics across HTTP, CLI, MCP, SDK & process restart", () => {
  it("ingests, sends native replies, computes summary/graph/patterns, survives daemon restart, and enforces redaction", async () => {
    const fetch1 = makeInjectFetch(built);
    const sdk = new GitameshClient({ baseUrl: "http://daemon.test", token: rawToken, fetchImpl: fetch1 });
    const mcp = new DaemonClient({ baseUrl: "http://daemon.test", token: rawToken, fetchImpl: fetch1 });

    const a1 = (await sdk.registerAgent({ displayName: "lead", runtime: "claude-code" })).agent.agent_id;
    const a2 = (await sdk.registerAgent({ displayName: "worker", runtime: "codex" })).agent.agent_id;
    const task = (await sdk.createTask({
      repositoryId: "repo_analytics",
      workflowId: "wf_a",
      title: "Analyze bottlenecks",
    })).task;

    // Native message + reply via CLI with --conversation-id and --reply-to
    const logs1: string[] = [];
    expect(
      await runCli(
        [
          "node",
          "gitamesh",
          "msg",
          "send",
          "--from",
          a1,
          "--to",
          a2,
          "--repository-id",
          "repo_analytics",
          "--task-id",
          task.task_id,
          "--conversation-id",
          "conv_live_1",
          "--body",
          "Can you take this?",
          "--json",
        ],
        {
          cwd: tmpDir,
          env: { GITAMESH_TOKEN: rawToken },
          sink: { log: (l) => logs1.push(l), error: () => {} },
          fetchImpl: fetch1,
        },
      ),
    ).toBe(0);
    const m1Id = (JSON.parse(logs1.join("\n")) as { message: { message_id: string } }).message.message_id;

    const logs2: string[] = [];
    expect(
      await runCli(
        [
          "node",
          "gitamesh",
          "msg",
          "send",
          "--from",
          a2,
          "--to",
          a1,
          "--repository-id",
          "repo_analytics",
          "--task-id",
          task.task_id,
          "--conversation-id",
          "conv_live_1",
          "--reply-to",
          m1Id,
          "--body",
          "On it!",
          "--json",
        ],
        {
          cwd: tmpDir,
          env: { GITAMESH_TOKEN: rawToken },
          sink: { log: (l) => logs2.push(l), error: () => {} },
          fetchImpl: fetch1,
        },
      ),
    ).toBe(0);

    // MCP transcript ingestion (idempotent)
    const mcpIngest = await analyticsMcp.handleIngestConversation(
      {
        messages: [
          {
            sourceRef: "ext:session:99",
            from: a1,
            to: a2,
            repositoryId: "repo_analytics",
            taskId: task.task_id,
            body: "Imported runtime note",
          },
        ],
      },
      mcp,
    );
    expect(mcpIngest).toMatchObject({ ok: true, result: { ingested_count: 1, skipped_duplicate_count: 0 } });

    // Simulate process restart against the same on-disk SQLite file!
    await built.app.close();
    storage.close();
    storage = createFileSqliteStorage(dbPath);
    built = buildServer({ storage, logger: false, rateLimitPerMinute: 10_000 });
    const fetch2 = makeInjectFetch(built);
    const sdk2 = new GitameshClient({ baseUrl: "http://daemon.test", token: rawToken, fetchImpl: fetch2 });
    const mcp2 = new DaemonClient({ baseUrl: "http://daemon.test", token: rawToken, fetchImpl: fetch2 });

    const summary = (await sdk2.getAnalyticsSummary({ repositoryId: "repo_analytics" })) as {
      coverage: { total_messages_evaluated: number; native_messages: number; imported_messages: number };
      reply_latency: { sample_count: number };
    };
    expect(summary.coverage).toMatchObject({
      total_messages_evaluated: 3,
      native_messages: 2,
      imported_messages: 1,
    });
    expect(summary.reply_latency.sample_count).toBe(1);

    const patterns = await analyticsMcp.handleAnalyticsPatterns({ repositoryId: "repo_analytics" }, mcp2);
    expect(patterns).toMatchObject({
      ok: true,
      patterns: {
        temporal_handoff_loops: {
          loops: [expect.objectContaining({ task_id: task.task_id, agent_a: a1, agent_b: a2 })],
        },
      },
    });

    // Redact m1 via SDK -> excluded from summary & graph even after --rebuild!
    await sdk2.redactMessage(m1Id, "test-redaction");
    await sdk2.projectAnalyticsGraph({ rebuild: true });
    const graphAfter = await sdk2.getAnalyticsGraph({ repositoryId: "repo_analytics" });
    expect(graphAfter.nodes.some((n) => n.source_id === m1Id)).toBe(false);
  });
});
