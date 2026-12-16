import { describe, expect, it } from "vitest";

import { createInMemorySqliteStorage } from "@gitamesh/storage-sqlite";
import { GitameshClient } from "../../../packages/sdk-typescript/src/index.js";
import { runCli } from "../../../packages/cli/src/cli.js";
import { DaemonClient } from "../../../packages/mcp-server/src/internal-client.js";
import {
  handleRequeueTask,
  handleRetryFailedTasks,
} from "../../../packages/mcp-server/src/tools/collab.js";
import { mintToken, SCOPES } from "../src/auth.js";
import { buildServer } from "../src/server.js";

function createInjectFetch(
  app: Awaited<ReturnType<typeof buildServer>>["app"],
  fallbackToken?: string,
) {
  return async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const urlStr =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const u = new URL(urlStr);
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries((init?.headers ?? {}) as Record<string, string>)) {
      headers[k.toLowerCase()] = String(v);
    }
    if (!headers.authorization && fallbackToken) {
      headers.authorization = `Bearer ${fallbackToken}`;
    }
    const res = await app.inject({
      method: (init?.method ?? "GET") as "GET" | "POST" | "PATCH" | "DELETE",
      url: u.pathname + u.search,
      headers,
      payload: typeof init?.body === "string" ? init.body : undefined,
    });
    return new Response(res.body, {
      status: res.statusCode,
      headers: {
        "content-type": String(res.headers["content-type"] ?? "application/json"),
      },
    });
  };
}

describe("Task requeue & bulk workflow retry-failed (/v1/tasks/:id/requeue & /v1/tasks/retry-failed)", () => {
  it("requeues failed tasks, rescues cancelled tasks with forceTerminal, unblocks DAG dependents, and supports bulk retry-failed", async () => {
    const storage = createInMemorySqliteStorage();
    const adminToken = mintToken(storage, [...SCOPES]).rawToken;
    const server = await buildServer({ storage, logger: false });
    const fetchImpl = createInjectFetch(server.app, adminToken);

    const sdk = new GitameshClient({
      baseUrl: "http://gitamesh.test",
      token: adminToken,
      fetchImpl,
    });
    const mcpClient = new DaemonClient({
      baseUrl: "http://gitamesh.test",
      token: adminToken,
      fetchImpl,
    });

    await sdk.registerRepository({
      repositoryId: "repo_requeue",
      displayName: "repo-requeue",
      gitCommonDir: "/tmp/repo-requeue/.git",
      defaultBranch: "main",
    });

    const worker = await sdk.registerAgent({
      displayName: "agy-retry-worker",
      runtime: "antigravity",
    });

    const upstream = await sdk.createTask({
      workflowId: "wf_requeue",
      repositoryId: "repo_requeue",
      title: "Flaky build step",
    });
    const downstream = await sdk.createTask({
      workflowId: "wf_requeue",
      repositoryId: "repo_requeue",
      title: "Deploy step",
      dependencies: [upstream.task.task_id],
    });

    // Claim & exhaust retries (retryable: false -> failed)
    const claim1 = await sdk.claimTask(upstream.task.task_id, {
      agentId: worker.agent.agent_id,
      workspaceSessionId: "ws_retry",
      leaseDurationMs: 60_000,
    });

    // Cannot requeue while running
    await expect(sdk.requeueTask(upstream.task.task_id)).rejects.toThrow();

    await sdk.failTask(upstream.task.task_id, {
      attemptId: claim1.attempt.attempt_id,
      fencingToken: claim1.fencingToken,
      error: "transient registry 503",
      retryable: false,
    });
    expect((await sdk.getTask(upstream.task.task_id)).task.status).toBe("failed");

    // Requeue upstream with idempotency key & reason
    const requeued = await sdk.requeueTask(upstream.task.task_id, {
      requeuedBy: worker.agent.agent_id,
      reason: "Registry recovered",
      priority: 50,
      idempotencyKey: "req-up-1",
    });
    expect(requeued.previous_status).toBe("failed");
    expect(requeued.task.status).toBe("queued");
    expect(requeued.task.priority).toBe(50);
    expect(requeued.replayed).toBe(false);

    // Idempotent replay
    const replayed = await sdk.requeueTask(upstream.task.task_id, {
      idempotencyKey: "req-up-1",
    });
    expect(replayed.replayed).toBe(true);

    // Re-claim & complete -> downstream unblocks to queued!
    const claim2 = await sdk.claimTask(upstream.task.task_id, {
      agentId: worker.agent.agent_id,
      workspaceSessionId: "ws_retry",
      leaseDurationMs: 60_000,
    });
    expect(claim2.attempt.attempt_number).toBe(2);
    await sdk.completeTask(upstream.task.task_id, {
      attemptId: claim2.attempt.attempt_id,
      fencingToken: claim2.fencingToken,
    });
    expect((await sdk.getTask(downstream.task.task_id)).task.status).toBe("queued");

    // Completed task cannot be requeued even with forceTerminal
    await expect(
      sdk.requeueTask(upstream.task.task_id, { forceTerminal: true }),
    ).rejects.toThrow();

    // Cancelled task requires forceTerminal=true
    const cancelledTask = await sdk.createTask({
      workflowId: "wf_requeue",
      repositoryId: "repo_requeue",
      title: "Cancelled prematurely",
    });
    await sdk.cancelTask(cancelledTask.task.task_id);
    await expect(sdk.requeueTask(cancelledTask.task.task_id)).rejects.toThrow();

    const rescued = await handleRequeueTask(
      {
        taskId: cancelledTask.task.task_id,
        forceTerminal: true,
        reason: "Operator re-opened",
      },
      mcpClient,
    );
    expect(rescued).toMatchObject({ ok: true, previous_status: "cancelled" });

    // Create 2 failed tasks for bulk retry-failed
    for (const label of ["batch-fail-1", "batch-fail-2"]) {
      const t = await sdk.createTask({
        workflowId: "wf_bulk_retry",
        repositoryId: "repo_requeue",
        title: label,
      });
      const c = await sdk.claimTask(t.task.task_id, {
        agentId: worker.agent.agent_id,
        workspaceSessionId: "ws_retry",
        leaseDurationMs: 60_000,
      });
      await sdk.failTask(t.task.task_id, {
        attemptId: c.attempt.attempt_id,
        fencingToken: c.fencingToken,
        error: "oom",
        retryable: false,
      });
    }

    const dryBulk = await handleRetryFailedTasks(
      { workflowId: "wf_bulk_retry", dryRun: true },
      mcpClient,
    );
    expect(dryBulk).toMatchObject({
      ok: true,
      dry_run: true,
      matched_count: 2,
      requeued_count: 0,
    });

    const cliLogs: string[] = [];
    const cliCode = await runCli(
      ["node", "gitamesh", "task", "retry-failed", "--workflow-id", "wf_bulk_retry"],
      {
        cwd: "/tmp",
        env: { GITAMESH_URL: "http://gitamesh.test", GITAMESH_TOKEN: adminToken },
        fetchImpl,
        sink: { log: (m) => cliLogs.push(m), error: () => {} },
      },
    );
    expect(cliCode).toBe(0);
    expect(cliLogs[0]).toContain("Requeued 2/2 task(s).");

    await server.app.close();
    storage.close();
  });
});
