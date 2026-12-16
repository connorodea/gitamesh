import { describe, expect, it } from "vitest";
import { GitameshClient } from "../src/client.js";
import { GitameshConflictError, GitameshAuthError } from "../src/errors.js";
import { createFakeFetch } from "./support/fake-fetch.js";

const baseUrl = "http://127.0.0.1:8787";

describe("GitameshClient — successful round trips", () => {
  it("registerAgent posts snake_case fields and returns the created agent", async () => {
    const { fetchImpl, calls } = createFakeFetch({
      "POST /v1/agents": {
        status: 201,
        body: {
          agent: { agent_id: "agent_1", display_name: "worker-1", runtime: "claude-code" },
          replayed: false,
        },
      },
    });
    const client = new GitameshClient({ baseUrl, token: "gm_t", fetchImpl });

    const result = await client.registerAgent({ displayName: "worker-1", runtime: "claude-code" });

    expect(result.agent.agent_id).toBe("agent_1");
    expect(calls[0]?.body).toMatchObject({ display_name: "worker-1", runtime: "claude-code" });
    expect(calls[0]?.headers.Authorization).toBe("Bearer gm_t");
  });

  it("createTask posts snake_case fields and returns the created task", async () => {
    const { fetchImpl, calls } = createFakeFetch({
      "POST /v1/tasks": {
        status: 201,
        body: { task: { task_id: "task_1", title: "Do the thing" }, replayed: false },
      },
    });
    const client = new GitameshClient({ baseUrl, token: "gm_t", fetchImpl });

    const result = await client.createTask({ repositoryId: "repo_1", title: "Do the thing" });

    expect(result.task.task_id).toBe("task_1");
    expect(calls[0]?.body).toMatchObject({ repository_id: "repo_1", title: "Do the thing" });
  });

  it("claimTask posts camelCase fields matching the daemon's ClaimBody schema and returns attempt + fencingToken", async () => {
    const { fetchImpl, calls } = createFakeFetch({
      "POST /v1/tasks/task_1/claim": {
        body: {
          attempt: { attempt_id: "attempt_1", task_id: "task_1" },
          fencingToken: 1,
          resourceClaims: [],
          replayed: false,
        },
      },
    });
    const client = new GitameshClient({ baseUrl, token: "gm_t", fetchImpl });

    const result = await client.claimTask("task_1", {
      agentId: "agent_1",
      workspaceSessionId: "ws_1",
      requiredResources: [{ resourceType: "path", resourceKey: "src/foo.ts", mode: "write" }],
    });

    expect(result.attempt.attempt_id).toBe("attempt_1");
    expect(result.fencingToken).toBe(1);
    expect(calls[0]?.body).toEqual({
      agentId: "agent_1",
      workspaceSessionId: "ws_1",
      requiredResources: [{ resourceType: "path", resourceKey: "src/foo.ts", mode: "write" }],
    });
  });

  it("heartbeatTaskAttempt posts camelCase fields matching the daemon's HeartbeatBody schema", async () => {
    const { fetchImpl, calls } = createFakeFetch({
      "POST /v1/tasks/task_1/heartbeat": {
        body: { attempt: { attempt_id: "attempt_1" }, resourceClaims: [] },
      },
    });
    const client = new GitameshClient({ baseUrl, token: "gm_t", fetchImpl });

    await client.heartbeatTaskAttempt("task_1", { attemptId: "attempt_1", fencingToken: 1 });

    expect(calls[0]?.body).toEqual({
      attemptId: "attempt_1",
      fencingToken: 1,
      leaseDurationMs: undefined,
    });
  });

  it("completeTask posts camelCase fields and returns attempt + task", async () => {
    const { fetchImpl, calls } = createFakeFetch({
      "POST /v1/tasks/task_1/complete": {
        body: {
          attempt: { attempt_id: "attempt_1", status: "completed" },
          task: { task_id: "task_1", status: "completed" },
          result: { ok: true },
          replayed: false,
        },
      },
    });
    const client = new GitameshClient({ baseUrl, token: "gm_t", fetchImpl });

    const result = await client.completeTask("task_1", {
      attemptId: "attempt_1",
      fencingToken: 1,
      result: { ok: true },
    });

    expect(result.task.status).toBe("completed");
    expect(calls[0]?.body).toEqual({ attemptId: "attempt_1", fencingToken: 1, result: { ok: true } });
  });
});

