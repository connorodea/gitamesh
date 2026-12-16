import { describe, expect, it } from "vitest";
import { DaemonClient } from "../../src/internal-client.js";
import {
  AbortAgentInputSchema,
  AckAllMessagesInputSchema,
  AcquireLockInputSchema,
  CancelTaskInputSchema,
  GetAgentInputSchema,
  handleAbortAgent,
  handleAckAllMessages,
  handleAcquireLock,
  handleCancelTask,
  handleGetAgent,
  handleHeartbeatAgent,
  handleListAgents,
  handleListMessages,
  handleListRuntimes,
  handleListWorkflows,
  handleReleaseClaim,
  handleRunTask,
  handleSendMessage,
  handleSetAgentMode,
  handleSteerAgent,
  handleUpdateTask,
  HeartbeatAgentInputSchema,
  ListAgentsInputSchema,
  ListMessagesInputSchema,
  ListRuntimesInputSchema,
  ListWorkflowsInputSchema,
  ReleaseClaimInputSchema,
  RunTaskInputSchema,
  SendMessageInputSchema,
  SetAgentModeInputSchema,
  SteerAgentInputSchema,
  UpdateTaskInputSchema,
} from "../../src/tools/collab.js";
import { GetRepositoryInputSchema, handleGetRepository } from "../../src/tools/repositories.js";
import { handleListTasks, ListTasksInputSchema } from "../../src/tools/list-tasks.js";
import { createFakeFetch } from "../support/fake-fetch.js";

function clientFor(fetchImpl: typeof fetch): DaemonClient {
  return new DaemonClient({ baseUrl: "http://127.0.0.1:8787", token: null, fetchImpl });
}

describe("collaboration tools: input handling that never reaches the daemon", () => {
  it("list_messages refuses unread without `to`", async () => {
    const { fetchImpl, calls } = createFakeFetch({});
    const result = await handleListMessages(ListMessagesInputSchema.parse({ unread: true }), clientFor(fetchImpl));

    expect(result).toMatchObject({ ok: false, error: { type: expect.stringContaining("invalid-input") } });
    expect(calls).toEqual([]);
  });

  it("update_task refuses a call with no field to change", async () => {
    const { fetchImpl, calls } = createFakeFetch({});
    const result = await handleUpdateTask(
      UpdateTaskInputSchema.parse({ taskId: "task_1", agentId: "agent_1" }),
      clientFor(fetchImpl),
    );

    expect(result).toMatchObject({ ok: false, error: { type: expect.stringContaining("invalid-input") } });
    expect(calls).toEqual([]);
  });

  it("schemas reject an empty body, no paths and an out-of-range TTL", () => {
    expect(() => SendMessageInputSchema.parse({ from: "a", to: "all", body: "" })).toThrow();
    expect(() => AcquireLockInputSchema.parse({ agentId: "a", repositoryId: "r", paths: [] })).toThrow();
    expect(() =>
      AcquireLockInputSchema.parse({ agentId: "a", repositoryId: "r", paths: ["src"], ttlSeconds: 0 }),
    ).toThrow();
  });
});

describe("collaboration tools: daemon failures become structured results", () => {
  it("a 409 lock conflict is ok:false with the daemon's problem type and detail", async () => {
    const { fetchImpl } = createFakeFetch({
      "POST /v1/locks": {
        status: 409,
        body: {
          type: "https://gitamesh.dev/problems/path-lock-conflict",
          title: "Path already locked",
          status: 409,
          detail: 'Path "src/a.ts" overlaps "src/**", locked by codex (agent_2).',
        },
      },
    });
    const result = await handleAcquireLock(
      AcquireLockInputSchema.parse({ agentId: "agent_1", repositoryId: "repo_1", paths: ["src/a.ts"] }),
      clientFor(fetchImpl),
    );

    expect(result).toEqual({
      ok: false,
      error: {
        type: "https://gitamesh.dev/problems/path-lock-conflict",
        title: "Path already locked",
        status: 409,
        detail: 'Path "src/a.ts" overlaps "src/**", locked by codex (agent_2).',
      },
    });
  });

  it("an unreachable daemon is ok:false, not a throw", async () => {
    const { fetchImpl } = createFakeFetch({ "POST /v1/messages": { networkError: true } });
    const result = await handleSendMessage(
      SendMessageInputSchema.parse({ from: "agent_1", to: "all", body: "hi" }),
      clientFor(fetchImpl),
    );

    expect(result).toMatchObject({ ok: false, error: { type: expect.stringContaining("daemon-unreachable") } });
  });
});

describe("gitamesh_list_tasks owner filters", () => {
  it("forwards agentId and unclaimed as the daemon's query params", async () => {
    const { fetchImpl, calls } = createFakeFetch({ "GET /v1/tasks": { body: { tasks: [] } } });
    await handleListTasks(
      ListTasksInputSchema.parse({ agentId: "agent_1", unclaimed: true }),
      clientFor(fetchImpl),
    );

    const url = new URL(calls[0]!.url);
    expect(url.searchParams.get("agentId")).toBe("agent_1");
    expect(url.searchParams.get("unclaimed")).toBe("true");
  });
});

