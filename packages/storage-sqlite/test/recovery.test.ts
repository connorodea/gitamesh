import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { chmodSync, existsSync, linkSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { CoordinationEngine } from "@gitamesh/core";
import { createFileSqliteStorage } from "../src/index.js";
import { SCHEMA_SQL } from "../src/schema.js";
import { inspectRecovery, recoveryRowSha256, stageRecovery, type RecoveryDecision, type RecoveryOptions } from "../src/recovery.js";

type Row = Record<string, string | number | bigint | null>;
const roots: string[] = [];
const time = "2026-01-01T00:00:00.000Z";
const digest = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex");
const quote = (s: string) => '"' + s.replaceAll('"', '""') + '"';
const json = new Set(["metadata", "payload", "properties", "changes", "result_json"]);
const arrays = new Set(["dependencies", "capabilities", "required_capabilities", "scopes", "event_types"]);
let ordinal = 0;
function sql(path: string, fn: (db: Database.Database) => void): void {
  const db = new Database(path);
  try { db.defaultSafeIntegers(true); fn(db); } finally { db.close(); }
}
function add(path: string, table: string, overrides: Row): Row {
  ordinal++;
  let result: Row = {};
  sql(path, db => {
    const columns = db.pragma(`table_info(${quote(table)})`) as Array<{ name: string; type: string; pk: bigint; notnull: bigint }>;
    if (Object.keys(overrides).some(key => !columns.some(c => c.name === key))) throw new Error("Unknown synthetic fixture column");
    result = Object.fromEntries(columns.map(c => {
      let value: Row[string] = c.notnull === 0n && c.pk === 0n ? null : ["INTEGER", "REAL"].includes(c.type) ? 0n : "";
      if (c.pk > 0n) value = c.type === "INTEGER" ? BigInt(ordinal) : `${table}_${ordinal}`;
      if (json.has(c.name)) value = "{}";
      if (arrays.has(c.name)) value = "[]";
      if (["created_at", "updated_at", "occurred_at", "started_at", "heartbeat_at", "acquired_at", "renewed_at", "applied_at"].includes(c.name)) value = time;
      if (c.name === "repository_id") value = "repo";
      if (c.name === "namespace_id") value = "tenant-synthetic";
      if (c.name === "workflow_id") value = "wf";
      if (c.name === "status") value = table === "leases" ? "released" : "completed";
      if (c.name === "join_policy") value = "all";
      if (c.name === "released") value = 1n;
      if (c.name === "schema_version") value = 1n;
      return [c.name, value];
    }));
    Object.assign(result, overrides);
    db.prepare(`INSERT INTO ${quote(table)} (${columns.map(c => quote(c.name)).join(",")}) VALUES (${columns.map(() => "?").join(",")})`).run(...columns.map(c => result[c.name]!));
  });
  return result;
}
function rows(path: string, table: string): Row[] {
  let out: Row[] = [];
  sql(path, db => { out = db.prepare(`SELECT * FROM ${quote(table)}`).all() as Row[]; });
  return out;
}
function fixture() {
  const root = mkdtempSync(join(process.env.JURI_RECOVERY_TEST_ROOT ?? tmpdir(), "gitamesh-recovery-fixture-")); roots.push(root);
  const source = join(root, "source.db"), target = join(root, "target.db"), candidate = join(root, "candidate.db");
  for (const path of [source, target]) {
    sql(path, db => db.transaction(() => db.exec(SCHEMA_SQL))()); chmodSync(path, 0o600);
    add(path, "repositories", { repository_id: "repo", git_common_dir: "/synthetic/git", display_name: "Synthetic", default_branch: "main" });
    add(path, "workflows", { workflow_id: "wf", name: "synthetic", version: "1", status: "active" });
    add(path, "agents", { agent_id: "agent", display_name: "Synthetic", runtime: "synthetic", version: "1", status: "online", capabilities: '["coordination"]' });
  }
  const options: RecoveryOptions = { source, target, remapHistory: true, rebuildProjections: true };
  const stage = (overrides: Partial<Parameters<typeof stageRecovery>[0]> = {}) => {
    const plan = inspectRecovery(options);
    return stageRecovery({ ...options, candidate, expectedSourceSha256: plan.source.sha256, expectedTargetSha256: plan.target.sha256, ...overrides });
  };
  return { root, source, target, candidate, options, stage };
}
function conflictDecision(options: RecoveryOptions, table: string, newId: string): RecoveryDecision {
  const c = inspectRecovery(options).conflicts.find(x => x.table === table)!;
  return { ...c, action: "alias-source", newId };
}
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

describe("offline snapshot recovery", () => {
  it("dry-runs complete records without creating or changing any file", () => {
    const f = fixture(); add(f.source, "tasks", { task_id: "task_source", title: "synthetic", status: "completed" });
    const before = [digest(f.source), digest(f.target)];
    const plan = inspectRecovery(f.options);
    expect(plan.issues).toEqual([]); expect(plan.counts.tasks).toMatchObject({ source: 1, target: 0, inserted: 1 });
    expect(plan.activationReady).toBe(false); expect(existsSync(f.candidate)).toBe(false);
    expect([digest(f.source), digest(f.target)]).toEqual(before);
  });

  it("preserves live task, attempt, lease, claim, notes, revisions and message history", async () => {
    const f = fixture(); add(f.source, "tasks", { task_id: "task_source", status: "running" });
    add(f.source, "task_attempts", { attempt_id: "attempt_source", task_id: "task_source", agent_id: "agent", workspace_session_id: "legacy_missing_session", attempt_number: 1n, status: "running", lease_id: "lease_source", fencing_token: 50n, expires_at: "2099-01-01T00:00:00Z" });
    add(f.source, "leases", { lease_id: "lease_source", owner_agent_id: "agent", attempt_id: "attempt_source", status: "active", fencing_token: 50n, expires_at: "2099-01-01T00:00:00Z" });
    add(f.source, "resource_claims", { resource_claim_id: "claim_source", task_id: "task_source", attempt_id: "attempt_source", resource_type: "path", resource_key: "synthetic/owned.ts", mode: "write", lease_id: "lease_source", fencing_token: 50n, expires_at: "2099-01-01T00:00:00Z", released: 0n });
    add(f.source, "task_notes", { note_id: "note_source", task_id: "task_source", agent_id: "agent", body: "Synthetic note" });
    add(f.source, "task_revisions", { revision_id: "revision_source", task_id: "task_source", changed_by: "agent", changes: '{"title":{"old":"a","new":"b"}}' });
    add(f.source, "messages", { message_id: "message_source", from_agent_id: "agent", to_agent_id: "all", body: "Synthetic only" });
    const tables = ["tasks", "task_attempts", "leases", "resource_claims", "task_notes", "task_revisions", "messages"];
    const originals = Object.fromEntries(tables.map(t => [t, rows(f.source, t)])); const before = [digest(f.source), digest(f.target)];
    const result = await f.stage();
    expect(result.status).toBe("STAGED_REQUIRES_ACTIVATION_REVIEW"); expect(result.activationReady).toBe(false);
    for (const table of tables) expect(rows(f.candidate, table)).toEqual(originals[table]);
    expect([digest(f.source), digest(f.target)]).toEqual(before);
    expect(statSync(f.candidate).mode & 0o777).toBe(0o600);
    expect(statSync(f.candidate + ".recovery-manifest.json").mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(f.candidate + ".recovery-manifest.json", "utf8")).source.sha256).toBe(before[0]);
  });

  it("does not spend an expired attempt, requeue a task, or renew an expired lease", async () => {
    const f = fixture(); add(f.source, "tasks", { task_id: "task_expired", status: "running" });
    add(f.source, "task_attempts", { attempt_id: "attempt_expired", task_id: "task_expired", agent_id: "agent", workspace_session_id: "missing", attempt_number: 3n, status: "running", lease_id: null, fencing_token: 7n, expires_at: time });
    await f.stage(); expect(rows(f.candidate, "tasks")[0]!.status).toBe("running");
    expect(rows(f.candidate, "task_attempts")).toEqual(rows(f.source, "task_attempts"));
  });

  it("refuses different identities with the same key until explicitly resolved", async () => {
    const f = fixture(); add(f.source, "tasks", { task_id: "task_collision", title: "Source", status: "completed" }); add(f.target, "tasks", { task_id: "task_collision", title: "Target", status: "completed" });
    expect(inspectRecovery(f.options).issues.map(x => x.code)).toContain("unresolved-collision");
    await expect(f.stage()).rejects.toThrow("unresolved-collision"); expect(existsSync(f.candidate)).toBe(false);
  });

  it("aliases a settled historical task and its typed/JSON references, preserving free text", async () => {
    const f = fixture(); add(f.source, "tasks", { task_id: "task_collision", title: "Source", description: "task_collision", status: "completed" }); add(f.target, "tasks", { task_id: "task_collision", title: "Target", status: "completed" });
    add(f.source, "tasks", { task_id: "task_child", parent_task_id: "task_collision", dependencies: '["task_collision"]', status: "completed" });
    add(f.source, "task_revisions", { revision_id: "rev_source", task_id: "task_collision", changed_by: "agent", changes: '{"task_id":{"old":"task_collision","new":"task_collision"},"description":{"old":"task_collision"}}' });
    f.options.decisions = [conflictDecision(f.options, "tasks", "recovered_goal_task_collision")];
    const targetBefore = rows(f.target, "tasks")[0]; const result = await f.stage();
    expect(rows(f.candidate, "tasks").find(r => r.task_id === "task_collision")).toEqual(targetBefore);
    const copied = rows(f.candidate, "tasks").find(r => r.task_id === "recovered_goal_task_collision")!; expect(copied.description).toBe("task_collision");
    const child = rows(f.candidate, "tasks").find(r => r.task_id === "task_child")!; expect(child.parent_task_id).toBe(copied.task_id); expect(JSON.parse(String(child.dependencies))).toEqual([copied.task_id]);
    const revision = rows(f.candidate, "task_revisions")[0]!; expect(revision.task_id).toBe(copied.task_id);
    expect(JSON.parse(String(revision.changes))).toEqual({ task_id: { old: copied.task_id, new: copied.task_id }, description: { old: "task_collision" } });
    expect(result.transformations.some(x => x.table === "tasks")).toBe(true);
  });

  it("rejects aliasing an active task even with an apparently valid decision", () => {
    const f = fixture(); add(f.source, "tasks", { task_id: "task_collision", title: "Source", status: "running" }); add(f.target, "tasks", { task_id: "task_collision", title: "Target", status: "completed" });
    f.options.decisions = [conflictDecision(f.options, "tasks", "recovered_goal_task_collision")];
    expect(inspectRecovery(f.options).issues.map(x => x.code)).toContain("active-task-alias");
  });

  it("rejects aliasing a live agent through its active attempt", () => {
    const f = fixture(); add(f.source, "tasks", { task_id: "task_source", status: "running" }); add(f.source, "task_attempts", { attempt_id: "attempt_source", task_id: "task_source", agent_id: "agent", workspace_session_id: "missing", status: "running", expires_at: "2099-01-01T00:00:00Z", fencing_token: 3n });
    const agent = rows(f.source, "agents")[0]!;
    f.options.decisions = [{ table: "agents", key: '["agent"]', sourceRowSha256: recoveryRowSha256(agent), targetRowSha256: recoveryRowSha256(rows(f.target, "agents")[0]!), action: "alias-source", newId: "recovered_goal_agent" }];
    expect(inspectRecovery(f.options).issues.map(x => x.code)).toContain("claim-identity-change");
  });

  it("preserves target event cursors and appends source order with safe per-repo sequences", async () => {
    const f = fixture(); add(f.target, "events", { event_id: "event_target", repository_sequence: 7n, event_type: "synthetic" }); add(f.source, "events", { event_id: "event_source", repository_sequence: 5n, event_type: "synthetic" });
    add(f.source, "event_sequences", { scope_key: "repo", next_seq: 5n }); add(f.target, "event_sequences", { scope_key: "repo", next_seq: 9n });
    const result = await f.stage(); expect(result.sequenceOffsets.repo).toBe(9); expect(result.eventCursorMap).toEqual([{ source: 1, candidate: 2 }]);
    expect(rows(f.candidate, "events").find(r => r.event_id === "event_target")).toEqual(rows(f.target, "events")[0]);
    expect(rows(f.candidate, "events").find(r => r.event_id === "event_source")!.repository_sequence).toBe(14n);
    expect(rows(f.candidate, "event_sequences")[0]!.next_seq).toBe(14n);
  });

  it("requires an explicit normalized-history policy for shared streams", () => {
    const f = fixture(); add(f.target, "events", { event_id: "event_target", repository_sequence: 2n }); add(f.source, "events", { event_id: "event_source", repository_sequence: 1n });
    expect(inspectRecovery({ ...f.options, remapHistory: false }).issues.map(x => x.code)).toContain("history-policy-required");
  });

  it("skips identical event records without duplicating their cursor", async () => {
    const f = fixture(); for (const path of [f.source, f.target]) add(path, "events", { event_id: "event_shared", repository_sequence: 1n, event_type: "synthetic" });
    const result = await f.stage(); expect(result.eventCursorMap).toEqual([{ source: 1, candidate: 1 }]); expect(rows(f.candidate, "events")).toHaveLength(1);
  });

  it("does not bind a target orphan workflow to an unrelated incoming workflow", async () => {
    const f = fixture(); sql(f.target, db => db.prepare("DELETE FROM workflows").run()); add(f.target, "tasks", { task_id: "task_target", workflow_id: "wf", status: "completed" });
    expect(inspectRecovery(f.options).issues.map(x => x.code)).toContain("cross-origin-orphan-binding");
    const wf = rows(f.source, "workflows")[0]!;
    f.options.decisions = [{ table: "workflows", key: '["wf"]', sourceRowSha256: recoveryRowSha256(wf), action: "alias-source", newId: "recovered_goal_wf" }];
    await f.stage(); expect(rows(f.candidate, "tasks")[0]!.workflow_id).toBe("wf"); expect(rows(f.candidate, "workflows")[0]!.workflow_id).toBe("recovered_goal_wf");
  });

  it("keeps different tokens under separate IDs without altering scopes/hash/revocation", async () => {
    const f = fixture(); add(f.source, "tokens", { token_id: "token_same", token_hash: "synthetic-source-hash", scopes: '["read"]', revoked_at: time }); add(f.target, "tokens", { token_id: "token_same", token_hash: "synthetic-target-hash", scopes: '["admin"]', revoked_at: null });
    f.options.decisions = [conflictDecision(f.options, "tokens", "recovered_goal_token")];
    const source = rows(f.source, "tokens")[0]!, target = rows(f.target, "tokens")[0]!; await f.stage();
    expect(rows(f.candidate, "tokens").find(r => r.token_id === "token_same")).toEqual(target);
    expect(rows(f.candidate, "tokens").find(r => r.token_id === "recovered_goal_token")).toEqual({ ...source, token_id: "recovered_goal_token" });
  });

  it("rolls back every insert on a unique token-hash conflict and leaves a not-ready manifest", async () => {
    const f = fixture(); add(f.source, "tasks", { task_id: "task_source", status: "completed" }); add(f.source, "tokens", { token_id: "token_source", token_hash: "same-synthetic-hash" }); add(f.target, "tokens", { token_id: "token_target", token_hash: "same-synthetic-hash" });
    await expect(f.stage()).rejects.toThrow(); expect(rows(f.candidate, "tasks")).toEqual(rows(f.target, "tasks"));
    expect(JSON.parse(readFileSync(f.candidate + ".recovery-manifest.json", "utf8")).status).toBe("STAGING_NOT_READY");
  });

  it("makes the next real engine claim use a fencing token above restored history", async () => {
    const f = fixture(); add(f.source, "tasks", { task_id: "task_old", status: "completed" }); add(f.source, "task_attempts", { attempt_id: "attempt_old", task_id: "task_old", agent_id: "agent", workspace_session_id: "missing", status: "completed", fencing_token: 50n });
    await f.stage(); const storage = createFileSqliteStorage(f.candidate);
    try {
      const old = storage.getTask("task_old")!; storage.saveTask({ ...old, task_id: "task_new", status: "queued", required_capabilities: ["coordination"] });
      const claim = new CoordinationEngine(storage).claimTask({ taskId: "task_new", agentId: "agent", workspaceSessionId: "synthetic-session", requiredResources: [] });
      expect(claim.fencingToken).toBeGreaterThan(50); expect(storage.getAttempt("attempt_old")!.fencing_token).toBe(50);
    } finally { storage.close(); }
  });

  it.each(["source", "target"] as const)("refuses changed %s snapshot fingerprints", async which => {
    const f = fixture(); const plan = inspectRecovery(f.options); add(f[which], "tasks", { task_id: "task_later", status: "completed" });
    await expect(f.stage({ expectedSourceSha256: plan.source.sha256, expectedTargetSha256: plan.target.sha256 })).rejects.toThrow("identity changed"); expect(existsSync(f.candidate)).toBe(false);
  });

  it("refuses an existing output or output symlink without changing it", async () => {
    const f = fixture(); writeFileSync(f.candidate, "sentinel", { mode: 0o600 }); await expect(f.stage()).rejects.toThrow("new path"); expect(readFileSync(f.candidate, "utf8")).toBe("sentinel");
    const link = join(f.root, "alias.db"); symlinkSync(f.target, link); await expect(f.stage({ candidate: link })).rejects.toThrow("new path");
  });

  it("refuses a second stage to the same candidate", async () => {
    const f = fixture(); await f.stage(); const original = digest(f.candidate); await expect(f.stage()).rejects.toThrow("new path"); expect(digest(f.candidate)).toBe(original);
  });

  it("refuses same-file, hardlinked, public, live-WAL and corrupt snapshots", () => {
    const f = fixture(); expect(() => inspectRecovery({ ...f.options, target: f.source })).toThrow("different snapshots");
    const linked = join(f.root, "linked.db"); linkSync(f.source, linked); expect(() => inspectRecovery({ ...f.options, target: linked })).toThrow("different snapshots");
    chmodSync(f.source, 0o644); expect(() => inspectRecovery(f.options)).toThrow("private"); chmodSync(f.source, 0o600);
    writeFileSync(f.source + "-wal", "synthetic-not-a-snapshot"); expect(() => inspectRecovery(f.options)).toThrow("closed");
    rmSync(f.source + "-wal"); writeFileSync(f.source, "synthetic corrupt database"); expect(() => inspectRecovery(f.options)).toThrow();
  });

  it("refuses schema changes and trigger side effects", () => {
    const f = fixture(); sql(f.source, db => db.exec("CREATE TABLE extra (id TEXT PRIMARY KEY)")); expect(() => inspectRecovery(f.options)).toThrow("incompatible");
    sql(f.target, db => db.exec("CREATE TABLE extra (id TEXT PRIMARY KEY); CREATE TRIGGER nope AFTER INSERT ON extra BEGIN DELETE FROM tasks; END"));
    expect(() => inspectRecovery(f.options)).toThrow("Unsupported");
  });

  it("rejects stale, duplicated, unsafe and colliding decisions", () => {
    const f = fixture(); add(f.source, "tasks", { task_id: "task_collision", title: "Source", status: "completed" }); add(f.target, "tasks", { task_id: "task_collision", title: "Target", status: "completed" });
    const d = conflictDecision(f.options, "tasks", "recovered_goal_task");
    expect(inspectRecovery({ ...f.options, decisions: [{ ...d, sourceRowSha256: "wrong" }] }).issues.map(x => x.code)).toContain("stale-decision");
    expect(inspectRecovery({ ...f.options, decisions: [d, d] }).issues.map(x => x.code)).toContain("duplicate-decision");
    expect(inspectRecovery({ ...f.options, decisions: [{ ...d, newId: "all" }] }).issues.map(x => x.code)).toContain("invalid-alias");
    expect(inspectRecovery({ ...f.options, decisions: [{ ...d, action: "retain-target" }] }).issues.map(x => x.code)).toContain("unsafe-retention");
  });

  it("requires projection reconstruction instead of calling copied graphs current", async () => {
    const f = fixture(); for (const path of [f.source, f.target]) sql(path, db => db.exec("CREATE TABLE graph_nodes (node_id TEXT PRIMARY KEY, properties TEXT NOT NULL); CREATE TABLE graph_checkpoints (projector_id TEXT PRIMARY KEY, projection_version INTEGER NOT NULL, last_applied_cursor INTEGER NOT NULL, updated_at TEXT NOT NULL)"));
    add(f.source, "graph_nodes", { node_id: "node_source", properties: '{"opaque":"synthetic"}' }); add(f.source, "graph_checkpoints", { projector_id: "synthetic", projection_version: 1n, last_applied_cursor: 100n });
    expect(inspectRecovery({ ...f.options, rebuildProjections: false }).issues.map(x => x.code)).toContain("projection-policy-required");
    const result = await f.stage(); expect(result.requiresProjectionRebuild).toBe(true); expect(result.activationReady).toBe(false);
    expect(rows(f.candidate, "graph_nodes")).toEqual(rows(f.source, "graph_nodes")); expect(rows(f.candidate, "graph_checkpoints")[0]!.last_applied_cursor).toBe(0n);
  });

  it("refuses cross-origin bindings through task dependency arrays", () => {
    const f = fixture(); add(f.source, "tasks", { task_id: "task_source", status: "completed", dependencies: '["task_target"]' });
    add(f.target, "tasks", { task_id: "task_target", status: "completed" });
    expect(inspectRecovery(f.options).issues.map(x => x.code)).toContain("cross-origin-orphan-binding");
  });

  it("refuses unrecognized coordinator tables even when both schemas match", () => {
    const f = fixture(); for (const path of [f.source, f.target]) sql(path, db => db.exec("CREATE TABLE other_product_state (id TEXT PRIMARY KEY, accepted_value TEXT)"));
    expect(() => inspectRecovery(f.options)).toThrow("Unsupported recovery table");
  });

  it("handles logical column-order differences using named columns", async () => {
    const f = fixture(); sql(f.target, db => {
      const info = db.pragma("table_info(agents)") as Array<{ name: string; type: string; pk: bigint; notnull: bigint }>;
      const ordered = [...info].reverse();
      db.transaction(() => {
        db.exec("ALTER TABLE agents RENAME TO saved_agents");
        db.exec("CREATE TABLE agents (" + ordered.map(c => `${quote(c.name)} ${c.type}${c.pk ? " PRIMARY KEY" : c.notnull ? " NOT NULL" : ""}`).join(",") + ")");
        db.exec("INSERT INTO agents (" + info.map(c => quote(c.name)).join(",") + ") SELECT " + info.map(c => quote(c.name)).join(",") + " FROM saved_agents");
        db.exec("DROP TABLE saved_agents");
      })();
    });
    add(f.source, "agents", { agent_id: "agent_source", display_name: "Only source", status: "online" });
    expect(inspectRecovery(f.options).issues).toEqual([]); await f.stage();
    expect(rows(f.candidate, "agents").find(r => r.agent_id === "agent_source")).toEqual(rows(f.source, "agents").find(r => r.agent_id === "agent_source"));
  });

  it("retains only reviewed equivalent repository metadata and refuses a tenant change", async () => {
    const f = fixture(); sql(f.source, db => db.prepare("UPDATE repositories SET display_name='Source label'").run());
    const c = inspectRecovery(f.options).conflicts.find(x => x.table === "repositories")!;
    f.options.decisions = [{ ...c, action: "retain-target" }]; await f.stage(); expect(rows(f.candidate, "repositories")).toEqual(rows(f.target, "repositories"));
    sql(f.source, db => db.prepare("UPDATE repositories SET namespace_id='other-tenant'").run());
    const next = inspectRecovery({ ...f.options, decisions: [] }).conflicts.find(x => x.table === "repositories")!;
    expect(inspectRecovery({ ...f.options, decisions: [{ ...next, action: "retain-target" }] }).issues.map(x => x.code)).toContain("unsafe-retention");
  });

  it("aliases event identities and causation references while preserving the target event", async () => {
    const f = fixture(); add(f.source, "events", { event_id: "event_collision", event_type: "source", repository_sequence: 1n });
    add(f.target, "events", { event_id: "event_collision", event_type: "target", repository_sequence: 3n });
    add(f.source, "events", { event_id: "event_child", event_type: "source", repository_sequence: 2n, causation_id: "event_collision", payload: '{"event_id":"event_collision","description":"event_collision"}' });
    f.options.decisions = [conflictDecision(f.options, "events", "recovered_goal_event")]; await f.stage();
    expect(rows(f.candidate, "events").find(r => r.event_id === "event_collision")).toEqual(rows(f.target, "events")[0]);
    const child = rows(f.candidate, "events").find(r => r.event_id === "event_child")!;
    expect(child.causation_id).toBe("recovered_goal_event"); expect(JSON.parse(String(child.payload))).toEqual({ event_id: "recovered_goal_event", description: "event_collision" });
  });

  it("keeps repository and global sequence offsets independent", async () => {
    const f = fixture(); add(f.target, "events", { event_id: "event_repo", repository_sequence: 20n });
    add(f.target, "events", { event_id: "event_global", repository_id: null, repository_sequence: 40n });
    add(f.source, "events", { event_id: "event_source_repo", repository_sequence: 2n });
    add(f.source, "events", { event_id: "event_source_global", repository_id: null, repository_sequence: 3n });
    const result = await f.stage(); expect(result.sequenceOffsets).toEqual({ repo: 20, "ns:tenant-synthetic": 40 });
    const values = rows(f.candidate, "events"); expect(values.find(r => r.event_id === "event_source_repo")!.repository_sequence).toBe(22n);
    expect(values.find(r => r.event_id === "event_source_global")!.repository_sequence).toBe(43n);
  });

  it("continues each real adapter namespace stream above all staged events", async () => {
    const f = fixture();
    add(f.target, "events", { event_id: "event_target_a", repository_id: null, namespace_id: "tenant-a", repository_sequence: 4n });
    add(f.target, "events", { event_id: "event_target_b", repository_id: null, namespace_id: "tenant-b", repository_sequence: 9n });
    add(f.target, "event_sequences", { scope_key: "ns:tenant-a", next_seq: 6n });
    add(f.target, "event_sequences", { scope_key: "ns:tenant-b", next_seq: 12n });
    add(f.source, "events", { event_id: "event_source_a", repository_id: null, namespace_id: "tenant-a", repository_sequence: 2n });
    add(f.source, "events", { event_id: "event_source_b", repository_id: null, namespace_id: "tenant-b", repository_sequence: 3n });
    add(f.source, "event_sequences", { scope_key: "ns:tenant-a", next_seq: 2n });
    add(f.source, "event_sequences", { scope_key: "ns:tenant-b", next_seq: 3n });
    const result = await f.stage();
    expect(result.sequenceOffsets).toEqual({ "ns:tenant-a": 6, "ns:tenant-b": 12 });
    const values = rows(f.candidate, "events");
    expect(values.find(r => r.event_id === "event_source_a")!.repository_sequence).toBe(8n);
    expect(values.find(r => r.event_id === "event_source_b")!.repository_sequence).toBe(15n);
    const storage = createFileSqliteStorage(f.candidate);
    try {
      const append = (namespace_id: string) => storage.appendEvent({
        schema_version: 1, event_type: "synthetic", occurred_at: time, namespace_id,
        repository_id: null, workflow_id: null, task_id: null, attempt_id: null,
        agent_id: null, workspace_session_id: null, correlation_id: null, causation_id: null,
        idempotency_key: null, payload: {}, metadata: {},
      });
      expect(append("tenant-a").repository_sequence).toBe(9);
      expect(append("tenant-b").repository_sequence).toBe(16);
    } finally { storage.close(); }
  });

  it("refuses a target with any potentially active attempt", () => {
    const f = fixture(); add(f.target, "tasks", { task_id: "task_active", status: "running" });
    add(f.target, "task_attempts", { attempt_id: "attempt_active", task_id: "task_active", status: "running", expires_at: time });
    expect(inspectRecovery(f.options).issues.map(x => x.code)).toContain("target-active-attempts");
  });

  it("refuses unsafe numeric event cursors rather than rounding them", () => {
    const f = fixture(); add(f.source, "events", { event_id: "event_unsafe", repository_sequence: 9007199254740993n });
    expect(() => inspectRecovery(f.options)).toThrow("Unsafe recovery counter");
  });

  it("rejects an unknown runtime decision action instead of treating it as an alias", () => {
    const f = fixture(); add(f.source, "tasks", { task_id: "task_collision", title: "Source", status: "completed" }); add(f.target, "tasks", { task_id: "task_collision", title: "Target", status: "completed" });
    const decision = conflictDecision(f.options, "tasks", "recovered_goal_task");
    expect(inspectRecovery({ ...f.options, decisions: [{ ...decision, action: "unrecognized" as RecoveryDecision["action"] }] }).issues.map(x => x.code)).toContain("invalid-decision-action");
  });

  it("does not disclose malformed target metadata in a parse error", () => {
    const f = fixture(); sql(f.target, db => db.prepare("UPDATE repositories SET metadata=?").run("PRIVATE-SYNTHETIC"));
    let error: unknown;
    try { inspectRecovery(f.options); } catch (caught) { error = caught; }
    expect(error).toBeInstanceOf(Error); expect((error as Error).message).toBe("Invalid structured JSON in repositories.metadata");
    expect((error as Error).message).not.toContain("PRIVATE");
  });

  it("does not confuse non-finite archival values with NULL", () => {
    const f = fixture(); for (const path of [f.source, f.target]) sql(path, db => db.exec("CREATE TABLE eval_results (result_id TEXT PRIMARY KEY, score REAL)"));
    add(f.source, "eval_results", { result_id: "metric", score: Infinity }); add(f.target, "eval_results", { result_id: "metric", score: null });
    expect(inspectRecovery(f.options).conflicts.find(c => c.table === "eval_results")!.differentColumns).toEqual(["score"]);
  });

  it("raises ID high waters so the real allocator cannot reuse restored generated identities", async () => {
    const f = fixture(); add(f.source, "tasks", { task_id: "task_10_a", status: "completed" });
    add(f.source, "id_counters", { prefix: "task", next_value: 2n }); add(f.target, "id_counters", { prefix: "task", next_value: 3n });
    const result = await f.stage(); expect(result.counterHighWater.id_counters).toContainEqual({ key: "task", value: 36 });
    const storage = createFileSqliteStorage(f.candidate);
    try { expect(storage.generateId("task").split("_")[1]).toBe("11"); expect(storage.getTask("task_10_a")).toBeDefined(); }
    finally { storage.close(); }
  });
});