describe("GitameshClient — typed errors", () => {
  it("throws GitameshConflictError with the problem-details body intact on a 409", async () => {
    const problem = {
      type: "https://gitamesh.dev/problems/task-already-claimed",
      title: "Task already claimed",
      status: 409,
      detail: "Task task_1 already has a live attempt and cannot be claimed again.",
      extensions: { task_id: "task_1" },
    };
    const { fetchImpl } = createFakeFetch({
      "POST /v1/tasks/task_1/claim": { status: 409, body: problem },
    });
    const client = new GitameshClient({ baseUrl, token: "gm_t", fetchImpl });

    const call = client.claimTask("task_1", { agentId: "a", workspaceSessionId: "ws" });
    await expect(call).rejects.toBeInstanceOf(GitameshConflictError);
    try {
      await client.claimTask("task_1", { agentId: "a", workspaceSessionId: "ws" });
      expect.unreachable();
    } catch (error) {
      const err = error as GitameshConflictError;
      expect(err.status).toBe(409);
      expect(err.problem).toEqual(problem);
    }
  });

  it("throws GitameshAuthError on a 401 (missing/invalid token)", async () => {
    const problem = {
      type: "https://gitamesh.dev/problems/unauthorized",
      title: "Unauthorized",
      status: 401,
      detail: "Missing or malformed Authorization: Bearer <token> header.",
    };
    const { fetchImpl } = createFakeFetch({ "GET /v1/tasks": { status: 401, body: problem } });
    const client = new GitameshClient({ baseUrl, token: null, fetchImpl });

    try {
      await client.listTasks();
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(GitameshAuthError);
      const err = error as GitameshAuthError;
      expect(err.status).toBe(401);
      expect(err.problem?.type).toContain("unauthorized");
    }
  });

  it("throws GitameshAuthError on a 403 (valid token, missing scope)", async () => {
    const problem = {
      type: "https://gitamesh.dev/problems/forbidden",
      title: "Forbidden",
      status: 403,
      detail: 'Token tok_1 lacks required scope "task:read".',
      extensions: { required_scope: "task:read" },
    };
    const { fetchImpl } = createFakeFetch({ "GET /v1/tasks": { status: 403, body: problem } });
    const client = new GitameshClient({ baseUrl, token: "gm_t", fetchImpl });

    try {
      await client.listTasks();
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(GitameshAuthError);
      expect((error as GitameshAuthError).status).toBe(403);
    }
  });
});

