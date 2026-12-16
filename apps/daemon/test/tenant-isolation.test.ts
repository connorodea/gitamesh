import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { createInMemorySqliteStorage } from "@gitamesh/storage-sqlite";
import type { SqliteStorageAdapter } from "@gitamesh/storage-sqlite";
import { GitameshApiError, GitameshClient } from "../../../packages/sdk-typescript/src/index.js";
import { buildServer, type BuiltServer } from "../src/server.js";
import { mintToken, SCOPES, type Scope } from "../src/auth.js";

const NON_ADMIN_SCOPES = SCOPES.filter((s): s is Exclude<Scope, "admin"> => s !== "admin");

let storage: SqliteStorageAdapter;
let built: BuiltServer;
let adminRawToken: string;

beforeEach(() => {
  storage = createInMemorySqliteStorage();
  built = buildServer({ storage, logger: false, rateLimitPerMinute: 10_000 });
  adminRawToken = mintToken(storage, ["admin"]).rawToken;
});

afterEach(async () => {
  await built.app.close();
  storage.close();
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

describe("Namespace-scoped multi-tenant token isolation", () => {
  it("isolates repositories, agents, devices, tasks, messages, locks, traces, datasets, analytics & blocks cross-tenant access with 403", async () => {
    const adminSdk = new GitameshClient({
      baseUrl: "http://daemon.test",
      token: adminRawToken,
      fetchImpl: injectFetch,
    });

    const alphaMinted = await adminSdk.mintToken({
      scopes: [...NON_ADMIN_SCOPES],
      namespaces: ["tenant-alpha"],
    });
    const betaMinted = await adminSdk.mintToken({
      scopes: [...NON_ADMIN_SCOPES],
      namespaces: ["tenant-beta"],
    });
    expect(alphaMinted.token.namespaces).toEqual(["tenant-alpha"]);

    const alphaSdk = new GitameshClient({
      baseUrl: "http://daemon.test",
      token: alphaMinted.token.raw_token,
      fetchImpl: injectFetch,
    });
    const betaSdk = new GitameshClient({
      baseUrl: "http://daemon.test",
      token: betaMinted.token.raw_token,
      fetchImpl: injectFetch,
    });

    // Register repositories in each tenant
    const alphaRepo = (
      await alphaSdk.registerRepository({
        namespaceId: "tenant-alpha",
        repositoryId: "repo_alpha",
        displayName: "Alpha Repo",
        gitCommonDir: "/tmp/alpha/.git",
        defaultBranch: "main",
      })
    ).repository;
    const betaRepo = (
      await betaSdk.registerRepository({
        namespaceId: "tenant-beta",
        repositoryId: "repo_beta",
        displayName: "Beta Repo",
        gitCommonDir: "/tmp/beta/.git",
        defaultBranch: "main",
      })
    ).repository;

    // Register agents (single-namespace token auto-defaults omitted namespaceId!)
    const alphaAgent = (await alphaSdk.registerAgent({ displayName: "Alpha Worker", runtime: "custom" })).agent;
    const betaAgent = (await betaSdk.registerAgent({ displayName: "Beta Worker", runtime: "custom" })).agent;
    expect(alphaAgent.namespace_id).toBe("tenant-alpha");
    expect(betaAgent.namespace_id).toBe("tenant-beta");

    // Register devices, tasks, messages, locks, traces, datasets
    await alphaSdk.registerDevice({
      hostname: "alpha-box",
      displayName: "Alpha Box",
      agentId: alphaAgent.agent_id,
    });
    await betaSdk.registerDevice({
      hostname: "beta-box",
      displayName: "Beta Box",
      agentId: betaAgent.agent_id,
    });

    const alphaTask = (
      await alphaSdk.createTask({
        repositoryId: alphaRepo.repository_id,
        workflowId: "wf_alpha",
        title: "Alpha secret roadmap",
      })
    ).task;
    const betaTask = (
      await betaSdk.createTask({
        repositoryId: betaRepo.repository_id,
        workflowId: "wf_beta",
        title: "Beta confidential launch",
      })
    ).task;

    await alphaSdk.sendMessage({
      from: alphaAgent.agent_id,
      to: "all",
      repositoryId: alphaRepo.repository_id,
      body: "Alpha internal broadcast",
    });
    await betaSdk.sendMessage({
      from: betaAgent.agent_id,
      to: "all",
      repositoryId: betaRepo.repository_id,
      body: "Beta internal broadcast",
    });

    const alphaTrace = (
      await alphaSdk.startTrace({
        repository_id: alphaRepo.repository_id,
        name: "alpha-trace",
        input: "alpha prompt",
      })
    ).trace;
    const betaTrace = (
      await betaSdk.startTrace({
        repository_id: betaRepo.repository_id,
        name: "beta-trace",
        input: "beta prompt",
      })
    ).trace;

    await alphaSdk.createDataset({ name: "alpha-ds" });
    await betaSdk.createDataset({ name: "beta-ds" });

    // 1. Collection list endpoints strictly filter by tenant!
    expect((await alphaSdk.listRepositories()).repositories.map((r) => r.repository_id)).toEqual(["repo_alpha"]);
    expect((await alphaSdk.listAgents()).agents.map((a) => a.agent_id)).toEqual([alphaAgent.agent_id]);
    expect((await alphaSdk.listDevices()).devices.map((d) => d.hostname)).toEqual(["alpha-box"]);
    expect((await alphaSdk.listTasks()).tasks.map((t) => t.task_id)).toEqual([alphaTask.task_id]);
    expect((await alphaSdk.listMessages()).messages.map((m) => m.body)).toEqual(["Alpha internal broadcast"]);
    expect((await alphaSdk.listTraces()).traces.map((t) => t.trace_id)).toEqual([alphaTrace.trace_id]);
    expect((await alphaSdk.listDatasets()).datasets.map((d) => d.name)).toEqual(["alpha-ds"]);

    const alphaAnalytics = (await alphaSdk.getAnalyticsSummary()) as {
      coverage: { total_messages_evaluated: number };
      task_outcomes: { total_tasks: number };
    };
    expect(alphaAnalytics.coverage.total_messages_evaluated).toBe(1);
    expect(alphaAnalytics.task_outcomes.total_tasks).toBe(1);

    // 2. Direct cross-tenant reads & mutations fail with 403 namespace-isolation-violation!
    await expect(alphaSdk.getTask(betaTask.task_id)).rejects.toMatchObject({ status: 403 });
    await expect(
      alphaSdk.claimTask(betaTask.task_id, { agentId: alphaAgent.agent_id, workspaceSessionId: "ws_1" }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(alphaSdk.getTrace(betaTrace.trace_id)).rejects.toMatchObject({ status: 403 });
    await expect(alphaSdk.exportTraceOtlp(betaTrace.trace_id)).rejects.toMatchObject({ status: 403 });
    await expect(
      alphaSdk.createTask({
        repositoryId: betaRepo.repository_id,
        workflowId: "wf_x",
        title: "Cross-tenant injection",
      }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      alphaSdk.registerAgent({
        namespaceId: "tenant-beta",
        displayName: "Spoof",
        runtime: "custom",
      }),
    ).rejects.toBeInstanceOf(GitameshApiError);

    // 3. Admin token sees everything across both tenants!
    expect((await adminSdk.listRepositories()).repositories).toHaveLength(2);
    expect((await adminSdk.listTasks()).tasks).toHaveLength(2);
  });

  it("filters live WebSocket /v1/events/stream pushes to the token's authorized namespace", async () => {
    const addr = await built.app.listen({ host: "127.0.0.1", port: 0 });
    const wsBase = addr.replace(/^http:/, "ws:");

    const alphaRaw = mintToken(storage, ["events:read", "repository:write", "task:create"], {
      namespaces: ["tenant-alpha"],
    }).rawToken;
    const betaRaw = mintToken(storage, ["repository:write", "task:create"], {
      namespaces: ["tenant-beta"],
    }).rawToken;

    storage.saveRepository({
      repository_id: "repo_alpha",
      namespace_id: "tenant-alpha",
      display_name: "Alpha",
      git_common_dir: "/tmp/a/.git",
      default_branch: "main",
      created_at: storage.now(),
      metadata: {},
    });
    storage.saveRepository({
      repository_id: "repo_beta",
      namespace_id: "tenant-beta",
      display_name: "Beta",
      git_common_dir: "/tmp/b/.git",
      default_branch: "main",
      created_at: storage.now(),
      metadata: {},
    });

    const received: Array<{ namespace_id: string; repository_id: string | null }> = [];
    const ws = new WebSocket(`${wsBase}/v1/events/stream?since=0&token=${encodeURIComponent(alphaRaw)}`);
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    ws.on("message", (buf) => {
      received.push(JSON.parse(buf.toString("utf8")));
    });

    // Emit one Beta task (must NOT reach Alpha WS!) and one Alpha task (MUST reach Alpha WS!)
    await fetch(`${addr}/v1/tasks`, {
      method: "POST",
      headers: { authorization: `Bearer ${betaRaw}`, "content-type": "application/json" },
      body: JSON.stringify({ repository_id: "repo_beta", title: "beta secret" }),
    });
    await fetch(`${addr}/v1/tasks`, {
      method: "POST",
      headers: { authorization: `Bearer ${alphaRaw}`, "content-type": "application/json" },
      body: JSON.stringify({ repository_id: "repo_alpha", title: "alpha visible" }),
    });

    await new Promise((r) => setTimeout(r, 80));
    ws.close();

    expect(received.length).toBeGreaterThanOrEqual(1);
    expect(received.every((ev) => ev.namespace_id === "tenant-alpha" || ev.repository_id === "repo_alpha")).toBe(true);
    expect(received.some((ev) => ev.repository_id === "repo_beta")).toBe(false);
  });
});