describe("typed aliases and fencing recovery review regressions", () => {
  it("keeps a task alias separate from an agent with the same raw identity", async () => {
    const f = fixture();
    for (const path of [f.source, f.target]) add(path, "agents", { agent_id: "shared", display_name: "Same synthetic agent" });
    add(f.source, "tasks", { task_id: "shared", title: "Source", status: "completed" });
    add(f.target, "tasks", { task_id: "shared", title: "Target", status: "completed" });
    add(f.source, "task_attempts", { attempt_id: "attempt_shared", task_id: "shared", agent_id: "shared", status: "completed" });
    add(f.source, "events", { event_id: "event_shared", task_id: "shared", agent_id: "shared", payload: '{"task_id":"shared","agent_id":"shared","task":{"id":"shared","description":"shared"},"agent":{"id":"shared"}}' });
    f.options.decisions = [conflictDecision(f.options, "tasks", "recovered_task_shared")];
    await f.stage();
    expect(rows(f.candidate, "agents").map(r => r.agent_id)).toEqual(["agent", "shared"]);
    const attempt = rows(f.candidate, "task_attempts")[0]!;
    expect(attempt.task_id).toBe("recovered_task_shared"); expect(attempt.agent_id).toBe("shared");
    expect(JSON.parse(String(rows(f.candidate, "events")[0]!.payload))).toEqual({ task_id: "recovered_task_shared", agent_id: "shared", task: { id: "recovered_task_shared", description: "shared" }, agent: { id: "shared" } });
  });

  it("supports independent typed aliases with the same original spelling", async () => {
    const f = fixture();
    add(f.source, "agents", { agent_id: "shared", display_name: "Source agent" });
    add(f.target, "agents", { agent_id: "shared", display_name: "Target agent" });
    add(f.source, "tasks", { task_id: "shared", title: "Source", status: "completed" });
    add(f.target, "tasks", { task_id: "shared", title: "Target", status: "completed" });
    add(f.source, "events", { event_id: "event_shared", task_id: "shared", agent_id: "shared", payload: '{"task_id":"shared","agent_id":"shared","tasks":{"shared":{"title":"shared"}}}' });
    f.options.decisions = [conflictDecision(f.options, "tasks", "recovered_task_shared"), conflictDecision(f.options, "agents", "recovered_agent_shared")];
    await f.stage();
    const event = rows(f.candidate, "events")[0]!;
    expect(event.task_id).toBe("recovered_task_shared"); expect(event.agent_id).toBe("recovered_agent_shared");
    expect(JSON.parse(String(event.payload))).toEqual({ task_id: "recovered_task_shared", agent_id: "recovered_agent_shared", tasks: { recovered_task_shared: { title: "shared" } } });
  });

  it("does not rename a foreign-type orphan when a task is aliased", async () => {
    const f = fixture(); add(f.source, "tasks", { task_id: "shared", title: "Source", status: "completed" }); add(f.target, "tasks", { task_id: "shared", title: "Target", status: "completed" });
    add(f.source, "events", { event_id: "event_orphan", task_id: "shared", agent_id: "shared", payload: '{"agent_id":"shared"}' });
    f.options.decisions = [conflictDecision(f.options, "tasks", "recovered_task_shared")];
    await f.stage(); const event = rows(f.candidate, "events")[0]!;
    expect(event.agent_id).toBe("shared"); expect(JSON.parse(String(event.payload))).toEqual({ agent_id: "shared" });
  });

  it("refuses an untyped JSON identity rather than guessing its entity", () => {
    const f = fixture(); add(f.source, "tasks", { task_id: "shared", title: "Source", status: "completed" }); add(f.target, "tasks", { task_id: "shared", title: "Target", status: "completed" });
    add(f.source, "events", { event_id: "event_untyped", payload: '{"id":"shared"}' });
    f.options.decisions = [conflictDecision(f.options, "tasks", "recovered_task_shared")];
    expect(() => inspectRecovery(f.options)).toThrow("Ambiguous JSON identity"); expect(existsSync(f.candidate)).toBe(false);
  });

  it("keeps the next real claim above a higher lease fencing witness", async () => {
    const f = fixture(); add(f.source, "tasks", { task_id: "task_old", status: "completed" });
    add(f.source, "task_attempts", { attempt_id: "attempt_old", task_id: "task_old", agent_id: "agent", status: "completed", lease_id: "lease_old", fencing_token: 5n });
    add(f.source, "leases", { lease_id: "lease_old", attempt_id: "attempt_old", owner_agent_id: "agent", fencing_token: 90n, status: "released" });
    const before = rows(f.source, "leases"); await f.stage();
    expect(rows(f.candidate, "leases")).toEqual(before);
    const storage = createFileSqliteStorage(f.candidate);
    try {
      storage.saveTask({ ...storage.getTask("task_old")!, task_id: "task_new", status: "queued", required_capabilities: ["coordination"] });
      expect(new CoordinationEngine(storage).claimTask({ taskId: "task_new", agentId: "agent", workspaceSessionId: "synthetic", requiredResources: [] }).fencingToken).toBeGreaterThan(90);
    } finally { storage.close(); }
  });

  it("uses a claim's repository to preserve an orphan attempt and lease fence", async () => {
    const f = fixture();
    add(f.source, "task_attempts", { attempt_id: "attempt_orphan", task_id: "missing_task", status: "completed", fencing_token: 90n, lease_id: "lease_orphan" });
    add(f.source, "leases", { lease_id: "lease_orphan", attempt_id: "attempt_orphan", fencing_token: 100n, status: "released" });
    add(f.source, "resource_claims", { resource_claim_id: "claim_orphan", attempt_id: "attempt_orphan", task_id: "missing_task", lease_id: "lease_orphan", repository_id: "repo", fencing_token: 5n, released: 1n });
    await f.stage();
    expect(rows(f.candidate, "fencing_counters").find(r => r.repository_id === "repo")!.next_token).toBe(100n);
    expect(rows(f.candidate, "task_attempts")).toEqual(rows(f.source, "task_attempts"));
  });

  it.each(["task_attempts", "leases"])("refuses an unattributed nonzero %s fencing witness", table => {
    const f = fixture();
    add(f.source, table, table === "leases" ? { lease_id: "lease_orphan", attempt_id: "missing_attempt", fencing_token: 90n } : { attempt_id: "attempt_orphan", task_id: "missing_task", fencing_token: 90n });
    expect(inspectRecovery(f.options).issues.map(x => x.code)).toContain("unattributed-fence");
    expect(existsSync(f.candidate)).toBe(false);
  });

  it("refuses conflicting repository witnesses instead of choosing a fence scope", () => {
    const f = fixture(); add(f.source, "tasks", { task_id: "task_old", status: "completed" });
    add(f.source, "task_attempts", { attempt_id: "attempt_old", task_id: "task_old", status: "completed", fencing_token: 5n });
    add(f.source, "resource_claims", { resource_claim_id: "claim_old", attempt_id: "attempt_old", task_id: "task_old", repository_id: "other_repo", fencing_token: 5n });
    expect(inspectRecovery(f.options).issues.map(x => x.code)).toContain("ambiguous-fence-scope");
  });
});

