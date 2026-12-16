import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createInMemorySqliteStorage } from "@gitamesh/storage-sqlite";
import type { SqliteStorageAdapter } from "@gitamesh/storage-sqlite";
import { runCli } from "../../../packages/cli/src/cli.js";
import { DaemonClient } from "../../../packages/mcp-server/src/internal-client.js";
import * as catalystMcp from "../../../packages/mcp-server/src/tools/catalyst.js";
import { GitameshClient } from "../../../packages/sdk-typescript/src/index.js";
import { buildServer, type BuiltServer } from "../src/server.js";
import { mintToken, SCOPES } from "../src/auth.js";

let storage: SqliteStorageAdapter;
let built: BuiltServer;
let cwd: string;
let rawToken: string;

beforeEach(async () => {
  storage = createInMemorySqliteStorage();
  built = buildServer({ storage, logger: false, rateLimitPerMinute: 10_000 });
  rawToken = mintToken(storage, [...SCOPES]).rawToken;
  cwd = await fs.mkdtemp(path.join(os.tmpdir(), "gitamesh-otlp-"));
});

afterEach(async () => {
  await built.app.close();
  storage.close();
  await fs.rm(cwd, { recursive: true, force: true });
});

const injectFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(typeof input === "string" ? input : input.toString());
  const res = await built.app.inject({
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

describe("OTLP/JSON Trace Export & Import across Daemon, CLI, MCP & SDK", () => {
  it("exports via CLI/MCP and imports idempotently via SDK/CLI", async () => {
    const sdk = new GitameshClient({ baseUrl: "http://daemon.test", token: rawToken, fetchImpl: injectFetch });
    const mcp = new DaemonClient({ baseUrl: "http://daemon.test", token: rawToken, fetchImpl: injectFetch });

    const { trace } = await sdk.startTrace({
      namespace_id: "default",
      repository_id: "repo_1",
      name: "sdk-trace",
      input: "check otlp",
    });
    await sdk.recordSpan(trace.trace_id, {
      span_kind: "llm",
      name: "gemini-2.5-pro",
      provider: "google",
      model: "gemini-2.5-pro",
      token_usage: { prompt_tokens: 50, completion_tokens: 25, total_tokens: 75 },
      cost_usd: 0.001,
    });
    await sdk.updateTrace(trace.trace_id, { status: "completed", total_cost_usd: 0.001 });

    // Export via CLI
    const cliOut: string[] = [];
    expect(
      await runCli(["node", "gitamesh", "trace", "export-otlp", trace.trace_id, "--json"], {
        cwd,
        env: { GITAMESH_TOKEN: rawToken },
        sink: { log: (l) => cliOut.push(l), error: () => {} },
        fetchImpl: injectFetch,
      }),
    ).toBe(0);
    const exported = JSON.parse(cliOut.join("\n")) as { resourceSpans: Array<Record<string, unknown>> };
    expect(exported.resourceSpans).toHaveLength(1);

    // Export via MCP
    const mcpExp = await catalystMcp.handleExportTraceOtlp({ traceId: trace.trace_id }, mcp);
    expect(mcpExp).toMatchObject({ ok: true, otlp: { resourceSpans: expect.any(Array) } });

    // Import into another namespace via SDK
    const imp1 = await sdk.importTracesOtlp(exported, { namespaceId: "imported_ns" });
    expect(imp1.imported_trace_count).toBe(1);
    expect(imp1.traces[0]!.namespace_id).toBe("imported_ns");

    // Re-import via MCP -> skipped duplicate
    const imp2 = await catalystMcp.handleImportTracesOtlp(
      { resourceSpans: exported.resourceSpans, namespaceId: "imported_ns" },
      mcp,
    );
    expect(imp2).toMatchObject({ ok: true, imported_trace_count: 0, skipped_duplicate_traces: 1 });
  });
});
