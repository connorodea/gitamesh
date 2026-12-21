/** Offline, one-shot SQLite recovery. This module never opens a daemon or activates a store. */
import Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { closeSync, existsSync, openSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

type Value = string | number | bigint | Buffer | null;
type Row = Record<string, Value>;
type Db = Database.Database;
interface Table { name: string; columns: string[]; keys: string[]; rows: Row[]; cursors: Map<string, number> }
interface Snapshot { path: string; sha256: string; db: Db; tables: Map<string, Table> }

export interface RecoveryDecision {
  table: string;
  /** Ordered primary-key values, as returned by inspectRecovery. */
  key: string;
  sourceRowSha256: string;
  targetRowSha256?: string;
  action: "alias-source" | "retain-target";
  newId?: string;
}
export interface RecoveryOptions {
  source: string;
  target: string;
  decisions?: RecoveryDecision[];
  /** Acknowledges normalized event references/cursors; raw snapshots remain the originals. */
  remapHistory?: boolean;
  /** Copied graph rows are not reconstruction proof. All graph checkpoints must be rebuilt. */
  rebuildProjections?: boolean;
}
export interface RecoveryIssue { code: string; table: string; key: string; detail: string }
export interface RecoveryConflict {
  table: string; key: string; sourceRowSha256: string; targetRowSha256: string;
  differentColumns: string[];
}
export interface RecoveryPlan {
  source: { path: string; sha256: string };
  target: { path: string; sha256: string };
  counts: Record<string, { source: number; target: number; inserted: number; equal: number }>;
  conflicts: RecoveryConflict[];
  issues: RecoveryIssue[];
  sequenceOffsets: Record<string, number>;
  eventCursorMap: Array<{ source: number; candidate: number }>;
  transformations: Array<{ table: string; key: string; sourceRowSha256: string; candidateRowSha256: string }>;
  decisions: RecoveryDecision[];
  counterHighWater: Record<string, Array<{ key: string; value: number }>>;
  requiresProjectionRebuild: boolean;
  /** Never true: a staged file is not a fenced, reviewed, activated authority. */
  activationReady: false;
}

const q = (s: string) => '"' + s.replaceAll('"', '""') + '"';
const hash = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
function stable(v: unknown): string {
  if (typeof v === "bigint") return `{"integer":${JSON.stringify(v.toString())}}`;
  if (typeof v === "number" && !Number.isFinite(v)) return `{"float":${JSON.stringify(String(v))}}`;
  if (Buffer.isBuffer(v)) return `{"blob":${JSON.stringify(v.toString("hex"))}}`;
  if (Array.isArray(v)) return "[" + v.map(stable).join(",") + "]";
  if (v !== null && typeof v === "object") {
    return "{" + Object.entries(v).sort(([a], [b]) => a.localeCompare(b))
      .map(([k, x]) => JSON.stringify(k) + ":" + stable(x)).join(",") + "}";
  }
  const result = JSON.stringify(v);
  if (result === undefined) throw new Error("Unsupported recovery value");
  return result;
}
export const recoveryRowSha256 = (row: Record<string, unknown>): string => hash(stable(row));
function integer(v: unknown): number {
  const n = typeof v === "bigint" ? Number(v) : v;
  if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0) throw new Error("Unsafe recovery counter/cursor");
  return n;
}
function plus(a: number, b: number): number { return integer(a + b); }
const keyOf = (t: Table, r: Row) => stable(t.keys.map(k => r[k]));
const index = (t: Table) => new Map(t.rows.map(r => [keyOf(t, r), r]));
const same = (a: Row, b: Row) => recoveryRowSha256(a) === recoveryRowSha256(b);
const rowIdentity = (table: string, key: string) => stable([table, key]);
// Match SqliteStorageAdapter.appendEvent exactly: global streams belong to namespaces.
const eventScope = (row: Row) => String(row.repository_id ?? `ns:${row.namespace_id}`);
// Attempt error is protocol TEXT, even if its bytes happen to resemble JSON.
const jsonColumns = new Set(["metadata", "payload", "properties", "dependencies", "changes", "result_json"]);
const coordinatorTables = new Set([
  "repositories", "worktrees", "agents", "workspace_sessions", "workflows", "tasks", "task_attempts",
  "resource_claims", "leases", "events", "event_sequences", "fencing_counters", "idempotency_keys",
  "id_counters", "tokens", "messages", "message_acks", "task_revisions", "task_notes", "path_locks",
  "agent_traces", "trace_spans", "eval_datasets", "eval_dataset_items", "eval_experiments", "eval_results",
  "prompt_templates", "guardrail_rules", "redteam_runs", "integration_candidates", "devices",
  "graph_nodes", "graph_edges", "graph_checkpoints", "webhooks", "webhook_deliveries", "schema_migrations",
]);
const aliasableTables = new Set(["tasks", "events", "task_revisions", "tokens", "workflows", "agents"]);
const identifier = (k: string) => /(?:_id|_ids|Id|Ids)$/.test(k)
  || ["id", "dependencies", "from", "to", "changed_by", "source_ref"].includes(k);

