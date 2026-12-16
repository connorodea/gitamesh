import { execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { runCli } from "../src/cli.js";
import { configFilePath } from "../src/config.js";
import { createFakeFetch } from "./support/fake-fetch.js";
import { createFakeSink } from "./support/fake-sink.js";

async function createTempGitRepo(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "gitamesh-cli-repo-"));
  execFileSync("git", ["init", "-q", "--initial-branch=main"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "t@t.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "T"], { cwd: dir });
  execFileSync("git", ["config", "commit.gpgsign", "false"], { cwd: dir });
  await fs.writeFile(path.join(dir, "README.md"), "hi\n");
  execFileSync("git", ["add", "-A"], { cwd: dir });
  execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir });
  return dir;
}

describe("gitamesh init", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "gitamesh-cli-init-"));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("writes .gitamesh/config.yaml and exits 0", async () => {
    const sink = createFakeSink();
    const code = await runCli(["node", "gitamesh", "init"], { cwd: dir, env: {}, sink });
    expect(code).toBe(0);
    const contents = await fs.readFile(configFilePath(dir), "utf8");
    expect(contents).toContain("daemonUrl:");
    expect(contents).not.toMatch(/^token:/m);
  });

  it("refuses to overwrite an existing config without --force", async () => {
    const sink = createFakeSink();
    await runCli(["node", "gitamesh", "init"], { cwd: dir, env: {}, sink });
    const code = await runCli(["node", "gitamesh", "init"], { cwd: dir, env: {}, sink });
    expect(code).not.toBe(0);
    expect(sink.errors.join("\n")).toMatch(/already exists/);
  });

  it("overwrites with --force", async () => {
    const sink = createFakeSink();
    await runCli(["node", "gitamesh", "init", "--daemon-url", "http://a:1"], {
      cwd: dir,
      env: {},
      sink,
    });
    const code = await runCli(
      ["node", "gitamesh", "init", "--daemon-url", "http://b:2", "--force"],
      { cwd: dir, env: {}, sink },
    );
    expect(code).toBe(0);
    const contents = await fs.readFile(configFilePath(dir), "utf8");
    expect(contents).toContain("http://b:2");
  });
});

describe("gitamesh doctor", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await createTempGitRepo();
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("fails with a nonzero exit code when the daemon is unreachable and no token is set", async () => {
    const sink = createFakeSink();
    const { fetchImpl } = createFakeFetch({}); // no routes registered -> any call throws
    const code = await runCli(["node", "gitamesh", "doctor"], {
      cwd: dir,
      env: {},
      sink,
      fetchImpl: (async () => {
        throw new TypeError("fetch failed");
      }) as typeof fetch,
    });
    expect(code).not.toBe(0);
    const output = sink.logs.join("\n");
    expect(output).toMatch(/\[PASS\] git repository/);
    expect(output).toMatch(/\[FAIL\] daemon reachable/);
    expect(output).toMatch(/\[FAIL\] token configured/);
    void fetchImpl;
  });

  it("passes every check when the daemon is reachable and the token is valid", async () => {
    const sink = createFakeSink();
    const { fetchImpl } = createFakeFetch({
      "GET /healthz": { body: { status: "ok" } },
      "GET /v1/agents": { body: { agents: [] } },
    });
    const code = await runCli(["node", "gitamesh", "doctor"], {
      cwd: dir,
      env: { GITAMESH_TOKEN: "gm_test_token" },
      sink,
      fetchImpl,
    });
    expect(code).toBe(0);
    const output = sink.logs.join("\n");
    expect(output).toMatch(/\[PASS\] daemon reachable/);
    expect(output).toMatch(/\[PASS\] token configured/);
    expect(output).toMatch(/\[PASS\] token valid/);
    expect(output).not.toContain("gm_test_token");
    expect(output).toMatch(/token=\*+oken/);
  });

  it("supports --json output", async () => {
    const sink = createFakeSink();
    const { fetchImpl } = createFakeFetch({
      "GET /healthz": { body: { status: "ok" } },
      "GET /v1/agents": { body: { agents: [] } },
    });
    const code = await runCli(["node", "gitamesh", "doctor", "--json"], {
      cwd: dir,
      env: { GITAMESH_TOKEN: "gm_test_token" },
      sink,
      fetchImpl,
    });
    expect(code).toBe(0);
    const parsed = JSON.parse(sink.logs.join("\n"));
    expect(parsed.ok).toBe(true);
    expect(Array.isArray(parsed.checks)).toBe(true);
  });
});

