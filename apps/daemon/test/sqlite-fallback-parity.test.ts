import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CURRENT_SCHEMA_VERSION } from "@gitamesh/core";
import { createFileSqliteStorage } from "@gitamesh/storage-sqlite";
import { trySqliteFallbackFetch as cliFallback } from "../../../packages/cli/src/sqlite-fallback.js";
import { trySqliteFallbackFetch as mcpFallback } from "../../../packages/mcp-server/src/sqlite-fallback.js";
import { mintToken, SCOPES } from "../src/auth.js";

let tmpDir: string;
let dbPath: string;
let tokenPath: string;
let prevDbEnv: string | undefined;
let prevTokenEnv: string | undefined;

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "gitamesh-fallback-"));
  dbPath = path.join(tmpDir, "fallback.db");
  tokenPath = path.join(tmpDir, "daemon.token");

  const storage = createFileSqliteStorage(dbPath);
  const rawToken = mintToken(storage, [...SCOPES]).rawToken;
  storage.saveRepository({
    repository_id: "repo_fb",
    namespace_id: "default",
    display_name: "Fallback Repo",
    git_common_dir: "/tmp/fb/.git",
    default_branch: "main",
    created_at: storage.now(),
    metadata: {},
  });
  storage.close();

  await fs.writeFile(tokenPath, `${rawToken}\n`, "utf8");
  prevDbEnv = process.env.GITAMESH_DB_PATH;
  prevTokenEnv = process.env.GITAMESH_TOKEN_FILE;
  process.env.GITAMESH_DB_PATH = dbPath;
  process.env.GITAMESH_TOKEN_FILE = tokenPath;
});

afterEach(async () => {
  if (prevDbEnv === undefined) delete process.env.GITAMESH_DB_PATH;
  else process.env.GITAMESH_DB_PATH = prevDbEnv;
  if (prevTokenEnv === undefined) delete process.env.GITAMESH_TOKEN_FILE;
  else process.env.GITAMESH_TOKEN_FILE = prevTokenEnv;
  await fs.rm(tmpDir, { recursive: true, force: true });
});

describe("GET /v1/schema, /metrics schema gauge & offline SQLite fallback route parity", () => {
  it("serves workflows, devices, orchestration (with non-blocking wait), integrations, analytics, and /v1/schema offline", async () => {
    const schemaRes = await cliFallback("http://127.0.0.1:59999/v1/schema", {
      method: "GET",
      headers: { Accept: "application/json" },
    });
    expect(schemaRes).not.toBeNull();
    expect(schemaRes!.headers.get("x-gitamesh-fallback")).toBe("sqlite");
    const schemaJson = (await schemaRes!.json()) as {
      current_version: number;
      applied_version: number;
      up_to_date: boolean;
    };
    expect(schemaJson).toMatchObject({
      current_version: CURRENT_SCHEMA_VERSION,
      applied_version: CURRENT_SCHEMA_VERSION,
      up_to_date: true,
    });

    const metricsRes = await cliFallback("http://127.0.0.1:59999/metrics", {
      method: "GET",
      headers: { Accept: "text/plain" },
    });
    expect(await metricsRes!.text()).toContain(`gitamesh_schema_version ${CURRENT_SCHEMA_VERSION}`);

    // Workflow + Parent task + Subtask dispatch + Non-blocking offline wait!
    const wfRes = await cliFallback("http://127.0.0.1:59999/v1/workflows", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repository_id: "repo_fb", name: "Offline WF" }),
    });
    expect(wfRes!.status).toBe(201);
    const wfId = ((await wfRes!.json()) as { workflow: { workflow_id: string } }).workflow.workflow_id;

    const parentRes = await cliFallback("http://127.0.0.1:59999/v1/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        repository_id: "repo_fb",
        workflow_id: wfId,
        title: "Offline Parent",
        branch: "feat/fb",
      }),
    });
    const parentId = ((await parentRes!.json()) as { task: { task_id: string } }).task.task_id;

    const dispRes = await mcpFallback(`http://127.0.0.1:59999/v1/tasks/${parentId}/dispatch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ subtasks: [{ title: "child-1" }] }),
    });
    expect(dispRes!.status).toBe(201);

    // Offline wait with 30s requested timeout MUST clamp to 0ms and return immediately!
    const started = Date.now();
    const waitRes = await mcpFallback(`http://127.0.0.1:59999/v1/tasks/${parentId}/wait`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ until: "all", timeout_ms: 30_000 }),
    });
    expect(waitRes!.status).toBe(200);
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(await waitRes!.json()).toMatchObject({ woke: "timeout" });

    // Devices, Integrations, Ack-all, and Analytics offline parity
    const devRes = await cliFallback("http://127.0.0.1:59999/v1/devices", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ hostname: "offline-mac", display_name: "Offline Mac", agent_id: "agent_fb" }),
    });
    expect(devRes!.status).toBe(201);

    const intRes = await mcpFallback("http://127.0.0.1:59999/v1/integrations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repository_id: "repo_fb", task_id: parentId, source_branch: "feat/fb" }),
    });
    expect(intRes!.status).toBe(201);

    const summaryRes = await cliFallback("http://127.0.0.1:59999/v1/analytics/summary?repositoryId=repo_fb", {
      method: "GET",
      headers: { Accept: "application/json" },
    });
    expect(summaryRes!.status).toBe(200);
    expect(await summaryRes!.json()).toMatchObject({
      task_outcomes: { total_tasks: 2 },
    });
  });
});