describe("recovery retention and typed lookup boundaries", () => {
  it("does not treat inherited object properties as registered identity types", () => {
    const f = fixture(); add(f.source, "tasks", { task_id: "shared", title: "Source", status: "completed" }); add(f.target, "tasks", { task_id: "shared", title: "Target", status: "completed" });
    add(f.source, "events", { event_id: "event_untyped", payload: '{"constructor":{"id":"shared"}}' });
    f.options.decisions = [conflictDecision(f.options, "tasks", "recovered_task_shared")];
    expect(() => inspectRecovery(f.options)).toThrow("Ambiguous JSON identity");
  });

  it("preserves a target graph and resets only its checkpoint cursor for required rebuild", async () => {
    const f = fixture();
    for (const path of [f.source, f.target]) sql(path, db => db.exec("CREATE TABLE graph_nodes (node_id TEXT PRIMARY KEY, properties TEXT NOT NULL); CREATE TABLE graph_checkpoints (projector_id TEXT PRIMARY KEY, projection_version INTEGER NOT NULL, last_applied_cursor INTEGER NOT NULL, updated_at TEXT NOT NULL)"));
    add(f.target, "graph_nodes", { node_id: "target_node", properties: '{"retained":true}' });
    add(f.target, "graph_checkpoints", { projector_id: "target_projector", projection_version: 7n, last_applied_cursor: 222n });
    const before = rows(f.target, "graph_checkpoints")[0]!;
    const result = await f.stage();
    expect(result.requiresProjectionRebuild).toBe(true); expect(result.activationReady).toBe(false);
    expect(rows(f.candidate, "graph_nodes")).toEqual(rows(f.target, "graph_nodes"));
    expect(rows(f.candidate, "graph_checkpoints")).toEqual([{ ...before, last_applied_cursor: 0n }]);
  });

  it("keeps a failed target copy private and explicitly ineligible", async () => {
    const f = fixture(); add(f.source, "tokens", { token_id: "source_token", token_hash: "synthetic_collision" }); add(f.target, "tokens", { token_id: "target_token", token_hash: "synthetic_collision" });
    const inputs = [digest(f.source), digest(f.target)];
    await expect(f.stage()).rejects.toThrow();
    expect(statSync(f.candidate).mode & 0o777).toBe(0o600);
    expect(statSync(f.candidate + ".recovery-manifest.json").mode & 0o777).toBe(0o600);
    expect(rows(f.candidate, "tokens")).toEqual(rows(f.target, "tokens"));
    expect(JSON.parse(readFileSync(f.candidate + ".recovery-manifest.json", "utf8"))).toMatchObject({ status: "STAGING_NOT_READY", activationReady: false });
    expect([digest(f.source), digest(f.target)]).toEqual(inputs);
  });

  it("rejects a snapshot changed while its staged backup is in progress", async () => {
    const f = fixture(); const operation = f.stage();
    add(f.source, "tasks", { task_id: "task_later", status: "completed" });
    await expect(operation).rejects.toThrow("Input snapshot changed during staging");
    expect(JSON.parse(readFileSync(f.candidate + ".recovery-manifest.json", "utf8"))).toMatchObject({ status: "STAGING_NOT_READY", activationReady: false });
  });
});

