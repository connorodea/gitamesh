/**
 * Contract test: the real `gitamesh` CLI against a real (in-memory) daemon.
 *
 * The CLI's own unit tests use a fake `fetch`, so they can only assert the
 * body shape the CLI author BELIEVED the daemon wants — which is how
 * `task claim` shipped sending `agent_id`/`workspace_session_id` to a
 * route whose schema requires `agentId`/`workspaceSessionId`. Here every
 * request the CLI builds goes through the daemon's actual zod schemas.
 */
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createInMemorySqliteStorage } from "@gitamesh/storage-sqlite";
import type { SqliteStorageAdapter } from "@gitamesh/storage-sqlite";
import { runCli } from "../../../packages/cli/src/cli.js";
import { buildServer, type BuiltServer } from "../src/server.js";
import { mintToken, SCOPES } from "../src/auth.js";

let storage: SqliteStorageAdapter;
let built: BuiltServer;
let cwd: string;
let rawToken: string;

/**
 * The daemon now warns on writes that name an unregistered repository, and
 * these tests assert stderr is empty — so register the ids they use.
 */
function registerTestRepositories(...ids: string[]): void {
  for (const repository_id of ids) {
    storage.saveRepository({
      repository_id,
      namespace_id: "default",
      display_name: repository_id,
      git_common_dir: `/tmp/${repository_id}/.git`,
      default_branch: "main",
      created_at: storage.now(),
      metadata: {},
    });
  }
}

beforeEach(async () => {
  storage = createInMemorySqliteStorage();
  built = buildServer({ storage, logger: false });
  rawToken = mintToken(storage, [...SCOPES]).rawToken;
  registerTestRepositories("repo-1", "repo-2");
  cwd = await fs.mkdtemp(path.join(os.tmpdir(), "gitamesh-cli-contract-"));
});

afterEach(async () => {
  await built.app.close();
  storage.close();
  await fs.rm(cwd, { recursive: true, force: true });
});

/** Routes the CLI's `fetch` calls into the daemon via `app.inject`. */
const injectFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(typeof input === "string" ? input : input.toString());
  const res = await built.app.inject({
    method: (init?.method ?? "GET") as "GET" | "POST",
    url: `${url.pathname}${url.search}`,
    headers: init?.headers as Record<string, string>,
    payload: init?.body as string | undefined,
  });
  return new Response(res.body, {
    status: res.statusCode,
    headers: { "content-type": String(res.headers["content-type"] ?? "") },
  });
}) as typeof fetch;

async function cli(...args: string[]): Promise<{ code: number; logs: string[]; errors: string[] }> {
  const logs: string[] = [];
  const errors: string[] = [];
  const code = await runCli(["node", "gitamesh", ...args], {
    cwd,
    env: { GITAMESH_TOKEN: rawToken },
    sink: { log: (line) => logs.push(line), error: (line) => errors.push(line) },
    fetchImpl: injectFetch,
  });
  return { code, logs, errors };
}

async function cliJson<T>(...args: string[]): Promise<T> {
  const result = await cli(...args, "--json");
  expect(result.errors).toEqual([]);
  expect(result.code).toBe(0);
  return JSON.parse(result.logs.join("\n")) as T;
}

interface Claimed {
  attempt: { attempt_id: string; status: string };
  fencingToken: number;
  resourceClaims: Array<{ resource_key: string; mode: string }>;
}

async function createAgentAndTask(repositoryId = "repo-1"): Promise<{ agentId: string; taskId: string }> {
  const { agent } = await cliJson<{ agent: { agent_id: string } }>(
    "agent", "register", "--display-name", "contract", "--runtime", "custom",
  );
  const { task } = await cliJson<{ task: { task_id: string } }>(
    "task", "create", "--workflow-id", "wf-1", "--repository-id", repositoryId, "--title", "t",
  );
  return { agentId: agent.agent_id, taskId: task.task_id };
}

async function claim(taskId: string, agentId: string, ...extra: string[]): Promise<Claimed> {
  return cliJson<Claimed>(
    "task", "claim", taskId, "--agent-id", agentId, "--workspace-session-id", "ws-1", ...extra,
  );
}