describe("gitamesh repo status", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await createTempGitRepo();
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("lists the primary worktree without needing a daemon", async () => {
    const sink = createFakeSink();
    const code = await runCli(["node", "gitamesh", "repo", "status", "--json"], {
      cwd: dir,
      env: {},
      sink,
    });
    expect(code).toBe(0);
    const parsed = JSON.parse(sink.logs.join("\n"));
    expect(parsed.worktrees).toHaveLength(1);
    expect(parsed.worktrees[0].branch).toBe("main");
    expect(parsed.repository_id).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe("gitamesh repo list", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await createTempGitRepo();
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  const repositories = [
    {
      repository_id: "193430c1-79c4-42aa-82ea-0332bdc911a9",
      namespace_id: "default",
      display_name: "juricratic (main checkout)",
      git_common_dir: "/Users/x/juricratic/.git",
      default_branch: "main",
      created_at: "2026-10-16T20:18:01.994Z",
      metadata: {},
    },
  ];

  it("prints registered repositories as a table", async () => {
    const sink = createFakeSink();
    const { fetchImpl, calls } = createFakeFetch({ "GET /v1/repositories": { body: { repositories } } });
    const code = await runCli(["node", "gitamesh", "repo", "list"], {
      cwd: dir,
      env: { GITAMESH_TOKEN: "gm_x" },
      sink,
      fetchImpl,
    });
    expect(code).toBe(0);
    expect(calls[0]?.method).toBe("GET");
    expect(sink.logs[0]).toMatch(/^repository_id\s+display_name\s+default_branch\s+created_at\s+git_common_dir/);
    const output = sink.logs.join("\n");
    expect(output).toContain("193430c1-79c4-42aa-82ea-0332bdc911a9");
    expect(output).toContain("juricratic (main checkout)");
  });

  it("prints the bare array with --json, like agent list", async () => {
    const sink = createFakeSink();
    const { fetchImpl } = createFakeFetch({ "GET /v1/repositories": { body: { repositories } } });
    const code = await runCli(["node", "gitamesh", "repo", "list", "--json"], {
      cwd: dir,
      env: { GITAMESH_TOKEN: "gm_x" },
      sink,
      fetchImpl,
    });
    expect(code).toBe(0);
    expect(JSON.parse(sink.logs.join("\n"))).toEqual(repositories);
  });

  it("prints (none) when nothing is registered", async () => {
    const sink = createFakeSink();
    const { fetchImpl } = createFakeFetch({ "GET /v1/repositories": { body: { repositories: [] } } });
    const code = await runCli(["node", "gitamesh", "repo", "list"], {
      cwd: dir,
      env: { GITAMESH_TOKEN: "gm_x" },
      sink,
      fetchImpl,
    });
    expect(code).toBe(0);
    expect(sink.logs).toEqual(["(none)"]);
  });
});

describe("gitamesh agent", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await createTempGitRepo();
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("lists agents via the client and prints a table", async () => {
    const sink = createFakeSink();
    const { fetchImpl } = createFakeFetch({
      "GET /v1/agents": {
        body: {
          agents: [
            {
              agent_id: "agent-1",
              display_name: "Claude Code",
              runtime: "claude-code",
              status: "online",
              last_heartbeat_at: "2026-01-01T00:00:00.000Z",
            },
          ],
        },
      },
    });
    const code = await runCli(["node", "gitamesh", "agent", "list"], {
      cwd: dir,
      env: { GITAMESH_TOKEN: "gm_x" },
      sink,
      fetchImpl,
    });
    expect(code).toBe(0);
    const output = sink.logs.join("\n");
    expect(output).toContain("agent-1");
    expect(output).toContain("Claude Code");
  });

  it("registers an agent and prints JSON when --json is passed", async () => {
    const sink = createFakeSink();
    const { fetchImpl, calls } = createFakeFetch({
      "POST /v1/agents": {
        status: 201,
        body: { agent: { agent_id: "agent-2" }, replayed: false },
      },
    });
    const code = await runCli(
      [
        "node",
        "gitamesh",
        "agent",
        "register",
        "--display-name",
        "Codex Worker",
        "--runtime",
        "codex",
        "--json",
      ],
      { cwd: dir, env: { GITAMESH_TOKEN: "gm_x" }, sink, fetchImpl },
    );
    expect(code).toBe(0);
    expect(calls[0]?.body).toMatchObject({ display_name: "Codex Worker", runtime: "codex" });
    const parsed = JSON.parse(sink.logs.join("\n"));
    expect(parsed.agent.agent_id).toBe("agent-2");
  });

  it("propagates a clear error and nonzero exit code when the daemon 404s", async () => {
    const sink = createFakeSink();
    const { fetchImpl } = createFakeFetch({}); // GET /v1/agents unregistered -> throws "no route"
    const code = await runCli(["node", "gitamesh", "agent", "list"], {
      cwd: dir,
      env: { GITAMESH_TOKEN: "gm_x" },
      sink,
      fetchImpl,
    });
    expect(code).not.toBe(0);
    expect(sink.errors.join("\n")).toMatch(/Error:/);
  });
});

describe("gitamesh task", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await createTempGitRepo();
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("creates a task with the parsed CLI options mapped onto the request body", async () => {
    const sink = createFakeSink();
    const { fetchImpl, calls } = createFakeFetch({
      "POST /v1/tasks": { status: 201, body: { task: { task_id: "task-1" } } },
    });
    const code = await runCli(
      [
        "node",
        "gitamesh",
        "task",
        "create",
        "--workflow-id",
        "wf-1",
        "--repository-id",
        "repo-1",
        "--title",
        "Implement feature",
        "--priority",
        "5",
        "--required-capability",
        "typescript",
        "--required-capability",
        "testing",
        "--json",
      ],
      { cwd: dir, env: { GITAMESH_TOKEN: "gm_x" }, sink, fetchImpl },
    );
    expect(code).toBe(0);
    expect(calls[0]?.body).toMatchObject({
      workflow_id: "wf-1",
      repository_id: "repo-1",
      title: "Implement feature",
      priority: 5,
      required_capabilities: ["typescript", "testing"],
    });
  });

  it("lists tasks with repositoryId/status filters as query params", async () => {
    const sink = createFakeSink();
    const { fetchImpl, calls } = createFakeFetch({
      "GET /v1/tasks": { body: { tasks: [] } },
    });
    const code = await runCli(
      ["node", "gitamesh", "task", "list", "--repository-id", "repo-1", "--status", "pending"],
      { cwd: dir, env: { GITAMESH_TOKEN: "gm_x" }, sink, fetchImpl },
    );
    expect(code).toBe(0);
    const url = new URL(calls[0]!.url);
    expect(url.searchParams.get("repositoryId")).toBe("repo-1");
    expect(url.searchParams.get("status")).toBe("pending");
  });

  it("claims a task, mapping --agent-id/--workspace-session-id onto the request body", async () => {
    const sink = createFakeSink();
    const { fetchImpl, calls } = createFakeFetch({
      "POST /v1/tasks/task-1/claim": { body: { attempt: { attempt_id: "attempt-1" } } },
    });
    const code = await runCli(
      [
        "node",
        "gitamesh",
        "task",
        "claim",
        "task-1",
        "--agent-id",
        "agent-1",
        "--workspace-session-id",
        "ws-1",
      ],
      { cwd: dir, env: { GITAMESH_TOKEN: "gm_x" }, sink, fetchImpl },
    );
    expect(code).toBe(0);
    // camelCase: the daemon's ClaimBody schema rejects agent_id/workspace_session_id.
    expect(calls[0]?.body).toEqual({
      agentId: "agent-1",
      workspaceSessionId: "ws-1",
      requiredResources: [],
    });
  });

  it("maps repeatable --resource onto requiredResources, keeping colons in the key", async () => {
    const sink = createFakeSink();
    const { fetchImpl, calls } = createFakeFetch({
      "POST /v1/tasks/task-1/claim": {
        body: { attempt: { attempt_id: "attempt-1" }, fencingToken: 7 },
      },
    });
    const code = await runCli(
      [
        "node", "gitamesh", "task", "claim", "task-1",
        "--agent-id", "agent-1",
        "--workspace-session-id", "ws-1",
        "--resource", "path:write:src/app.ts",
        "--resource", "custom:exclusive:db:migrations",
      ],
      { cwd: dir, env: { GITAMESH_TOKEN: "gm_x" }, sink, fetchImpl },
    );
    expect(code).toBe(0);
    expect((calls[0]?.body as { requiredResources: unknown }).requiredResources).toEqual([
      { resourceType: "path", mode: "write", resourceKey: "src/app.ts" },
      { resourceType: "custom", mode: "exclusive", resourceKey: "db:migrations" },
    ]);
    expect(sink.logs.join("\n")).toContain("attempt_id=attempt-1 fencing_token=7");
  });

  it("rejects a malformed --resource before calling the daemon", async () => {
    const sink = createFakeSink();
    const { fetchImpl, calls } = createFakeFetch({});
    const code = await runCli(
      [
        "node", "gitamesh", "task", "claim", "task-1",
        "--agent-id", "agent-1",
        "--workspace-session-id", "ws-1",
        "--resource", "src/app.ts",
      ],
      { cwd: dir, env: { GITAMESH_TOKEN: "gm_x" }, sink, fetchImpl },
    );
    expect(code).toBe(1);
    expect(calls).toHaveLength(0);
    expect(sink.errors[0]).toContain("--resource must look like <type>:<mode>:<key>");
  });

  it.each([
    ["heartbeat", [], { attemptId: "attempt-1", fencingToken: 7 }],
    ["complete", [], { attemptId: "attempt-1", fencingToken: 7 }],
    ["fail", ["--error", "boom"], { attemptId: "attempt-1", fencingToken: 7, error: "boom" }],
  ] as const)("task %s sends attemptId + numeric fencingToken", async (verb, extra, body) => {
    const sink = createFakeSink();
    const { fetchImpl, calls } = createFakeFetch({
      [`POST /v1/tasks/task-1/${verb}`]: { body: {} },
    });
    const code = await runCli(
      [
        "node", "gitamesh", "task", verb, "task-1",
        "--attempt-id", "attempt-1",
        "--fencing-token", "7",
        ...extra,
      ],
      { cwd: dir, env: { GITAMESH_TOKEN: "gm_x" }, sink, fetchImpl },
    );
    expect(code).toBe(0);
    expect(calls[0]?.body).toEqual(body);
  });

  it("rejects a non-integer --fencing-token before calling the daemon", async () => {
    const sink = createFakeSink();
    const { fetchImpl, calls } = createFakeFetch({});
    const code = await runCli(
      [
        "node", "gitamesh", "task", "complete", "task-1",
        "--attempt-id", "attempt-1",
        "--fencing-token", "abc",
      ],
      { cwd: dir, env: { GITAMESH_TOKEN: "gm_x" }, sink, fetchImpl },
    );
    expect(code).toBe(1);
    expect(calls).toHaveLength(0);
  });

  it("puts the whole failure on the first line when the daemon rejects the body", async () => {
    const sink = createFakeSink();
    const { fetchImpl } = createFakeFetch({
      "POST /v1/tasks/task-1/claim": {
        status: 400,
        body: {
          title: "Invalid request body",
          status: 400,
          // The daemon sends zod's pretty-printed (multi-line) issue array.
          detail: JSON.stringify(
            [
              { code: "invalid_type", path: ["agentId"], message: "Required" },
              { code: "invalid_type", path: ["workspaceSessionId"], message: "Required" },
            ],
            null,
            2,
          ),
        },
      },
    });
    const code = await runCli(
      [
        "node", "gitamesh", "task", "claim", "task-1",
        "--agent-id", "agent-1",
        "--workspace-session-id", "ws-1",
      ],
      { cwd: dir, env: { GITAMESH_TOKEN: "gm_x" }, sink, fetchImpl },
    );
    expect(code).toBe(1);
    expect(sink.errors).toEqual([
      "Error: POST /v1/tasks/task-1/claim failed (400): Invalid request body — agentId: Required; workspaceSessionId: Required",
    ]);
  });
});

