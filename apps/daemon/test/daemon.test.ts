import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { createInMemorySqliteStorage } from "@gitamesh/storage-sqlite";
import type { SqliteStorageAdapter } from "@gitamesh/storage-sqlite";
import { buildServer, type BuiltServer } from "../src/server.js";
import { mintToken, type Scope } from "../src/auth.js";

let storage: SqliteStorageAdapter;
let built: BuiltServer;

function auth(rawToken: string) {
  return { authorization: `Bearer ${rawToken}` };
}

function token(scopes: Scope[]): string {
  return mintToken(storage, scopes).rawToken;
}

beforeEach(() => {
  storage = createInMemorySqliteStorage();
  built = buildServer({ storage, logger: false });
});

afterEach(async () => {
  await built.app.close();
  storage.close();
});

describe("health endpoints require no auth", () => {
  it("GET /healthz returns ok with no Authorization header", async () => {
    const res = await built.app.inject({ method: "GET", url: "/healthz" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "ok" });
  });

  it("GET /readyz returns ok (storage reachable)", async () => {
    const res = await built.app.inject({ method: "GET", url: "/readyz" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "ok" });
  });

  it("answers CORS preflight OPTIONS and sets Access-Control-Allow-Origin on responses", async () => {
    const preflight = await built.app.inject({
      method: "OPTIONS",
      url: "/v1/messages",
    });
    expect(preflight.statusCode).toBe(204);
    expect(preflight.headers["access-control-allow-origin"]).toBe("*");
    expect(preflight.headers["access-control-allow-methods"]).toContain("POST");
  });
});

describe("auth", () => {
  it("401s a protected route with no Authorization header", async () => {
    const res = await built.app.inject({ method: "GET", url: "/v1/tasks" });
    expect(res.statusCode).toBe(401);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.json().type).toContain("unauthorized");
  });

  it("403s when the token lacks the required scope", async () => {
    const readOnly = token(["events:read"]);
    const res = await built.app.inject({
      method: "GET",
      url: "/v1/tasks",
      headers: auth(readOnly),
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().type).toContain("forbidden");
  });

  it("an admin-scoped token satisfies any scope check", async () => {
    const admin = token(["admin"]);
    const res = await built.app.inject({
      method: "GET",
      url: "/v1/tasks",
      headers: auth(admin),
    });
    expect(res.statusCode).toBe(200);
  });
});