describe("GitameshClient — idempotency key threading", () => {
  it("sends Idempotency-Key on createTask", async () => {
    const { fetchImpl, calls } = createFakeFetch({
      "POST /v1/tasks": { status: 201, body: { task: { task_id: "t1" }, replayed: false } },
    });
    const client = new GitameshClient({ baseUrl, token: "gm_t", fetchImpl });

    await client.createTask({ repositoryId: "r1", title: "T", idempotencyKey: "key-abc" });

    expect(calls[0]?.headers["Idempotency-Key"]).toBe("key-abc");
  });

  it("sends Idempotency-Key on claimTask", async () => {
    const { fetchImpl, calls } = createFakeFetch({
      "POST /v1/tasks/t1/claim": {
        body: { attempt: { attempt_id: "a1" }, fencingToken: 1, resourceClaims: [], replayed: false },
      },
    });
    const client = new GitameshClient({ baseUrl, token: "gm_t", fetchImpl });

    await client.claimTask("t1", { agentId: "a", workspaceSessionId: "ws", idempotencyKey: "claim-key-1" });

    expect(calls[0]?.headers["Idempotency-Key"]).toBe("claim-key-1");
  });

  it("createTask replays the same task on a repeated Idempotency-Key (simulating the daemon's own replay behavior)", async () => {
    const { fetchImpl, calls } = createFakeFetch({
      "POST /v1/tasks": {
        body: { task: { task_id: "t-fixed" }, replayed: false },
      },
    });
    const client = new GitameshClient({ baseUrl, token: "gm_t", fetchImpl });

    const first = await client.createTask({ repositoryId: "r1", title: "T", idempotencyKey: "fixed-key" });
    const second = await client.createTask({ repositoryId: "r1", title: "T", idempotencyKey: "fixed-key" });

    expect(first.task.task_id).toBe(second.task.task_id);
    expect(calls).toHaveLength(2);
    expect(calls[1]?.headers["Idempotency-Key"]).toBe("fixed-key");
  });
});

