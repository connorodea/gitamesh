import Database from "better-sqlite3";
import type {
  Task,
  TaskAttempt,
  ResourceClaim,
  Lease,
  EventEnvelope,
  Agent,
  Device,
  Message,
  MessageAck,
  TaskRevision,
  TaskNote,
  PathLock,
  Repository,
  Worktree,
  WorkspaceSession,
  Workflow,
  IntegrationCandidate,
  AgentTrace,
  TraceSpan,
  EvalDataset,
  EvalDatasetItem,
  EvalExperiment,
  EvalItemResult,
  PromptTemplate,
  GuardrailRule,
  RedTeamRun,
  GraphNode,
  GraphEdge,
  GraphCheckpoint,
  WebhookSubscription,
  WebhookDelivery,
} from "@gitamesh/protocol";
import type {
  StorageAdapter,
  StoredToken,
  EventWithCursor,
  SchemaMigrationRecord,
  PruneRetentionOptions,
  PruneRetentionCounts,
} from "@gitamesh/core";
import { SCHEMA_SQL } from "./schema.js";

// `StoredToken` and `EventWithCursor` now live on the shared
// `StorageAdapter` contract in `@gitamesh/core` (so `storage-postgres` can
// implement the exact same shapes); re-exported here for backward
// compatibility with existing imports from `@gitamesh/storage-sqlite`.
export type { StoredToken, EventWithCursor } from "@gitamesh/core";

type TaskRow = {
  task_id: string;
  workflow_id: string;
  repository_id: string;
  parent_task_id: string | null;
  title: string;
  description: string;
  status: string;
  priority: number;
  required_capabilities: string;
  dependencies: string;
  join_policy: string;
  quorum_count?: number | null;
  base_sha: string | null;
  branch: string | null;
  idempotency_key: string | null;
  deadline_at: string | null;
  created_at: string;
  updated_at: string;
};

type AttemptRow = {
  attempt_id: string;
  task_id: string;
  agent_id: string;
  workspace_session_id: string;
  attempt_number: number;
  status: string;
  lease_id: string | null;
  fencing_token: number | null;
  started_at: string;
  heartbeat_at: string;
  expires_at: string;
  completed_at: string | null;
  error: string | null;
};

type ClaimRow = {
  resource_claim_id: string;
  repository_id: string;
  task_id: string;
  attempt_id: string;
  resource_type: string;
  resource_key: string;
  mode: string;
  lease_id: string;
  fencing_token: number;
  expires_at: string;
  released: number;
};

type LeaseRow = {
  lease_id: string;
  owner_agent_id: string;
  attempt_id: string;
  status: string;
  fencing_token: number;
  acquired_at: string;
  renewed_at: string;
  expires_at: string;
  released_at: string | null;
};

type EventRow = {
  event_id: string;
  schema_version: number;
  event_type: string;
  repository_sequence: number;
  occurred_at: string;
  namespace_id: string;
  repository_id: string | null;
  workflow_id: string | null;
  task_id: string | null;
  attempt_id: string | null;
  agent_id: string | null;
  workspace_session_id: string | null;
  correlation_id: string | null;
  causation_id: string | null;
  idempotency_key: string | null;
  payload: string;
  metadata: string;
};