type Aliases = Map<string, Map<string, string>>;
const normalizedField = (field: string) => field.replace(/[A-Z]/g, c => "_" + c.toLowerCase());
const ownReference = (types: Record<string, string>, key: string) => Object.hasOwn(types, key) ? types[key] : undefined;
const contextualFields = new Set(["id", "old", "new", "value", "before", "after"]);
const aliasedId = (aliases: Aliases, table: string | undefined, id: string) => table ? aliases.get(table)?.get(id) ?? id : id;
const hasAliasId = (aliases: Aliases, id: string) => [...aliases.values()].some(ids => ids.has(id));
function referenceType(field: string, inherited?: string): string | undefined {
  const normalized = normalizedField(field);
  return ownReference(jsonReferenceTables, normalized) ?? (contextualFields.has(normalized) ? inherited : undefined);
}
function rewrittenJson(v: unknown, field: string, aliases: Aliases, inherited?: string,
  collect?: (reference: { table: string; id: string }) => void): unknown {
  const normalized = normalizedField(field), reference = referenceType(field, inherited);
  if (typeof v === "string") {
    if (v === "all" && ["to", "to_agent_id"].includes(normalized)) return v;
    if (reference) { collect?.({ table: reference, id: v }); return aliasedId(aliases, reference, v); }
    if (identifier(field) && hasAliasId(aliases, v)) throw new Error("Ambiguous JSON identity; an entity type is required");
    return v;
  }
  if (Array.isArray(v)) return v.map(x => rewrittenJson(x, field, aliases, inherited, collect));
  if (v && typeof v === "object") {
    const dictionary = ownReference(dictionaryReferences, normalized);
    const context = reference ?? ownReference(objectReferences, normalized);
    const out: Record<string, unknown> = Object.create(null);
    for (const [key, value] of Object.entries(v)) {
      if (dictionary) collect?.({ table: dictionary, id: key });
      // Field labels are never identity values. Only explicitly typed dictionaries rename keys.
      if (!dictionary && !referenceType(key, context) && !ownReference(objectReferences, normalizedField(key)) && hasAliasId(aliases, key)) {
        throw new Error("Ambiguous JSON identity key; a typed dictionary is required");
      }
      const next = dictionary ? aliasedId(aliases, dictionary, key) : key;
      if (Object.hasOwn(out, next)) throw new Error("Alias would overwrite a JSON identity key");
      out[next] = rewrittenJson(value, dictionary ? "id" : key, aliases, dictionary ?? context, collect);
    }
    return out;
  }
  return v;
}
function rewrite(r: Row, aliases: Aliases, table: Table): Row {
  // Derived graph rows are retained history, not a second graph normalizer. Rebuild is mandatory.
  if (table.name.startsWith("graph_")) return { ...r };
  return Object.fromEntries(Object.entries(r).map(([k, v]) => {
    if (typeof v !== "string") return [k, v];
    if (!jsonColumns.has(k)) {
      const reference = table.keys.includes(k) ? table.name : ownReference(references[table.name] ?? {}, k) ?? referenceType(k);
      if (reference) return [k, aliasedId(aliases, reference, v)];
      if (identifier(k) && hasAliasId(aliases, v)) throw new Error(`Ambiguous scalar identity in ${table.name}.${k}; an entity type is required`);
      return [k, v];
    }
    let parsed: unknown;
    try { parsed = JSON.parse(v); } catch { throw new Error(`Invalid structured JSON in ${k}`); }
    const changed = rewrittenJson(parsed, k, aliases);
    return [k, stable(parsed) === stable(changed) ? v : JSON.stringify(changed)];
  }));
}