describe("gitamesh lock", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await createTempGitRepo();
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("lists claims", async () => {
    const sink = createFakeSink();
    const { fetchImpl } = createFakeFetch({
      "GET /v1/claims": {
        body: {
          claims: [
            {
              resource_claim_id: "claim-1",
              resource_type: "path",
              resource_key: "src/file.ts",
              mode: "write",
              task_id: "task-1",
              expires_at: "2026-01-01T00:00:00.000Z",
            },
          ],
        },
      },
    });
    const code = await runCli(["node", "gitamesh", "lock", "list", "--claims"], {
      cwd: dir,
      env: { GITAMESH_TOKEN: "gm_x" },
      sink,
      fetchImpl,
    });
    expect(code).toBe(0);
    expect(sink.logs.join("\n")).toContain("claim-1");
  });

  it("releases a claim", async () => {
    const sink = createFakeSink();
    const { fetchImpl } = createFakeFetch({
      "POST /v1/claims/claim-1/release": { body: { released: true } },
    });
    const code = await runCli(["node", "gitamesh", "lock", "release", "claim-1"], {
      cwd: dir,
      env: { GITAMESH_TOKEN: "gm_x" },
      sink,
      fetchImpl,
    });
    expect(code).toBe(0);
    expect(sink.logs.join("\n")).toContain("released");
  });
});

