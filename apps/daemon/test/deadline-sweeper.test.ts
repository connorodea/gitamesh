import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createInMemorySqliteStorage,
  type SqliteStorageAdapter,
} from "@gitamesh/storage-sqlite";
import { buildServer, type BuiltServer } from "../src/server.js";
import { mintToken, SCOPES } from "../src/auth.js";

describe("POST /v1/tasks/sweep-overdue, PATCH deadline_at & /metrics overdue gauges", () => {
  let storage: SqliteStorageAdapter;
  let built: BuiltServer;
  let adminToken: string;

  beforeEach(async () => {
    storage = createInMemorySqliteStorage();
    built = buildServer({ storage, logger: false });
    await built.app.ready();
    adminToken = mintToken(storage, [...SCOPES]).rawToken;
  });

  afterEach(async () => {
    await built.app.close();
    storage.close();
  });

  it("sweeps overdue tasks via HTTP, supports PATCH deadline_at, posts escalation messages, and exposes Prometheus overdue metrics", async () => {
    await built.app.inject({
      method: "POST",
      url: "/v1/repositories",
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        namespace_id: "tenant-dl",
        display_name: "Deadline Repo",
        git_common_dir: "/tmp/dl/.git",
        default_branch: "main",
        metadata: { local_repository_id: "repo_dl_http" },
      },
    });

    const createdRes = await built.app.inject({
      method: "POST",
      url: "/v1/tasks",
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        repository_id: "repo_dl_http",
        title: "Urgent hotfix",
        deadline_at: "2020-01-01T00:00:00.000Z",
      },
    });
    expect(createdRes.statusCode).toBe(201);
    const taskId = createdRes.json().task.task_id as string;

    // /metrics reports 1 overdue task before cancellation
    const metricsBefore = await built.app.inject({
      method: "GET",
      url: "/metrics",
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(metricsBefore.body).toContain("gitamesh_tasks_overdue_total 1");

    // Warn-only sweep + escalation message to "all"
    const warnRes = await built.app.inject({
      method: "POST",
      url: "/v1/tasks/sweep-overdue",
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        repository_id: "repo_dl_http",
        policy: "warn_only",
        escalate_to: "all",
      },
    });
    expect(warnRes.statusCode).toBe(200);
    expect(warnRes.json()).toMatchObject({
      overdue_task_ids: [taskId],
      newly_warned_task_ids: [taskId],
      auto_cancelled_task_ids: [],
    });
    expect(warnRes.json().escalation_message_ids).toHaveLength(1);

    // Extend deadline_at via PATCH -> task is no longer overdue!
    const patchRes = await built.app.inject({
      method: "PATCH",
      url: `/v1/tasks/${taskId}`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { deadline_at: "2099-01-01T00:00:00.000Z" },
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.json().task.deadline_at).toBe("2099-01-01T00:00:00.000Z");

    const metricsExtended = await built.app.inject({
      method: "GET",
      url: "/metrics",
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(metricsExtended.body).toContain("gitamesh_tasks_overdue_total 0");
    expect(metricsExtended.body).toContain("gitamesh_deadline_escalations_total 1");

    // Set an expired deadline again and auto_cancel
    await built.app.inject({
      method: "PATCH",
      url: `/v1/tasks/${taskId}`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { deadline_at: "2020-06-01T00:00:00.000Z" },
    });

    const cancelRes = await built.app.inject({
      method: "POST",
      url: "/v1/tasks/sweep-overdue",
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        repository_id: "repo_dl_http",
        policy: "auto_cancel",
      },
    });
    expect(cancelRes.statusCode).toBe(200);
    expect(cancelRes.json().auto_cancelled_task_ids).toEqual([taskId]);

    const taskAfter = await built.app.inject({
      method: "GET",
      url: `/v1/tasks/${taskId}`,
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(taskAfter.json().task.status).toBe("cancelled");
  });
});