describe("GitameshClient — network failure", () => {
  it("throws GitameshNetworkError when fetch itself rejects", async () => {
    const client = new GitameshClient({
      baseUrl,
      token: null,
      fetchImpl: (async () => {
        throw new TypeError("fetch failed");
      }) as typeof fetch,
    });

    await expect(client.healthz()).rejects.toMatchObject({ name: "GitameshNetworkError" });
  });

  it("does not send an Authorization header for /healthz", async () => {
    const { fetchImpl, calls } = createFakeFetch({ "GET /healthz": { body: { status: "ok" } } });
    const client = new GitameshClient({ baseUrl, token: "gm_t", fetchImpl });

    await client.healthz();

    expect(calls[0]?.headers.Authorization).toBeUndefined();
  });

  it("covers repositories, agent update/execute/abort/runtimes, task update/notes/progress/run, messages/ackAll, locks, events, and tokens", async () => {
    const { fetchImpl, calls } = createFakeFetch({
      "GET /readyz": { body: { status: "ok" } },
      "POST /v1/repositories": {
        status: 201,
        body: { repository: { repository_id: "repo_1", display_name: "gitamesh" }, replayed: false },
      },
      "GET /v1/repositories": { body: { repositories: [{ repository_id: "repo_1" }] } },
      "PATCH /v1/agents/a1": { body: { agent: { agent_id: "a1", access_mode: "full_access" } } },
      "POST /v1/agents/a1/execute": {
        status: 202,
        body: { execution: { execution_id: "ex_1", agent_id: "a1", status: "running", command: "codex" } },
      },
      "POST /v1/agents/a1/abort": { body: { aborted: true, agent_id: "a1" } },
      "GET /v1/runtimes": { body: { runtimes: [], active_executions: [] } },
      "PATCH /v1/tasks/t1": { body: { task: { task_id: "t1" }, revision: { revision_id: "rev_1" } } },
      "POST /v1/tasks/t1/notes": { status: 201, body: { note: { note_id: "n1" } } },
      "POST /v1/tasks/t1/progress": { status: 201, body: { progress: { event_id: "ev1" }, replayed: false } },
      "GET /v1/tasks/t1/progress": { body: { events: [], nextCursor: 5 } },
      "POST /v1/tasks/t1/run": {
        status: 202,
        body: { agent_id: "a1", task: { task_id: "t1" }, execution: { execution_id: "ex_2" } },
      },
      "POST /v1/messages": { status: 201, body: { message: { message_id: "m1" } } },
      "GET /v1/messages": { body: { messages: [] } },
      "POST /v1/messages/m1/ack": { body: { message: { message_id: "m1" }, already_acked: false } },
      "POST /v1/messages/ack-all": { body: { acked_count: 2, message_ids: ["m1", "m2"] } },
      "POST /v1/locks": { status: 201, body: { lock: { lock_id: "l1", holder_display_name: "w" } } },
      "GET /v1/locks": { body: { locks: [] } },
      "POST /v1/locks/l1/heartbeat": { body: { lock: { lock_id: "l1", holder_display_name: "w" } } },
      "POST /v1/locks/l1/release": { body: { lock: { lock_id: "l1", holder_display_name: "w" } } },
      "GET /v1/events": { body: { events: [], nextCursor: 10 } },
      "POST /v1/tokens": {
        status: 201,
        body: { token: { token_id: "tok_1", raw_token: "gm_raw", scopes: ["admin"], created_at: "now", expires_at: null } },
      },
      "GET /v1/tokens": { body: { tokens: [{ token_id: "tok_1" }] } },
      "POST /v1/tokens/tok_1/revoke": { body: { token_id: "tok_1", revoked: true, already_revoked: false } },
    });
    const client = new GitameshClient({ baseUrl, token: "gm_t", fetchImpl });

    expect((await client.readyz()).status).toBe("ok");
    const regRepo = await client.registerRepository({
      displayName: "gitamesh",
      gitCommonDir: "/tmp/.git",
      defaultBranch: "main",
      repositoryId: "repo_1",
    });
    expect(regRepo.repository.repository_id).toBe("repo_1");
    expect((await client.listRepositories()).repositories).toHaveLength(1);
    expect((await client.updateAgent("a1", { accessMode: "full_access" })).agent.access_mode).toBe("full_access");
    expect((await client.executeAgent("a1", { prompt: "ping", repositoryId: "repo_1" })).execution.execution_id).toBe("ex_1");
    expect((await client.abortAgent("a1", { reason: "stop" })).aborted).toBe(true);
    expect((await client.listRuntimes()).active_executions).toEqual([]);
    expect((await client.updateTask("t1", { priority: 90, branch: null })).revision?.revision_id).toBe("rev_1");
    expect((await client.addTaskNote("t1", { agentId: "a1", body: "done" })).note.note_id).toBe("n1");
    expect(
      (
        await client.reportTaskProgress("t1", {
          attemptId: "att1",
          fencingToken: 1,
          summary: "ok",
          phase: "verifying",
          idempotencyKey: "prog-k1",
        })
      ).replayed,
    ).toBe(false);
    expect((await client.listTaskProgress("t1", { since: 0 })).nextCursor).toBe(5);
    expect((await client.runTask("t1", { agentId: "a1" })).agent_id).toBe("a1");
    expect((await client.sendMessage({ from: "a1", to: "all", body: "hi", execute: true })).message.message_id).toBe("m1");
    expect((await client.listMessages({ to: "a1", unread: true })).messages).toEqual([]);
    expect((await client.ackMessage("m1", { agentId: "a1" })).already_acked).toBe(false);
    expect((await client.ackAllMessages({ agentId: "a1" })).acked_count).toBe(2);
    expect((await client.acquireLock({ agentId: "a1", repositoryId: "repo_1", paths: ["src/**"], ttlSeconds: 60 })).lock.lock_id).toBe("l1");
    expect((await client.listLocks({ repositoryId: "repo_1" })).locks).toEqual([]);
    expect((await client.heartbeatLock("l1", { agentId: "a1", ttlSeconds: 120 })).lock.lock_id).toBe("l1");
    expect((await client.releaseLock("l1", { agentId: "a1" })).lock.lock_id).toBe("l1");
    expect((await client.listEvents({ since: 0, limit: 10 })).nextCursor).toBe(10);
    expect((await client.mintToken({ scopes: ["admin"] })).token.raw_token).toBe("gm_raw");
    expect((await client.listTokens()).tokens).toHaveLength(1);
    expect((await client.revokeToken("tok_1")).revoked).toBe(true);
    expect(calls.length).toBeGreaterThanOrEqual(24);
  });
});