describe("full task lifecycle round trip", () => {
  it("register agent -> create task -> claim -> heartbeat -> complete -> GET shows completed", async () => {
    const admin = token(["admin"]);

    const agentRes = await built.app.inject({
      method: "POST",
      url: "/v1/agents",
      headers: auth(admin),
      payload: {
        display_name: "test-agent",
        runtime: "custom",
        access_mode: "full_access",
      },
    });
    expect(agentRes.statusCode).toBe(201);
    expect(agentRes.json().agent.access_mode).toBe("full_access");
    const agentId = agentRes.json().agent.agent_id as string;

    const listAgentsRes = await built.app.inject({
      method: "GET",
      url: "/v1/agents",
      headers: auth(admin),
    });
    expect(listAgentsRes.statusCode).toBe(200);
    expect(listAgentsRes.json().agents[0].access_mode).toBe("full_access");

    const patchAgentRes = await built.app.inject({
      method: "PATCH",
      url: `/v1/agents/${agentId}`,
      headers: auth(admin),
      payload: {
        access_mode: "plan",
        status: "online",
      },
    });
    expect(patchAgentRes.statusCode).toBe(200);
    expect(patchAgentRes.json().agent.access_mode).toBe("plan");
    expect(patchAgentRes.json().agent.status).toBe("online");

    const taskRes = await built.app.inject({
      method: "POST",
      url: "/v1/tasks",
      headers: auth(admin),
      payload: {
        repository_id: "repo_1",
        title: "Do the thing",
      },
    });
    expect(taskRes.statusCode).toBe(201);
    const taskId = taskRes.json().task.task_id as string;

    const claimRes = await built.app.inject({
      method: "POST",
      url: `/v1/tasks/${taskId}/claim`,
      headers: auth(admin),
      payload: { agentId, workspaceSessionId: "ws_1", requiredResources: [] },
    });
    expect(claimRes.statusCode).toBe(200);
    const { attempt, fencingToken } = claimRes.json();

    const heartbeatRes = await built.app.inject({
      method: "POST",
      url: `/v1/tasks/${taskId}/heartbeat`,
      headers: auth(admin),
      payload: { attemptId: attempt.attempt_id, fencingToken },
    });
    expect(heartbeatRes.statusCode).toBe(200);

    const completeRes = await built.app.inject({
      method: "POST",
      url: `/v1/tasks/${taskId}/complete`,
      headers: auth(admin),
      payload: { attemptId: attempt.attempt_id, fencingToken, result: { ok: true } },
    });
    expect(completeRes.statusCode).toBe(200);

    const getRes = await built.app.inject({
      method: "GET",
      url: `/v1/tasks/${taskId}`,
      headers: auth(admin),
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.json().task.status).toBe("completed");
  });
});

describe("claim race", () => {
  it("exactly one of two concurrent claims on the same task succeeds", async () => {
    const admin = token(["admin"]);
    const taskRes = await built.app.inject({
      method: "POST",
      url: "/v1/tasks",
      headers: auth(admin),
      payload: { repository_id: "repo_race", title: "Race me" },
    });
    const taskId = taskRes.json().task.task_id as string;

    const [r1, r2] = await Promise.all([
      built.app.inject({
        method: "POST",
        url: `/v1/tasks/${taskId}/claim`,
        headers: auth(admin),
        payload: { agentId: "agent-a", workspaceSessionId: "ws-a", requiredResources: [] },
      }),
      built.app.inject({
        method: "POST",
        url: `/v1/tasks/${taskId}/claim`,
        headers: auth(admin),
        payload: { agentId: "agent-b", workspaceSessionId: "ws-b", requiredResources: [] },
      }),
    ]);

    const codes = [r1.statusCode, r2.statusCode].sort();
    expect(codes).toEqual([200, 409]);
    const conflictRes = r1.statusCode === 409 ? r1 : r2;
    expect(conflictRes.headers["content-type"]).toContain("application/problem+json");
    const body = conflictRes.json();
    expect(body.status).toBe(409);
    expect(
      ["task-already-claimed", "task-not-claimable"].some((t) => body.type.includes(t)),
    ).toBe(true);
  });
});

describe("idempotency", () => {
  it("the same Idempotency-Key on two POST /v1/tasks calls returns the same task, no duplicate row", async () => {
    const admin = token(["admin"]);
    const payload = { repository_id: "repo_idem", title: "Idempotent task" };
    const headers = { ...auth(admin), "idempotency-key": "fixed-key-1" };

    const first = await built.app.inject({
      method: "POST",
      url: "/v1/tasks",
      headers,
      payload,
    });
    const second = await built.app.inject({
      method: "POST",
      url: "/v1/tasks",
      headers,
      payload,
    });

    expect(first.json().task.task_id).toBe(second.json().task.task_id);
    expect(second.json().replayed).toBe(true);

    const listRes = await built.app.inject({
      method: "GET",
      url: "/v1/tasks?repositoryId=repo_idem",
      headers: auth(admin),
    });
    expect(listRes.json().tasks).toHaveLength(1);
  });

  it("the same Idempotency-Key on two claim calls replays the same attempt", async () => {
    const admin = token(["admin"]);
    const taskRes = await built.app.inject({
      method: "POST",
      url: "/v1/tasks",
      headers: auth(admin),
      payload: { repository_id: "repo_idem2", title: "T" },
    });
    const taskId = taskRes.json().task.task_id as string;
    const headers = { ...auth(admin), "idempotency-key": "claim-key-1" };
    const claimPayload = { agentId: "agent-a", workspaceSessionId: "ws-a", requiredResources: [] };

    const first = await built.app.inject({
      method: "POST",
      url: `/v1/tasks/${taskId}/claim`,
      headers,
      payload: claimPayload,
    });
    const second = await built.app.inject({
      method: "POST",
      url: `/v1/tasks/${taskId}/claim`,
      headers,
      payload: claimPayload,
    });

    expect(first.json().attempt.attempt_id).toBe(second.json().attempt.attempt_id);
    expect(second.json().replayed).toBe(true);
  });
});

describe("GET /metrics", () => {
  it("returns valid Prometheus text with a task-count-by-state line", async () => {
    const admin = token(["admin"]);
    await built.app.inject({
      method: "POST",
      url: "/v1/tasks",
      headers: auth(admin),
      payload: { repository_id: "repo_metrics", title: "M" },
    });

    const res = await built.app.inject({ method: "GET", url: "/metrics", headers: auth(admin) });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/plain");
    expect(res.body).toContain("# HELP gitamesh_tasks_total");
    expect(res.body).toContain("# TYPE gitamesh_tasks_total gauge");
    expect(res.body).toMatch(/gitamesh_tasks_total\{status="pending"\} \d+/);
  });
});

describe("WebSocket event stream", () => {
  it("streams task lifecycle events live, then replays with no gaps on reconnect", async () => {
    await built.app.ready();
    const admin = token(["admin"]);

    const ws = await built.app.injectWS("/v1/events/stream?since=0", {
      headers: auth(admin),
    });
    const received: { event_type: string; cursor: number }[] = [];
    ws.on("message", (data: Buffer | string) => {
      received.push(JSON.parse(data.toString()));
    });

    // Drive activity over Fastify inject while the WebSocket is connected.
    const taskRes = await built.app.inject({
      method: "POST",
      url: "/v1/tasks",
      headers: auth(admin),
      payload: { repository_id: "repo_ws", title: "WS task" },
    });
    const taskId = taskRes.json().task.task_id as string;

    const claimRes = await built.app.inject({
      method: "POST",
      url: `/v1/tasks/${taskId}/claim`,
      headers: auth(admin),
      payload: { agentId: "agent-ws", workspaceSessionId: "ws-ws", requiredResources: [] },
    });
    const { attempt, fencingToken } = claimRes.json();

    await built.app.inject({
      method: "POST",
      url: `/v1/tasks/${taskId}/complete`,
      headers: auth(admin),
      payload: { attemptId: attempt.attempt_id, fencingToken },
    });

    // Give the broadcaster a tick to deliver everything over the socket.
    await new Promise((resolve) => setTimeout(resolve, 150));

    const eventTypes = received.map((e) => e.event_type);
    expect(eventTypes).toContain("task.created");
    expect(eventTypes).toContain("task.claimed");
    expect(eventTypes).toContain("attempt.completed");
    // Order preserved: created before claimed before completed.
    expect(eventTypes.indexOf("task.created")).toBeLessThan(eventTypes.indexOf("task.claimed"));
    expect(eventTypes.indexOf("task.claimed")).toBeLessThan(eventTypes.indexOf("attempt.completed"));

    const lastCursor = received[received.length - 1]!.cursor;
    ws.terminate();
    await new Promise((resolve) => setTimeout(resolve, 50));

    // Reconnect from the last cursor we saw and generate one more event.
    const ws2 = await built.app.injectWS(`/v1/events/stream?since=${lastCursor}`, {
      headers: auth(admin),
    });
    const received2: { event_type: string }[] = [];
    ws2.on("message", (data: Buffer | string) => {
      received2.push(JSON.parse(data.toString()));
    });

    await built.app.inject({
      method: "POST",
      url: "/v1/tasks",
      headers: auth(admin),
      payload: { repository_id: "repo_ws", title: "second task" },
    });

    await new Promise((resolve) => setTimeout(resolve, 150));

    // Nothing before `lastCursor` was skipped: the only thing that
    // happened after reconnect is the second task's creation, and it must
    // show up.
    expect(received2.map((e) => e.event_type)).toContain("task.created");

    ws2.terminate();
  });
});

describe("agent runner & runtimes endpoints", () => {
  it("GET /v1/runtimes lists discovered CLI runtimes and active_executions", async () => {
    const admin = token(["admin"]);
    const res = await built.app.inject({
      method: "GET",
      url: "/v1/runtimes",
      headers: auth(admin),
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(Array.isArray(body.runtimes)).toBe(true);
    expect(Array.isArray(body.active_executions)).toBe(true);
    const runtimeNames = body.runtimes.map((r: { runtime: string }) => r.runtime);
    expect(runtimeNames).toEqual(
      expect.arrayContaining(["claude-code", "codex", "gemini", "antigravity"]),
    );
  });

  it("POST /v1/agents/:agentId/abort returns aborted: false when no active subprocess is running", async () => {
    const admin = token(["admin"]);
    const agentRes = await built.app.inject({
      method: "POST",
      url: "/v1/agents",
      headers: auth(admin),
      payload: {
        display_name: "abort-test-agent",
        runtime: "claude-code",
        access_mode: "default",
      },
    });
    const agentId = agentRes.json().agent.agent_id as string;

    const abortRes = await built.app.inject({
      method: "POST",
      url: `/v1/agents/${agentId}/abort`,
      headers: auth(admin),
      payload: { reason: "unit test abort" },
    });
    expect(abortRes.statusCode).toBe(200);
    expect(abortRes.json()).toEqual({ aborted: false, agent_id: agentId });
  });

  it("POST /v1/agents/:agentId/execute and POST /v1/tasks/:taskId/run execute custom agent binary_path and record reply messages", async () => {
    const admin = token(["admin"]);
    const agentRes = await built.app.inject({
      method: "POST",
      url: "/v1/agents",
      headers: auth(admin),
      payload: {
        display_name: "echo-worker",
        runtime: "custom",
        access_mode: "auto_edit",
        metadata: {
          binary_path: "/bin/echo",
          args: ["ack:"],
          raw_prompt: true,
        },
      },
    });
    expect(agentRes.statusCode).toBe(201);
    const agentId = agentRes.json().agent.agent_id as string;

    const execRes = await built.app.inject({
      method: "POST",
      url: `/v1/agents/${agentId}/execute`,
      headers: auth(admin),
      payload: {
        prompt: "verify custom binary execution",
        wait: true,
      },
    });
    expect(execRes.statusCode).toBe(200);
    const execBody = execRes.json();
    expect(execBody.execution.status).toBe("completed");
    expect(execBody.execution.output).toContain("ack: verify custom binary execution");
    expect(typeof execBody.execution.reply_message_id).toBe("string");

    const taskRes = await built.app.inject({
      method: "POST",
      url: "/v1/tasks",
      headers: auth(admin),
      payload: {
        repository_id: "repo_custom_exec",
        title: "Run automated task via custom binary",
        priority: 90,
      },
    });
    expect(taskRes.statusCode).toBe(201);
    const taskId = taskRes.json().task.task_id as string;

    const runRes = await built.app.inject({
      method: "POST",
      url: `/v1/tasks/${taskId}/run`,
      headers: auth(admin),
      payload: {
        agent_id: agentId,
        prompt: "complete task_run_test",
        wait: true,
      },
    });
    expect(runRes.statusCode).toBe(200);
    const runBody = runRes.json();
    expect(runBody.execution.status).toBe("completed");
    expect(runBody.task.status).toBe("completed");
  });

  it("POST /v1/tasks/:taskId/cancel cascades to pending children and dead-letters dependents, and validates API boundaries", async () => {
    const admin = token(["admin"]);
    const agentId = (
      await built.app.inject({
        method: "POST",
        url: "/v1/agents",
        headers: auth(admin),
        payload: { display_name: "boundary-worker", runtime: "claude-code" },
      })
    ).json().agent.agent_id as string;

    const parentId = (
      await built.app.inject({
        method: "POST",
        url: "/v1/tasks",
        headers: auth(admin),
        payload: { repository_id: "repo_cascade", title: "Parent" },
      })
    ).json().task.task_id as string;

    const childId = (
      await built.app.inject({
        method: "POST",
        url: "/v1/tasks",
        headers: auth(admin),
        payload: { repository_id: "repo_cascade", parent_task_id: parentId, title: "Child" },
      })
    ).json().task.task_id as string;

    const depId = (
      await built.app.inject({
        method: "POST",
        url: "/v1/tasks",
        headers: auth(admin),
        payload: { repository_id: "repo_cascade", dependencies: [parentId], title: "Dependent" },
      })
    ).json().task.task_id as string;

    const otherId = (
      await built.app.inject({
        method: "POST",
        url: "/v1/tasks",
        headers: auth(admin),
        payload: { repository_id: "repo_cascade", title: "Other" },
      })
    ).json().task.task_id as string;

    // Cross-task attempt mismatch on /complete -> 409
    const claimed = (
      await built.app.inject({
        method: "POST",
        url: `/v1/tasks/${otherId}/claim`,
        headers: auth(admin),
        payload: { agentId, workspaceSessionId: "ws_1" },
      })
    ).json();
    const mismatchRes = await built.app.inject({
      method: "POST",
      url: `/v1/tasks/${parentId}/complete`,
      headers: auth(admin),
      payload: {
        attemptId: claimed.attempt.attempt_id,
        fencingToken: claimed.attempt.fencing_token,
      },
    });
    expect(mismatchRes.statusCode).toBe(409);

    // Cancel parent -> child cancelled & dependent dead_letter
    const cancelRes = await built.app.inject({
      method: "POST",
      url: `/v1/tasks/${parentId}/cancel`,
      headers: auth(admin),
    });
    expect(cancelRes.statusCode).toBe(200);
    expect(cancelRes.json().task.status).toBe("cancelled");
    expect(storage.getTask(childId)?.status).toBe("cancelled");
    expect(storage.getTask(depId)?.status).toBe("dead_letter");

    // GET /v1/events invalid query -> 400
    const badEv = await built.app.inject({
      method: "GET",
      url: "/v1/events?since=notanumber",
      headers: auth(admin),
    });
    expect(badEv.statusCode).toBe(400);

    // POST /v1/agents/:id/execute unknown agent -> 404
    const ghostExec = await built.app.inject({
      method: "POST",
      url: "/v1/agents/agent_ghost/execute",
      headers: auth(admin),
      payload: { prompt: "hi" },
    });
    expect(ghostExec.statusCode).toBe(404);

    // Unknown route -> RFC 9457 404 with ?token= redacted
    const notFound = await built.app.inject({
      method: "GET",
      url: "/v1/does-not-exist?token=super_secret_raw_token",
    });
    expect(notFound.statusCode).toBe(404);
    expect(notFound.headers["content-type"]).toContain("application/problem+json");
    expect(notFound.body).not.toContain("super_secret_raw_token");
    expect(notFound.body).toContain("[REDACTED]");
  });

  it("enforces admin scope on custom binary_path, strips daemon secrets from child env, sweeps stale agents, and supports quorum_count", async () => {
    const admin = token(["admin"]);
    const nonAdmin = token(["agent:register", "task:claim", "task:create", "task:read"]);

    // 1. Non-admin cannot register or patch custom binary_path / command -> 403
    const forbiddenReg = await built.app.inject({
      method: "POST",
      url: "/v1/agents",
      headers: auth(nonAdmin),
      payload: {
        display_name: "rogue-worker",
        runtime: "claude-code",
        metadata: { binary_path: "/bin/sh" },
      },
    });
    expect(forbiddenReg.statusCode).toBe(403);

    const normalReg = await built.app.inject({
      method: "POST",
      url: "/v1/agents",
      headers: auth(nonAdmin),
      payload: {
        display_name: "normal-worker",
        runtime: "claude-code",
      },
    });
    expect(normalReg.statusCode).toBe(201);
    const normalAgentId = normalReg.json().agent.agent_id as string;

    const forbiddenPatch = await built.app.inject({
      method: "PATCH",
      url: `/v1/agents/${normalAgentId}`,
      headers: auth(nonAdmin),
      payload: {
        metadata: { command: "/bin/sh" },
      },
    });
    expect(forbiddenPatch.statusCode).toBe(403);

    // 2. Admin registers env-dumper agent; AgentRunner strips daemon DB/Redis/token secrets
    const prevPg = process.env.GITAMESH_POSTGRES_URL;
    const prevRedis = process.env.GITAMESH_REDIS_URL;
    const prevTokFile = process.env.GITAMESH_TOKEN_FILE;
    process.env.GITAMESH_POSTGRES_URL = "postgres://secret_user:secret_pw@localhost:5432/db";
    process.env.GITAMESH_REDIS_URL = "redis://:secret_redis_pw@localhost:6379";
    process.env.GITAMESH_TOKEN_FILE = "/tmp/secret-daemon.token";
    try {
      const envAgentRes = await built.app.inject({
        method: "POST",
        url: "/v1/agents",
        headers: auth(admin),
        payload: {
          display_name: "env-inspector",
          runtime: "custom",
          metadata: {
            binary_path: "/usr/bin/env",
            args: [],
            raw_prompt: true,
          },
        },
      });
      expect(envAgentRes.statusCode).toBe(201);
      const envAgentId = envAgentRes.json().agent.agent_id as string;

      const execRes = await built.app.inject({
        method: "POST",
        url: `/v1/agents/${envAgentId}/execute`,
        headers: auth(admin),
        payload: { prompt: "IGNORED_ARG=1", wait: true },
      });
      expect(execRes.statusCode).toBe(200);
      const output = String(execRes.json().execution.output ?? "");
      expect(output).toContain(`GITAMESH_AGENT_ID=${envAgentId}`);
      expect(output).not.toContain("secret_pw");
      expect(output).not.toContain("secret_redis_pw");
      expect(output).not.toContain("GITAMESH_TOKEN_FILE=");
    } finally {
      if (prevPg === undefined) delete process.env.GITAMESH_POSTGRES_URL;
      else process.env.GITAMESH_POSTGRES_URL = prevPg;
      if (prevRedis === undefined) delete process.env.GITAMESH_REDIS_URL;
      else process.env.GITAMESH_REDIS_URL = prevRedis;
      if (prevTokFile === undefined) delete process.env.GITAMESH_TOKEN_FILE;
      else process.env.GITAMESH_TOKEN_FILE = prevTokFile;
    }

    // 3. sweepStaleAgents transitions idle online agent with expired heartbeat to "stale"
    const hbRes = await built.app.inject({
      method: "POST",
      url: `/v1/agents/${normalAgentId}/heartbeat`,
      headers: auth(admin),
    });
    expect(hbRes.statusCode).toBe(200);
    const storedAgent = storage.getAgent(normalAgentId)!;
    storage.saveAgent({
      ...storedAgent,
      last_heartbeat_at: "2000-01-01T00:00:00.000Z",
    });
    const staled = built.sweepStaleAgents(60_000);
    expect(staled).toContain(normalAgentId);
    expect(storage.getAgent(normalAgentId)?.status).toBe("stale");

    // 4. quorum_count creation & readiness check via /v1/tasks
    const d1 = (
      await built.app.inject({
        method: "POST",
        url: "/v1/tasks",
        headers: auth(admin),
        payload: { repository_id: "repo_q", title: "dep 1" },
      })
    ).json().task.task_id as string;
    const d2 = (
      await built.app.inject({
        method: "POST",
        url: "/v1/tasks",
        headers: auth(admin),
        payload: { repository_id: "repo_q", title: "dep 2" },
      })
    ).json().task.task_id as string;
    const qRes = await built.app.inject({
      method: "POST",
      url: "/v1/tasks",
      headers: auth(admin),
      payload: {
        repository_id: "repo_q",
        title: "quorum task",
        dependencies: [d1, d2],
        join_policy: "quorum",
        quorum_count: 1,
      },
    });
    expect(qRes.statusCode).toBe(201);
    expect(qRes.json().task.quorum_count).toBe(1);
  });
});