function snapshot(path: string): Snapshot {
  const full = realpathSync(path);
  const info = statSync(full);
  if (!info.isFile() || (info.mode & 0o077) !== 0) throw new Error("Recovery snapshots must be private regular files");
  for (const suffix of ["-wal", "-journal"]) {
    if (existsSync(full + suffix) && statSync(full + suffix).size > 0) throw new Error("Use a closed, consistent snapshot, not a live SQLite store");
  }
  const sha256 = hash(readFileSync(full));
  const db = new Database(full, { readonly: true, fileMustExist: true });
  try {
    db.defaultSafeIntegers(true);
    db.pragma("query_only = ON");
    if (db.pragma("integrity_check", { simple: true }) !== "ok") throw new Error("Snapshot integrity check failed");
    const objects = db.prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").all() as Row[];
    if (objects.some(x => x.type === "trigger" || x.type === "view" || /CREATE\s+VIRTUAL/i.test(String(x.sql)))) {
      throw new Error("Unsupported recovery schema objects");
    }
    const tables = new Map<string, Table>();
    for (const object of objects.filter(x => x.type === "table")) {
      const name = String(object.name);
      const cols = db.pragma(`table_info(${q(name)})`) as Row[];
      const keys = cols.filter(x => integer(x.pk) > 0).sort((a, b) => integer(a.pk) - integer(b.pk)).map(x => String(x.name));
      if (keys.length === 0) throw new Error("Every recovered table requires an explicit primary key");
      const rows = db.prepare(`SELECT * FROM ${q(name)}`).all() as Row[];
      const table: Table = { name, columns: cols.map(x => String(x.name)), keys, rows, cursors: new Map() };
      if (name === "events") {
        for (const r of db.prepare('SELECT rowid AS "__recovery_cursor", * FROM events ORDER BY rowid').all() as Row[]) {
          table.cursors.set(keyOf(table, r), integer(r.__recovery_cursor));
        }
      }
      tables.set(name, table);
    }
    return { path: full, sha256, db, tables };
  } catch (error) { db.close(); throw error; }
}
function schema(s: Snapshot): string {
  return stable([...s.tables.keys()].sort().map(name => {
    const columns = (s.db.pragma(`table_info(${q(name)})`) as Row[])
      .map(({ cid: _cid, ...rest }) => rest).sort((a, b) => String(a.name).localeCompare(String(b.name)));
    const unique = (s.db.pragma(`index_list(${q(name)})`) as Row[]).filter(i => integer(i.unique) > 0)
      .map(i => ({ partial: i.partial, columns: (s.db.pragma(`index_info(${q(String(i.name))})`) as Row[]).map(({ cid: _cid, ...rest }) => rest),
        sql: (s.db.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND name=?").get(i.name) as Row | undefined)?.sql ?? null }))
      .sort((a, b) => stable(a).localeCompare(stable(b)));
    return { name, columns, unique };
  }));
}

const references: Record<string, Record<string, string>> = {
  tasks: { repository_id: "repositories", workflow_id: "workflows", parent_task_id: "tasks" },
  task_attempts: { task_id: "tasks", agent_id: "agents", workspace_session_id: "workspace_sessions", lease_id: "leases" },
  leases: { owner_agent_id: "agents", attempt_id: "task_attempts" },
  resource_claims: { repository_id: "repositories", task_id: "tasks", attempt_id: "task_attempts", lease_id: "leases" },
  task_notes: { task_id: "tasks", agent_id: "agents" },
  task_revisions: { task_id: "tasks", changed_by: "agents" },
  workspace_sessions: { repository_id: "repositories", worktree_id: "worktrees", agent_id: "agents" },
  worktrees: { repository_id: "repositories" },
  workflows: { repository_id: "repositories" },
  events: { repository_id: "repositories", workflow_id: "workflows", task_id: "tasks", attempt_id: "task_attempts", agent_id: "agents", workspace_session_id: "workspace_sessions", causation_id: "events" },
  message_acks: { message_id: "messages", agent_id: "agents" },
  eval_dataset_items: { dataset_id: "eval_datasets" },
  eval_results: { experiment_id: "eval_experiments", item_id: "eval_dataset_items" },
  trace_spans: { trace_id: "agent_traces" },
  messages: { from_agent_id: "agents", to_agent_id: "agents", task_id: "tasks", repository_id: "repositories" },
};

const jsonReferenceTables: Record<string, string> = Object.assign({}, ...Object.values(references), {
  event_id: "events", revision_id: "task_revisions", token_id: "tokens", dependencies: "tasks", from: "agents", to: "agents",
});
const objectReferences: Record<string, string> = {
  task: "tasks", attempt: "task_attempts", lease: "leases", agent: "agents", workflow: "workflows",
  repository: "repositories", event: "events", message: "messages", worktree: "worktrees",
  workspace_session: "workspace_sessions", revision: "task_revisions", token: "tokens",
};
const dictionaryReferences: Record<string, string> = {
  tasks: "tasks", agents: "agents", events: "events", workflows: "workflows", tokens: "tokens",
  task_revisions: "task_revisions", repositories: "repositories",
};
function structuredReferences(value: unknown, field: string): Array<{ table: string; id: string }> {
  const found: Array<{ table: string; id: string }> = [];
  rewrittenJson(value, field, new Map(), undefined, reference => found.push(reference));
  return found;
}

interface Prepared { plan: RecoveryPlan; source: Snapshot; target: Snapshot; incoming: Map<string, Row[]>; counters: Map<string, Row[]>; eventCursorsById: Map<string, number> }
function potentiallyActive(table: string, row: Row): boolean {
  return table === "task_attempts" ? ["created", "leased", "running"].includes(String(row.status))
    : table === "leases" ? row.status === "active"
    : table === "resource_claims" ? integer(row.released) === 0 : false;
}

function prepare(options: RecoveryOptions): Prepared {
  const source = snapshot(options.source);
  let target: Snapshot;
  try { target = snapshot(options.target); } catch (e) { source.db.close(); throw e; }
  try {
    const a = statSync(source.path), b = statSync(target.path);
    if (a.dev === b.dev && a.ino === b.ino) throw new Error("Source and target must be different snapshots");
    if (schema(source) !== schema(target)) throw new Error("Snapshot schemas are incompatible");
    if ([...source.tables.keys()].some(name => !coordinatorTables.has(name))
      || ["repositories", "tasks", "events", "task_attempts", "leases", "resource_claims", "tokens"].some(name => !source.tables.has(name))) {
      throw new Error("Unsupported recovery table set; only known Gitamesh snapshots are supported");
    }
    const plan: RecoveryPlan = { source: { path: source.path, sha256: source.sha256 }, target: { path: target.path, sha256: target.sha256 },
      counts: {}, conflicts: [], issues: [], sequenceOffsets: {}, eventCursorMap: [], transformations: [],
      decisions: structuredClone(options.decisions ?? []), counterHighWater: {}, requiresProjectionRebuild: false, activationReady: false };
    const issue = (code: string, table: string, key: string, detail: string) => plan.issues.push({ code, table, key, detail });
    for (const [table, code] of [["task_attempts", "target-active-attempts"], ["leases", "target-active-leases"], ["resource_claims", "target-active-claims"]] as const) {
      if ((target.tables.get(table)?.rows ?? []).some(row => potentiallyActive(table, row))) {
        issue(code, table, "", "This bounded recovery requires a target with no potentially active attempts, leases or resource claims");
      }
    }
    const decisions = new Map<string, RecoveryDecision>();
    const aliases: Aliases = new Map();
    const retained = new Set<string>();
    for (const decision of plan.decisions) {
      if (!["alias-source", "retain-target"].includes(decision.action)) {
        issue("invalid-decision-action", String(decision.table), String(decision.key), "Unknown recovery action"); continue;
      }
      const table = source.tables.get(decision.table), other = target.tables.get(decision.table);
      const identity = rowIdentity(decision.table, decision.key);
      if (decisions.has(identity)) { issue("duplicate-decision", decision.table, decision.key, "Only one decision per identity"); continue; }
      decisions.set(identity, decision);
      const row = table && index(table).get(decision.key), old = other && index(other).get(decision.key);
      if (!row || recoveryRowSha256(row) !== decision.sourceRowSha256 || (old ? recoveryRowSha256(old) : undefined) !== decision.targetRowSha256) {
        issue("stale-decision", decision.table, decision.key, "Decision must bind the exact source and target rows"); continue;
      }
      if (decision.action === "retain-target") {
        const different = old ? Object.keys(row).filter(k => !same({ v: row[k]! }, { v: old[k]! })) : [];
        const allowed = decision.table === "repositories" ? ["display_name", "created_at"] : decision.table === "schema_migrations" ? ["applied_at"] : [];
        if (!old || allowed.length === 0 || different.some(k => !allowed.includes(k))) {
          issue("unsafe-retention", decision.table, decision.key, "Only equivalent repository/migration identity metadata may retain target"); continue;
        }
        retained.add(identity);
      } else {
        if (!aliasableTables.has(decision.table)) { issue("unsupported-alias", decision.table, decision.key, "This bounded recovery does not alias unknown record types"); continue; }
        if (table!.keys.length !== 1 || typeof row[table!.keys[0]!] !== "string" || !decision.newId || !/^recovered_[A-Za-z0-9_.:-]{1,240}$/.test(decision.newId)) {
          issue("invalid-alias", decision.table, decision.key, "Alias requires one string primary key and a bounded new identity"); continue;
        }
        const id = String(row[table!.keys[0]!]);
        if (["all", "default", "__global__"].includes(id)) { issue("invalid-alias", decision.table, decision.key, "Reserved routing identities cannot be relabelled"); continue; }
        if (decision.newId === id || [...source.tables.values(), ...target.tables.values()].some(t => t.rows.some(r => t.keys.some(k => r[k] === decision.newId)))
          || [...aliases.values()].some(ids => [...ids.values()].includes(decision.newId!)) || aliases.get(decision.table)?.has(id)) {
          issue("alias-collision", decision.table, decision.key, "Alias must be a new globally distinct identity"); continue;
        }
        if (decision.table === "tasks") {
          const settled = (r: Row | undefined) => r && ["completed", "failed", "cancelled", "dead_letter"].includes(String(r.status));
          const active = (s: Snapshot) => (s.tables.get("task_attempts")?.rows ?? []).some(r => r.task_id === id && ["created", "leased", "running"].includes(String(r.status)));
          if (!settled(row) || (old && !settled(old)) || active(source) || active(target)) {
            issue("active-task-alias", decision.table, decision.key, "Only settled historical task identities may be aliased"); continue;
          }
        }
        if (["id_counters", "fencing_counters", "event_sequences", "schema_migrations", "repositories", "graph_checkpoints"].includes(decision.table)) {
          issue("unsupported-alias", decision.table, decision.key, "Counter, repository and projection identities are not remappable"); continue;
        }
        if (!aliases.has(decision.table)) aliases.set(decision.table, new Map());
        aliases.get(decision.table)!.set(id, decision.newId);
      }
    }
    const incoming = new Map<string, Row[]>(), counters = new Map<string, Row[]>();
    const eventCursorsById = new Map<string, number>();
    const counterColumns: Record<string, string> = { id_counters: "next_value", fencing_counters: "next_token", event_sequences: "next_seq" };
    const targetEvents = target.tables.get("events");
    let targetCursorMax = 0;
    for (const cursor of targetEvents?.cursors.values() ?? []) targetCursorMax = Math.max(targetCursorMax, cursor);
    const targetSequences = new Map<string, number>();
    for (const r of target.tables.get("event_sequences")?.rows ?? []) targetSequences.set(String(r.scope_key), integer(r.next_seq));
    for (const r of targetEvents?.rows ?? []) {
      const scope = eventScope(r);
      targetSequences.set(scope, Math.max(targetSequences.get(scope) ?? 0, integer(r.repository_sequence)));
    }
    for (const r of source.tables.get("events")?.rows ?? []) {
      const scope = eventScope(r);
      plan.sequenceOffsets[scope] = targetSequences.get(scope) ?? 0;
    }
    for (const table of source.tables.values()) {
      const targetTable = target.tables.get(table.name)!;
      const other = index(targetTable), out: Row[] = [];
      incoming.set(table.name, out);
      plan.counts[table.name] = { source: table.rows.length, target: targetTable.rows.length, inserted: 0, equal: 0 };
      const column = counterColumns[table.name];
      if (column) {
        const all = new Map(other);
        for (const r of table.rows) {
          const key = keyOf(table, r), previous = all.get(key);
          let value = integer(r[column]);
          if (table.name === "event_sequences") value = plus(value, plan.sequenceOffsets[String(r.scope_key)] ?? 0);
          if (previous) value = Math.max(value, integer(previous[column]));
          all.set(key, { ...r, [column]: BigInt(value) });
        }
        counters.set(table.name, [...all.values()]); continue;
      }
      if (["webhooks", "webhook_deliveries"].includes(table.name) && (table.rows.length || targetTable.rows.length)) {
        issue("unsupported-side-effects", table.name, "", "Webhook secrets, delivery cursors and side effects require their own reviewed recovery");
      }
      if (table.name.startsWith("graph_") && (table.rows.length || targetTable.rows.length)) {
        plan.requiresProjectionRebuild = true;
        if (!options.rebuildProjections) issue("projection-policy-required", table.name, "", "Explicitly require reconstruction; copied rows are not a reconstructed projection");
      }
      for (const original of table.rows) {
        const key = keyOf(table, original), old = other.get(key), identity = rowIdentity(table.name, key);
        const reidentified = table.keys.length === 1 && aliases.get(table.name)?.has(String(original[table.keys[0]!]));
        if (old && same(original, old) && !reidentified) {
          plan.counts[table.name]!.equal++;
          if (table.name === "events") plan.eventCursorMap.push({ source: table.cursors.get(key)!, candidate: targetTable.cursors.get(key)! });
          continue;
        }
        if (old && !same(original, old)) {
          plan.conflicts.push({ table: table.name, key, sourceRowSha256: recoveryRowSha256(original), targetRowSha256: recoveryRowSha256(old),
            differentColumns: table.columns.filter(k => !same({ v: original[k]! }, { v: old[k]! })) });
          if (retained.has(identity)) continue;
          if (!decisions.has(identity) || !aliases.get(table.name)?.has(String(original[table.keys[0]!]))) {
            issue("unresolved-collision", table.name, key, "Different same-key records require an explicit digest-bound decision"); continue;
          }
        }
        const row = rewrite(original, aliases, table);
        if (table.name === "events") {
          const offset = plan.sequenceOffsets[eventScope(row)] ?? 0;
          if (offset && !options.remapHistory) issue("history-policy-required", table.name, key, "Shared sequence streams require archived originals and an explicit normalized transfer policy");
          row.repository_sequence = BigInt(plus(integer(row.repository_sequence), offset));
          const cursor = plus(targetCursorMax, table.cursors.get(key)!);
          plan.eventCursorMap.push({ source: table.cursors.get(key)!, candidate: cursor });
          eventCursorsById.set(String(row.event_id), cursor);
        }
        if (table.name === "graph_checkpoints" && options.rebuildProjections) row.last_applied_cursor = 0n;
        if (other.has(keyOf(table, row))) { issue("transformed-collision", table.name, key, "Transformed row would overwrite target"); continue; }
        if (!same(original, row)) plan.transformations.push({ table: table.name, key, sourceRowSha256: recoveryRowSha256(original), candidateRowSha256: recoveryRowSha256(row) });
        if (potentiallyActive(table.name, original) && !same(original, row)) {
          issue("claim-identity-change", table.name, key, "Potentially active attempt, lease and resource-claim records must remain byte-identical");
        }
        out.push(row); plan.counts[table.name]!.inserted++;
      }
    }
    const primaryValues = (tables: Map<string, Table>, data?: Map<string, Row[]>) => new Map([...tables].map(([name, table]) =>
      [name, new Set((data ? data.get(name) ?? [] : table.rows).map(r => r[table.keys[0]!]))]));
    const sourceKeys = primaryValues(source.tables), targetKeys = primaryValues(target.tables), incomingKeys = primaryValues(source.tables, incoming);
    // A legacy orphan must not acquire an unrelated identity from the other store.
    for (const [origin, foreign, normalized] of [[source, target, true], [target, source, false]] as const) {
      for (const [tableName, links] of Object.entries(references)) {
        for (const original of origin.tables.get(tableName)?.rows ?? []) {
          const row = normalized ? rewrite(original, aliases, origin.tables.get(tableName)!) : original;
          for (const [column, reference] of Object.entries(links)) {
            const id = original[column];
            if (typeof id !== "string") continue;
            if (tableName === "messages" && column === "to_agent_id" && id === "all") continue;
            const local = origin.tables.get(reference), other = foreign.tables.get(reference);
            if (!local || !other || local.keys.length !== 1 || other.keys.length !== 1) continue;
            const localKeys = normalized ? sourceKeys : targetKeys;
            if (localKeys.get(reference)?.has(id)) continue;
            const foreignKeys = normalized ? targetKeys : incomingKeys;
            if (foreignKeys.get(reference)?.has(row[column])) {
              issue("cross-origin-orphan-binding", tableName, keyOf(origin.tables.get(tableName)!, original), `${column} would silently bind an orphan to another origin`);
            }
          }
        }
      }
      for (const table of [...origin.tables.values()].filter(t => !t.name.startsWith("graph_"))) for (const original of table.rows) {
        for (const column of jsonColumns) {
          const value = original[column];
          if (typeof value !== "string") continue;
          let parsed: unknown;
          try { parsed = JSON.parse(value); } catch { throw new Error(`Invalid structured JSON in ${table.name}.${column}`); }
          if (column === "dependencies" && (!Array.isArray(parsed) || parsed.some(x => typeof x !== "string"))) throw new Error("Invalid task dependency identities");
          for (const reference of structuredReferences(parsed, column)) {
            const localKeys = normalized ? sourceKeys : targetKeys;
            if (localKeys.get(reference.table)?.has(reference.id)) continue;
            const foreignKeys = normalized ? targetKeys : incomingKeys;
            const next = normalized ? aliasedId(aliases, reference.table, reference.id) : reference.id;
            if (foreignKeys.get(reference.table)?.has(next)) issue("cross-origin-orphan-binding", table.name, keyOf(table, original), `${column} would bind a structural JSON reference to another origin`);
          }
        }
      }
    }
    // Required counters are last-allocated values, not promises that the imported values were safe.
    const combined = (name: string) => [...target.tables.get(name)?.rows ?? [], ...incoming.get(name) ?? []];
    const raise = (tableName: string, keyColumn: string, key: string, valueColumn: string, value: number) => {
      const list = counters.get(tableName);
      if (!list) { issue("missing-counter-table", tableName, key, "Counter witness has no table"); return; }
      const row = list.find(r => r[keyColumn] === key);
      if (row) row[valueColumn] = BigInt(Math.max(integer(row[valueColumn]), value));
      else list.push({ [keyColumn]: key, [valueColumn]: BigInt(value) });
    };
    for (const row of combined("events")) raise("event_sequences", "scope_key", eventScope(row), "next_seq", integer(row.repository_sequence));
    const tasks = new Map(combined("tasks").map(r => [r.task_id, r]));
    const sessions = new Map(combined("workspace_sessions").map(r => [r.workspace_session_id, r]));
    const attempts = combined("task_attempts"), leases = combined("leases"), claims = combined("resource_claims");
    const attemptRows = new Map(attempts.map(r => [r.attempt_id, r])), leaseRows = new Map(leases.map(r => [r.lease_id, r]));
    const byAttempt = new Map<string, Set<string>>(), byLease = new Map<string, Set<string>>();
    const assign = (map: Map<string, Set<string>>, id: Value | undefined, repository: Value | undefined) => {
      if (typeof id !== "string" || !id || typeof repository !== "string" || !repository.trim()) return;
      if (!map.has(id)) map.set(id, new Set());
      map.get(id)!.add(repository);
    };
    const scopesOf = (map: Map<string, Set<string>>, id: Value | undefined) => typeof id === "string" ? map.get(id) ?? new Set<string>() : new Set<string>();
    // Typed envelope/claim/session witnesses can attribute legacy orphan attempts without inventing a task.
    for (const row of claims) {
      const lease = leaseRows.get(row.lease_id), attempt = attemptRows.get(row.attempt_id);
      if ((lease && lease.attempt_id !== row.attempt_id) || (attempt && attempt.task_id !== row.task_id)) {
        issue("inconsistent-fence-link", "resource_claims", String(row.resource_claim_id), "Claim, lease and attempt identity witnesses disagree");
      }
      assign(byAttempt, row.attempt_id, row.repository_id); assign(byLease, row.lease_id, row.repository_id);
      if (typeof row.repository_id === "string" && row.repository_id.trim()) raise("fencing_counters", "repository_id", row.repository_id, "next_token", integer(row.fencing_token));
      else if (integer(row.fencing_token) > 0) issue("unattributed-fence", "resource_claims", String(row.resource_claim_id), "Nonzero fencing witness requires a repository");
    }
    for (const row of combined("events")) assign(byAttempt, row.attempt_id, row.repository_id);
    for (const row of attempts) {
      const lease = leaseRows.get(row.lease_id);
      if (lease && lease.attempt_id !== row.attempt_id) issue("inconsistent-fence-link", "task_attempts", String(row.attempt_id), "Attempt and lease identity witnesses disagree");
      assign(byAttempt, row.attempt_id, tasks.get(row.task_id)?.repository_id);
      assign(byAttempt, row.attempt_id, sessions.get(row.workspace_session_id)?.repository_id);
    }
    for (const row of attempts) for (const repository of scopesOf(byAttempt, row.attempt_id)) assign(byLease, row.lease_id, repository);
    const fence = (table: string, id: Value | undefined, token: Value | undefined, scopes: Set<string>) => {
      if (token === null || token === undefined || integer(token) === 0) return;
      if (scopes.size !== 1) {
        issue(scopes.size ? "ambiguous-fence-scope" : "unattributed-fence", table, String(id), "Nonzero fencing witness requires one consistent typed repository scope");
        return;
      }
      raise("fencing_counters", "repository_id", [...scopes][0]!, "next_token", integer(token));
    };
    for (const row of attempts) fence("task_attempts", row.attempt_id, row.fencing_token, scopesOf(byAttempt, row.attempt_id));
    for (const row of leases) {
      const scopes = new Set([...scopesOf(byAttempt, row.attempt_id), ...scopesOf(byLease, row.lease_id)]);
      fence("leases", row.lease_id, row.fencing_token, scopes);
    }
    for (const counter of counters.get("id_counters") ?? []) {
      const prefix = String(counter.prefix) + "_";
      for (const table of source.tables.values()) {
        for (const row of combined(table.name)) for (const k of table.keys) {
          const id = row[k];
          if (typeof id !== "string" || !id.startsWith(prefix)) continue;
          const match = /^([0-9a-z]+)_[0-9a-z]+$/.exec(id.slice(prefix.length));
          if (match) counter.next_value = BigInt(Math.max(integer(counter.next_value), integer(parseInt(match[1]!, 36))));
        }
      }
    }
    for (const [name, rows] of counters) {
      const table = source.tables.get(name)!;
      plan.counterHighWater[name] = rows.map(row => ({ key: String(row[table.keys[0]!]), value: integer(row[counterColumns[name]!]!) }));
    }
    return { plan, source, target, incoming, counters, eventCursorsById };
  } catch (error) { source.db.close(); target.db.close(); throw error; }
}

export function inspectRecovery(options: RecoveryOptions): RecoveryPlan {
  const prepared = prepare(options);
  try { return prepared.plan; } finally { prepared.source.db.close(); prepared.target.db.close(); }
}

export async function stageRecovery(options: RecoveryOptions & {
  candidate: string;
  expectedSourceSha256: string;
  expectedTargetSha256: string;
}): Promise<RecoveryPlan & { candidate: string; candidateSha256: string; status: "STAGED_REQUIRES_ACTIVATION_REVIEW" }> {
  const p = prepare(options);
  try {
    if (p.source.sha256 !== options.expectedSourceSha256 || p.target.sha256 !== options.expectedTargetSha256) throw new Error("Snapshot identity changed since review");
    if (p.plan.issues.length) throw new Error("Recovery refused: " + [...new Set(p.plan.issues.map(i => i.code))].join(", "));
    const candidate = resolve(realpathSync(dirname(options.candidate)), options.candidate.split(/[\\/]/).at(-1)!);
    const manifest = candidate + ".recovery-manifest.json";
    if (existsSync(candidate) || existsSync(manifest) || candidate === p.source.path || candidate === p.target.path) throw new Error("Candidate must be a new path; existing files are never overwritten");
    writeFileSync(manifest, JSON.stringify({ ...p.plan, candidate, status: "STAGING_NOT_READY" }, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    const fd = openSync(candidate, "wx", 0o600); closeSync(fd);
    await p.target.db.backup(candidate);
    const db = new Database(candidate, { fileMustExist: true });
    try {
      db.defaultSafeIntegers(true);
      db.pragma("journal_mode = DELETE");
      db.transaction(() => {
        for (const table of p.source.tables.values()) {
          const rows = p.incoming.get(table.name) ?? [];
          const columns = table.columns;
          const event = table.name === "events";
          const insert = db.prepare(`INSERT INTO ${q(table.name)} (${[...(event ? ["rowid"] : []), ...columns].map(q).join(",")}) VALUES (${Array(columns.length + (event ? 1 : 0)).fill("?").join(",")})`);
          for (const row of rows) {
            const values = columns.map(k => row[k]!);
            if (event) {
              values.unshift(BigInt(p.eventCursorsById.get(String(row.event_id))!));
            }
            insert.run(...values);
          }
        }
        for (const [name, rows] of p.counters) {
          const table = p.source.tables.get(name)!;
          const statement = db.prepare(`INSERT INTO ${q(name)} (${table.columns.map(q).join(",")}) VALUES (${table.columns.map(() => "?").join(",")}) ON CONFLICT (${table.keys.map(q).join(",")}) DO UPDATE SET ${table.columns.filter(k => !table.keys.includes(k)).map(k => `${q(k)}=excluded.${q(k)}`).join(",")}`);
          for (const row of rows) statement.run(...table.columns.map(k => row[k]!));
        }
        if (p.plan.requiresProjectionRebuild && p.source.tables.has("graph_checkpoints")) db.prepare("UPDATE graph_checkpoints SET last_applied_cursor=0").run();
        // Prove the complete normalized source transfer as well as target preservation.
        for (const table of p.source.tables.values()) {
          const candidateRows = index({ ...table, rows: db.prepare(`SELECT * FROM ${q(table.name)}`).all() as Row[] });
          for (const row of p.incoming.get(table.name) ?? []) {
            const copied = candidateRows.get(keyOf(table, row));
            if (!copied || !same(row, copied)) throw new Error("Source row changed or disappeared during staging");
          }
        }
        // Preserve every target row, apart from declared high-water/projection metadata.
        for (const table of p.target.tables.values()) {
          if (p.counters.has(table.name) || table.name === "graph_checkpoints") continue;
          const candidateRows = index({ ...table, rows: db.prepare(`SELECT * FROM ${q(table.name)}`).all() as Row[] });
          for (const row of table.rows) if (!same(row, candidateRows.get(keyOf(table, row))!)) throw new Error("Target row changed during staging");
        }
        if (db.pragma("integrity_check", { simple: true }) !== "ok") throw new Error("Candidate integrity failure");
      })();
    } finally { db.close(); }
    if (hash(readFileSync(p.source.path)) !== p.source.sha256 || hash(readFileSync(p.target.path)) !== p.target.sha256) throw new Error("Input snapshot changed during staging; candidate is not eligible");
    const result = { ...p.plan, candidate, candidateSha256: hash(readFileSync(candidate)), status: "STAGED_REQUIRES_ACTIVATION_REVIEW" as const };
    writeFileSync(manifest, JSON.stringify(result, null, 2) + "\n", { mode: 0o600 });
    return result;
  } finally { p.source.db.close(); p.target.db.close(); }
}