describe("gitamesh CLI <-> daemon request contract", () => {
  it("task claim is accepted and its resource claim is listed by `lock list`", async () => {
    const { agentId, taskId } = await createAgentAndTask();

    const claimed = await claim(taskId, agentId, "--resource", "path:write:src/app.ts");

    expect(claimed.attempt.status).toBe("running");
    expect(claimed.resourceClaims.map((c) => c.resource_key)).toEqual(["src/app.ts"]);

    const mine = await cliJson<Array<{ resource_key: string }>>(
      "lock", "list", "--claims", "--repository-id", "repo-1",
    );
    expect(mine.map((c) => c.resource_key)).toEqual(["src/app.ts"]);
    // The repository filter must actually reach the daemon (`?repositoryId=`).
    expect(
      await cliJson<unknown[]>("lock", "list", "--claims", "--repository-id", "other-repo"),
    ).toEqual([]);
  });

  it("task list --repository-id filters on the daemon side", async () => {
    await createAgentAndTask("repo-1");
    await createAgentAndTask("repo-2");

    const tasks = await cliJson<Array<{ repository_id: string }>>(
      "task", "list", "--repository-id", "repo-2",
    );
    expect(tasks.map((t) => t.repository_id)).toEqual(["repo-2"]);
  });

  it("task heartbeat and task complete are accepted with the claim's fencing token", async () => {
    const { agentId, taskId } = await createAgentAndTask();
    const { attempt, fencingToken } = await claim(taskId, agentId);
    const fence = ["--attempt-id", attempt.attempt_id, "--fencing-token", String(fencingToken)];

    expect((await cli("task", "heartbeat", taskId, ...fence)).code).toBe(0);
    const done = await cliJson<{ task: { status: string } }>("task", "complete", taskId, ...fence);
    expect(done.task.status).toBe("completed");
  });

  it("task fail is accepted", async () => {
    const { agentId, taskId } = await createAgentAndTask();
    const { attempt, fencingToken } = await claim(taskId, agentId);

    const failed = await cliJson<{ attempt: { status: string; error: string } }>(
      "task", "fail", taskId,
      "--attempt-id", attempt.attempt_id,
      "--fencing-token", String(fencingToken),
      "--error", "boom",
    );
    expect(failed.attempt.status).toBe("failed");
    expect(failed.attempt.error).toBe("boom");
  });

  it("task cancel is accepted and releases the claim", async () => {
    const { agentId, taskId } = await createAgentAndTask();
    await claim(taskId, agentId, "--resource", "path:write:src/app.ts");

    const cancelled = await cliJson<{ task: { status: string } }>("task", "cancel", taskId);
    expect(cancelled.task.status).toBe("cancelled");
    expect(await cliJson<unknown[]>("lock", "list", "--claims")).toEqual([]);
  });

  it("lock release <claimId> releases a task's resource claim", async () => {
    const { agentId, taskId } = await createAgentAndTask();
    await claim(taskId, agentId, "--resource", "path:write:src/app.ts");
    const [held] = await cliJson<Array<{ resource_claim_id: string }>>("lock", "list", "--claims");

    expect(await cliJson<{ released: boolean }>("lock", "release", held!.resource_claim_id)).toEqual({
      released: true,
    });
    expect(await cliJson<unknown[]>("lock", "list", "--claims")).toEqual([]);
  });

  it("a refused request prints the failure as line 1, then the problem's fields", async () => {
    const { agentId, taskId } = await createAgentAndTask();
    await claim(taskId, agentId);

    const second = await cli(
      "task", "claim", taskId, "--agent-id", agentId, "--workspace-session-id", "ws-2",
    );
    expect(second.code).toBe(1);
    expect(second.logs).toEqual([]);
    expect(second.errors[0]).toBe(
      `Error: POST /v1/tasks/${taskId}/claim failed (409): Task not claimable — Task ${taskId} is in status "running" and cannot be claimed.`,
    );
    expect(second.errors.slice(1)).toEqual([
      "  type: https://gitamesh.dev/problems/task-not-claimable",
      `  task_id: ${taskId}`,
      "  current_status: running",
    ]);
  });

  it("a body that fails the daemon's schema is one readable line, not a JSON dump", async () => {
    const result = await cli(
      "task", "create", "--workflow-id", "wf-1", "--repository-id", "repo-1",
      "--title", "t", "--priority", "not-a-number",
    );
    expect(result.code).toBe(1);
    expect(result.errors[0]).toMatch(/^Error: POST \/v1\/tasks failed \(400\): Invalid request body — priority: /);
    expect(result.errors.join("\n")).not.toContain("[");
  });

  it("repo register is accepted and the repository is then listed by the daemon", async () => {
    const { execFileSync } = await import("node:child_process");
    execFileSync("git", ["init", "-q", "--initial-branch=main"], { cwd });

    const { repository, replayed } = await cliJson<{
      repository: { repository_id: string; display_name: string; default_branch: string; metadata: Record<string, unknown> };
      replayed: boolean;
    }>("repo", "register", "--display-name", "contract-repo");

    expect(replayed).toBe(false);
    expect(repository.display_name).toBe("contract-repo");
    expect(repository.default_branch).toBe("main");
    // The daemon keys the repository by the CLI's local id, the same id
    // `repo status` prints and `task create --repository-id` takes.
    const status = await cliJson<{ repository_id: string }>("repo", "status");
    expect(repository.repository_id).toBe(status.repository_id);
    // beforeEach pre-registers repo-1 and repo-2; `repo list` returns all of them.
    const listed = await cliJson<Array<{ repository_id: string }>>("repo", "list");
    expect(listed.map((r) => r.repository_id).sort()).toEqual(
      ["repo-1", "repo-2", repository.repository_id].sort(),
    );
    expect(listed.find((r) => r.repository_id === repository.repository_id)).toEqual(repository);

    // Registering again is a replay, not a second repository.
    const again = await cliJson<{ replayed: boolean }>("repo", "register");
    expect(again.replayed).toBe(true);
    expect(storage.listRepositories()).toHaveLength(3);
  });

  it("repo list prints a table of registered repositories", async () => {
    const result = await cli("repo", "list");
    expect(result.code).toBe(0);
    expect(result.errors).toEqual([]);
    expect(result.logs[0]).toMatch(/^repository_id\s+display_name\s+default_branch\s+created_at\s+git_common_dir/);
    expect(result.logs.join("\n")).toContain("/tmp/repo-2/.git");
  });

  it("a write naming an unregistered repository succeeds and warns on stderr", async () => {
    const { agent } = await cliJson<{ agent: { agent_id: string } }>(
      "agent", "register", "--display-name", "warned", "--runtime", "custom",
    );
    const result = await cli(
      "msg", "send", "--from", agent.agent_id, "--to", "all", "--body", "hi",
      "--repository-id", "repo-typo", "--json",
    );
    expect(result.code).toBe(0);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toMatch(/^warning: Stored, but no repository is registered with id repo-typo/);
    expect(result.errors[0]).toContain("gitamesh repo register");
    const body = JSON.parse(result.logs.join("\n"));
    expect(body.message.repository_id).toBe("repo-typo");
    expect(body.warnings[0].code).toBe("repository-not-registered");
  });

  it("agent heartbeat is accepted", async () => {
    const { agentId } = await createAgentAndTask();

    const beat = await cliJson<{ agent: { status: string } }>("agent", "heartbeat", agentId);
    expect(beat.agent.status).toBe("online");
  });

  it("agent mode, drain, resume, abort, and runtimes round-trip against the real daemon", async () => {
    const { agentId } = await createAgentAndTask();
    await cliJson("agent", "heartbeat", agentId);

    const modeRes = await cliJson<{ agent: { access_mode: string } }>(
      "agent", "mode", agentId, "full_access",
    );
    expect(modeRes.agent.access_mode).toBe("full_access");

    const drainRes = await cliJson<{ agent: { status: string } }>("agent", "drain", agentId);
    expect(drainRes.agent.status).toBe("draining");

    const resumeRes = await cliJson<{ agent: { status: string } }>("agent", "resume", agentId);
    expect(resumeRes.agent.status).toBe("online");

    const abortRes = await cliJson<{ aborted: boolean; agent_id: string }>("agent", "abort", agentId);
    expect(abortRes).toEqual({ aborted: false, agent_id: agentId });

    const runtimesRes = await cliJson<{ runtimes: Array<{ runtime: string }> }>("agent", "runtimes");
    expect(runtimesRes.runtimes.map((r) => r.runtime)).toEqual(
      expect.arrayContaining(["claude-code", "codex", "gemini", "antigravity"]),
    );
  });

  it("agent register --metadata, steer, and task run execute end-to-end", async () => {
    const { agent } = await cliJson<{ agent: { agent_id: string; access_mode: string } }>(
      "agent",
      "register",
      "--display-name",
      "cli-echo-agent",
      "--runtime",
      "custom",
      "--access-mode",
      "full_access",
      "--metadata",
      JSON.stringify({
        binary_path: "/bin/echo",
        args: ["cli-exec:"],
        raw_prompt: true,
      }),
    );
    expect(agent.access_mode).toBe("full_access");

    const steered = await cliJson<{ execution: { status: string; output: string } }>(
      "steer",
      agent.agent_id,
      "hello from cli steer",
    );
    expect(steered.execution.status).toBe("completed");
    expect(steered.execution.output).toContain("cli-exec: hello from cli steer");

    const { task } = await cliJson<{ task: { task_id: string } }>(
      "task",
      "create",
      "--workflow-id",
      "wf-1",
      "--repository-id",
      "repo-1",
      "--title",
      "CLI task run test",
    );
    const ran = await cliJson<{ task: { status: string }; execution: { status: string } }>(
      "task",
      "run",
      task.task_id,
      "--agent-id",
      agent.agent_id,
    );
    expect(ran.execution.status).toBe("completed");
    expect(ran.task.status).toBe("completed");
  });

  it("events list and msg list --limit round-trip against the real daemon", async () => {
    const { agentId } = await createAgentAndTask();
    await cliJson(
      "msg",
      "send",
      "--from",
      agentId,
      "--to",
      "all",
      "--repository-id",
      "repo-1",
      "--body",
      "first message",
    );
    await cliJson(
      "msg",
      "send",
      "--from",
      agentId,
      "--to",
      "all",
      "--repository-id",
      "repo-1",
      "--body",
      "second message",
    );

    const msgs = await cliJson<Array<{ body: string }>>(
      "msg",
      "list",
      "--repository-id",
      "repo-1",
      "--limit",
      "1",
    );
    expect(msgs).toHaveLength(1);
    expect(msgs[0]?.body).toBe("second message");

    const evs = await cliJson<{ events: Array<{ event_type: string }>; nextCursor: number }>(
      "events",
      "list",
      "--since",
      "0",
      "--limit",
      "20",
      "--repository-id",
      "repo-1",
    );
    expect(evs.events.map((e) => e.event_type)).toContain("message.sent");
    expect(evs.nextCursor).toBeGreaterThan(0);

    const workflows = await cliJson<Array<{ workflow_id: string; total_tasks: number }>>(
      "workflow",
      "list",
      "--repository-id",
      "repo-1",
    );
    expect(workflows).toEqual([
      expect.objectContaining({ workflow_id: "wf-1", total_tasks: 1 }),
    ]);

    const wfDetail = await cliJson<{
      workflow: { workflow_id: string; total_tasks: number };
      tasks: Array<{ title: string }>;
    }>("workflow", "get", "wf-1", "--repository-id", "repo-1");
    expect(wfDetail.workflow.workflow_id).toBe("wf-1");
    expect(wfDetail.tasks).toHaveLength(1);

    const agentDetail = await cliJson<{ agent: { agent_id: string; display_name: string } }>(
      "agent",
      "get",
      agentId,
    );
    expect(agentDetail.agent.agent_id).toBe(agentId);

    storage.saveRepository({
      repository_id: "repo-1",
      namespace_id: "default",
      display_name: "contract-repo",
      git_common_dir: "/tmp/contract-repo/.git",
      default_branch: "main",
      metadata: {},
      created_at: storage.now(),
      updated_at: storage.now(),
    });
    const repoDetail = await cliJson<{
      repository: { repository_id: string; display_name: string };
      tasks: Array<{ task_id: string }>;
    }>("repo", "get", "contract-repo");
    expect(repoDetail.repository.repository_id).toBe("repo-1");
    expect(repoDetail.tasks).toHaveLength(1);
  });

  it("replays idempotent CLI mutations, batch-acks unread messages, supports custom claim leases & cancel reasons, and exposes claim list/release", async () => {
    const firstAgent = await cliJson<{ agent: { agent_id: string }; replayed: boolean }>(
      "agent",
      "register",
      "--display-name",
      "idem-worker",
      "--runtime",
      "codex",
      "--idempotency-key",
      "cli-idem-agent-99",
    );
    const replayAgent = await cliJson<{ agent: { agent_id: string }; replayed: boolean }>(
      "agent",
      "register",
      "--display-name",
      "idem-worker",
      "--runtime",
      "codex",
      "--idempotency-key",
      "cli-idem-agent-99",
    );
    expect(firstAgent.replayed).toBe(false);
    expect(replayAgent.replayed).toBe(true);
    expect(replayAgent.agent.agent_id).toBe(firstAgent.agent.agent_id);

    const peer = await cliJson<{ agent: { agent_id: string } }>(
      "agent",
      "register",
      "--display-name",
      "peer-sender",
      "--runtime",
      "claude-code",
    );

    const createdTask = await cliJson<{ task: { task_id: string; workflow_id: string }; replayed: boolean }>(
      "task",
      "create",
      "--repository-id",
      "repo-1",
      "--title",
      "Idempotent default-wf task",
      "--idempotency-key",
      "cli-idem-task-99",
    );
    const replayedTask = await cliJson<{ task: { task_id: string }; replayed: boolean }>(
      "task",
      "create",
      "--repository-id",
      "repo-1",
      "--title",
      "Idempotent default-wf task",
      "--idempotency-key",
      "cli-idem-task-99",
    );
    expect(createdTask.task.workflow_id).toBe("wf_default");
    expect(replayedTask.replayed).toBe(true);
    expect(replayedTask.task.task_id).toBe(createdTask.task.task_id);

    // Claim without --workspace-session-id (auto-defaults to ws_<agentId>) + custom lease + resource
    const claimed = await cliJson<{
      attempt: { attempt_id: string; workspace_session_id: string };
      fencingToken: number;
      replayed: boolean;
    }>(
      "task",
      "claim",
      createdTask.task.task_id,
      "--agent-id",
      firstAgent.agent.agent_id,
      "--lease-duration-ms",
      "180000",
      "--resource",
      "path:write:src/idem.ts",
      "--idempotency-key",
      "cli-idem-claim-99",
    );
    expect(claimed.attempt.workspace_session_id).toBe(`ws_${firstAgent.agent.agent_id}`);

    const claims = await cliJson<Array<{ resource_claim_id: string }>>("claim", "list", "--repository-id", "repo-1");
    expect(claims).toHaveLength(1);
    const released = await cliJson<{ released: boolean }>("claim", "release", claims[0]!.resource_claim_id);
    expect(released.released).toBe(true);

    // Progress idempotency via HTTP header
    const p1 = await cliJson<{ replayed: boolean }>(
      "task",
      "progress",
      createdTask.task.task_id,
      "--attempt-id",
      claimed.attempt.attempt_id,
      "--fencing-token",
      String(claimed.fencingToken),
      "--summary",
      "checkpoint 1",
      "--phase",
      "working",
      "--idempotency-key",
      "cli-idem-prog-99",
    );
    const p2 = await cliJson<{ replayed: boolean }>(
      "task",
      "progress",
      createdTask.task.task_id,
      "--attempt-id",
      claimed.attempt.attempt_id,
      "--fencing-token",
      String(claimed.fencingToken),
      "--summary",
      "checkpoint 1",
      "--phase",
      "working",
      "--idempotency-key",
      "cli-idem-prog-99",
    );
    expect(p1.replayed).toBe(false);
    expect(p2.replayed).toBe(true);

    // Cancel with reason records payload.reason
    await cliJson(
      "task",
      "cancel",
      createdTask.task.task_id,
      "--reason",
      "superseded by v2",
    );
    const evs = await cliJson<{ events: Array<{ event_type: string; payload: Record<string, unknown> }> }>(
      "events",
      "list",
      "--repository-id",
      "repo-1",
    );
    const cancelEv = evs.events.find((e) => e.event_type === "task.cancelled");
    expect(cancelEv?.payload).toEqual({ reason: "superseded by v2" });

    // Batch message ack-all
    await cliJson("msg", "send", "--from", peer.agent.agent_id, "--to", firstAgent.agent.agent_id, "--body", "m1");
    await cliJson("msg", "send", "--from", peer.agent.agent_id, "--to", "all", "--body", "m2");
    const batchAck = await cliJson<{ acked_count: number }>(
      "msg",
      "ack",
      "--all",
      "--agent-id",
      firstAgent.agent.agent_id,
    );
    expect(batchAck.acked_count).toBe(2);
    const unreadAfter = await cliJson<unknown[]>(
      "msg",
      "list",
      "--to",
      firstAgent.agent.agent_id,
      "--unread",
    );
    expect(unreadAfter).toEqual([]);
  });

  it("supports token mint/list/revoke lifecycle, metrics --json, status git_common_dir reconciliation, and live WebSocket events watch", async () => {
    // 1. Token mint -> authenticate with minted token -> revoke -> rejected with 401
    const minted = await cliJson<{
      token: { token_id: string; raw_token: string; scopes: string[] };
    }>("token", "mint", "--scope", "task:read", "--scope", "events:read");
    expect(minted.token.raw_token).toMatch(/^gm_/);
    expect(minted.token.scopes).toEqual(["task:read", "events:read"]);

    const listedTokens = await cliJson<
      Array<{ token_id: string; scopes: string[]; revoked_at: string | null; token_hash?: unknown }>
    >("token", "list");
    const found = listedTokens.find((t) => t.token_id === minted.token.token_id);
    expect(found).toBeDefined();
    expect(found?.token_hash).toBeUndefined();

    // Scoped token can read tasks, cannot mint admin tokens
    const scopedReadLogs: string[] = [];
    const scopedReadCode = await runCli(["node", "gitamesh", "task", "list", "--json"], {
      cwd,
      env: { GITAMESH_TOKEN: minted.token.raw_token },
      sink: { log: (l) => scopedReadLogs.push(l), error: () => {} },
      fetchImpl: injectFetch,
    });
    expect(scopedReadCode).toBe(0);

    const forbiddenMintCode = await runCli(["node", "gitamesh", "token", "list"], {
      cwd,
      env: { GITAMESH_TOKEN: minted.token.raw_token },
      sink: { log: () => {}, error: () => {} },
      fetchImpl: injectFetch,
    });
    expect(forbiddenMintCode).toBe(1);

    const revoked = await cliJson<{ revoked: boolean; already_revoked: boolean }>(
      "token",
      "revoke",
      minted.token.token_id,
    );
    expect(revoked).toMatchObject({ revoked: true, already_revoked: false });

    const afterRevokeCode = await runCli(["node", "gitamesh", "task", "list"], {
      cwd,
      env: { GITAMESH_TOKEN: minted.token.raw_token },
      sink: { log: () => {}, error: () => {} },
      fetchImpl: injectFetch,
    });
    expect(afterRevokeCode).toBe(1);

    // 2. Prometheus metrics via CLI
    const metricsRes = await cliJson<{
      metrics: Array<{ metric: string; labels: Record<string, string>; value: number }>;
      raw: string;
    }>("metrics", "--json");
    expect(metricsRes.raw).toContain("gitamesh_tasks_total");
    expect(metricsRes.metrics.length).toBeGreaterThan(0);

    // 3. Status reconciles local git_common_dir to daemon's registered repository_id
    const { execFileSync } = await import("node:child_process");
    execFileSync("git", ["init", "-q", "--initial-branch=main"], { cwd });
    const realGitDir = await fs.realpath(path.join(cwd, ".git"));
    storage.saveRepository({
      repository_id: "repo_canonical_named",
      namespace_id: "default",
      display_name: "canonical-repo",
      git_common_dir: realGitDir,
      default_branch: "main",
      created_at: storage.now(),
      metadata: {},
    });
    await cliJson(
      "task",
      "create",
      "--repository-id",
      "repo_canonical_named",
      "--title",
      "Visible via git_common_dir reconciliation",
    );
    const statusReport = await cliJson<{
      repository_id: string;
      tasks: Array<{ title: string }>;
    }>("status");
    expect(statusReport.repository_id).toBe("repo_canonical_named");
    expect(statusReport.tasks.map((t) => t.title)).toContain(
      "Visible via git_common_dir reconciliation",
    );

    // 4. Live WebSocket `gitamesh events watch` over ephemeral loopback port
    const addr = await built.app.listen({ host: "127.0.0.1", port: 0 });
    const watchLogs: string[] = [];
    const watchErrors: string[] = [];
    const watchCode = await runCli(
      [
        "node",
        "gitamesh",
        "events",
        "watch",
        "--since",
        "0",
        "--max-events",
        "2",
        "--timeout-ms",
        "4000",
        "--json",
      ],
      {
        cwd,
        env: { GITAMESH_URL: addr, GITAMESH_TOKEN: rawToken },
        sink: { log: (l) => watchLogs.push(l), error: (e) => watchErrors.push(e) },
      },
    );
    expect(watchErrors).toEqual([]);
    expect(watchCode).toBe(0);
    expect(watchLogs).toHaveLength(2);
    expect(JSON.parse(watchLogs[0]!).cursor).toBeGreaterThan(0);
  });
});