describe("fence attribution identity links", () => {
  it("attributes an orphan lease through a matching retained claim without making an attempt", async () => {
    const f = fixture(); add(f.source, "leases", { lease_id: "lease_only", attempt_id: "missing_attempt", fencing_token: 120n });
    add(f.source, "resource_claims", { resource_claim_id: "claim_only", lease_id: "lease_only", attempt_id: "missing_attempt", task_id: "missing_task", fencing_token: 3n });
    await f.stage(); expect(rows(f.candidate, "task_attempts")).toHaveLength(0);
    expect(rows(f.candidate, "fencing_counters").find(r => r.repository_id === "repo")!.next_token).toBe(120n);
  });

  it("refuses borrowing a repository through a claim with a different lease attempt", () => {
    const f = fixture(); add(f.source, "leases", { lease_id: "lease_only", attempt_id: "missing_attempt_a", fencing_token: 120n });
    add(f.source, "resource_claims", { resource_claim_id: "claim_wrong_attempt", lease_id: "lease_only", attempt_id: "missing_attempt_b", task_id: "missing_task", fencing_token: 3n });
    expect(inspectRecovery(f.options).issues.map(x => x.code)).toContain("inconsistent-fence-link");
  });

  it("refuses borrowing a repository through an attempt whose lease names another attempt", () => {
    const f = fixture(); add(f.source, "tasks", { task_id: "task_old", status: "completed" });
    add(f.source, "task_attempts", { attempt_id: "attempt_old", task_id: "task_old", status: "completed", lease_id: "lease_wrong", fencing_token: 3n });
    add(f.source, "leases", { lease_id: "lease_wrong", attempt_id: "missing_other_attempt", fencing_token: 120n });
    expect(inspectRecovery(f.options).issues.map(x => x.code)).toContain("inconsistent-fence-link");
  });
});

