import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { CURRENT_SCHEMA_VERSION } from "@gitamesh/core";
import { SqliteStorageAdapter } from "../src/index.js";

describe("SQLite versioned schema_migrations runner", () => {
  it("records all migrations 1..CURRENT_SCHEMA_VERSION on a fresh database", () => {
    const db = new Database(":memory:");
    const storage = new SqliteStorageAdapter(db);
    try {
      const migrations = storage.listSchemaMigrations();
      expect(migrations).toHaveLength(CURRENT_SCHEMA_VERSION);
      expect(migrations[migrations.length - 1]!.version).toBe(CURRENT_SCHEMA_VERSION);
    } finally {
      storage.close();
    }
  });

  it("cleanly upgrades a legacy v1 SQLite database missing newer columns without losing existing rows", () => {
    const db = new Database(":memory:");
    // Simulate a legacy v1 database created before quorum_count, token.namespaces, and message thread columns
    db.exec(`
      CREATE TABLE tasks (
        task_id TEXT PRIMARY KEY,
        workflow_id TEXT NOT NULL,
        repository_id TEXT NOT NULL,
        parent_task_id TEXT,
        title TEXT NOT NULL,
        description TEXT NOT NULL,
        status TEXT NOT NULL,
        priority REAL NOT NULL,
        required_capabilities TEXT NOT NULL,
        dependencies TEXT NOT NULL,
        join_policy TEXT NOT NULL,
        base_sha TEXT,
        branch TEXT,
        idempotency_key TEXT,
        deadline_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      INSERT INTO tasks VALUES (
        'legacy_task', 'wf_1', 'repo_1', NULL, 'Legacy Task', '', 'pending', 0,
        '[]', '[]', 'all', NULL, NULL, NULL, NULL,
        '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
      );

      CREATE TABLE tokens (
        token_id TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL UNIQUE,
        scopes TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT,
        revoked_at TEXT
      );
      INSERT INTO tokens VALUES (
        'legacy_tok', 'abc123hash', '["admin"]', '2026-01-01T00:00:00.000Z', NULL, NULL
      );

      CREATE TABLE messages (
        message_id TEXT PRIMARY KEY,
        from_agent_id TEXT NOT NULL,
        to_agent_id TEXT NOT NULL,
        repository_id TEXT,
        task_id TEXT,
        body TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      INSERT INTO messages VALUES (
        'legacy_msg', 'agent_1', 'all', 'repo_1', 'legacy_task', 'hello from v1', '2026-01-01T00:00:00.000Z'
      );
    `);

    const storage = new SqliteStorageAdapter(db);
    try {
      expect(storage.listSchemaMigrations().map((m) => m.version)).toEqual(
        Array.from({ length: CURRENT_SCHEMA_VERSION }, (_, i) => i + 1),
      );

      // Existing legacy rows remain intact AND newly added columns work!
      expect(storage.getTask("legacy_task")?.title).toBe("Legacy Task");
      expect(storage.getTokenByHash("abc123hash")?.scopes).toEqual(["admin"]);
      expect(storage.getMessage("legacy_msg")?.body).toBe("hello from v1");

      storage.saveTask({
        ...storage.getTask("legacy_task")!,
        join_policy: "quorum",
        quorum_count: 2,
      });
      expect(storage.getTask("legacy_task")?.quorum_count).toBe(2);

      storage.saveToken({
        token_id: "scoped_tok",
        token_hash: "scoped_hash",
        scopes: ["task:read"],
        namespaces: ["tenant-x"],
        created_at: "2026-01-02T00:00:00.000Z",
        expires_at: null,
        revoked_at: null,
      });
      expect(storage.getTokenByHash("scoped_hash")?.namespaces).toEqual(["tenant-x"]);

      storage.appendMessage({
        message_id: "new_msg",
        from: "agent_2",
        to: "agent_1",
        repository_id: "repo_1",
        task_id: "legacy_task",
        conversation_id: "conv_1",
        reply_to_id: "legacy_msg",
        source_ref: "ref_1",
        body: "upgraded reply",
        created_at: "2026-01-02T00:00:00.000Z",
        acked_by: [],
      });
      expect(storage.getMessage("new_msg")?.reply_to_id).toBe("legacy_msg");
    } finally {
      storage.close();
    }
  });
});