describe("gitamesh status", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await createTempGitRepo();
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("combines doctor checks with tasks/claims when the daemon is reachable", async () => {
    const sink = createFakeSink();
    const { fetchImpl } = createFakeFetch({
      "GET /healthz": { body: { status: "ok" } },
      "GET /v1/agents": { body: { agents: [] } },
      "GET /v1/tasks": { body: { tasks: [{ task_id: "t-1", title: "x", status: "pending" }] } },
      "GET /v1/claims": { body: { claims: [] } },
    });
    const code = await runCli(["node", "gitamesh", "status"], {
      cwd: dir,
      env: { GITAMESH_TOKEN: "gm_x" },
      sink,
      fetchImpl,
    });
    expect(code).toBe(0);
    const output = sink.logs.join("\n");
    expect(output).toContain("== doctor ==");
    expect(output).toContain("t-1");
  });

  it("lists active task claims with the holder's name and last heartbeat, and path locks", async () => {
    const owner = {
      agent_id: "agent_1",
      display_name: "claude-mvp-loop",
      attempt_id: "attempt_1",
      heartbeat_at: "2026-01-01T00:00:10.000Z",
      expires_at: "2026-01-01T00:00:40.000Z",
    };
    const routes = {
      "GET /healthz": { body: { status: "ok" } },
      "GET /v1/agents": {
        body: {
          agents: [
            {
              agent_id: "agent_1",
              display_name: "claude-mvp-loop",
              runtime: "claude-code",
              status: "online",
              access_mode: "full_access",
              last_heartbeat_at: "2026-01-01T00:00:10.000Z",
            },
          ],
        },
      },
      "GET /v1/runtimes": {
        body: {
          runtimes: [],
          active_executions: [
            {
              execution_id: "exec_1",
              agent_id: "agent_1",
              pid: 4242,
              access_mode: "full_access",
              command: "claude -p 'fix bug'",
            },
          ],
        },
      },
      "GET /v1/tasks": {
        body: {
          tasks: [
            { task_id: "t-1", title: "held", status: "running", owner, readiness: null, blocked_by: [] },
            { task_id: "t-2", title: "free", status: "pending", owner: null, readiness: "ready", blocked_by: [] },
          ],
        },
      },
      "GET /v1/claims": { body: { claims: [] } },
      "GET /v1/locks": {
        body: {
          locks: [
            {
              lock_id: "lock_1",
              agent_id: "agent_2",
              holder_display_name: "codex-mvp-audit",
              paths: ["src/**"],
              task_id: null,
              expires_at: "2026-01-01T00:15:00.000Z",
            },
          ],
        },
      },
    } as const;

    const sink = createFakeSink();
    const { fetchImpl, calls } = createFakeFetch(routes);
    const deps = { cwd: dir, env: { GITAMESH_TOKEN: "gm_x" }, fetchImpl };
    expect(await runCli(["node", "gitamesh", "status"], { ...deps, sink })).toBe(0);

    const lines = sink.logs;
    const claimsAt = lines.indexOf("== claims ==");
    const locksAt = lines.indexOf("== path locks ==");
    expect(lines).toContain("== agents ==");
    expect(lines).toContain("== active executions ==");
    expect(lines.join("\n")).toContain("exec_1");
    const claimRows = lines.slice(claimsAt + 1, locksAt).join("\n");
    expect(claimRows).toContain("t-1");
    expect(claimRows).toContain("claude-mvp-loop");
    expect(claimRows).toContain("2026-01-01T00:00:10.000Z");
    expect(claimRows).not.toContain("t-2");
    expect(lines.slice(locksAt).join("\n")).toContain("codex-mvp-audit (agent_2)");
    // The repository filter goes out under the name the daemon reads.
    for (const path of ["/v1/tasks", "/v1/claims", "/v1/locks"]) {
      expect(calls.find((c) => new URL(c.url).pathname === path)?.url).toMatch(/\?repositoryId=/);
    }

    const jsonSink = createFakeSink();
    expect(await runCli(["node", "gitamesh", "status", "--json"], { ...deps, sink: jsonSink })).toBe(0);
    const report = JSON.parse(jsonSink.logs.join("\n"));
    expect(report.agents).toHaveLength(1);
    expect(report.active_executions).toHaveLength(1);
    expect(report.task_claims).toEqual([
      {
        task_id: "t-1",
        title: "held",
        owner: "claude-mvp-loop",
        agent_id: "agent_1",
        heartbeat: "2026-01-01T00:00:10.000Z",
        expires_at: "2026-01-01T00:00:40.000Z",
      },
    ]);
    expect(report.locks).toHaveLength(1);
  });

  it("still reports doctor failures gracefully when the daemon is unreachable", async () => {
    const sink = createFakeSink();
    const code = await runCli(["node", "gitamesh", "status"], {
      cwd: dir,
      env: {},
      sink,
      fetchImpl: (async () => {
        throw new TypeError("fetch failed");
      }) as typeof fetch,
    });
    expect(code).toBe(0); // status itself does not fail the process; it reports.
    expect(sink.logs.join("\n")).toMatch(/\[FAIL\] daemon reachable/);
  });
});