describe("plaintext attempt error history", () => {
  it.each(["lease-expired", '{"task_id":"shared","description":"historical error text"}'])("preserves the exact error string %s while normalizing typed references", async error => {
    const f = fixture(); add(f.source, "tasks", { task_id: "shared", title: "Source", status: "completed" }); add(f.target, "tasks", { task_id: "shared", title: "Target", status: "completed" });
    add(f.source, "task_attempts", { attempt_id: "attempt_historical", task_id: "shared", status: "expired", error });
    f.options.decisions = [conflictDecision(f.options, "tasks", "recovered_task_shared")];
    await f.stage(); const attempt = rows(f.candidate, "task_attempts")[0]!;
    expect(attempt.task_id).toBe("recovered_task_shared"); expect(attempt.error).toBe(error);
  });
});

describe("derived graph preservation during identity normalization", () => {
  it("retains original projection references for mandatory existing-projector rebuild", async () => {
    const f = fixture();
    for (const path of [f.source, f.target]) sql(path, db => db.exec("CREATE TABLE graph_nodes (node_id TEXT PRIMARY KEY, label TEXT NOT NULL, source_id TEXT NOT NULL, properties TEXT NOT NULL); CREATE TABLE graph_edges (edge_id TEXT PRIMARY KEY, source_ref TEXT NOT NULL, properties TEXT NOT NULL); CREATE TABLE graph_checkpoints (projector_id TEXT PRIMARY KEY, projection_version INTEGER NOT NULL, last_applied_cursor INTEGER NOT NULL, updated_at TEXT NOT NULL)"));
    add(f.source, "tasks", { task_id: "shared", title: "Source", status: "completed" }); add(f.target, "tasks", { task_id: "shared", title: "Target", status: "completed" });
    add(f.source, "graph_nodes", { node_id: "old_projection_node", label: "Task", source_id: "shared", properties: '{"task_id":"shared"}' });
    add(f.source, "graph_edges", { edge_id: "old_projection_edge", source_ref: "shared", properties: '{"task_id":"shared"}' });
    add(f.source, "graph_checkpoints", { projector_id: "existing_projector", projection_version: 7n, last_applied_cursor: 22n });
    f.options.decisions = [conflictDecision(f.options, "tasks", "recovered_task_shared")];
    const originals = { nodes: rows(f.source, "graph_nodes"), edges: rows(f.source, "graph_edges") };
    expect(inspectRecovery({ ...f.options, rebuildProjections: false }).issues.map(i => i.code)).toContain("projection-policy-required");
    const result = await f.stage(); expect(result.requiresProjectionRebuild).toBe(true); expect(result.activationReady).toBe(false);
    expect(rows(f.candidate, "graph_nodes")).toEqual(originals.nodes); expect(rows(f.candidate, "graph_edges")).toEqual(originals.edges);
    expect(rows(f.candidate, "tasks").find(r => r.task_id === "recovered_task_shared")!.title).toBe("Source");
    expect(rows(f.candidate, "tasks").find(r => r.task_id === "shared")!.title).toBe("Target");
    expect(rows(f.candidate, "graph_checkpoints")[0]!.last_applied_cursor).toBe(0n);
  });
});