function taskFromRow(row: TaskRow): Task {
  return {
    task_id: row.task_id,
    workflow_id: row.workflow_id,
    repository_id: row.repository_id,
    parent_task_id: row.parent_task_id,
    title: row.title,
    description: row.description,
    status: row.status as Task["status"],
    priority: row.priority,
    required_capabilities: JSON.parse(row.required_capabilities),
    dependencies: JSON.parse(row.dependencies),
    join_policy: row.join_policy as Task["join_policy"],
    ...(row.quorum_count != null ? { quorum_count: row.quorum_count } : {}),
    base_sha: row.base_sha,
    branch: row.branch,
    idempotency_key: row.idempotency_key,
    deadline_at: row.deadline_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function attemptFromRow(row: AttemptRow): TaskAttempt {
  return {
    attempt_id: row.attempt_id,
    task_id: row.task_id,
    agent_id: row.agent_id,
    workspace_session_id: row.workspace_session_id,
    attempt_number: row.attempt_number,
    status: row.status as TaskAttempt["status"],
    lease_id: row.lease_id,
    fencing_token: row.fencing_token,
    started_at: row.started_at,
    heartbeat_at: row.heartbeat_at,
    expires_at: row.expires_at,
    completed_at: row.completed_at,
    error: row.error,
  };
}

function claimFromRow(row: ClaimRow): ResourceClaim {
  return {
    resource_claim_id: row.resource_claim_id,
    repository_id: row.repository_id,
    task_id: row.task_id,
    attempt_id: row.attempt_id,
    resource_type: row.resource_type as ResourceClaim["resource_type"],
    resource_key: row.resource_key,
    mode: row.mode as ResourceClaim["mode"],
    lease_id: row.lease_id,
    fencing_token: row.fencing_token,
    expires_at: row.expires_at,
  };
}

function leaseFromRow(row: LeaseRow): Lease {
  return {
    lease_id: row.lease_id,
    owner_agent_id: row.owner_agent_id,
    attempt_id: row.attempt_id,
    status: row.status as Lease["status"],
    fencing_token: row.fencing_token,
    acquired_at: row.acquired_at,
    renewed_at: row.renewed_at,
    expires_at: row.expires_at,
    released_at: row.released_at,
  };
}

type AgentRow = {
  agent_id: string;
  namespace_id: string;
  display_name: string;
  runtime: string;
  version: string;
  capabilities: string;
  status: string;
  access_mode: string | null;
  last_heartbeat_at: string | null;
  metadata: string;
};

type RepositoryRow = Omit<Repository, "metadata"> & { metadata: string };

function repositoryFromRow(row: RepositoryRow): Repository {
  return { ...row, metadata: JSON.parse(row.metadata) as Repository["metadata"] };
}

function agentFromRow(row: AgentRow): Agent {
  return {
    agent_id: row.agent_id,
    namespace_id: row.namespace_id,
    display_name: row.display_name,
    runtime: row.runtime,
    version: row.version,
    capabilities: JSON.parse(row.capabilities),
    status: row.status as Agent["status"],
    ...(row.access_mode ? { access_mode: row.access_mode as Agent["access_mode"] } : {}),
    last_heartbeat_at: row.last_heartbeat_at,
    metadata: JSON.parse(row.metadata),
  };
}

type TokenRow = {
  token_id: string;
  token_hash: string;
  scopes: string;
  namespaces?: string | null;
  created_at: string;
  expires_at: string | null;
  revoked_at: string | null;
};

function tokenFromRow(row: TokenRow): StoredToken {
  return {
    token_id: row.token_id,
    token_hash: row.token_hash,
    scopes: JSON.parse(row.scopes),
    ...(row.namespaces != null ? { namespaces: JSON.parse(row.namespaces) as string[] } : {}),
    created_at: row.created_at,
    expires_at: row.expires_at,
    revoked_at: row.revoked_at,
  };
}

function eventFromRow(row: EventRow): EventEnvelope {
  return {
    event_id: row.event_id,
    schema_version: row.schema_version,
    event_type: row.event_type,
    repository_sequence: row.repository_sequence,
    occurred_at: row.occurred_at,
    namespace_id: row.namespace_id,
    repository_id: row.repository_id,
    workflow_id: row.workflow_id,
    task_id: row.task_id,
    attempt_id: row.attempt_id,
    agent_id: row.agent_id,
    workspace_session_id: row.workspace_session_id,
    correlation_id: row.correlation_id,
    causation_id: row.causation_id,
    idempotency_key: row.idempotency_key,
    payload: JSON.parse(row.payload),
    metadata: JSON.parse(row.metadata),
  };
}

type MessageRow = {
  message_id: string;
  from_agent_id: string;
  to_agent_id: string;
  repository_id: string | null;
  task_id: string | null;
  conversation_id?: string | null;
  reply_to_id?: string | null;
  source_kind?: string | null;
  source_ref?: string | null;
  redacted_at?: string | null;
  body: string;
  created_at: string;
};

type PathLockRow = Omit<PathLock, "paths"> & { paths: string };

function pathLockFromRow(row: PathLockRow): PathLock {
  return { ...row, paths: JSON.parse(row.paths) };
}

let idCounter = 0;

export class SqliteStorageAdapter implements StorageAdapter {
  private readonly db: Database.Database;
  private inTransaction = false;

  constructor(db: Database.Database) {
    this.db = db;
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("foreign_keys = ON");
    this.db.exec(SCHEMA_SQL);
    this.runSchemaMigrations();
  }

  private runSchemaMigrations(): void {
    const alterSafe = (ddl: string) => {
      try {
        this.db.exec(ddl);
      } catch {
        // Column or index already exists on legacy DBs
      }
    };
    const migrations: Array<{ version: number; name: string; up: () => void }> = [
      { version: 1, name: "0001_foundation_coordination_mesh", up: () => {} },
      { version: 2, name: "0002_catalyst_observability_evals_guardrails", up: () => {} },
      {
        version: 3,
        name: "0003_quorum_fanin_and_active_attempt_uniqueness",
        up: () => {
          alterSafe("ALTER TABLE tasks ADD COLUMN quorum_count INTEGER;");
        },
      },
      { version: 4, name: "0004_verified_integrations_and_devices", up: () => {} },
      {
        version: 5,
        name: "0005_property_graph_and_message_redaction",
        up: () => {
          alterSafe("ALTER TABLE messages ADD COLUMN conversation_id TEXT;");
          alterSafe("ALTER TABLE messages ADD COLUMN reply_to_id TEXT;");
          alterSafe("ALTER TABLE messages ADD COLUMN source_kind TEXT;");
          alterSafe("ALTER TABLE messages ADD COLUMN source_ref TEXT;");
          alterSafe("ALTER TABLE messages ADD COLUMN redacted_at TEXT;");
          this.db.exec("CREATE INDEX IF NOT EXISTS idx_messages_source_ref ON messages(source_ref);");
        },
      },
      {
        version: 6,
        name: "0006_namespace_scoped_tokens",
        up: () => {
          alterSafe("ALTER TABLE tokens ADD COLUMN namespaces TEXT;");
        },
      },
      {
        version: 7,
        name: "0007_signed_outbound_webhooks",
        up: () => {},
      },
    ];

    const appliedRows = this.db
      .prepare(`SELECT version FROM schema_migrations ORDER BY version ASC`)
      .all() as Array<{ version: number }>;
    const appliedSet = new Set(appliedRows.map((r) => r.version));
    const insertStmt = this.db.prepare(
      `INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)`,
    );

    const runPending = this.db.transaction(() => {
      const nowIso = new Date().toISOString();
      for (const m of migrations) {
        if (appliedSet.has(m.version)) continue;
        m.up();
        insertStmt.run(m.version, m.name, nowIso);
      }
    });
    runPending();
  }

  transaction<T>(fn: () => T): T {
    if (this.inTransaction) {
      // Support re-entrant calls (an engine method calling another
      // storage-transaction-wrapped helper) by just running inline —
      // the outermost transaction() call still owns the atomic boundary.
      return fn();
    }
    const runner = this.db.transaction(() => {
      this.inTransaction = true;
      try {
        return fn();
      } finally {
        this.inTransaction = false;
      }
    });
    return runner();
  }

  // --- Tasks ----------------------------------------------------------------
  getTask(taskId: string): Task | undefined {
    const row = this.db
      .prepare("SELECT * FROM tasks WHERE task_id = ?")
      .get(taskId) as TaskRow | undefined;
    return row ? taskFromRow(row) : undefined;
  }

  saveTask(task: Task): void {
    this.db
      .prepare(
        `INSERT INTO tasks (task_id, workflow_id, repository_id, parent_task_id, title, description, status, priority, required_capabilities, dependencies, join_policy, quorum_count, base_sha, branch, idempotency_key, deadline_at, created_at, updated_at)
         VALUES (@task_id, @workflow_id, @repository_id, @parent_task_id, @title, @description, @status, @priority, @required_capabilities, @dependencies, @join_policy, @quorum_count, @base_sha, @branch, @idempotency_key, @deadline_at, @created_at, @updated_at)
         ON CONFLICT(task_id) DO UPDATE SET
           workflow_id=excluded.workflow_id, repository_id=excluded.repository_id,
           parent_task_id=excluded.parent_task_id, title=excluded.title,
           description=excluded.description, status=excluded.status,
           priority=excluded.priority, required_capabilities=excluded.required_capabilities,
           dependencies=excluded.dependencies, join_policy=excluded.join_policy,
           quorum_count=excluded.quorum_count,
           base_sha=excluded.base_sha, branch=excluded.branch,
           idempotency_key=excluded.idempotency_key, deadline_at=excluded.deadline_at,
           created_at=excluded.created_at, updated_at=excluded.updated_at`,
      )
      .run({
        ...task,
        quorum_count: task.quorum_count ?? null,
        required_capabilities: JSON.stringify(task.required_capabilities),
        dependencies: JSON.stringify(task.dependencies),
      });
  }

  // --- Attempts ---------------------------------------------------------------
  getAttempt(attemptId: string): TaskAttempt | undefined {
    const row = this.db
      .prepare("SELECT * FROM task_attempts WHERE attempt_id = ?")
      .get(attemptId) as AttemptRow | undefined;
    return row ? attemptFromRow(row) : undefined;
  }

  saveAttempt(attempt: TaskAttempt): void {
    this.db
      .prepare(
        `INSERT INTO task_attempts (attempt_id, task_id, agent_id, workspace_session_id, attempt_number, status, lease_id, fencing_token, started_at, heartbeat_at, expires_at, completed_at, error)
         VALUES (@attempt_id, @task_id, @agent_id, @workspace_session_id, @attempt_number, @status, @lease_id, @fencing_token, @started_at, @heartbeat_at, @expires_at, @completed_at, @error)
         ON CONFLICT(attempt_id) DO UPDATE SET
           status=excluded.status, lease_id=excluded.lease_id, fencing_token=excluded.fencing_token,
           heartbeat_at=excluded.heartbeat_at, expires_at=excluded.expires_at,
           completed_at=excluded.completed_at, error=excluded.error`,
      )
      .run(attempt);
  }

  getActiveAttemptsForTask(taskId: string): TaskAttempt[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM task_attempts WHERE task_id = ? AND status IN ('created','leased','running')`,
      )
      .all(taskId) as AttemptRow[];
    return rows.map(attemptFromRow);
  }

  listAttemptsForTask(taskId: string): TaskAttempt[] {
    const rows = this.db
      .prepare(`SELECT * FROM task_attempts WHERE task_id = ? ORDER BY attempt_number ASC`)
      .all(taskId) as AttemptRow[];
    return rows.map(attemptFromRow);
  }

  countAttemptsForTask(taskId: string): number {
    const row = this.db
      .prepare(`SELECT COUNT(*) as c FROM task_attempts WHERE task_id = ?`)
      .get(taskId) as { c: number };
    return row.c;
  }

  listExpiredAttempts(nowIso: string): TaskAttempt[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM task_attempts WHERE status IN ('leased','running') AND expires_at <= ?`,
      )
      .all(nowIso) as AttemptRow[];
    return rows.map(attemptFromRow);
  }

  // --- Resource claims ----------------------------------------------------------
  getActiveResourceClaims(repositoryId: string): ResourceClaim[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM resource_claims WHERE repository_id = ? AND released = 0`,
      )
      .all(repositoryId) as ClaimRow[];
    return rows.map(claimFromRow);
  }

  saveResourceClaim(claim: ResourceClaim): void {
    this.db
      .prepare(
        `INSERT INTO resource_claims (resource_claim_id, repository_id, task_id, attempt_id, resource_type, resource_key, mode, lease_id, fencing_token, expires_at, released)
         VALUES (@resource_claim_id, @repository_id, @task_id, @attempt_id, @resource_type, @resource_key, @mode, @lease_id, @fencing_token, @expires_at, 0)
         ON CONFLICT(resource_claim_id) DO UPDATE SET expires_at=excluded.expires_at`,
      )
      .run(claim);
  }

  getResourceClaimsForAttempt(attemptId: string): ResourceClaim[] {
    const rows = this.db
      .prepare(`SELECT * FROM resource_claims WHERE attempt_id = ?`)
      .all(attemptId) as ClaimRow[];
    return rows.map(claimFromRow);
  }

  releaseResourceClaimsForAttempt(attemptId: string): void {
    this.db
      .prepare(`UPDATE resource_claims SET released = 1 WHERE attempt_id = ?`)
      .run(attemptId);
  }

  renewResourceClaimsForAttempt(
    attemptId: string,
    newExpiresAtIso: string,
  ): void {
    this.db
      .prepare(
        `UPDATE resource_claims SET expires_at = ? WHERE attempt_id = ? AND released = 0`,
      )
      .run(newExpiresAtIso, attemptId);
  }

  // --- Leases -------------------------------------------------------------
  getLease(leaseId: string): Lease | undefined {
    const row = this.db
      .prepare(`SELECT * FROM leases WHERE lease_id = ?`)
      .get(leaseId) as LeaseRow | undefined;
    return row ? leaseFromRow(row) : undefined;
  }

  getLeaseByAttempt(attemptId: string): Lease | undefined {
    const row = this.db
      .prepare(
        `SELECT * FROM leases WHERE attempt_id = ? ORDER BY acquired_at DESC LIMIT 1`,
      )
      .get(attemptId) as LeaseRow | undefined;
    return row ? leaseFromRow(row) : undefined;
  }

  saveLease(lease: Lease): void {
    this.db
      .prepare(
        `INSERT INTO leases (lease_id, owner_agent_id, attempt_id, status, fencing_token, acquired_at, renewed_at, expires_at, released_at)
         VALUES (@lease_id, @owner_agent_id, @attempt_id, @status, @fencing_token, @acquired_at, @renewed_at, @expires_at, @released_at)
         ON CONFLICT(lease_id) DO UPDATE SET
           status=excluded.status, renewed_at=excluded.renewed_at,
           expires_at=excluded.expires_at, released_at=excluded.released_at`,
      )
      .run(lease);
  }

  // --- Fencing tokens -------------------------------------------------------
  nextFencingToken(repositoryId: string): number {
    this.db
      .prepare(
        `INSERT INTO fencing_counters (repository_id, next_token) VALUES (?, 1)
         ON CONFLICT(repository_id) DO UPDATE SET next_token = next_token + 1`,
      )
      .run(repositoryId);
    const row = this.db
      .prepare(`SELECT next_token FROM fencing_counters WHERE repository_id = ?`)
      .get(repositoryId) as { next_token: number };
    return row.next_token;
  }

  // --- Events -----------------------------------------------------------
  appendEvent(
    event: Omit<EventEnvelope, "event_id" | "repository_sequence"> & {
      event_id?: string;
    },
  ): EventEnvelope {
    const scopeKey = event.repository_id ?? `ns:${event.namespace_id}`;
    this.db
      .prepare(
        `INSERT INTO event_sequences (scope_key, next_seq) VALUES (?, 1)
         ON CONFLICT(scope_key) DO UPDATE SET next_seq = next_seq + 1`,
      )
      .run(scopeKey);
    const seqRow = this.db
      .prepare(`SELECT next_seq FROM event_sequences WHERE scope_key = ?`)
      .get(scopeKey) as { next_seq: number };

    const eventId = event.event_id ?? this.generateId("event");
    const full: EventEnvelope = {
      ...event,
      event_id: eventId,
      repository_sequence: seqRow.next_seq,
    };

    this.db
      .prepare(
        `INSERT INTO events (event_id, schema_version, event_type, repository_sequence, occurred_at, namespace_id, repository_id, workflow_id, task_id, attempt_id, agent_id, workspace_session_id, correlation_id, causation_id, idempotency_key, payload, metadata)
         VALUES (@event_id, @schema_version, @event_type, @repository_sequence, @occurred_at, @namespace_id, @repository_id, @workflow_id, @task_id, @attempt_id, @agent_id, @workspace_session_id, @correlation_id, @causation_id, @idempotency_key, @payload, @metadata)`,
      )
      .run({
        ...full,
        payload: JSON.stringify(full.payload),
        metadata: JSON.stringify(full.metadata),
      });

    return full;
  }

  listEventsForRepository(repositoryId: string): EventEnvelope[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM events WHERE repository_id = ? ORDER BY repository_sequence ASC`,
      )
      .all(repositoryId) as EventRow[];
    return rows.map(eventFromRow);
  }

  listAllEvents(): EventEnvelope[] {
    const rows = this.db
      .prepare(`SELECT * FROM events ORDER BY rowid ASC`)
      .all() as EventRow[];
    return rows.map(eventFromRow);
  }

  /**
   * Daemon-facing cursor read: returns events with `rowid > cursor` (0 =
   * from the beginning), in global insertion order, optionally filtered
   * to one repository, capped at `limit`. The returned `cursor` on each
   * event is the opaque value a client should pass back as `since` to
   * resume exactly after that event with no gaps. This is what backs both
   * `GET /v1/events` (one-shot page) and the replay phase of
   * `GET /v1/events/stream` (WebSocket) in apps/daemon.
   */
  listEventsSince(
    cursor: number,
    opts?: { repositoryId?: string; limit?: number },
  ): { events: EventWithCursor[]; nextCursor: number } {
    const limit = opts?.limit ?? 500;
    const rows = opts?.repositoryId
      ? (this.db
          .prepare(
            `SELECT rowid as _cursor, * FROM events WHERE rowid > ? AND repository_id = ? ORDER BY rowid ASC LIMIT ?`,
          )
          .all(cursor, opts.repositoryId, limit) as (EventRow & {
          _cursor: number;
        })[])
      : (this.db
          .prepare(
            `SELECT rowid as _cursor, * FROM events WHERE rowid > ? ORDER BY rowid ASC LIMIT ?`,
          )
          .all(cursor, limit) as (EventRow & { _cursor: number })[]);
    const events = rows.map((row) => ({
      ...eventFromRow(row),
      cursor: row._cursor,
    }));
    const nextCursor =
      events.length > 0 ? events[events.length - 1]!.cursor : cursor;
    return { events, nextCursor };
  }

  /** Current maximum event cursor (rowid), or 0 if no events exist yet. */
  latestEventCursor(): number {
    const row = this.db
      .prepare(`SELECT MAX(rowid) as m FROM events`)
      .get() as { m: number | null };
    return row.m ?? 0;
  }

  // --- Repositories (daemon-facing; no delete) -----------------------------
  getRepository(repositoryId: string): Repository | undefined {
    const row = this.db
      .prepare(`SELECT * FROM repositories WHERE repository_id = ?`)
      .get(repositoryId) as RepositoryRow | undefined;
    return row ? repositoryFromRow(row) : undefined;
  }

  saveRepository(repository: Repository): void {
    this.db
      .prepare(
        `INSERT INTO repositories (repository_id, namespace_id, display_name, git_common_dir, default_branch, created_at, metadata)
         VALUES (@repository_id, @namespace_id, @display_name, @git_common_dir, @default_branch, @created_at, @metadata)
         ON CONFLICT(repository_id) DO UPDATE SET
           display_name=excluded.display_name, git_common_dir=excluded.git_common_dir,
           default_branch=excluded.default_branch, metadata=excluded.metadata`,
      )
      .run({ ...repository, metadata: JSON.stringify(repository.metadata) });
  }

  listRepositories(): Repository[] {
    const rows = this.db
      .prepare(`SELECT * FROM repositories ORDER BY created_at ASC, repository_id ASC`)
      .all() as RepositoryRow[];
    return rows.map(repositoryFromRow);
  }

  // --- Agents (daemon-facing; not part of the core StorageAdapter contract) ---
  getAgent(agentId: string): Agent | undefined {
    const row = this.db
      .prepare(`SELECT * FROM agents WHERE agent_id = ?`)
      .get(agentId) as AgentRow | undefined;
    return row ? agentFromRow(row) : undefined;
  }

  saveAgent(agent: Agent): void {
    this.db
      .prepare(
        `INSERT INTO agents (agent_id, namespace_id, display_name, runtime, version, capabilities, status, access_mode, last_heartbeat_at, metadata)
         VALUES (@agent_id, @namespace_id, @display_name, @runtime, @version, @capabilities, @status, @access_mode, @last_heartbeat_at, @metadata)
         ON CONFLICT(agent_id) DO UPDATE SET
           display_name=excluded.display_name, runtime=excluded.runtime,
           version=excluded.version, capabilities=excluded.capabilities,
           status=excluded.status, access_mode=excluded.access_mode,
           last_heartbeat_at=excluded.last_heartbeat_at,
           metadata=excluded.metadata`,
      )
      .run({
        ...agent,
        access_mode: agent.access_mode ?? null,
        capabilities: JSON.stringify(agent.capabilities),
        metadata: JSON.stringify(agent.metadata),
      });
  }

  listAgents(): Agent[] {
    const rows = this.db
      .prepare(`SELECT * FROM agents ORDER BY agent_id ASC`)
      .all() as AgentRow[];
    return rows.map(agentFromRow);
  }

  // --- Tasks: daemon-facing listing (core only needs get/save) ---------------
  listTasks(filter?: { repositoryId?: string; status?: string }): Task[] {
    const clauses: string[] = [];
    const args: string[] = [];
    if (filter?.repositoryId) {
      clauses.push("repository_id = ?");
      args.push(filter.repositoryId);
    }
    if (filter?.status) {
      clauses.push("status = ?");
      args.push(filter.status);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT * FROM tasks ${where} ORDER BY created_at ASC`)
      .all(...args) as TaskRow[];
    return rows.map(taskFromRow);
  }

  countTasksByStatus(): Record<string, number> {
    const rows = this.db
      .prepare(`SELECT status, COUNT(*) as c FROM tasks GROUP BY status`)
      .all() as { status: string; c: number }[];
    const out: Record<string, number> = {};
    for (const row of rows) out[row.status] = row.c;
    return out;
  }

  // --- Resource claims: daemon-facing listing/manual release ------------------
  listActiveResourceClaims(repositoryId?: string): ResourceClaim[] {
    const rows = repositoryId
      ? (this.db
          .prepare(
            `SELECT * FROM resource_claims WHERE repository_id = ? AND released = 0`,
          )
          .all(repositoryId) as ClaimRow[])
      : (this.db
          .prepare(`SELECT * FROM resource_claims WHERE released = 0`)
          .all() as ClaimRow[]);
    return rows.map(claimFromRow);
  }

  getResourceClaim(claimId: string): ResourceClaim | undefined {
    const row = this.db
      .prepare(`SELECT * FROM resource_claims WHERE resource_claim_id = ?`)
      .get(claimId) as ClaimRow | undefined;
    return row ? claimFromRow(row) : undefined;
  }

  /** Manually releases a single claim (e.g. `POST /v1/claims/:id/release`). Returns false if the claim did not exist or was already released. */
  releaseResourceClaim(claimId: string): boolean {
    const result = this.db
      .prepare(
        `UPDATE resource_claims SET released = 1 WHERE resource_claim_id = ? AND released = 0`,
      )
      .run(claimId);
    return result.changes > 0;
  }

  // --- Attempts: daemon-facing listing (owner visibility) --------------------
  listActiveAttempts(): TaskAttempt[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM task_attempts WHERE status IN ('created','leased','running')`,
      )
      .all() as AttemptRow[];
    return rows.map(attemptFromRow);
  }

  // --- Messages (append-only) -------------------------------------------------
  appendMessage(message: Message): void {
    this.db
      .prepare(
        `INSERT INTO messages (message_id, from_agent_id, to_agent_id, repository_id, task_id, conversation_id, reply_to_id, source_kind, source_ref, redacted_at, body, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        message.message_id,
        message.from,
        message.to,
        message.repository_id,
        message.task_id,
        message.conversation_id ?? null,
        message.reply_to_id ?? null,
        message.source_kind ?? null,
        message.source_ref ?? null,
        message.redacted_at ?? null,
        message.body,
        message.created_at,
      );
  }

  getMessage(messageId: string): Message | undefined {
    const row = this.db
      .prepare(`SELECT * FROM messages WHERE message_id = ?`)
      .get(messageId) as MessageRow | undefined;
    return row ? this.messageFromRow(row) : undefined;
  }

  listMessages(filter?: { repositoryId?: string; since?: string }): Message[] {
    const clauses: string[] = [];
    const args: string[] = [];
    if (filter?.repositoryId) {
      clauses.push("repository_id = ?");
      args.push(filter.repositoryId);
    }
    if (filter?.since) {
      clauses.push("created_at > ?");
      args.push(filter.since);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT * FROM messages ${where} ORDER BY created_at ASC, rowid ASC`)
      .all(...args) as MessageRow[];
    if (rows.length === 0) return [];

    const allAcks = this.db
      .prepare(`SELECT message_id, agent_id, acked_at FROM message_acks ORDER BY acked_at ASC, rowid ASC`)
      .all() as Array<MessageAck & { message_id: string }>;
    const acksByMsg = new Map<string, MessageAck[]>();
    for (const ack of allAcks) {
      let bucket = acksByMsg.get(ack.message_id);
      if (!bucket) {
        bucket = [];
        acksByMsg.set(ack.message_id, bucket);
      }
      bucket.push({ agent_id: ack.agent_id, acked_at: ack.acked_at });
    }

    return rows.map((row) => ({
      message_id: row.message_id,
      from: row.from_agent_id,
      to: row.to_agent_id,
      repository_id: row.repository_id,
      task_id: row.task_id,
      ...(row.conversation_id != null ? { conversation_id: row.conversation_id } : {}),
      ...(row.reply_to_id != null ? { reply_to_id: row.reply_to_id } : {}),
      ...(row.source_kind != null ? { source_kind: row.source_kind as Message["source_kind"] } : {}),
      ...(row.source_ref != null ? { source_ref: row.source_ref } : {}),
      ...(row.redacted_at != null ? { redacted_at: row.redacted_at } : {}),
      body: row.body,
      created_at: row.created_at,
      acked_by: acksByMsg.get(row.message_id) ?? [],
    }));
  }

  ackMessage(messageId: string, agentId: string, ackedAtIso: string): boolean {
    const result = this.db
      .prepare(
        `INSERT INTO message_acks (message_id, agent_id, acked_at) VALUES (?, ?, ?)
         ON CONFLICT(message_id, agent_id) DO NOTHING`,
      )
      .run(messageId, agentId, ackedAtIso);
    return result.changes > 0;
  }

  redactMessage(messageId: string, redactedAtIso: string): boolean {
    const result = this.db
      .prepare(
        `UPDATE messages SET body = '[REDACTED]', redacted_at = ? WHERE message_id = ?`,
      )
      .run(redactedAtIso, messageId);
    return result.changes > 0;
  }

  private messageFromRow(row: MessageRow): Message {
    const acks = this.db
      .prepare(
        `SELECT agent_id, acked_at FROM message_acks WHERE message_id = ? ORDER BY acked_at ASC, rowid ASC`,
      )
      .all(row.message_id) as MessageAck[];
    return {
      message_id: row.message_id,
      from: row.from_agent_id,
      to: row.to_agent_id,
      repository_id: row.repository_id,
      task_id: row.task_id,
      ...(row.conversation_id != null ? { conversation_id: row.conversation_id } : {}),
      ...(row.reply_to_id != null ? { reply_to_id: row.reply_to_id } : {}),
      ...(row.source_kind != null ? { source_kind: row.source_kind as Message["source_kind"] } : {}),
      ...(row.source_ref != null ? { source_ref: row.source_ref } : {}),
      ...(row.redacted_at != null ? { redacted_at: row.redacted_at } : {}),
      body: row.body,
      created_at: row.created_at,
      acked_by: acks,
    };
  }

  // --- Task history (append-only) ---------------------------------------------
  appendTaskRevision(revision: TaskRevision): void {
    this.db
      .prepare(
        `INSERT INTO task_revisions (revision_id, task_id, changed_by, changed_at, changes)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(
        revision.revision_id,
        revision.task_id,
        revision.changed_by,
        revision.changed_at,
        JSON.stringify(revision.changes),
      );
  }

  listTaskRevisions(taskId: string): TaskRevision[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM task_revisions WHERE task_id = ? ORDER BY changed_at ASC, rowid ASC`,
      )
      .all(taskId) as Array<Omit<TaskRevision, "changes"> & { changes: string }>;
    return rows.map((row) => ({ ...row, changes: JSON.parse(row.changes) }));
  }

  appendTaskNote(note: TaskNote): void {
    this.db
      .prepare(
        `INSERT INTO task_notes (note_id, task_id, agent_id, body, created_at)
         VALUES (@note_id, @task_id, @agent_id, @body, @created_at)`,
      )
      .run(note);
  }

  listTaskNotes(taskId: string): TaskNote[] {
    return this.db
      .prepare(`SELECT * FROM task_notes WHERE task_id = ? ORDER BY created_at ASC, rowid ASC`)
      .all(taskId) as TaskNote[];
  }

  // --- Path locks ---------------------------------------------------------------
  savePathLock(lock: PathLock): void {
    this.db
      .prepare(
        `INSERT INTO path_locks (lock_id, repository_id, agent_id, task_id, paths, acquired_at, heartbeat_at, expires_at, released_at)
         VALUES (@lock_id, @repository_id, @agent_id, @task_id, @paths, @acquired_at, @heartbeat_at, @expires_at, @released_at)
         ON CONFLICT(lock_id) DO UPDATE SET
           heartbeat_at=excluded.heartbeat_at, expires_at=excluded.expires_at,
           released_at=excluded.released_at`,
      )
      .run({ ...lock, paths: JSON.stringify(lock.paths) });
  }

  getPathLock(lockId: string): PathLock | undefined {
    const row = this.db
      .prepare(`SELECT * FROM path_locks WHERE lock_id = ?`)
      .get(lockId) as PathLockRow | undefined;
    return row ? pathLockFromRow(row) : undefined;
  }

  listUnreleasedPathLocks(repositoryId?: string): PathLock[] {
    const rows = repositoryId
      ? (this.db
          .prepare(
            `SELECT * FROM path_locks WHERE repository_id = ? AND released_at IS NULL ORDER BY acquired_at ASC, rowid ASC`,
          )
          .all(repositoryId) as PathLockRow[])
      : (this.db
          .prepare(
            `SELECT * FROM path_locks WHERE released_at IS NULL ORDER BY acquired_at ASC, rowid ASC`,
          )
          .all() as PathLockRow[]);
    return rows.map(pathLockFromRow);
  }

  // --- Catalyst Observability ------------------------------------------------
  saveTrace(trace: AgentTrace): void {
    this.db
      .prepare(
        `INSERT INTO agent_traces (trace_id, namespace_id, repository_id, agent_id, task_id, status, started_at, record_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(trace_id) DO UPDATE SET
           status = excluded.status,
           record_json = excluded.record_json`,
      )
      .run(
        trace.trace_id,
        trace.namespace_id,
        trace.repository_id,
        trace.agent_id,
        trace.task_id,
        trace.status,
        trace.started_at,
        JSON.stringify(trace),
      );
  }

  getTrace(traceId: string): AgentTrace | undefined {
    const row = this.db
      .prepare(`SELECT record_json FROM agent_traces WHERE trace_id = ?`)
      .get(traceId) as { record_json: string } | undefined;
    return row ? (JSON.parse(row.record_json) as AgentTrace) : undefined;
  }

  listTraces(filter?: {
    namespaceId?: string;
    repositoryId?: string;
    agentId?: string;
    taskId?: string;
    status?: string;
    limit?: number;
  }): AgentTrace[] {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter?.namespaceId) {
      clauses.push(`namespace_id = ?`);
      params.push(filter.namespaceId);
    }
    if (filter?.repositoryId) {
      clauses.push(`repository_id = ?`);
      params.push(filter.repositoryId);
    }
    if (filter?.agentId) {
      clauses.push(`agent_id = ?`);
      params.push(filter.agentId);
    }
    if (filter?.taskId) {
      clauses.push(`task_id = ?`);
      params.push(filter.taskId);
    }
    if (filter?.status) {
      clauses.push(`status = ?`);
      params.push(filter.status);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limitSql = filter?.limit ? `LIMIT ?` : "";
    if (filter?.limit) params.push(filter.limit);
    const rows = this.db
      .prepare(
        `SELECT record_json FROM agent_traces ${where} ORDER BY started_at DESC, rowid DESC ${limitSql}`,
      )
      .all(...params) as Array<{ record_json: string }>;
    return rows.map((r) => JSON.parse(r.record_json) as AgentTrace);
  }

  countTracesByStatus(): Record<string, number> {
    const rows = this.db
      .prepare(`SELECT status, COUNT(*) as cnt FROM agent_traces GROUP BY status`)
      .all() as Array<{ status: string; cnt: number }>;
    const out: Record<string, number> = {};
    for (const r of rows) out[r.status] = r.cnt;
    return out;
  }

  saveSpan(span: TraceSpan): void {
    this.db
      .prepare(
        `INSERT INTO trace_spans (span_id, trace_id, started_at, record_json)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(span_id) DO UPDATE SET record_json = excluded.record_json`,
      )
      .run(span.span_id, span.trace_id, span.started_at, JSON.stringify(span));
  }

  getSpan(spanId: string): TraceSpan | undefined {
    const row = this.db
      .prepare(`SELECT record_json FROM trace_spans WHERE span_id = ?`)
      .get(spanId) as { record_json: string } | undefined;
    return row ? (JSON.parse(row.record_json) as TraceSpan) : undefined;
  }

  listSpansForTrace(traceId: string): TraceSpan[] {
    const rows = this.db
      .prepare(
        `SELECT record_json FROM trace_spans WHERE trace_id = ? ORDER BY started_at ASC, rowid ASC`,
      )
      .all(traceId) as Array<{ record_json: string }>;
    return rows.map((r) => JSON.parse(r.record_json) as TraceSpan);
  }

  saveDataset(dataset: EvalDataset): void {
    this.db
      .prepare(
        `INSERT INTO eval_datasets (dataset_id, namespace_id, repository_id, created_at, record_json)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(dataset_id) DO UPDATE SET record_json = excluded.record_json`,
      )
      .run(
        dataset.dataset_id,
        dataset.namespace_id,
        dataset.repository_id,
        dataset.created_at,
        JSON.stringify(dataset),
      );
  }

  getDataset(datasetId: string): EvalDataset | undefined {
    const row = this.db
      .prepare(`SELECT record_json FROM eval_datasets WHERE dataset_id = ?`)
      .get(datasetId) as { record_json: string } | undefined;
    return row ? (JSON.parse(row.record_json) as EvalDataset) : undefined;
  }

  listDatasets(filter?: { namespaceId?: string; repositoryId?: string }): EvalDataset[] {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter?.namespaceId) {
      clauses.push(`namespace_id = ?`);
      params.push(filter.namespaceId);
    }
    if (filter?.repositoryId) {
      clauses.push(`repository_id = ?`);
      params.push(filter.repositoryId);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT record_json FROM eval_datasets ${where} ORDER BY created_at ASC, rowid ASC`)
      .all(...params) as Array<{ record_json: string }>;
    return rows.map((r) => JSON.parse(r.record_json) as EvalDataset);
  }

  saveDatasetItem(item: EvalDatasetItem): void {
    this.db
      .prepare(
        `INSERT INTO eval_dataset_items (item_id, dataset_id, created_at, record_json)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(item_id) DO UPDATE SET record_json = excluded.record_json`,
      )
      .run(item.item_id, item.dataset_id, item.created_at, JSON.stringify(item));
  }

  listDatasetItems(datasetId: string): EvalDatasetItem[] {
    const rows = this.db
      .prepare(
        `SELECT record_json FROM eval_dataset_items WHERE dataset_id = ? ORDER BY created_at ASC, rowid ASC`,
      )
      .all(datasetId) as Array<{ record_json: string }>;
    return rows.map((r) => JSON.parse(r.record_json) as EvalDatasetItem);
  }

  saveExperiment(experiment: EvalExperiment): void {
    this.db
      .prepare(
        `INSERT INTO eval_experiments (experiment_id, namespace_id, repository_id, dataset_id, status, created_at, record_json)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(experiment_id) DO UPDATE SET
           status = excluded.status,
           record_json = excluded.record_json`,
      )
      .run(
        experiment.experiment_id,
        experiment.namespace_id,
        experiment.repository_id,
        experiment.dataset_id,
        experiment.status,
        experiment.created_at,
        JSON.stringify(experiment),
      );
  }

  getExperiment(experimentId: string): EvalExperiment | undefined {
    const row = this.db
      .prepare(`SELECT record_json FROM eval_experiments WHERE experiment_id = ?`)
      .get(experimentId) as { record_json: string } | undefined;
    return row ? (JSON.parse(row.record_json) as EvalExperiment) : undefined;
  }

  listExperiments(filter?: {
    namespaceId?: string;
    repositoryId?: string;
    datasetId?: string;
  }): EvalExperiment[] {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter?.namespaceId) {
      clauses.push(`namespace_id = ?`);
      params.push(filter.namespaceId);
    }
    if (filter?.repositoryId) {
      clauses.push(`repository_id = ?`);
      params.push(filter.repositoryId);
    }
    if (filter?.datasetId) {
      clauses.push(`dataset_id = ?`);
      params.push(filter.datasetId);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(
        `SELECT record_json FROM eval_experiments ${where} ORDER BY created_at DESC, rowid DESC`,
      )
      .all(...params) as Array<{ record_json: string }>;
    return rows.map((r) => JSON.parse(r.record_json) as EvalExperiment);
  }

  saveEvalResult(result: EvalItemResult): void {
    this.db
      .prepare(
        `INSERT INTO eval_results (result_id, experiment_id, item_id, evaluated_at, record_json)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(result_id) DO UPDATE SET
           evaluated_at = excluded.evaluated_at,
           record_json = excluded.record_json`,
      )
      .run(
        result.result_id,
        result.experiment_id,
        result.item_id,
        result.evaluated_at,
        JSON.stringify(result),
      );
  }

  listEvalResults(experimentId: string): EvalItemResult[] {
    const rows = this.db
      .prepare(
        `SELECT record_json FROM eval_results WHERE experiment_id = ? ORDER BY evaluated_at ASC, rowid ASC`,
      )
      .all(experimentId) as Array<{ record_json: string }>;
    return rows.map((r) => JSON.parse(r.record_json) as EvalItemResult);
  }

  savePromptTemplate(prompt: PromptTemplate): void {
    this.db
      .prepare(
        `INSERT INTO prompt_templates (prompt_id, namespace_id, repository_id, name, version, created_at, record_json)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(prompt_id) DO UPDATE SET record_json = excluded.record_json`,
      )
      .run(
        prompt.prompt_id,
        prompt.namespace_id,
        prompt.repository_id,
        prompt.name,
        prompt.version,
        prompt.created_at,
        JSON.stringify(prompt),
      );
  }

  listPromptTemplates(filter?: {
    namespaceId?: string;
    repositoryId?: string;
    name?: string;
  }): PromptTemplate[] {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter?.namespaceId) {
      clauses.push(`namespace_id = ?`);
      params.push(filter.namespaceId);
    }
    if (filter?.repositoryId) {
      clauses.push(`repository_id = ?`);
      params.push(filter.repositoryId);
    }
    if (filter?.name) {
      clauses.push(`name = ?`);
      params.push(filter.name);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(
        `SELECT record_json FROM prompt_templates ${where} ORDER BY created_at ASC, rowid ASC`,
      )
      .all(...params) as Array<{ record_json: string }>;
    return rows.map((r) => JSON.parse(r.record_json) as PromptTemplate);
  }

  saveGuardrailRule(rule: GuardrailRule): void {
    this.db
      .prepare(
        `INSERT INTO guardrail_rules (guardrail_id, namespace_id, repository_id, stage, enabled, created_at, record_json)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(guardrail_id) DO UPDATE SET
           stage = excluded.stage,
           enabled = excluded.enabled,
           record_json = excluded.record_json`,
      )
      .run(
        rule.guardrail_id,
        rule.namespace_id,
        rule.repository_id,
        rule.stage,
        rule.enabled ? 1 : 0,
        rule.created_at,
        JSON.stringify(rule),
      );
  }

  getGuardrailRule(guardrailId: string): GuardrailRule | undefined {
    const row = this.db
      .prepare(`SELECT record_json FROM guardrail_rules WHERE guardrail_id = ?`)
      .get(guardrailId) as { record_json: string } | undefined;
    return row ? (JSON.parse(row.record_json) as GuardrailRule) : undefined;
  }

  listGuardrailRules(filter?: {
    namespaceId?: string;
    repositoryId?: string;
    stage?: string;
    enabledOnly?: boolean;
  }): GuardrailRule[] {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter?.namespaceId) {
      clauses.push(`namespace_id = ?`);
      params.push(filter.namespaceId);
    }
    if (filter?.repositoryId) {
      clauses.push(`repository_id = ?`);
      params.push(filter.repositoryId);
    }
    if (filter?.stage) {
      clauses.push(`stage = ?`);
      params.push(filter.stage);
    }
    if (filter?.enabledOnly) {
      clauses.push(`enabled = 1`);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(
        `SELECT record_json FROM guardrail_rules ${where} ORDER BY created_at ASC, rowid ASC`,
      )
      .all(...params) as Array<{ record_json: string }>;
    return rows.map((r) => JSON.parse(r.record_json) as GuardrailRule);
  }

  saveRedTeamRun(run: RedTeamRun): void {
    this.db
      .prepare(
        `INSERT INTO redteam_runs (run_id, namespace_id, repository_id, agent_id, created_at, record_json)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(run_id) DO UPDATE SET record_json = excluded.record_json`,
      )
      .run(
        run.run_id,
        run.namespace_id,
        run.repository_id,
        run.agent_id,
        run.created_at,
        JSON.stringify(run),
      );
  }

  getRedTeamRun(runId: string): RedTeamRun | undefined {
    const row = this.db
      .prepare(`SELECT record_json FROM redteam_runs WHERE run_id = ?`)
      .get(runId) as { record_json: string } | undefined;
    return row ? (JSON.parse(row.record_json) as RedTeamRun) : undefined;
  }

  listRedTeamRuns(filter?: {
    namespaceId?: string;
    repositoryId?: string;
    agentId?: string;
  }): RedTeamRun[] {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter?.namespaceId) {
      clauses.push(`namespace_id = ?`);
      params.push(filter.namespaceId);
    }
    if (filter?.repositoryId) {
      clauses.push(`repository_id = ?`);
      params.push(filter.repositoryId);
    }
    if (filter?.agentId) {
      clauses.push(`agent_id = ?`);
      params.push(filter.agentId);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(
        `SELECT record_json FROM redteam_runs ${where} ORDER BY created_at DESC, rowid DESC`,
      )
      .all(...params) as Array<{ record_json: string }>;
    return rows.map((r) => JSON.parse(r.record_json) as RedTeamRun);
  }

  // --- Devices --------------------------------------------------------------
  saveDevice(device: Device): void {
    this.db
      .prepare(
        `INSERT INTO devices (device_id, namespace_id, hostname, display_name, capabilities, status, agent_id, last_heartbeat_at, created_at, metadata)
         VALUES (@device_id, @namespace_id, @hostname, @display_name, @capabilities, @status, @agent_id, @last_heartbeat_at, @created_at, @metadata)
         ON CONFLICT(device_id) DO UPDATE SET
           hostname = excluded.hostname,
           display_name = excluded.display_name,
           capabilities = excluded.capabilities,
           status = excluded.status,
           agent_id = excluded.agent_id,
           last_heartbeat_at = excluded.last_heartbeat_at,
           metadata = excluded.metadata`,
      )
      .run({
        ...device,
        capabilities: JSON.stringify(device.capabilities),
        metadata: JSON.stringify(device.metadata),
      });
  }

  getDevice(deviceId: string): Device | undefined {
    const row = this.db
      .prepare(`SELECT * FROM devices WHERE device_id = ?`)
      .get(deviceId) as
      | (Omit<Device, "capabilities" | "metadata"> & {
          capabilities: string;
          metadata: string;
        })
      | undefined;
    if (!row) return undefined;
    return {
      ...row,
      capabilities: JSON.parse(row.capabilities) as string[],
      metadata: JSON.parse(row.metadata) as Record<string, unknown>,
    };
  }

  listDevices(filter?: {
    namespaceId?: string;
    status?: string;
    agentId?: string;
  }): Device[] {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter?.namespaceId) {
      clauses.push(`namespace_id = ?`);
      params.push(filter.namespaceId);
    }
    if (filter?.status) {
      clauses.push(`status = ?`);
      params.push(filter.status);
    }
    if (filter?.agentId) {
      clauses.push(`agent_id = ?`);
      params.push(filter.agentId);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT * FROM devices ${where} ORDER BY created_at ASC, rowid ASC`)
      .all(...params) as Array<
      Omit<Device, "capabilities" | "metadata"> & {
        capabilities: string;
        metadata: string;
      }
    >;
    return rows.map((r) => ({
      ...r,
      capabilities: JSON.parse(r.capabilities) as string[],
      metadata: JSON.parse(r.metadata) as Record<string, unknown>,
    }));
  }

  listDevicesWithCapability(capability: string): Device[] {
    return this.listDevices().filter((d) => d.capabilities.includes(capability));
  }

  // --- Workflows, Worktrees, WorkspaceSessions, IntegrationCandidates -------
  saveWorkflow(workflow: Workflow): void {
    this.db
      .prepare(
        `INSERT INTO workflows (workflow_id, repository_id, name, version, status, correlation_id, created_at, completed_at)
         VALUES (@workflow_id, @repository_id, @name, @version, @status, @correlation_id, @created_at, @completed_at)
         ON CONFLICT(workflow_id) DO UPDATE SET
           name = excluded.name,
           version = excluded.version,
           status = excluded.status,
           correlation_id = excluded.correlation_id,
           completed_at = excluded.completed_at`,
      )
      .run(workflow);
  }

  getWorkflow(workflowId: string): Workflow | undefined {
    return this.db
      .prepare(`SELECT * FROM workflows WHERE workflow_id = ?`)
      .get(workflowId) as Workflow | undefined;
  }

  listWorkflows(filter?: { repositoryId?: string; status?: string }): Workflow[] {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter?.repositoryId) {
      clauses.push(`repository_id = ?`);
      params.push(filter.repositoryId);
    }
    if (filter?.status) {
      clauses.push(`status = ?`);
      params.push(filter.status);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    return this.db
      .prepare(`SELECT * FROM workflows ${where} ORDER BY created_at ASC, workflow_id ASC`)
      .all(...params) as Workflow[];
  }

  saveWorktree(worktree: Worktree): void {
    this.db
      .prepare(
        `INSERT INTO worktrees (worktree_id, repository_id, canonical_path, head_sha, branch, detached, dirty, last_seen_at)
         VALUES (@worktree_id, @repository_id, @canonical_path, @head_sha, @branch, @detached, @dirty, @last_seen_at)
         ON CONFLICT(worktree_id) DO UPDATE SET
           canonical_path = excluded.canonical_path,
           head_sha = excluded.head_sha,
           branch = excluded.branch,
           detached = excluded.detached,
           dirty = excluded.dirty,
           last_seen_at = excluded.last_seen_at`,
      )
      .run({
        ...worktree,
        detached: worktree.detached ? 1 : 0,
        dirty: worktree.dirty ? 1 : 0,
      });
  }

  getWorktree(worktreeId: string): Worktree | undefined {
    const row = this.db
      .prepare(`SELECT * FROM worktrees WHERE worktree_id = ?`)
      .get(worktreeId) as
      | (Omit<Worktree, "detached" | "dirty"> & { detached: number; dirty: number })
      | undefined;
    if (!row) return undefined;
    return { ...row, detached: row.detached === 1, dirty: row.dirty === 1 };
  }

  listWorktrees(repositoryId?: string): Worktree[] {
    const rows = (
      repositoryId
        ? this.db
            .prepare(`SELECT * FROM worktrees WHERE repository_id = ? ORDER BY worktree_id ASC`)
            .all(repositoryId)
        : this.db.prepare(`SELECT * FROM worktrees ORDER BY worktree_id ASC`).all()
    ) as Array<Omit<Worktree, "detached" | "dirty"> & { detached: number; dirty: number }>;
    return rows.map((r) => ({ ...r, detached: r.detached === 1, dirty: r.dirty === 1 }));
  }

  saveWorkspaceSession(session: WorkspaceSession): void {
    this.db
      .prepare(
        `INSERT INTO workspace_sessions (workspace_session_id, repository_id, worktree_id, agent_id, started_at, ended_at, head_sha, branch, status)
         VALUES (@workspace_session_id, @repository_id, @worktree_id, @agent_id, @started_at, @ended_at, @head_sha, @branch, @status)
         ON CONFLICT(workspace_session_id) DO UPDATE SET
           worktree_id = excluded.worktree_id,
           ended_at = excluded.ended_at,
           head_sha = excluded.head_sha,
           branch = excluded.branch,
           status = excluded.status`,
      )
      .run(session);
  }

  getWorkspaceSession(sessionId: string): WorkspaceSession | undefined {
    return this.db
      .prepare(`SELECT * FROM workspace_sessions WHERE workspace_session_id = ?`)
      .get(sessionId) as WorkspaceSession | undefined;
  }

  listWorkspaceSessions(filter?: {
    repositoryId?: string;
    agentId?: string;
    status?: string;
  }): WorkspaceSession[] {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter?.repositoryId) {
      clauses.push(`repository_id = ?`);
      params.push(filter.repositoryId);
    }
    if (filter?.agentId) {
      clauses.push(`agent_id = ?`);
      params.push(filter.agentId);
    }
    if (filter?.status) {
      clauses.push(`status = ?`);
      params.push(filter.status);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    return this.db
      .prepare(
        `SELECT * FROM workspace_sessions ${where} ORDER BY started_at ASC, workspace_session_id ASC`,
      )
      .all(...params) as WorkspaceSession[];
  }

  saveIntegrationCandidate(candidate: IntegrationCandidate): void {
    this.db
      .prepare(
        `INSERT INTO integration_candidates (integration_id, repository_id, task_id, source_branch, target_branch, status, claimed_by_agent_id, notes, changed_paths, conflict_reason, created_at, updated_at, completed_at)
         VALUES (@integration_id, @repository_id, @task_id, @source_branch, @target_branch, @status, @claimed_by_agent_id, @notes, @changed_paths, @conflict_reason, @created_at, @updated_at, @completed_at)
         ON CONFLICT(integration_id) DO UPDATE SET
           status = excluded.status,
           claimed_by_agent_id = excluded.claimed_by_agent_id,
           notes = excluded.notes,
           changed_paths = excluded.changed_paths,
           conflict_reason = excluded.conflict_reason,
           updated_at = excluded.updated_at,
           completed_at = excluded.completed_at`,
      )
      .run({
        ...candidate,
        changed_paths: JSON.stringify(candidate.changed_paths),
      });
  }

  getIntegrationCandidate(integrationId: string): IntegrationCandidate | undefined {
    const row = this.db
      .prepare(`SELECT * FROM integration_candidates WHERE integration_id = ?`)
      .get(integrationId) as
      | (Omit<IntegrationCandidate, "changed_paths"> & { changed_paths: string })
      | undefined;
    if (!row) return undefined;
    return {
      ...row,
      changed_paths: JSON.parse(row.changed_paths) as string[],
    };
  }

  listIntegrationCandidates(filter?: {
    repositoryId?: string;
    status?: string;
    taskId?: string;
  }): IntegrationCandidate[] {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter?.repositoryId) {
      clauses.push(`repository_id = ?`);
      params.push(filter.repositoryId);
    }
    if (filter?.status) {
      clauses.push(`status = ?`);
      params.push(filter.status);
    }
    if (filter?.taskId) {
      clauses.push(`task_id = ?`);
      params.push(filter.taskId);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(
        `SELECT * FROM integration_candidates ${where} ORDER BY created_at ASC, rowid ASC`,
      )
      .all(...params) as Array<
      Omit<IntegrationCandidate, "changed_paths"> & { changed_paths: string }
    >;
    return rows.map((r) => ({
      ...r,
      changed_paths: JSON.parse(r.changed_paths) as string[],
    }));
  }

  // --- Tokens (daemon-only; see schema.ts) -----------------------------------
  saveToken(token: StoredToken): void {
    this.db
      .prepare(
        `INSERT INTO tokens (token_id, token_hash, scopes, namespaces, created_at, expires_at, revoked_at)
         VALUES (@token_id, @token_hash, @scopes, @namespaces, @created_at, @expires_at, @revoked_at)
         ON CONFLICT(token_id) DO UPDATE SET revoked_at = excluded.revoked_at`,
      )
      .run({
        ...token,
        scopes: JSON.stringify(token.scopes),
        namespaces: token.namespaces ? JSON.stringify(token.namespaces) : null,
      });
  }

  getTokenByHash(tokenHash: string): StoredToken | undefined {
    const row = this.db
      .prepare(`SELECT * FROM tokens WHERE token_hash = ?`)
      .get(tokenHash) as TokenRow | undefined;
    return row ? tokenFromRow(row) : undefined;
  }

  listTokens(): StoredToken[] {
    const rows = this.db
      .prepare(`SELECT * FROM tokens ORDER BY created_at ASC`)
      .all() as TokenRow[];
    return rows.map(tokenFromRow);
  }

  revokeToken(tokenId: string, revokedAtIso: string): boolean {
    const result = this.db
      .prepare(
        `UPDATE tokens SET revoked_at = ? WHERE token_id = ? AND revoked_at IS NULL`,
      )
      .run(revokedAtIso, tokenId);
    return result.changes > 0;
  }

  // --- Property-Graph Projection -----------------------------------------
  upsertGraphNode(node: GraphNode): void {
    this.db
      .prepare(
        `INSERT INTO graph_nodes (node_id, label, namespace_id, repository_id, source_id, occurred_at, redacted_at, properties)
         VALUES (@node_id, @label, @namespace_id, @repository_id, @source_id, @occurred_at, @redacted_at, @properties)
         ON CONFLICT(node_id) DO UPDATE SET
           label = excluded.label,
           namespace_id = excluded.namespace_id,
           repository_id = excluded.repository_id,
           source_id = excluded.source_id,
           occurred_at = excluded.occurred_at,
           redacted_at = excluded.redacted_at,
           properties = excluded.properties`,
      )
      .run({
        ...node,
        properties: JSON.stringify(node.properties),
      });
  }

  upsertGraphEdge(edge: GraphEdge): void {
    this.db
      .prepare(
        `INSERT INTO graph_edges (edge_id, edge_type, from_node_id, to_node_id, namespace_id, repository_id, source_ref, occurred_at, redacted_at, properties)
         VALUES (@edge_id, @edge_type, @from_node_id, @to_node_id, @namespace_id, @repository_id, @source_ref, @occurred_at, @redacted_at, @properties)
         ON CONFLICT(edge_id) DO UPDATE SET
           edge_type = excluded.edge_type,
           from_node_id = excluded.from_node_id,
           to_node_id = excluded.to_node_id,
           namespace_id = excluded.namespace_id,
           repository_id = excluded.repository_id,
           source_ref = excluded.source_ref,
           occurred_at = excluded.occurred_at,
           redacted_at = excluded.redacted_at,
           properties = excluded.properties`,
      )
      .run({
        ...edge,
        properties: JSON.stringify(edge.properties),
      });
  }

  listGraphNodes(filter?: {
    namespaceId?: string;
    repositoryId?: string;
    label?: string;
    includeRedacted?: boolean;
  }): GraphNode[] {
    const clauses: string[] = [];
    const args: unknown[] = [];
    if (filter?.namespaceId) {
      clauses.push("namespace_id = ?");
      args.push(filter.namespaceId);
    }
    if (filter?.repositoryId) {
      clauses.push("repository_id = ?");
      args.push(filter.repositoryId);
    }
    if (filter?.label) {
      clauses.push("label = ?");
      args.push(filter.label);
    }
    if (!filter?.includeRedacted) {
      clauses.push("redacted_at IS NULL");
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT * FROM graph_nodes ${where} ORDER BY node_id ASC`)
      .all(...args) as Array<Omit<GraphNode, "properties"> & { properties: string }>;
    return rows.map((r) => ({
      ...r,
      properties: JSON.parse(r.properties),
    }));
  }

  listGraphEdges(filter?: {
    namespaceId?: string;
    repositoryId?: string;
    edgeType?: string;
    includeRedacted?: boolean;
  }): GraphEdge[] {
    const clauses: string[] = [];
    const args: unknown[] = [];
    if (filter?.namespaceId) {
      clauses.push("namespace_id = ?");
      args.push(filter.namespaceId);
    }
    if (filter?.repositoryId) {
      clauses.push("repository_id = ?");
      args.push(filter.repositoryId);
    }
    if (filter?.edgeType) {
      clauses.push("edge_type = ?");
      args.push(filter.edgeType);
    }
    if (!filter?.includeRedacted) {
      clauses.push("redacted_at IS NULL");
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT * FROM graph_edges ${where} ORDER BY edge_id ASC`)
      .all(...args) as Array<Omit<GraphEdge, "properties"> & { properties: string }>;
    return rows.map((r) => ({
      ...r,
      properties: JSON.parse(r.properties),
    }));
  }

  clearGraphProjection(): void {
    this.db.prepare(`DELETE FROM graph_edges`).run();
    this.db.prepare(`DELETE FROM graph_nodes`).run();
    this.db.prepare(`DELETE FROM graph_checkpoints`).run();
  }

  getGraphCheckpoint(projectorId: string): GraphCheckpoint | undefined {
    const row = this.db
      .prepare(`SELECT * FROM graph_checkpoints WHERE projector_id = ?`)
      .get(projectorId) as GraphCheckpoint | undefined;
    return row;
  }

  saveGraphCheckpoint(checkpoint: GraphCheckpoint): void {
    this.db
      .prepare(
        `INSERT INTO graph_checkpoints (projector_id, projection_version, last_applied_cursor, updated_at)
         VALUES (@projector_id, @projection_version, @last_applied_cursor, @updated_at)
         ON CONFLICT(projector_id) DO UPDATE SET
           projection_version = excluded.projection_version,
           last_applied_cursor = excluded.last_applied_cursor,
           updated_at = excluded.updated_at`,
      )
      .run(checkpoint);
  }

  // --- Signed Outbound Webhooks & Delivery Ledger -------------------------
  saveWebhook(webhook: WebhookSubscription): void {
    this.db
      .prepare(
        `INSERT INTO webhooks (
           webhook_id, namespace_id, repository_id, url, secret, event_types,
           enabled, description, max_attempts, last_dispatched_cursor, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(webhook_id) DO UPDATE SET
           namespace_id = excluded.namespace_id,
           repository_id = excluded.repository_id,
           url = excluded.url,
           secret = excluded.secret,
           event_types = excluded.event_types,
           enabled = excluded.enabled,
           description = excluded.description,
           max_attempts = excluded.max_attempts,
           last_dispatched_cursor = excluded.last_dispatched_cursor,
           updated_at = excluded.updated_at`,
      )
      .run(
        webhook.webhook_id,
        webhook.namespace_id,
        webhook.repository_id,
        webhook.url,
        webhook.secret ?? null,
        JSON.stringify(webhook.event_types),
        webhook.enabled ? 1 : 0,
        webhook.description,
        webhook.max_attempts,
        webhook.last_dispatched_cursor,
        webhook.created_at,
        webhook.updated_at,
      );
  }

  getWebhook(webhookId: string): WebhookSubscription | undefined {
    const row = this.db
      .prepare(`SELECT * FROM webhooks WHERE webhook_id = ?`)
      .get(webhookId) as
      | {
          webhook_id: string;
          namespace_id: string;
          repository_id: string | null;
          url: string;
          secret: string | null;
          event_types: string;
          enabled: number;
          description: string;
          max_attempts: number;
          last_dispatched_cursor: number;
          created_at: string;
          updated_at: string;
        }
      | undefined;
    if (!row) return undefined;
    return {
      webhook_id: row.webhook_id,
      namespace_id: row.namespace_id,
      repository_id: row.repository_id,
      url: row.url,
      ...(row.secret != null ? { secret: row.secret } : {}),
      event_types: JSON.parse(row.event_types) as string[],
      enabled: row.enabled === 1,
      description: row.description,
      max_attempts: row.max_attempts,
      last_dispatched_cursor: row.last_dispatched_cursor,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  }

  listWebhooks(filter?: {
    namespaceId?: string;
    repositoryId?: string;
    enabledOnly?: boolean;
  }): WebhookSubscription[] {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter?.namespaceId !== undefined) {
      clauses.push("namespace_id = ?");
      params.push(filter.namespaceId);
    }
    if (filter?.repositoryId !== undefined) {
      clauses.push("repository_id = ?");
      params.push(filter.repositoryId);
    }
    if (filter?.enabledOnly) {
      clauses.push("enabled = 1");
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT * FROM webhooks ${where} ORDER BY created_at ASC, webhook_id ASC`)
      .all(...params) as Array<{
      webhook_id: string;
      namespace_id: string;
      repository_id: string | null;
      url: string;
      secret: string | null;
      event_types: string;
      enabled: number;
      description: string;
      max_attempts: number;
      last_dispatched_cursor: number;
      created_at: string;
      updated_at: string;
    }>;
    return rows.map((row) => ({
      webhook_id: row.webhook_id,
      namespace_id: row.namespace_id,
      repository_id: row.repository_id,
      url: row.url,
      ...(row.secret != null ? { secret: row.secret } : {}),
      event_types: JSON.parse(row.event_types) as string[],
      enabled: row.enabled === 1,
      description: row.description,
      max_attempts: row.max_attempts,
      last_dispatched_cursor: row.last_dispatched_cursor,
      created_at: row.created_at,
      updated_at: row.updated_at,
    }));
  }

  deleteWebhook(webhookId: string): boolean {
    const res = this.db.prepare(`DELETE FROM webhooks WHERE webhook_id = ?`).run(webhookId);
    if (res.changes > 0) {
      this.db.prepare(`DELETE FROM webhook_deliveries WHERE webhook_id = ?`).run(webhookId);
      return true;
    }
    return false;
  }

  saveWebhookDelivery(delivery: WebhookDelivery): void {
    this.db
      .prepare(
        `INSERT INTO webhook_deliveries (
           delivery_id, webhook_id, event_id, event_type, cursor, status,
           attempt_count, response_status, last_error, next_attempt_at,
           delivered_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(delivery_id) DO UPDATE SET
           status = excluded.status,
           attempt_count = excluded.attempt_count,
           response_status = excluded.response_status,
           last_error = excluded.last_error,
           next_attempt_at = excluded.next_attempt_at,
           delivered_at = excluded.delivered_at,
           updated_at = excluded.updated_at`,
      )
      .run(
        delivery.delivery_id,
        delivery.webhook_id,
        delivery.event_id,
        delivery.event_type,
        delivery.cursor,
        delivery.status,
        delivery.attempt_count,
        delivery.response_status,
        delivery.last_error,
        delivery.next_attempt_at,
        delivery.delivered_at,
        delivery.created_at,
        delivery.updated_at,
      );
  }

  getWebhookDelivery(deliveryId: string): WebhookDelivery | undefined {
    const row = this.db
      .prepare(`SELECT * FROM webhook_deliveries WHERE delivery_id = ?`)
      .get(deliveryId) as WebhookDelivery | undefined;
    return row
      ? {
          ...row,
          status: row.status as WebhookDelivery["status"],
        }
      : undefined;
  }

  listWebhookDeliveries(filter?: {
    webhookId?: string;
    status?: string;
    limit?: number;
  }): WebhookDelivery[] {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter?.webhookId !== undefined) {
      clauses.push("webhook_id = ?");
      params.push(filter.webhookId);
    }
    if (filter?.status !== undefined) {
      clauses.push("status = ?");
      params.push(filter.status);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limitSql = filter?.limit ? `LIMIT ${Math.max(1, Math.trunc(filter.limit))}` : "";
    const rows = this.db
      .prepare(
        `SELECT * FROM webhook_deliveries ${where} ORDER BY created_at DESC, delivery_id DESC ${limitSql}`,
      )
      .all(...params) as WebhookDelivery[];
    return rows.map((row) => ({
      ...row,
      status: row.status as WebhookDelivery["status"],
    }));
  }

  /** Cheap reachability check for `GET /readyz`. */
  ping(): boolean {
    const row = this.db.prepare(`SELECT 1 as ok`).get() as { ok: number };
    return row.ok === 1;
  }

  listSchemaMigrations(): SchemaMigrationRecord[] {
    return this.db
      .prepare(`SELECT version, name, applied_at FROM schema_migrations ORDER BY version ASC`)
      .all() as SchemaMigrationRecord[];
  }

  pruneRetention(options: PruneRetentionOptions): PruneRetentionCounts {
    return this.transaction(() => {
      const protectedSet = new Set(options.protectedTaskIds ?? []);
      let prunedEvents = 0;
      let prunedDeliveries = 0;
      let prunedIdempotency = 0;
      let prunedLocks = 0;

      if (options.eventsBeforeIso) {
        const cursorClause =
          options.maxEventCursorInclusive !== undefined ? `AND rowid <= ?` : "";
        const params: unknown[] = [options.eventsBeforeIso];
        if (options.maxEventCursorInclusive !== undefined) {
          params.push(options.maxEventCursorInclusive);
        }
        const rows = this.db
          .prepare(
            `SELECT rowid as cursor, task_id FROM events WHERE occurred_at < ? ${cursorClause}`,
          )
          .all(...params) as Array<{ cursor: number; task_id: string | null }>;
        const deletable = rows.filter(
          (r) => r.task_id === null || !protectedSet.has(r.task_id),
        );
        prunedEvents = deletable.length;
        if (!options.dryRun && deletable.length > 0) {
          const delStmt = this.db.prepare(`DELETE FROM events WHERE rowid = ?`);
          for (const r of deletable) {
            delStmt.run(r.cursor);
          }
        }
      }

      if (options.webhookDeliveriesBeforeIso) {
        if (options.dryRun) {
          const row = this.db
            .prepare(
              `SELECT COUNT(*) as c FROM webhook_deliveries
               WHERE status IN ('delivered', 'dead_letter') AND created_at < ?`,
            )
            .get(options.webhookDeliveriesBeforeIso) as { c: number };
          prunedDeliveries = row.c;
        } else {
          const res = this.db
            .prepare(
              `DELETE FROM webhook_deliveries
               WHERE status IN ('delivered', 'dead_letter') AND created_at < ?`,
            )
            .run(options.webhookDeliveriesBeforeIso);
          prunedDeliveries = res.changes;
        }
      }

      if (options.idempotencyBeforeIso) {
        if (options.dryRun) {
          const row = this.db
            .prepare(`SELECT COUNT(*) as c FROM idempotency_keys WHERE created_at < ?`)
            .get(options.idempotencyBeforeIso) as { c: number };
          prunedIdempotency = row.c;
        } else {
          const res = this.db
            .prepare(`DELETE FROM idempotency_keys WHERE created_at < ?`)
            .run(options.idempotencyBeforeIso);
          prunedIdempotency = res.changes;
        }
      }

      if (options.releasedLocksBeforeIso) {
        if (options.dryRun) {
          const row = this.db
            .prepare(
              `SELECT COUNT(*) as c FROM path_locks
               WHERE released_at IS NOT NULL AND released_at < ?`,
            )
            .get(options.releasedLocksBeforeIso) as { c: number };
          prunedLocks = row.c;
        } else {
          const res = this.db
            .prepare(
              `DELETE FROM path_locks
               WHERE released_at IS NOT NULL AND released_at < ?`,
            )
            .run(options.releasedLocksBeforeIso);
          prunedLocks = res.changes;
        }
      }

      return {
        pruned_events: prunedEvents,
        pruned_webhook_deliveries: prunedDeliveries,
        pruned_idempotency_keys: prunedIdempotency,
        pruned_released_locks: prunedLocks,
      };
    });
  }

  // --- Idempotency --------------------------------------------------------
  lookupIdempotentResult<T>(key: string): T | undefined {
    const row = this.db
      .prepare(`SELECT result_json FROM idempotency_keys WHERE idempotency_key = ?`)
      .get(key) as { result_json: string } | undefined;
    return row ? (JSON.parse(row.result_json) as T) : undefined;
  }

  recordIdempotentResult<T>(key: string, result: T): void {
    this.db
      .prepare(
        `INSERT INTO idempotency_keys (idempotency_key, result_json, created_at)
         VALUES (?, ?, ?)
         ON CONFLICT(idempotency_key) DO UPDATE SET result_json = excluded.result_json`,
      )
      .run(key, JSON.stringify(result), this.now());
  }

  // --- Utilities ----------------------------------------------------------
  generateId(prefix: string): string {
    idCounter += 1;
    const row = this.db
      .prepare(
        `INSERT INTO id_counters (prefix, next_value) VALUES (?, 1)
         ON CONFLICT(prefix) DO UPDATE SET next_value = next_value + 1
         RETURNING next_value`,
      )
      .get(prefix) as { next_value: number };
    return `${prefix}_${row.next_value.toString(36)}_${idCounter.toString(36)}`;
  }

  now(): string {
    return new Date().toISOString();
  }

  close(): void {
    this.db.close();
  }
}