describe("gitamesh steer and agent execution/control subcommands", () => {
  it("gitamesh steer dispatches POST /v1/agents/:agentId/execute", async () => {
    const sink = createFakeSink();
    const { fetchImpl, calls } = createFakeFetch({
      "GET /v1/agents": {
        body: {
          agents: [
            {
              agent_id: "agent_2",
              display_name: "claude-code-worker",
              runtime: "claude-code",
              status: "online",
            },
          ],
        },
      },
      "POST /v1/agents/agent_2/execute": {
        status: 202,
        body: {
          execution: {
            execution_id: "exec_1",
            agent_id: "agent_2",
            status: "running",
            command: "claude -p 'Run the test suite'",
          },
        },
      },
    });
    const code = await runCli(
      ["node", "gitamesh", "steer", "agent_2", "Run the test suite", "--async"],
      { cwd: "/tmp", env: { GITAMESH_TOKEN: "gm_x" }, sink, fetchImpl },
    );
    expect(code).toBe(0);
    expect(sink.logs.join("\n")).toContain("Dispatched to claude-code-worker (agent_2)");
    const postCall = calls.find((c) => c.method === "POST");
    expect(postCall).toBeDefined();
    expect(postCall?.body).toMatchObject({
      prompt: "Run the test suite",
      wait: false,
    });
  });

  it("gitamesh agent mode, drain, resume, abort, and runtimes call the matching daemon routes", async () => {
    const sink = createFakeSink();
    const { fetchImpl } = createFakeFetch({
      "PATCH /v1/agents/agent_2": {
        status: 200,
        body: { agent: { agent_id: "agent_2", access_mode: "plan", status: "draining" } },
      },
      "POST /v1/agents/agent_2/abort": {
        status: 200,
        body: { aborted: true, agent_id: "agent_2" },
      },
      "GET /v1/runtimes": {
        status: 200,
        body: {
          runtimes: [{ runtime: "claude-code", available: true, binary: "/opt/homebrew/bin/claude" }],
          active_executions: [],
        },
      },
    });
    const deps = { cwd: "/tmp", env: { GITAMESH_TOKEN: "gm_x" }, sink, fetchImpl };

    expect(await runCli(["node", "gitamesh", "agent", "mode", "agent_2", "plan"], deps)).toBe(0);
    expect(await runCli(["node", "gitamesh", "agent", "drain", "agent_2"], deps)).toBe(0);
    expect(await runCli(["node", "gitamesh", "agent", "abort", "agent_2"], deps)).toBe(0);
    expect(await runCli(["node", "gitamesh", "agent", "runtimes"], deps)).toBe(0);

    const out = sink.logs.join("\n");
    expect(out).toContain("Updated agent_2 access_mode -> plan.");
    expect(out).toContain("Draining agent agent_2.");
    expect(out).toContain("Aborted active execution for agent agent_2.");
    expect(out).toContain("claude-code");
  });

  it("gitamesh task run dispatches POST /v1/tasks/:taskId/run", async () => {
    const sink = createFakeSink();
    const { fetchImpl } = createFakeFetch({
      "POST /v1/tasks/task_1/run": {
        status: 202,
        body: { accepted: true, task_id: "task_1", agent_id: "agent_2" },
      },
    });
    const code = await runCli(
      ["node", "gitamesh", "task", "run", "task_1", "--agent-id", "agent_2", "--async"],
      { cwd: "/tmp", env: { GITAMESH_TOKEN: "gm_x" }, sink, fetchImpl },
    );
    expect(code).toBe(0);
    expect(sink.logs.join("\n")).toContain("Running task task_1 on agent agent_2.");
  });

  it("gitamesh msg list supports --from, --task-id, and --limit filters", async () => {
    const sink = createFakeSink();
    const { fetchImpl, calls } = createFakeFetch({
      "GET /v1/messages": {
        status: 200,
        body: {
          messages: [
            {
              message_id: "msg_1",
              from: "agent_1",
              to: "all",
              repository_id: "repo_1",
              task_id: "task_1",
              body: "older message",
              created_at: "2026-01-01T00:00:00.000Z",
              acked_by: [],
            },
            {
              message_id: "msg_2",
              from: "agent_1",
              to: "all",
              repository_id: "repo_1",
              task_id: "task_1",
              body: "newest message",
              created_at: "2026-01-01T00:01:00.000Z",
              acked_by: [],
            },
          ],
        },
      },
    });
    const code = await runCli(
      ["node", "gitamesh", "msg", "list", "--from", "agent_1", "--task-id", "task_1", "--limit", "1", "--json"],
      { cwd: "/tmp", env: { GITAMESH_TOKEN: "gm_x" }, sink, fetchImpl },
    );
    expect(code).toBe(0);
    expect(calls[0]?.url).toContain("from=agent_1");
    expect(calls[0]?.url).toContain("taskId=task_1");
    const parsed = JSON.parse(sink.logs.join("\n")) as Array<{ message_id: string }>;
    expect(parsed).toEqual([expect.objectContaining({ message_id: "msg_2" })]);
  });

  it("gitamesh events list queries GET /v1/events with since, limit, and repositoryId", async () => {
    const sink = createFakeSink();
    const { fetchImpl, calls } = createFakeFetch({
      "GET /v1/events": {
        status: 200,
        body: {
          events: [
            {
              cursor: 42,
              event_id: "ev_42",
              event_type: "task.completed",
              entity_type: "task",
              entity_id: "task_1",
              repository_id: "repo_1",
              occurred_at: "2026-01-01T00:05:00.000Z",
            },
          ],
          nextCursor: 42,
        },
      },
    });
    const code = await runCli(
      ["node", "gitamesh", "events", "list", "--since", "10", "--limit", "25", "--repository-id", "repo_1"],
      { cwd: "/tmp", env: { GITAMESH_TOKEN: "gm_x" }, sink, fetchImpl },
    );
    expect(code).toBe(0);
    expect(calls[0]?.url).toContain("since=10");
    expect(calls[0]?.url).toContain("limit=25");
    expect(calls[0]?.url).toContain("repositoryId=repo_1");
    const out = sink.logs.join("\n");
    expect(out).toContain("task.completed");
    expect(out).toContain("task:task_1");
  });

  it("gitamesh task get (alias for show) and task note render task notes and revisions", async () => {
    const sink = createFakeSink();
    const { fetchImpl } = createFakeFetch({
      "POST /v1/tasks/task_1/notes": {
        status: 201,
        body: {
          note: {
            note_id: "note_1",
            task_id: "task_1",
            agent_id: "agent_1",
            body: "verified build",
            created_at: "2026-01-01T00:02:00.000Z",
          },
        },
      },
      "GET /v1/tasks/task_1": {
        status: 200,
        body: {
          task: {
            task_id: "task_1",
            title: "Build verification",
            description: "Run all tests",
            status: "running",
            priority: 85,
            repository_id: "repo_1",
            workflow_id: "wf_1",
            branch: "main",
            base_sha: null,
            dependencies: [],
            join_policy: "all",
            owner: null,
            readiness: null,
            blocked_by: [],
          },
          notes: [
            {
              note_id: "note_1",
              agent_id: "agent_1",
              body: "verified build",
              created_at: "2026-01-01T00:02:00.000Z",
            },
          ],
          revisions: [],
        },
      },
    });
    const deps = { cwd: "/tmp", env: { GITAMESH_TOKEN: "gm_x" }, sink, fetchImpl };
    expect(
      await runCli(
        ["node", "gitamesh", "task", "note", "task_1", "--agent-id", "agent_1", "--body", "verified build"],
        deps,
      ),
    ).toBe(0);
    expect(await runCli(["node", "gitamesh", "task", "get", "task_1"], deps)).toBe(0);
    const out = sink.logs.join("\n");
    expect(out).toContain("Build verification");
    expect(out).toContain("== notes ==");
    expect(out).toContain("verified build");
  });

  it("gitamesh workflow list and workflow get aggregate task statuses by workflow_id", async () => {
    const sink = createFakeSink();
    const { fetchImpl } = createFakeFetch({
      "GET /v1/tasks": {
        status: 200,
        body: {
          tasks: [
            {
              task_id: "task_1",
              title: "Step 1",
              description: "",
              status: "completed",
              priority: 90,
              repository_id: "repo_1",
              workflow_id: "wf_alpha",
              branch: null,
              base_sha: null,
              dependencies: [],
              join_policy: "all",
              owner: null,
              readiness: null,
              blocked_by: [],
            },
            {
              task_id: "task_2",
              title: "Step 2",
              description: "",
              status: "running",
              priority: 80,
              repository_id: "repo_1",
              workflow_id: "wf_alpha",
              branch: null,
              base_sha: null,
              dependencies: ["task_1"],
              join_policy: "all",
              owner: null,
              readiness: null,
              blocked_by: [],
            },
          ],
        },
      },
    });
    const deps = { cwd: "/tmp", env: { GITAMESH_TOKEN: "gm_x" }, sink, fetchImpl };
    expect(await runCli(["node", "gitamesh", "workflow", "list"], deps)).toBe(0);
    expect(await runCli(["node", "gitamesh", "workflow", "get", "wf_alpha"], deps)).toBe(0);
    const out = sink.logs.join("\n");
    expect(out).toContain("wf_alpha");
    expect(out).toContain("2 total (1 completed, 1 running, 0 pending, 0 failed, 0 cancelled)");
    expect(out).toContain("Step 2");
  });

  it("gitamesh agent get (alias for show) resolves agent by id or display_name and renders details", async () => {
    const sink = createFakeSink();
    const { fetchImpl } = createFakeFetch({
      "GET /v1/agents": {
        status: 200,
        body: {
          agents: [
            {
              agent_id: "agent_2",
              display_name: "claude-code-worker",
              runtime: "claude-code",
              version: "1.0.0",
              capabilities: ["code", "test"],
              status: "online",
              access_mode: "full_access",
              last_heartbeat_at: "2026-01-01T00:05:00.000Z",
              metadata: {
                active_execution: {
                  execution_id: "exec_9",
                  pid: 4321,
                  command: "claude -p --dangerously-skip-permissions",
                },
              },
            },
          ],
        },
      },
    });
    const deps = { cwd: "/tmp", env: { GITAMESH_TOKEN: "gm_x" }, sink, fetchImpl };
    expect(await runCli(["node", "gitamesh", "agent", "get", "claude-code-worker"], deps)).toBe(0);
    const out = sink.logs.join("\n");
    expect(out).toContain("agent_id:      agent_2");
    expect(out).toContain("access_mode:   full_access");
    expect(out).toContain("active_exec:   exec_9 (PID 4321) claude -p --dangerously-skip-permissions");
  });

  it("gitamesh repo get (alias for show) renders repository details, tasks, and active path locks", async () => {
    const sink = createFakeSink();
    const { fetchImpl } = createFakeFetch({
      "GET /v1/repositories": {
        status: 200,
        body: {
          repositories: [
            {
              repository_id: "repo_gitamesh",
              display_name: "gitamesh",
              default_branch: "main",
              created_at: "2026-01-01T00:00:00.000Z",
              git_common_dir: "/Users/test/gitamesh/.git",
            },
          ],
        },
      },
      "GET /v1/tasks": {
        status: 200,
        body: {
          tasks: [
            {
              task_id: "task_1",
              title: "Verify repo get",
              description: "",
              status: "completed",
              priority: 90,
              repository_id: "repo_gitamesh",
              workflow_id: "wf_1",
              branch: "main",
              base_sha: null,
              dependencies: [],
              join_policy: "all",
              owner: null,
              readiness: null,
              blocked_by: [],
            },
          ],
        },
      },
      "GET /v1/locks": {
        status: 200,
        body: {
          locks: [
            {
              lock_id: "lock_1",
              repository_id: "repo_gitamesh",
              agent_id: "agent_1",
              holder_display_name: "antigravity-controller",
              task_id: "task_1",
              paths: ["packages/cli/**"],
              heartbeat_at: "2026-01-01T00:01:00.000Z",
              expires_at: "2026-01-01T00:16:00.000Z",
            },
          ],
        },
      },
    });
    const deps = { cwd: "/tmp", env: { GITAMESH_TOKEN: "gm_x" }, sink, fetchImpl };
    expect(await runCli(["node", "gitamesh", "repo", "get", "gitamesh"], deps)).toBe(0);
    const out = sink.logs.join("\n");
    expect(out).toContain("repository_id:   repo_gitamesh");
    expect(out).toContain("== tasks (1) ==");
    expect(out).toContain("Verify repo get");
    expect(out).toContain("== active path locks (1) ==");
    expect(out).toContain("packages/cli/**");
  });

  it("wires Idempotency-Key HTTP headers on task create, task claim, task progress, and agent register", async () => {
    const sink = createFakeSink();
    const { fetchImpl, calls } = createFakeFetch({
      "POST /v1/agents": { status: 201, body: { agent: { agent_id: "a1" } } },
      "POST /v1/tasks": { status: 201, body: { task: { task_id: "t1" } } },
      "POST /v1/tasks/t1/claim": { status: 200, body: { attempt: { attempt_id: "att1" }, fencingToken: 1 } },
      "POST /v1/tasks/t1/progress": { status: 201, body: { replayed: false } },
    });
    const deps = { cwd: "/tmp", env: { GITAMESH_TOKEN: "gm_x" }, sink, fetchImpl };

    expect(
      await runCli(
        [
          "node", "gitamesh", "agent", "register",
          "--display-name", "IdemAgent", "--runtime", "codex",
          "--idempotency-key", "idem-agent-1",
        ],
        deps,
      ),
    ).toBe(0);
    expect(
      await runCli(
        [
          "node", "gitamesh", "task", "create",
          "--repository-id", "repo_1", "--title", "Default wf + parent",
          "--parent-task-id", "parent_0",
          "--deadline-at", "2026-12-31T00:00:00.000Z",
          "--idempotency-key", "idem-task-1",
        ],
        deps,
      ),
    ).toBe(0);
    expect(
      await runCli(
        [
          "node", "gitamesh", "task", "claim", "t1",
          "--agent-id", "a1",
          "--lease-duration-ms", "120000",
          "--idempotency-key", "idem-claim-1",
        ],
        deps,
      ),
    ).toBe(0);
    expect(
      await runCli(
        [
          "node", "gitamesh", "task", "progress", "t1",
          "--attempt-id", "att1", "--fencing-token", "1",
          "--summary", "halfway", "--phase", "working",
          "--idempotency-key", "idem-prog-1",
        ],
        deps,
      ),
    ).toBe(0);

    expect(calls[0]?.headers["Idempotency-Key"]).toBe("idem-agent-1");
    expect(calls[1]?.headers["Idempotency-Key"]).toBe("idem-task-1");
    expect(calls[1]?.body).toMatchObject({
      workflow_id: "wf_default",
      parent_task_id: "parent_0",
      deadline_at: "2026-12-31T00:00:00.000Z",
    });
    expect(calls[2]?.headers["Idempotency-Key"]).toBe("idem-claim-1");
    expect(calls[2]?.body).toMatchObject({
      agentId: "a1",
      workspaceSessionId: "ws_a1",
      leaseDurationMs: 120000,
    });
    expect(calls[3]?.headers["Idempotency-Key"]).toBe("idem-prog-1");
  });

  it("supports agent update, steer context flags, msg send --execute, msg ack --all, claim list/release, task update clear flags, and init --json", async () => {
    const tmpInitDir = await fs.mkdtemp(path.join(os.tmpdir(), "gitamesh-init-json-"));
    try {
      const initSink = createFakeSink();
      expect(
        await runCli(["node", "gitamesh", "init", "--json"], {
          cwd: tmpInitDir,
          env: {},
          sink: initSink,
        }),
      ).toBe(0);
      const initJson = JSON.parse(initSink.logs.join("\n"));
      expect(initJson.config_path).toContain(".gitamesh/config.yaml");
    } finally {
      await fs.rm(tmpInitDir, { recursive: true, force: true });
    }

    const sink = createFakeSink();
    const { fetchImpl, calls } = createFakeFetch({
      "PATCH /v1/agents/a1": { status: 200, body: { agent: { agent_id: "a1", status: "online" } } },
      "GET /v1/agents": {
        status: 200,
        body: {
          agents: [{ agent_id: "a1", display_name: "WorkerOne", runtime: "codex", status: "online" }],
        },
      },
      "POST /v1/agents/a1/execute": {
        status: 202,
        body: { execution: { execution_id: "ex1", agent_id: "a1", status: "running", command: "codex" } },
      },
      "POST /v1/messages": { status: 201, body: { message: { message_id: "m1" } } },
      "POST /v1/messages/ack-all": { status: 200, body: { acked_count: 3, message_ids: ["m1", "m2", "m3"] } },
      "GET /v1/claims": {
        status: 200,
        body: {
          claims: [
            {
              resource_claim_id: "rc_1",
              resource_type: "path",
              resource_key: "src/index.ts",
              mode: "exclusive",
              task_id: "t1",
              expires_at: "2026-01-01T00:00:00.000Z",
            },
          ],
        },
      },
      "POST /v1/claims/rc_1/release": { status: 200, body: { released: true } },
      "PATCH /v1/tasks/t1": {
        status: 200,
        body: { revision: { revision_id: "rev_1", changes: { branch: { old: "feat", new: null } } } },
      },
      "POST /v1/tasks/t1/heartbeat": { status: 200, body: {} },
      "POST /v1/tasks/t1/complete": { status: 200, body: {} },
      "POST /v1/tasks/t1/run": {
        status: 202,
        body: { execution: { execution_id: "ex_run", agent_id: "a_resolved" } },
      },
      "GET /v1/tasks": { status: 200, body: { tasks: [] } },
    });
    const deps = { cwd: "/tmp", env: { GITAMESH_TOKEN: "gm_x" }, sink, fetchImpl };

    // agent resume sends a single PATCH { status: "online" } without cycling through offline
    expect(await runCli(["node", "gitamesh", "agent", "resume", "a1"], deps)).toBe(0);
    expect(calls[0]?.body).toEqual({ status: "online" });

    expect(
      await runCli(
        [
          "node", "gitamesh", "agent", "update", "a1",
          "--display-name", "Renamed", "--capability", "ts", "--status", "offline",
        ],
        deps,
      ),
    ).toBe(0);
    expect(calls[1]?.body).toEqual({
      display_name: "Renamed",
      capabilities: ["ts"],
      status: "offline",
    });

    expect(
      await runCli(
        [
          "node", "gitamesh", "steer", "a1", "Check locks",
          "--repository-id", "repo_1", "--task-id", "t1", "--reply-to", "agent_coord", "--async",
        ],
        deps,
      ),
    ).toBe(0);
    expect(calls[3]?.body).toMatchObject({
      prompt: "Check locks",
      repository_id: "repo_1",
      task_id: "t1",
      reply_to: "agent_coord",
      wait: false,
    });

    expect(
      await runCli(
        [
          "node", "gitamesh", "msg", "send",
          "--from", "a1", "--to", "all", "--body", "go", "--execute", "--cwd", "/tmp",
        ],
        deps,
      ),
    ).toBe(0);
    expect(calls[4]?.body).toMatchObject({ execute: true, cwd: "/tmp" });

    expect(
      await runCli(["node", "gitamesh", "msg", "ack", "--all", "--agent-id", "a1"], deps),
    ).toBe(0);
    expect(sink.logs.join("\n")).toContain("Acked 3 unread message(s) for a1.");

    expect(await runCli(["node", "gitamesh", "claim", "list", "--repository-id", "repo_1"], deps)).toBe(0);
    expect(await runCli(["node", "gitamesh", "claim", "release", "rc_1"], deps)).toBe(0);

    expect(
      await runCli(["node", "gitamesh", "task", "update", "t1", "--clear-branch", "--clear-base-sha"], deps),
    ).toBe(0);
    expect(calls[8]?.body).toEqual({ branch: null, base_sha: null });

    expect(
      await runCli(
        ["node", "gitamesh", "task", "heartbeat", "t1", "--attempt-id", "att1", "--fencing-token", "2", "--lease-duration-ms", "60000"],
        deps,
      ),
    ).toBe(0);
    expect(calls[9]?.body).toEqual({ attemptId: "att1", fencingToken: 2, leaseDurationMs: 60000 });

    expect(
      await runCli(
        ["node", "gitamesh", "task", "complete", "t1", "--attempt-id", "att1", "--fencing-token", "2", "--result", '{"artifact":"ok"}'],
        deps,
      ),
    ).toBe(0);
    expect(calls[10]?.body).toEqual({ attemptId: "att1", fencingToken: 2, result: { artifact: "ok" } });

    // task run --async prints execution.agent_id instead of "auto"
    expect(await runCli(["node", "gitamesh", "task", "run", "t1", "--async"], deps)).toBe(0);
    expect(sink.logs.join("\n")).toContain("Running task t1 on agent a_resolved.");

    // task list --agent-id works without --mine
    expect(await runCli(["node", "gitamesh", "task", "list", "--agent-id", "a1"], deps)).toBe(0);
    expect(calls[12]?.url).toContain("agentId=a1");
  });

  it("supports gitamesh token mint/list/revoke, gitamesh metrics, and gitamesh simulate", async () => {
    const sink = createFakeSink();
    const { fetchImpl } = createFakeFetch({
      "POST /v1/tokens": {
        status: 201,
        body: {
          token: {
            token_id: "tok_9",
            raw_token: "gm_secret_value",
            scopes: ["task:read", "events:read"],
            created_at: "2026-01-01T00:00:00.000Z",
            expires_at: null,
          },
        },
      },
      "GET /v1/tokens": {
        status: 200,
        body: {
          tokens: [
            {
              token_id: "tok_9",
              scopes: ["task:read", "events:read"],
              created_at: "2026-01-01T00:00:00.000Z",
              expires_at: null,
              revoked_at: null,
            },
          ],
        },
      },
      "POST /v1/tokens/tok_9/revoke": {
        status: 200,
        body: { token_id: "tok_9", revoked: true, already_revoked: false },
      },
    });
    const deps = { cwd: "/tmp", env: { GITAMESH_TOKEN: "gm_x" }, sink, fetchImpl };

    expect(
      await runCli(
        ["node", "gitamesh", "token", "mint", "--scope", "task:read", "--scope", "events:read"],
        deps,
      ),
    ).toBe(0);
    expect(await runCli(["node", "gitamesh", "token", "list"], deps)).toBe(0);
    expect(await runCli(["node", "gitamesh", "token", "revoke", "tok_9"], deps)).toBe(0);
    expect(sink.logs.join("\n")).toContain("Minted token tok_9");
    expect(sink.logs.join("\n")).toContain("Token tok_9 revoked.");

    // gitamesh metrics --json against text/plain Prometheus endpoint
    const metricsSink = createFakeSink();
    const metricsFetch = (async () =>
      new Response(
        '# HELP gitamesh_tasks_total Tasks\ngitamesh_tasks_total{status="completed"} 12\n',
        { status: 200, headers: { "content-type": "text/plain; version=0.0.4" } },
      )) as typeof fetch;
    expect(
      await runCli(["node", "gitamesh", "metrics", "--json"], {
        cwd: "/tmp",
        env: { GITAMESH_TOKEN: "gm_x" },
        sink: metricsSink,
        fetchImpl: metricsFetch,
      }),
    ).toBe(0);
    const parsedMetrics = JSON.parse(metricsSink.logs.join("\n"));
    expect(parsedMetrics.metrics).toEqual([
      { metric: "gitamesh_tasks_total", labels: { status: "completed" }, value: 12 },
    ]);

    // gitamesh simulate --seed 7 --scenario claim-race --json
    const simSink = createFakeSink();
    expect(
      await runCli(
        ["node", "gitamesh", "simulate", "--seed", "7", "--scenario", "claim-race", "--json"],
        { cwd: "/tmp", env: {}, sink: simSink },
      ),
    ).toBe(0);
    const simReport = JSON.parse(simSink.logs.join("\n"));
    expect(simReport.seed).toBe(7);
  });
});