describe("target authority independent of attempt status", () => {
  it.each([
    ["leases", "2099-01-01T00:00:00Z"], ["leases", time],
    ["resource_claims", "2099-01-01T00:00:00Z"], ["resource_claims", time],
  ])("refuses unreleased target %s even with terminal attempt and expiry %s", async (table, expiresAt) => {
    const f = fixture();
    add(f.target, "tasks", { task_id: "target_task", status: "completed" });
    add(f.target, "task_attempts", { attempt_id: "target_attempt", task_id: "target_task", agent_id: "agent", workspace_session_id: "legacy_missing", attempt_number: 1n, status: "completed", lease_id: "target_lease", fencing_token: 50n, expires_at: expiresAt!, completed_at: time });
    add(f.target, "leases", { lease_id: "target_lease", owner_agent_id: "agent", attempt_id: "target_attempt", status: table === "leases" ? "active" : "released", fencing_token: 50n, expires_at: expiresAt!, released_at: table === "leases" ? null : time });
    if (table === "resource_claims") add(f.target, "resource_claims", { resource_claim_id: "target_claim", task_id: "target_task", attempt_id: "target_attempt", resource_type: "path", resource_key: "synthetic/owned.ts", mode: "write", lease_id: "target_lease", fencing_token: 50n, expires_at: expiresAt!, released: 0n });
    const before = [digest(f.source), digest(f.target)];
    const code = table === "leases" ? "target-active-leases" : "target-active-claims";
    expect(inspectRecovery(f.options).issues.map(i => i.code)).toContain(code);
    await expect(f.stage()).rejects.toThrow(code);
    expect([digest(f.source), digest(f.target)]).toEqual(before);
    expect(existsSync(f.candidate)).toBe(false); expect(existsSync(f.candidate + ".recovery-manifest.json")).toBe(false);
  });
});
