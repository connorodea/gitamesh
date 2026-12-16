import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CoordinationEngine,
  auditStorageIntegrity,
  compactStorage,
  exportPortableSnapshot,
  importPortableSnapshot,
} from "@gitamesh/core";
import { createInMemorySqliteStorage } from "../../storage-sqlite/src/index.js";
import { PostgresStorageAdapter } from "../src/index.js";

describe("PostgresStorageAdapter (pglite): Storage Integrity Audit, Cursor-Safe Compaction & Portable Snapshot", () => {
  let storage: PostgresStorageAdapter;
  let clockIso: string;

  beforeEach(() => {
    clockIso = "2026-11-01T00:00:00.000Z";
    storage = new PostgresStorageAdapter({ pglite: true });
    storage.now = () => clockIso;
  });

  afterEach(() => {
    storage.close();
  });

  it("audits storage invariants cleanly, compacts old rows without losing undispatched webhook or unsettled task events, and redacts snapshot secrets", () => {
    const engine = new CoordinationEngine(storage);

    storage.saveRepository({
      repository_id: "repo_maint_pg",
      namespace_id: "tenant-alpha",
      display_name: "maint-pg",
      git_common_dir: "/tmp/maint-pg/.git",
      default_branch: "main",
      created_at: clockIso,
      metadata: {},
    });
    storage.saveAgent({
      agent_id: "agent_pg_1",
      namespace_id: "tenant-alpha",
      display_name: "PG Worker",
      runtime: "codex",
      version: "0.1.0",
      capabilities: ["code"],
      status: "online",
      last_heartbeat_at: clockIso,
      metadata: {},
    });

    // Day 1: create & complete settled task_old, acquire & release path lock, record idempotency + delivered webhook
    storage.saveTask({
      task_id: "task_old_settled",
      workflow_id: "wf_maint",
      repository_id: "repo_maint_pg",
      parent_task_id: null,
      title: "Old settled task",
      description: "",
      status: "queued",
      priority: 10,
      required_capabilities: [],
      dependencies: [],
      join_policy: "all",
      base_sha: null,
      branch: null,
      idempotency_key: null,
      deadline_at: null,
      created_at: clockIso,
      updated_at: clockIso,
    });
    const claimOld = engine.claimTask({
      taskId: "task_old_settled",
      agentId: "agent_pg_1",
      workspaceSessionId: "ws_pg_1",
      requiredResources: [],
    });
    engine.completeAttempt({
      attemptId: claimOld.attempt.attempt_id,
      fencingToken: claimOld.attempt.fencing_token,
      result: { summary: "Done on day 1" },
    });

    storage.savePathLock({
      lock_id: "lock_old_released",
      repository_id: "repo_maint_pg",
      agent_id: "agent_pg_1",
      task_id: "task_old_settled",
      paths: ["src/a.ts"],
      acquired_at: clockIso,
      heartbeat_at: clockIso,
      expires_at: "2026-11-01T01:00:00.000Z",
      released_at: clockIso,
    });
    storage.recordIdempotentResult("idem_old_1", { ok: true });

    // Day 2: create an UNSETTLED task + task.created event so its events must be protected even if old!
    clockIso = "2026-11-02T00:00:00.000Z";
    storage.saveTask({
      task_id: "task_old_unsettled",
      workflow_id: "wf_maint",
      repository_id: "repo_maint_pg",
      parent_task_id: null,
      title: "Still queued old task",
      description: "",
      status: "queued",
      priority: 5,
      required_capabilities: [],
      dependencies: [],
      join_policy: "all",
      base_sha: null,
      branch: null,
      idempotency_key: null,
      deadline_at: null,
      created_at: clockIso,
      updated_at: clockIso,
    });
    storage.appendEvent({
      schema_version: 1,
      event_type: "task.created",
      occurred_at: clockIso,
      namespace_id: "tenant-alpha",
      repository_id: "repo_maint_pg",
      workflow_id: "wf_maint",
      task_id: "task_old_unsettled",
      attempt_id: null,
      agent_id: null,
      workspace_session_id: null,
      correlation_id: null,
      causation_id: null,
      idempotency_key: null,
      payload: { title: "Still queued old task" },
      metadata: {},
    });

    const allBefore = storage.listAllEvents();
    expect(allBefore.length).toBeGreaterThanOrEqual(3);

    // Enabled webhook has only dispatched up to cursor 1! Events > cursor 1 MUST NOT be pruned.
    storage.saveWebhook({
      webhook_id: "wh_maint_1",
      namespace_id: "tenant-alpha",
      repository_id: "repo_maint_pg",
      url: "https://hooks.example.com/maint",
      secret: "whsec_top_secret_do_not_leak",
      event_types: ["*"],
      enabled: true,
      description: "Active sink",
      max_attempts: 3,
      last_dispatched_cursor: 1,
      created_at: "2026-11-01T00:00:00.000Z",
      updated_at: "2026-11-01T00:00:00.000Z",
    });
    storage.saveWebhookDelivery({
      delivery_id: "whd_old_delivered",
      webhook_id: "wh_maint_1",
      event_id: allBefore[0]!.event_id,
      event_type: allBefore[0]!.event_type,
      cursor: 1,
      status: "delivered",
      attempt_count: 1,
      response_status: 200,
      last_error: null,
      next_attempt_at: null,
      delivered_at: "2026-11-01T00:05:00.000Z",
      created_at: "2026-11-01T00:05:00.000Z",
      updated_at: "2026-11-01T00:05:00.000Z",
    });

    // Integrity check must be 100% healthy
    const integrity = auditStorageIntegrity(storage);
    expect(integrity.healthy).toBe(true);
    expect(integrity.schema.up_to_date).toBe(true);
    expect(integrity.violations).toEqual([]);

    // Advance clock to Day 10 and dry-run compaction with 3-day retention
    clockIso = "2026-11-10T00:00:00.000Z";
    const dryReport = compactStorage(storage, {
      now: clockIso,
      retainEventsDays: 3,
      retainWebhookDeliveriesDays: 3,
      retainIdempotencyDays: 3,
      retainReleasedLocksDays: 3,
      dryRun: true,
    });
    expect(dryReport.dry_run).toBe(true);
    expect(dryReport.safe_max_event_cursor).toBe(1);
    expect(dryReport.pruned_events).toBe(1);
    expect(dryReport.pruned_webhook_deliveries).toBe(1);
    expect(dryReport.pruned_idempotency_keys).toBe(2);
    expect(dryReport.pruned_released_locks).toBe(1);
    // Dry run did not delete rows
    expect(storage.listAllEvents().length).toBe(allBefore.length);

    // Execute real compaction
    const liveReport = compactStorage(storage, {
      now: clockIso,
      retainEventsDays: 3,
      retainWebhookDeliveriesDays: 3,
      retainIdempotencyDays: 3,
      retainReleasedLocksDays: 3,
      dryRun: false,
    });
    expect(liveReport.dry_run).toBe(false);
    expect(liveReport.pruned_events).toBe(1);
    expect(liveReport.pruned_webhook_deliveries).toBe(1);
    expect(liveReport.pruned_idempotency_keys).toBe(2);
    expect(liveReport.pruned_released_locks).toBe(1);

    // Verify undispatched events (> cursor 1) and unsettled task events survived!
    const remainingEvents = storage.listAllEvents();
    expect(remainingEvents.length).toBe(allBefore.length - 1);
    expect(
      remainingEvents.some((e) => e.task_id === "task_old_unsettled"),
    ).toBe(true);

    // Advance webhook cursor to 100 and compact again: settled task events prune, unsettled task events STILL survive!
    const wh = storage.getWebhook("wh_maint_1")!;
    storage.saveWebhook({ ...wh, last_dispatched_cursor: 100 });
    const secondReport = compactStorage(storage, {
      now: clockIso,
      retainEventsDays: 3,
    });
    expect(secondReport.pruned_events).toBeGreaterThanOrEqual(1);
    const finalEvents = storage.listAllEvents();
    expect(finalEvents.every((e) => e.task_id === "task_old_unsettled")).toBe(true);

    // Portable snapshot redacts webhook secret
    const snapshot = exportPortableSnapshot(storage, { namespaceId: "tenant-alpha" });
    expect(snapshot.format).toBe("gitamesh-portable-snapshot-v1");
    expect(snapshot.webhooks).toHaveLength(1);
    expect(snapshot.webhooks[0]!.has_secret).toBe(true);
    expect("secret" in snapshot.webhooks[0]!).toBe(false);
    expect(JSON.stringify(snapshot)).not.toContain("whsec_top_secret_do_not_leak");
  });

  it("restores a SQLite portable snapshot into a fresh Postgres (pglite) adapter, requeueing orphaned running tasks and disabling redacted webhooks cleanly", () => {
    const sqlite = createInMemorySqliteStorage();
    try {
      const now = "2026-11-10T00:00:00.000Z";
      sqlite.saveRepository({
        repository_id: "repo_dr_cross",
        namespace_id: "tenant-dr",
        display_name: "cross-dr",
        git_common_dir: "/tmp/cross-dr/.git",
        default_branch: "main",
        created_at: now,
        metadata: {},
      });
      sqlite.saveAgent({
        agent_id: "agent_dr_1",
        namespace_id: "tenant-dr",
        display_name: "DR Worker",
        runtime: "claude-code",
        version: "0.1.0",
        capabilities: ["code"],
        status: "online",
        last_heartbeat_at: now,
        metadata: {},
      });
      // Task that was mid-flight ("running") on SQLite when snapshot was taken
      sqlite.saveTask({
        task_id: "task_inflight_dr",
        workflow_id: "wf_dr",
        repository_id: "repo_dr_cross",
        parent_task_id: null,
        title: "In-flight task during crash",
        description: "",
        status: "running",
        priority: 80,
        required_capabilities: ["code"],
        dependencies: [],
        join_policy: "all",
        base_sha: null,
        branch: null,
        idempotency_key: null,
        deadline_at: null,
        created_at: now,
        updated_at: now,
      });
      sqlite.saveWebhook({
        webhook_id: "wh_dr_1",
        namespace_id: "tenant-dr",
        repository_id: "repo_dr_cross",
        url: "https://93.184.216.34/dr-hook",
        secret: "whsec_sqlite_secret_12345",
        event_types: ["*"],
        enabled: true,
        description: "Active SQLite webhook",
        max_attempts: 3,
        last_dispatched_cursor: 0,
        created_at: now,
        updated_at: now,
      });

      const exported = exportPortableSnapshot(sqlite);

      // Dry-run into fresh Postgres writes nothing
      const dryRestore = importPortableSnapshot(storage, exported, { dryRun: true });
      expect(dryRestore.dry_run).toBe(true);
      expect(dryRestore.counts.requeued_inflight_tasks).toBe(1);
      expect(dryRestore.counts.disabled_webhooks_needing_secret_rotation).toBe(1);
      expect(storage.listRepositories()).toHaveLength(0);

      // Live restore into Postgres
      const liveRestore = importPortableSnapshot(storage, exported, { dryRun: false });
      expect(liveRestore.dry_run).toBe(false);
      expect(liveRestore.integrity_healthy).toBe(true);
      expect(liveRestore.counts.requeued_inflight_tasks).toBe(1);

      const restoredTask = storage.getTask("task_inflight_dr")!;
      expect(restoredTask.status).toBe("queued");

      const restoredWh = storage.getWebhook("wh_dr_1")!;
      expect(restoredWh.enabled).toBe(false);

      expect(auditStorageIntegrity(storage).healthy).toBe(true);
    } finally {
      sqlite.close();
    }
  });
});
