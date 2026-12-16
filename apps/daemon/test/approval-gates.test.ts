import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createInMemorySqliteStorage,
  type SqliteStorageAdapter,
} from "@gitamesh/storage-sqlite";
import { GitameshClient } from "../../../packages/sdk-typescript/src/index.js";
import { buildServer, type BuiltServer } from "../src/server.js";
import { mintToken, SCOPES } from "../src/auth.js";

describe("Human & Lead-Agent Approval Gates (/v1/tasks/:id/request-approval, /approve, /reject)", () => {
  let storage: SqliteStorageAdapter;
  let built: BuiltServer;
  let sdk: GitameshClient;

  beforeEach(async () => {
    storage = createInMemorySqliteStorage();
    built = buildServer({ storage, logger: false, rateLimitPerMinute: 10_000 });
    await built.app.ready();
    const { rawToken } = mintToken(storage, [...SCOPES]);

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

    sdk = new GitameshClient({
      baseUrl: "http://127.0.0.1:8787",
      token: rawToken,
      fetchImpl: injectFetch,
    });
  });

  afterEach(async () => {
    await built.app.close();
    storage.close();
  });

  it("drives request-approval -> reject(rework) -> approve(resume) -> request-approval -> approve(complete) with fan-in unblock", async () => {
    await sdk.registerRepository({
      displayName: "Approval Repo",
      gitCommonDir: "/tmp/approval/.git",
      defaultBranch: "main",
      repositoryId: "repo_app_1",
    });
    const worker = await sdk.registerAgent({ displayName: "worker-1", runtime: "codex" });
    const reviewer = await sdk.registerAgent({ displayName: "lead-reviewer", runtime: "claude-code" });

    const gated = await sdk.createTask({
      repositoryId: "repo_app_1",
      title: "Run production migration",
    });
    const dependent = await sdk.createTask({
      repositoryId: "repo_app_1",
      title: "Flip feature flag post-migration",
      dependencies: [gated.task.task_id],
      joinPolicy: "all",
    });
    expect(dependent.task.status).toBe("pending");

    const claim = await sdk.claimTask(gated.task.task_id, {
      agentId: worker.agent.agent_id,
      workspaceSessionId: "ws_app_1",
    });

    // 1. Worker requests approval and notifies lead-reviewer
    const req1 = await sdk.requestTaskApproval(gated.task.task_id, {
      attemptId: claim.attempt.attempt_id,
      fencingToken: claim.fencingToken,
      summary: "Migration SQL ready for review",
      approverAgentId: reviewer.agent.agent_id,
      idempotencyKey: "req-app-1",
    });
    expect(req1.task.status).toBe("awaiting_approval");
    expect((await sdk.listMessages({ to: reviewer.agent.agent_id, unread: true })).messages).toHaveLength(1);

    // 2. Reviewer rejects for rework -> back to running
    const rej = await sdk.rejectTaskApproval(gated.task.task_id, {
      rejectedBy: reviewer.agent.agent_id,
      reason: "Please add CONCURRENTLY to index creation",
      disposition: "rework",
    });
    expect(rej.task.status).toBe("running");

    // 3. Worker updates and requests approval again; reviewer approves in resume mode -> running
    await sdk.requestTaskApproval(gated.task.task_id, {
      attemptId: claim.attempt.attempt_id,
      fencingToken: claim.fencingToken,
      summary: "Added CONCURRENTLY; ready to execute",
    });
    const resumed = await sdk.approveTask(gated.task.task_id, {
      approvedBy: reviewer.agent.agent_id,
      mode: "resume",
      note: "Approved to execute migration",
    });
    expect(resumed.task.status).toBe("running");

    // 4. Worker requests final completion sign-off; reviewer approves in complete mode -> unblocks dependent!
    await sdk.requestTaskApproval(gated.task.task_id, {
      attemptId: claim.attempt.attempt_id,
      fencingToken: claim.fencingToken,
      summary: "Migration executed cleanly; 0 errors",
    });
    const completed = await sdk.approveTask(gated.task.task_id, {
      approvedBy: reviewer.agent.agent_id,
      mode: "complete",
      note: "Verified in staging & prod",
      result: { rows_migrated: 1200 },
    });
    expect(completed.task.status).toBe("completed");
    expect(completed.fan_in_changed.map((t) => t.task_id)).toContain(dependent.task.task_id);

    const depAfter = await sdk.getTask(dependent.task.task_id);
    expect(depAfter.task.status).toBe("queued");
    expect(depAfter.task.readiness).toBe("ready");

    const gatedDetail = await sdk.getTask(gated.task.task_id);
    expect(gatedDetail.notes?.length).toBe(6);
  });
});
