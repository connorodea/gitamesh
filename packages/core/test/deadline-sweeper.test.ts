import { describe, expect, it } from "vitest";
import { CoordinationEngine, GraphAnalyticsEngine } from "../src/index.js";
import { MemoryStorageAdapter } from "./support/memory-storage-adapter.js";
import { buildTask } from "./support/fixtures.js";

describe("CoordinationEngine.sweepOverdueTasks & GraphAnalyticsEngine.computeSummary autoSync", () => {
  it("emits task.deadline_exceeded idempotently once per deadline, posts optional escalation alerts, and auto-cancels under auto_cancel policy", () => {
    const storage = new MemoryStorageAdapter();
    const engine = new CoordinationEngine(storage);

    const overdueTask = buildTask({
      task_id: "task_overdue_1",
      repository_id: "repo_dl",
      workflow_id: "wf_dl",
      deadline_at: "2026-01-01T00:00:00.000Z",
    });
    const futureTask = buildTask({
      task_id: "task_future_1",
      repository_id: "repo_dl",
      workflow_id: "wf_dl",
      deadline_at: "2026-01-02T00:00:00.000Z",
    });
    storage.saveTask(overdueTask);
    storage.saveTask(futureTask);

    // First warn_only sweep at 2026-01-01T01:00:00Z
    const first = engine.sweepOverdueTasks({
      now: "2026-01-01T01:00:00.000Z",
      policy: "warn_only",
      escalateTo: "agent_ops",
    });
    expect(first.overdueTaskIds).toEqual(["task_overdue_1"]);
    expect(first.newlyWarnedTaskIds).toEqual(["task_overdue_1"]);
    expect(first.autoCancelledTaskIds).toEqual([]);
    expect(first.escalationMessageIds).toHaveLength(1);
    expect(storage.getTask("task_overdue_1")?.status).toBe("pending");
    expect(storage.listMessages({ repositoryId: "repo_dl" })).toHaveLength(1);

    // Second warn_only sweep for the SAME deadline is idempotent (no duplicate events/messages!)
    const second = engine.sweepOverdueTasks({
      now: "2026-01-01T01:05:00.000Z",
      policy: "warn_only",
      escalateTo: "agent_ops",
    });
    expect(second.overdueTaskIds).toEqual(["task_overdue_1"]);
    expect(second.newlyWarnedTaskIds).toEqual([]);
    expect(second.escalationMessageIds).toEqual([]);
    expect(storage.listMessages({ repositoryId: "repo_dl" })).toHaveLength(1);

    // Switch to auto_cancel policy -> cancels overdue task and leaves futureTask untouched
    const third = engine.sweepOverdueTasks({
      now: "2026-01-01T01:10:00.000Z",
      policy: "auto_cancel",
    });
    expect(third.autoCancelledTaskIds).toEqual(["task_overdue_1"]);
    expect(storage.getTask("task_overdue_1")?.status).toBe("cancelled");
    expect(storage.getTask("task_future_1")?.status).toBe("pending");
  });

  it("auto-syncs graph freshness in GraphAnalyticsEngine.computeSummary and reports sequential_label_propagation_v1", () => {
    const storage = new MemoryStorageAdapter();
    storage.appendEvent({
      schema_version: 1,
      event_type: "task.created",
      occurred_at: "2026-01-01T00:00:00.000Z",
      namespace_id: "default",
      repository_id: "repo_sync",
      workflow_id: "wf_1",
      task_id: "task_1",
      attempt_id: null,
      agent_id: null,
      workspace_session_id: null,
      correlation_id: null,
      causation_id: null,
      idempotency_key: null,
      payload: { title: "Sync test" },
      metadata: {},
    });

    const analytics = new GraphAnalyticsEngine(storage);
    const summary = analytics.computeSummary({ repositoryId: "repo_sync" });
    expect(summary.freshness.is_current).toBe(true);
    expect(summary.freshness.lag_events).toBe(0);

    const patterns = analytics.analyzePatterns({ repositoryId: "repo_sync" });
    expect(patterns.communities.algorithm.algorithm_version).toBe(
      "sequential_label_propagation_v1",
    );
  });
});