describe("live agent steering & runtime execution MCP tools", () => {
  it("gitamesh_steer_agent posts prompt to /v1/agents/:agentId/execute", async () => {
    const { fetchImpl, calls } = createFakeFetch({
      "POST /v1/agents/agent_2/execute": {
        status: 202,
        body: { accepted: true, agent_id: "agent_2" },
      },
    });
    const res = await handleSteerAgent(
      SteerAgentInputSchema.parse({
        agentId: "agent_2",
        prompt: "Run unit tests",
        cwd: "/tmp/repo",
      }),
      clientFor(fetchImpl),
    );
    expect(res).toMatchObject({ ok: true, accepted: true, agent_id: "agent_2" });
    expect(calls).toHaveLength(1);
  });

  it("gitamesh_abort_agent posts to /v1/agents/:agentId/abort", async () => {
    const { fetchImpl } = createFakeFetch({
      "POST /v1/agents/agent_2/abort": {
        status: 200,
        body: { aborted: true, agent_id: "agent_2" },
      },
    });
    const res = await handleAbortAgent(
      AbortAgentInputSchema.parse({ agentId: "agent_2", reason: "operator stop" }),
      clientFor(fetchImpl),
    );
    expect(res).toEqual({ ok: true, aborted: true, agent_id: "agent_2" });
  });

  it("gitamesh_set_agent_mode updates access_mode and status via PATCH /v1/agents/:agentId", async () => {
    const { fetchImpl } = createFakeFetch({
      "PATCH /v1/agents/agent_2": {
        status: 200,
        body: { agent: { agent_id: "agent_2", access_mode: "plan", status: "draining" } },
      },
    });
    const res = await handleSetAgentMode(
      SetAgentModeInputSchema.parse({
        agentId: "agent_2",
        accessMode: "plan",
        status: "draining",
      }),
      clientFor(fetchImpl),
    );
    expect(res).toMatchObject({
      ok: true,
      agent: { agent_id: "agent_2", access_mode: "plan", status: "draining" },
    });
  });

  it("gitamesh_list_runtimes fetches GET /v1/runtimes", async () => {
    const { fetchImpl } = createFakeFetch({
      "GET /v1/runtimes": {
        status: 200,
        body: {
          runtimes: [{ runtime: "claude-code", available: true }],
          active_executions: [],
        },
      },
    });
    const res = await handleListRuntimes(
      ListRuntimesInputSchema.parse({}),
      clientFor(fetchImpl),
    );
    expect(res).toMatchObject({
      ok: true,
      runtimes: [{ runtime: "claude-code", available: true }],
      active_executions: [],
    });
  });

  it("gitamesh_run_task dispatches POST /v1/tasks/:taskId/run", async () => {
    const { fetchImpl } = createFakeFetch({
      "POST /v1/tasks/task_1/run": {
        status: 202,
        body: { accepted: true, task_id: "task_1", agent_id: "agent_2" },
      },
    });
    const res = await handleRunTask(
      RunTaskInputSchema.parse({ taskId: "task_1", agentId: "agent_2" }),
      clientFor(fetchImpl),
    );
    expect(res).toMatchObject({ ok: true, accepted: true, task_id: "task_1" });
  });

  it("gitamesh_list_agents fetches GET /v1/agents", async () => {
    const { fetchImpl } = createFakeFetch({
      "GET /v1/agents": {
        status: 200,
        body: {
          agents: [{ agent_id: "agent_1", display_name: "antigravity-controller", status: "online" }],
        },
      },
    });
    const res = await handleListAgents(
      ListAgentsInputSchema.parse({}),
      clientFor(fetchImpl),
    );
    expect(res).toMatchObject({
      ok: true,
      agents: [{ agent_id: "agent_1", display_name: "antigravity-controller", status: "online" }],
    });
  });

  it("gitamesh_cancel_task dispatches POST /v1/tasks/:taskId/cancel", async () => {
    const { fetchImpl } = createFakeFetch({
      "POST /v1/tasks/task_1/cancel": {
        status: 200,
        body: { task: { task_id: "task_1", status: "cancelled" } },
      },
    });
    const res = await handleCancelTask(
      CancelTaskInputSchema.parse({ taskId: "task_1", reason: "operator cancelled" }),
      clientFor(fetchImpl),
    );
    expect(res).toEqual({
      ok: true,
      task: { task_id: "task_1", status: "cancelled" },
    });
  });

  it("gitamesh_list_workflows aggregates task counts by workflow_id", async () => {
    const { fetchImpl } = createFakeFetch({
      "GET /v1/tasks": {
        status: 200,
        body: {
          tasks: [
            { task_id: "t1", workflow_id: "wf_1", repository_id: "repo_1", status: "completed" },
            { task_id: "t2", workflow_id: "wf_1", repository_id: "repo_1", status: "pending" },
          ],
        },
      },
    });
    const res = await handleListWorkflows(
      ListWorkflowsInputSchema.parse({ repositoryId: "repo_1" }),
      clientFor(fetchImpl),
    );
    expect(res).toEqual({
      ok: true,
      workflows: [
        {
          workflow_id: "wf_1",
          repository_id: "repo_1",
          total_tasks: 2,
          pending: 1,
          running: 0,
          completed: 1,
          failed: 0,
          cancelled: 0,
        },
      ],
    });
  });

  it("gitamesh_get_agent resolves agent by id or display_name and returns 404 when missing", async () => {
    const { fetchImpl } = createFakeFetch({
      "GET /v1/agents": {
        status: 200,
        body: {
          agents: [{ agent_id: "agent_1", display_name: "antigravity-controller", status: "online" }],
        },
      },
    });
    const found = await handleGetAgent(
      GetAgentInputSchema.parse({ agentId: "antigravity-controller" }),
      clientFor(fetchImpl),
    );
    expect(found).toEqual({
      ok: true,
      agent: { agent_id: "agent_1", display_name: "antigravity-controller", status: "online" },
    });

    const missing = await handleGetAgent(
      GetAgentInputSchema.parse({ agentId: "nonexistent" }),
      clientFor(fetchImpl),
    );
    expect(missing).toMatchObject({
      ok: false,
      error: { status: 404 },
    });
  });

  it("gitamesh_steer_agent resolves display_name and 'all', and heartbeat_agent/release_claim/ack_all_messages/get_repository work", async () => {
    const { fetchImpl } = createFakeFetch({
      "POST /v1/agents/claude-worker/execute": {
        status: 404,
        body: { type: "https://gitamesh.dev/problems/agent-not-found", title: "Not found", status: 404 },
      },
      "GET /v1/agents": {
        status: 200,
        body: {
          agents: [{ agent_id: "agent_7", display_name: "claude-worker", runtime: "claude-code", status: "online" }],
        },
      },
      "POST /v1/agents/agent_7/execute": {
        status: 202,
        body: { execution: { execution_id: "ex_7", agent_id: "agent_7", status: "running" } },
      },
      "POST /v1/agents/agent_7/heartbeat": {
        status: 200,
        body: { agent: { agent_id: "agent_7", status: "online" } },
      },
      "POST /v1/claims/claim_7/release": {
        status: 200,
        body: { released: true },
      },
      "POST /v1/messages/ack-all": {
        status: 200,
        body: { acked_count: 2, message_ids: ["m1", "m2"] },
      },
      "GET /v1/repositories": {
        status: 200,
        body: {
          repositories: [
            {
              repository_id: "repo_1",
              namespace_id: "default",
              display_name: "gitamesh",
              git_common_dir: "/tmp/.git",
              default_branch: "main",
              metadata: {},
              created_at: "2026-01-01T00:00:00.000Z",
              updated_at: "2026-01-01T00:00:00.000Z",
            },
          ],
        },
      },
      "GET /v1/tasks": {
        status: 200,
        body: { tasks: [{ task_id: "t1" }] },
      },
      "GET /v1/locks": {
        status: 200,
        body: { locks: [{ lock_id: "lock_1" }] },
      },
    });
    const client = clientFor(fetchImpl);

    const byName = await handleSteerAgent(
      SteerAgentInputSchema.parse({ agentId: "claude-worker", prompt: "ping" }),
      client,
    );
    expect(byName).toMatchObject({ ok: true, execution: { agent_id: "agent_7" } });

    const toAll = await handleSteerAgent(
      SteerAgentInputSchema.parse({ agentId: "all", prompt: "broadcast-steer" }),
      client,
    );
    expect(toAll).toMatchObject({ ok: true, executions: [{ agent_id: "agent_7" }] });

    const hb = await handleHeartbeatAgent(
      HeartbeatAgentInputSchema.parse({ agentId: "agent_7" }),
      client,
    );
    expect(hb).toMatchObject({ ok: true, agent: { status: "online" } });

    const rel = await handleReleaseClaim(
      ReleaseClaimInputSchema.parse({ claimId: "claim_7" }),
      client,
    );
    expect(rel).toEqual({ ok: true, released: true });

    const ackAll = await handleAckAllMessages(
      AckAllMessagesInputSchema.parse({ agentId: "agent_7" }),
      client,
    );
    expect(ackAll).toEqual({ ok: true, acked_count: 2, message_ids: ["m1", "m2"] });

    const repoSummary = await handleGetRepository(
      GetRepositoryInputSchema.parse({ repositoryId: "gitamesh" }),
      client,
    );
    expect(repoSummary).toMatchObject({
      ok: true,
      repository: { repository_id: "repo_1" },
      summary: { total_tasks: 1, active_locks: 1 },
    });
  });
});

