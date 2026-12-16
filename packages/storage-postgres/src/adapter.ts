import {
  taskAlreadyClaimed,
  type Task,
  type TaskAttempt,
  type ResourceClaim,
  type Lease,
  type EventEnvelope,
  type Agent,
  type Device,
  type Message,
  type MessageAck,
  type TaskRevision,
  type TaskNote,
  type PathLock,
  type Repository,
  type Worktree,
  type WorkspaceSession,
  type Workflow,
  type IntegrationCandidate,
  type AgentTrace,
  type TraceSpan,
  type EvalDataset,
  type EvalDatasetItem,
  type EvalExperiment,
  type EvalItemResult,
  type PromptTemplate,
  type GuardrailRule,
  type RedTeamRun,
  type GraphNode,
  type GraphEdge,
  type GraphCheckpoint,
  type WebhookSubscription,
  type WebhookDelivery,
} from "@gitamesh/protocol";
import type {
  StorageAdapter,
  StoredToken,
  EventWithCursor,
  SchemaMigrationRecord,
  PruneRetentionOptions,
  PruneRetentionCounts,
} from "@gitamesh/core";
import { SyncPostgresClient } from "./sync-client.js";
import { SCHEMA_SQL } from "./schema.js";
import type { PostgresWorkerInitOptions } from "./worker.js";

type TaskRow = {
  task_id: string;
  workflow_id: string;
  repository_id: string;
  parent_task_id: string | null;
  title: string;
  description: string;
  status: string;
  priority: number;
  required_capabilities: string[];
  dependencies: string[];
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
  fencing_token: number | string | null;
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
  fencing_token: number | string;
  expires_at: string;
  released: boolean;
};

type LeaseRow = {
  lease_id: string;
  owner_agent_id: string;
  attempt_id: string;
  status: string;
  fencing_token: number | string;
  acquired_at: string;
  renewed_at: string;
  expires_at: string;
  released_at: string | null;
};

type EventRow = {
  cursor: number | string;
  event_id: string;
  schema_version: number;
  event_type: string;
  repository_sequence: number | string;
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
  payload: Record<string, unknown>;
  metadata: Record<string, unknown>;
};

type AgentRow = {
  agent_id: string;
  namespace_id: string;
  display_name: string;
  runtime: string;
  version: string;
  capabilities: string[];
  status: string;
  access_mode: string | null;
  last_heartbeat_at: string | null;
  metadata: Record<string, unknown>;
};

type TokenRow = {
  token_id: string;
  token_hash: string;
  scopes: string[];
  namespaces?: string[] | null;
  created_at: string;
  expires_at: string | null;
  revoked_at: string | null;
};

/** `BIGINT`/`BIGSERIAL` columns come back from `pg` as strings (they exceed safe-integer range in the worst case); this driver's fencing tokens/cursors stay well within `Number.MAX_SAFE_INTEGER` in practice, so a plain `Number()` cast is safe and keeps the adapter's public types identical to the SQLite adapter's (`number`, not `bigint`/`string`). */
function num(v: number | string): number {
  return typeof v === "string" ? Number(v) : v;
}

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
    required_capabilities: row.required_capabilities,
    dependencies: row.dependencies,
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
    fencing_token: row.fencing_token === null ? null : num(row.fencing_token),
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
    fencing_token: num(row.fencing_token),
    expires_at: row.expires_at,
  };
}

function leaseFromRow(row: LeaseRow): Lease {
  return {
    lease_id: row.lease_id,
    owner_agent_id: row.owner_agent_id,
    attempt_id: row.attempt_id,
    status: row.status as Lease["status"],
    fencing_token: num(row.fencing_token),
    acquired_at: row.acquired_at,
    renewed_at: row.renewed_at,
    expires_at: row.expires_at,
    released_at: row.released_at,
  };
}

function eventFromRow(row: EventRow): EventEnvelope {
  return {
    event_id: row.event_id,
    schema_version: row.schema_version,
    event_type: row.event_type,
    repository_sequence: num(row.repository_sequence),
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
    payload: row.payload,
    metadata: row.metadata,
  };
}

function agentFromRow(row: AgentRow): Agent {
  return {
    agent_id: row.agent_id,
    namespace_id: row.namespace_id,
    display_name: row.display_name,
    runtime: row.runtime,
    version: row.version,
    capabilities: row.capabilities,
    status: row.status as Agent["status"],
    ...(row.access_mode ? { access_mode: row.access_mode as Agent["access_mode"] } : {}),
    last_heartbeat_at: row.last_heartbeat_at,
    metadata: row.metadata,
  };
}

function tokenFromRow(row: TokenRow): StoredToken {
  return {
    token_id: row.token_id,
    token_hash: row.token_hash,
    scopes: row.scopes,
    ...(row.namespaces != null ? { namespaces: row.namespaces } : {}),
    created_at: row.created_at,
    expires_at: row.expires_at,
    revoked_at: row.revoked_at,
  };
}

let idCounter = 0;

export interface PostgresStorageOptions {
  /** `postgresql://user:pass@host:port/db`. Required unless `pglite` is set. */
  connectionString?: string;
  /** Forwarded to `pg.Client`, e.g. `{ rejectUnauthorized: false }` for managed Postgres providers with self-signed certs. */
  ssl?: boolean | Record<string, unknown>;
  /**
   * Test-only: run against an embedded in-process Postgres
   * (`@electric-sql/pglite`) instead of a real server. See
   * `packages/storage-postgres/README.md`. Never set this in production.
   */
  pglite?: boolean;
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

/**
 * PostgreSQL implementation of `StorageAdapter`, for multi-process/
 * multi-daemon production deployments (see `packages/core`'s
 * `storage-adapter.ts` doc comment). Every query is routed through a
 * persistent worker thread via `SyncPostgresClient` so this class can
 * offer the same synchronous method surface as `SqliteStorageAdapter` —
 * see `sync-client.ts` for why, and its cost. The worker thread is shared
 * by every adapter in the process, but each adapter has its own database
 * connection there, so adapters do not see each other's transactions.
 */
export class PostgresStorageAdapter implements StorageAdapter {
  private readonly client = new SyncPostgresClient();
  private inTransaction = false;

  constructor(options: PostgresStorageOptions) {
    if (!options.pglite && !options.connectionString) {
      throw new Error(
        "PostgresStorageAdapter: connectionString is required unless pglite is set.",
      );
    }
    const initOptions: PostgresWorkerInitOptions = {
      connectionString: options.connectionString,
      ssl: options.ssl,
      pglite: options.pglite,
      schemaSql: SCHEMA_SQL,
    };
    this.client.init(initOptions);
    this.runSchemaMigrations();
  }

  private runSchemaMigrations(): void {
    const migrations: Array<{ version: number; name: string; statements?: string[] }> = [
      { version: 1, name: "0001_foundation_coordination_mesh" },
      { version: 2, name: "0002_catalyst_observability_evals_guardrails" },
      {
        version: 3,
        name: "0003_quorum_fanin_and_active_attempt_uniqueness",
        statements: ["ALTER TABLE tasks ADD COLUMN IF NOT EXISTS quorum_count INTEGER"],
      },
      { version: 4, name: "0004_verified_integrations_and_devices" },
      {
        version: 5,
        name: "0005_property_graph_and_message_redaction",
        statements: [
          "ALTER TABLE messages ADD COLUMN IF NOT EXISTS conversation_id TEXT",
          "ALTER TABLE messages ADD COLUMN IF NOT EXISTS reply_to_id TEXT",
          "ALTER TABLE messages ADD COLUMN IF NOT EXISTS source_kind TEXT",
          "ALTER TABLE messages ADD COLUMN IF NOT EXISTS source_ref TEXT",
          "ALTER TABLE messages ADD COLUMN IF NOT EXISTS redacted_at TEXT",
          "CREATE INDEX IF NOT EXISTS idx_messages_source_ref ON messages(source_ref)",
        ],
      },
      {
        version: 6,
        name: "0006_namespace_scoped_tokens",
        statements: ["ALTER TABLE tokens ADD COLUMN IF NOT EXISTS namespaces JSONB"],
      },
      {
        version: 7,
        name: "0007_signed_outbound_webhooks",
      },
    ];

    this.transaction(() => {
      const rows = this.client.query<{ version: number }>(
        `SELECT version FROM schema_migrations ORDER BY version ASC`,
      );
      const applied = new Set(rows.map((r) => r.version));
      const nowIso = new Date().toISOString();
      for (const m of migrations) {
        if (applied.has(m.version)) continue;
        for (const stmt of m.statements ?? []) {
          this.client.query(stmt);
        }
        this.client.query(
          `INSERT INTO schema_migrations (version, name, applied_at) VALUES ($1, $2, $3) ON CONFLICT (version) DO NOTHING`,
          [m.version, m.name, nowIso],
        );
      }
    });
  }

  transaction<T>(fn: () => T): T {
    if (this.inTransaction) {
      // Re-entrant call (an engine method calling another
      // transaction()-wrapped helper): run inline, same as
      // SqliteStorageAdapter — the outermost call owns the atomic
      // boundary.
      return fn();
    }
    this.inTransaction = true;
    this.client.begin();
    try {
      const result = fn();
      this.client.commit();
      return result;
    } catch (err) {
      this.client.rollback();
      throw err;
    } finally {
      this.inTransaction = false;
    }
  }

  // --- Tasks ----------------------------------------------------------------
  getTask(taskId: string): Task | undefined {
    const lockClause = this.inTransaction ? " FOR UPDATE" : "";
    const rows = this.client.query<TaskRow>(
      `SELECT * FROM tasks WHERE task_id = $1${lockClause}`,
      [taskId],
    );
    return rows[0] ? taskFromRow(rows[0]) : undefined;
  }

  saveTask(task: Task): void {
    this.client.query(
      `INSERT INTO tasks (task_id, workflow_id, repository_id, parent_task_id, title, description, status, priority, required_capabilities, dependencies, join_policy, quorum_count, base_sha, branch, idempotency_key, deadline_at, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
       ON CONFLICT (task_id) DO UPDATE SET
         workflow_id=excluded.workflow_id, repository_id=excluded.repository_id,
         parent_task_id=excluded.parent_task_id, title=excluded.title,
         description=excluded.description, status=excluded.status,
         priority=excluded.priority, required_capabilities=excluded.required_capabilities,
         dependencies=excluded.dependencies, join_policy=excluded.join_policy,
         quorum_count=excluded.quorum_count,
         base_sha=excluded.base_sha, branch=excluded.branch,
         idempotency_key=excluded.idempotency_key, deadline_at=excluded.deadline_at,
         created_at=excluded.created_at, updated_at=excluded.updated_at`,
      [
        task.task_id,
        task.workflow_id,
        task.repository_id,
        task.parent_task_id,
        task.title,
        task.description,
        task.status,
        task.priority,
        JSON.stringify(task.required_capabilities),
        JSON.stringify(task.dependencies),
        task.join_policy,
        task.quorum_count ?? null,
        task.base_sha,
        task.branch,
        task.idempotency_key,
        task.deadline_at,
        task.created_at,
        task.updated_at,
      ],
    );
  }

  // --- Attempts ---------------------------------------------------------------
  getAttempt(attemptId: string): TaskAttempt | undefined {
    const lockClause = this.inTransaction ? " FOR UPDATE" : "";
    const rows = this.client.query<AttemptRow>(
      `SELECT * FROM task_attempts WHERE attempt_id = $1${lockClause}`,
      [attemptId],
    );
    return rows[0] ? attemptFromRow(rows[0]) : undefined;
  }

  saveAttempt(attempt: TaskAttempt): void {
    try {
      this.client.query(
        `INSERT INTO task_attempts (attempt_id, task_id, agent_id, workspace_session_id, attempt_number, status, lease_id, fencing_token, started_at, heartbeat_at, expires_at, completed_at, error)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
         ON CONFLICT (attempt_id) DO UPDATE SET
           status=excluded.status, lease_id=excluded.lease_id, fencing_token=excluded.fencing_token,
           heartbeat_at=excluded.heartbeat_at, expires_at=excluded.expires_at,
           completed_at=excluded.completed_at, error=excluded.error`,
        [
          attempt.attempt_id,
          attempt.task_id,
          attempt.agent_id,
          attempt.workspace_session_id,
          attempt.attempt_number,
          attempt.status,
          attempt.lease_id,
          attempt.fencing_token,
          attempt.started_at,
          attempt.heartbeat_at,
          attempt.expires_at,
          attempt.completed_at,
          attempt.error,
        ],
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("idx_one_active_attempt_per_task")) {
        throw taskAlreadyClaimed({ taskId: attempt.task_id });
      }
      throw err;
    }
  }

  getActiveAttemptsForTask(taskId: string): TaskAttempt[] {
    const lockClause = this.inTransaction ? " FOR UPDATE" : "";
    const rows = this.client.query<AttemptRow>(
      `SELECT * FROM task_attempts WHERE task_id = $1 AND status IN ('created','leased','running')${lockClause}`,
      [taskId],
    );
    return rows.map(attemptFromRow);
  }

  listAttemptsForTask(taskId: string): TaskAttempt[] {
    const rows = this.client.query<AttemptRow>(
      `SELECT * FROM task_attempts WHERE task_id = $1 ORDER BY attempt_number ASC`,
      [taskId],
    );
    return rows.map(attemptFromRow);
  }

  countAttemptsForTask(taskId: string): number {
    const rows = this.client.query<{ c: string | number }>(
      `SELECT COUNT(*) as c FROM task_attempts WHERE task_id = $1`,
      [taskId],
    );
    return num(rows[0]!.c);
  }

  listExpiredAttempts(nowIso: string): TaskAttempt[] {
    const rows = this.client.query<AttemptRow>(
      `SELECT * FROM task_attempts WHERE status IN ('leased','running') AND expires_at <= $1`,
      [nowIso],
    );
    return rows.map(attemptFromRow);
  }

  // --- Resource claims ----------------------------------------------------------
  getActiveResourceClaims(repositoryId: string): ResourceClaim[] {
    const lockClause = this.inTransaction ? " FOR UPDATE" : "";
    const rows = this.client.query<ClaimRow>(
      `SELECT * FROM resource_claims WHERE repository_id = $1 AND released = FALSE${lockClause}`,
      [repositoryId],
    );
    return rows.map(claimFromRow);
  }

  saveResourceClaim(claim: ResourceClaim): void {
    this.client.query(
      `INSERT INTO resource_claims (resource_claim_id, repository_id, task_id, attempt_id, resource_type, resource_key, mode, lease_id, fencing_token, expires_at, released)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,FALSE)
       ON CONFLICT (resource_claim_id) DO UPDATE SET expires_at=excluded.expires_at`,
      [
        claim.resource_claim_id,
        claim.repository_id,
        claim.task_id,
        claim.attempt_id,
        claim.resource_type,
        claim.resource_key,
        claim.mode,
        claim.lease_id,
        claim.fencing_token,
        claim.expires_at,
      ],
    );
  }

  getResourceClaimsForAttempt(attemptId: string): ResourceClaim[] {
    const rows = this.client.query<ClaimRow>(
      `SELECT * FROM resource_claims WHERE attempt_id = $1`,
      [attemptId],
    );
    return rows.map(claimFromRow);
  }

  releaseResourceClaimsForAttempt(attemptId: string): void {
    this.client.query(
      `UPDATE resource_claims SET released = TRUE WHERE attempt_id = $1`,
      [attemptId],
    );
  }

  renewResourceClaimsForAttempt(attemptId: string, newExpiresAtIso: string): void {
    this.client.query(
      `UPDATE resource_claims SET expires_at = $1 WHERE attempt_id = $2 AND released = FALSE`,
      [newExpiresAtIso, attemptId],
    );
  }

  // --- Leases -------------------------------------------------------------
  getLease(leaseId: string): Lease | undefined {
    const rows = this.client.query<LeaseRow>(
      `SELECT * FROM leases WHERE lease_id = $1`,
      [leaseId],
    );
    return rows[0] ? leaseFromRow(rows[0]) : undefined;
  }

  getLeaseByAttempt(attemptId: string): Lease | undefined {
    const rows = this.client.query<LeaseRow>(
      `SELECT * FROM leases WHERE attempt_id = $1 ORDER BY acquired_at DESC LIMIT 1`,
      [attemptId],
    );
    return rows[0] ? leaseFromRow(rows[0]) : undefined;
  }

  saveLease(lease: Lease): void {
    this.client.query(
      `INSERT INTO leases (lease_id, owner_agent_id, attempt_id, status, fencing_token, acquired_at, renewed_at, expires_at, released_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (lease_id) DO UPDATE SET
         status=excluded.status, renewed_at=excluded.renewed_at,
         expires_at=excluded.expires_at, released_at=excluded.released_at`,
      [
        lease.lease_id,
        lease.owner_agent_id,
        lease.attempt_id,
        lease.status,
        lease.fencing_token,
        lease.acquired_at,
        lease.renewed_at,
        lease.expires_at,
        lease.released_at,
      ],
    );
  }

  // --- Fencing tokens -------------------------------------------------------
  nextFencingToken(repositoryId: string): number {
    const rows = this.client.query<{ next_token: string | number }>(
      `INSERT INTO fencing_counters (repository_id, next_token) VALUES ($1, 1)
       ON CONFLICT (repository_id) DO UPDATE SET next_token = fencing_counters.next_token + 1
       RETURNING next_token`,
      [repositoryId],
    );
    return num(rows[0]!.next_token);
  }

  // --- Events -----------------------------------------------------------
  appendEvent(
    event: Omit<EventEnvelope, "event_id" | "repository_sequence"> & {
      event_id?: string;
    },
  ): EventEnvelope {
    const scopeKey = event.repository_id ?? `ns:${event.namespace_id}`;
    const seqRows = this.client.query<{ next_seq: string | number }>(
      `INSERT INTO event_sequences (scope_key, next_seq) VALUES ($1, 1)
       ON CONFLICT (scope_key) DO UPDATE SET next_seq = event_sequences.next_seq + 1
       RETURNING next_seq`,
      [scopeKey],
    );
    const repositorySequence = num(seqRows[0]!.next_seq);

    const eventId = event.event_id ?? this.generateId("event");
    const full: EventEnvelope = {
      ...event,
      event_id: eventId,
      repository_sequence: repositorySequence,
    };

    this.client.query(
      `INSERT INTO events (event_id, schema_version, event_type, repository_sequence, occurred_at, namespace_id, repository_id, workflow_id, task_id, attempt_id, agent_id, workspace_session_id, correlation_id, causation_id, idempotency_key, payload, metadata)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
      [
        full.event_id,
        full.schema_version,
        full.event_type,
        full.repository_sequence,
        full.occurred_at,
        full.namespace_id,
        full.repository_id,
        full.workflow_id,
        full.task_id,
        full.attempt_id,
        full.agent_id,
        full.workspace_session_id,
        full.correlation_id,
        full.causation_id,
        full.idempotency_key,
        JSON.stringify(full.payload),
        JSON.stringify(full.metadata),
      ],
    );

    return full;
  }

  listEventsForRepository(repositoryId: string): EventEnvelope[] {
    const rows = this.client.query<EventRow>(
      `SELECT * FROM events WHERE repository_id = $1 ORDER BY repository_sequence ASC`,
      [repositoryId],
    );
    return rows.map(eventFromRow);
  }

  listAllEvents(): EventEnvelope[] {
    const rows = this.client.query<EventRow>(
      `SELECT * FROM events ORDER BY cursor ASC`,
    );
    return rows.map(eventFromRow);
  }

  listEventsSince(
    cursor: number,
    opts?: { repositoryId?: string; limit?: number },
  ): { events: EventWithCursor[]; nextCursor: number } {
    const limit = opts?.limit ?? 500;
    const rows = opts?.repositoryId
      ? this.client.query<EventRow>(
          `SELECT * FROM events WHERE cursor > $1 AND repository_id = $2 ORDER BY cursor ASC LIMIT $3`,
          [cursor, opts.repositoryId, limit],
        )
      : this.client.query<EventRow>(
          `SELECT * FROM events WHERE cursor > $1 ORDER BY cursor ASC LIMIT $2`,
          [cursor, limit],
        );
    const events = rows.map((row) => ({
      ...eventFromRow(row),
      cursor: num(row.cursor),
    }));
    const nextCursor =
      events.length > 0 ? events[events.length - 1]!.cursor : cursor;
    return { events, nextCursor };
  }

  latestEventCursor(): number {
    const rows = this.client.query<{ m: string | number | null }>(
      `SELECT COALESCE(MAX(cursor), 0) as m FROM events`,
    );
    return rows[0]?.m == null ? 0 : num(rows[0].m);
  }

  // --- Repositories (daemon-facing; no delete) -----------------------------
  getRepository(repositoryId: string): Repository | undefined {
    // The row is the entity as-is: `metadata` is JSONB and comes back parsed.
    return this.client.query<Repository>(
      `SELECT * FROM repositories WHERE repository_id = $1`,
      [repositoryId],
    )[0];
  }

  saveRepository(repository: Repository): void {
    this.client.query(
      `INSERT INTO repositories (repository_id, namespace_id, display_name, git_common_dir, default_branch, created_at, metadata)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (repository_id) DO UPDATE SET
         display_name=excluded.display_name, git_common_dir=excluded.git_common_dir,
         default_branch=excluded.default_branch, metadata=excluded.metadata`,
      [
        repository.repository_id,
        repository.namespace_id,
        repository.display_name,
        repository.git_common_dir,
        repository.default_branch,
        repository.created_at,
        JSON.stringify(repository.metadata),
      ],
    );
  }

  listRepositories(): Repository[] {
    return this.client.query<Repository>(
      `SELECT * FROM repositories ORDER BY created_at ASC, repository_id ASC`,
    );
  }

  // --- Agents (daemon-facing) ---------------------------------------------
  getAgent(agentId: string): Agent | undefined {
    const rows = this.client.query<AgentRow>(
      `SELECT * FROM agents WHERE agent_id = $1`,
      [agentId],
    );
    return rows[0] ? agentFromRow(rows[0]) : undefined;
  }

  saveAgent(agent: Agent): void {
    this.client.query(
      `INSERT INTO agents (agent_id, namespace_id, display_name, runtime, version, capabilities, status, access_mode, last_heartbeat_at, metadata)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       ON CONFLICT (agent_id) DO UPDATE SET
         display_name=excluded.display_name, runtime=excluded.runtime,
         version=excluded.version, capabilities=excluded.capabilities,
         status=excluded.status, access_mode=excluded.access_mode,
         last_heartbeat_at=excluded.last_heartbeat_at,
         metadata=excluded.metadata`,
      [
        agent.agent_id,
        agent.namespace_id,
        agent.display_name,
        agent.runtime,
        agent.version,
        JSON.stringify(agent.capabilities),
        agent.status,
        agent.access_mode ?? null,
        agent.last_heartbeat_at,
        JSON.stringify(agent.metadata),
      ],
    );
  }

  listAgents(): Agent[] {
    const rows = this.client.query<AgentRow>(
      `SELECT * FROM agents ORDER BY agent_id ASC`,
    );
    return rows.map(agentFromRow);
  }

  // --- Tasks: daemon-facing listing ---------------------------------------
  listTasks(filter?: { repositoryId?: string; status?: string }): Task[] {
    const clauses: string[] = [];
    const args: string[] = [];
    if (filter?.repositoryId) {
      args.push(filter.repositoryId);
      clauses.push(`repository_id = $${args.length}`);
    }
    if (filter?.status) {
      args.push(filter.status);
      clauses.push(`status = $${args.length}`);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.client.query<TaskRow>(
      `SELECT * FROM tasks ${where} ORDER BY created_at ASC`,
      args,
    );
    return rows.map(taskFromRow);
  }

  countTasksByStatus(): Record<string, number> {
    const rows = this.client.query<{ status: string; c: string | number }>(
      `SELECT status, COUNT(*) as c FROM tasks GROUP BY status`,
    );
    const out: Record<string, number> = {};
    for (const row of rows) out[row.status] = num(row.c);
    return out;
  }

  // --- Resource claims: daemon-facing listing/manual release ------------------
  listActiveResourceClaims(repositoryId?: string): ResourceClaim[] {
    const rows = repositoryId
      ? this.client.query<ClaimRow>(
          `SELECT * FROM resource_claims WHERE repository_id = $1 AND released = FALSE`,
          [repositoryId],
        )
      : this.client.query<ClaimRow>(
          `SELECT * FROM resource_claims WHERE released = FALSE`,
        );
    return rows.map(claimFromRow);
  }

  getResourceClaim(claimId: string): ResourceClaim | undefined {
    const rows = this.client.query<ClaimRow>(
      `SELECT * FROM resource_claims WHERE resource_claim_id = $1`,
      [claimId],
    );
    return rows[0] ? claimFromRow(rows[0]) : undefined;
  }

  releaseResourceClaim(claimId: string): boolean {
    const rows = this.client.query<{ resource_claim_id: string }>(
      `UPDATE resource_claims SET released = TRUE WHERE resource_claim_id = $1 AND released = FALSE RETURNING resource_claim_id`,
      [claimId],
    );
    return rows.length > 0;
  }

  // --- Attempts: daemon-facing listing (owner visibility) -----------------
  listActiveAttempts(): TaskAttempt[] {
    const rows = this.client.query<AttemptRow>(
      `SELECT * FROM task_attempts WHERE status IN ('created','leased','running')`,
    );
    return rows.map(attemptFromRow);
  }

  // --- Messages (append-only) ----------------------------------------------
  appendMessage(message: Message): void {
    this.client.query(
      `INSERT INTO messages (message_id, from_agent_id, to_agent_id, repository_id, task_id, conversation_id, reply_to_id, source_kind, source_ref, redacted_at, body, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [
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
      ],
    );
  }

  getMessage(messageId: string): Message | undefined {
    const rows = this.client.query<MessageRow>(
      `SELECT * FROM messages WHERE message_id = $1`,
      [messageId],
    );
    return rows[0] ? this.messageFromRow(rows[0]) : undefined;
  }

  listMessages(filter?: { repositoryId?: string; since?: string }): Message[] {
    const clauses: string[] = [];
    const args: string[] = [];
    if (filter?.repositoryId) {
      args.push(filter.repositoryId);
      clauses.push(`repository_id = $${args.length}`);
    }
    if (filter?.since) {
      args.push(filter.since);
      clauses.push(`created_at > $${args.length}`);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.client.query<MessageRow>(
      `SELECT * FROM messages ${where} ORDER BY created_at ASC, seq ASC, message_id ASC`,
      args,
    );
    if (rows.length === 0) return [];

    // Single batch query for all acks across the returned messages (eliminates N+1 worker IPC).
    const msgIds = rows.map((r) => r.message_id);
    const ackRows = this.client.query<MessageAck & { message_id: string }>(
      `SELECT message_id, agent_id, acked_at FROM message_acks WHERE message_id = ANY($1::text[]) ORDER BY acked_at ASC, agent_id ASC`,
      [msgIds],
    );
    const acksByMsg = new Map<string, MessageAck[]>();
    for (const ack of ackRows) {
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
    const rows = this.client.query<{ agent_id: string }>(
      `INSERT INTO message_acks (message_id, agent_id, acked_at) VALUES ($1,$2,$3)
       ON CONFLICT (message_id, agent_id) DO NOTHING RETURNING agent_id`,
      [messageId, agentId, ackedAtIso],
    );
    return rows.length > 0;
  }

  redactMessage(messageId: string, redactedAtIso: string): boolean {
    const rows = this.client.query<{ message_id: string }>(
      `UPDATE messages SET body = '[REDACTED]', redacted_at = $1 WHERE message_id = $2 RETURNING message_id`,
      [redactedAtIso, messageId],
    );
    return rows.length > 0;
  }

  private messageFromRow(row: MessageRow): Message {
    const acks = this.client.query<MessageAck>(
      `SELECT agent_id, acked_at FROM message_acks WHERE message_id = $1 ORDER BY acked_at ASC, agent_id ASC`,
      [row.message_id],
    );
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

  // --- Task history (append-only) ------------------------------------------
  appendTaskRevision(revision: TaskRevision): void {
    this.client.query(
      `INSERT INTO task_revisions (revision_id, task_id, changed_by, changed_at, changes)
       VALUES ($1,$2,$3,$4,$5)`,
      [
        revision.revision_id,
        revision.task_id,
        revision.changed_by,
        revision.changed_at,
        JSON.stringify(revision.changes),
      ],
    );
  }

  listTaskRevisions(taskId: string): TaskRevision[] {
    return this.client.query<TaskRevision>(
      `SELECT * FROM task_revisions WHERE task_id = $1 ORDER BY changed_at ASC, revision_id ASC`,
      [taskId],
    );
  }

  appendTaskNote(note: TaskNote): void {
    this.client.query(
      `INSERT INTO task_notes (note_id, task_id, agent_id, body, created_at)
       VALUES ($1,$2,$3,$4,$5)`,
      [note.note_id, note.task_id, note.agent_id, note.body, note.created_at],
    );
  }

  listTaskNotes(taskId: string): TaskNote[] {
    return this.client.query<TaskNote>(
      `SELECT * FROM task_notes WHERE task_id = $1 ORDER BY created_at ASC, note_id ASC`,
      [taskId],
    );
  }

  // --- Path locks ------------------------------------------------------------
  savePathLock(lock: PathLock): void {
    this.client.query(
      `INSERT INTO path_locks (lock_id, repository_id, agent_id, task_id, paths, acquired_at, heartbeat_at, expires_at, released_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (lock_id) DO UPDATE SET
         heartbeat_at=excluded.heartbeat_at, expires_at=excluded.expires_at,
         released_at=excluded.released_at`,
      [
        lock.lock_id,
        lock.repository_id,
        lock.agent_id,
        lock.task_id,
        JSON.stringify(lock.paths),
        lock.acquired_at,
        lock.heartbeat_at,
        lock.expires_at,
        lock.released_at,
      ],
    );
  }

  getPathLock(lockId: string): PathLock | undefined {
    const rows = this.client.query<PathLock>(
      `SELECT * FROM path_locks WHERE lock_id = $1`,
      [lockId],
    );
    return rows[0];
  }

  listUnreleasedPathLocks(repositoryId?: string): PathLock[] {
    const lockClause = this.inTransaction ? " FOR UPDATE" : "";
    return repositoryId
      ? this.client.query<PathLock>(
          `SELECT * FROM path_locks WHERE repository_id = $1 AND released_at IS NULL ORDER BY acquired_at ASC, lock_id ASC${lockClause}`,
          [repositoryId],
        )
      : this.client.query<PathLock>(
          `SELECT * FROM path_locks WHERE released_at IS NULL ORDER BY acquired_at ASC, lock_id ASC${lockClause}`,
        );
  }

  // --- Catalyst Observability ------------------------------------------------
  saveTrace(trace: AgentTrace): void {
    this.client.query(
      `INSERT INTO agent_traces (trace_id, namespace_id, repository_id, agent_id, task_id, status, started_at, record_json)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (trace_id) DO UPDATE SET
         status = excluded.status,
         record_json = excluded.record_json`,
      [
        trace.trace_id,
        trace.namespace_id,
        trace.repository_id,
        trace.agent_id,
        trace.task_id,
        trace.status,
        trace.started_at,
        JSON.stringify(trace),
      ],
    );
  }

  getTrace(traceId: string): AgentTrace | undefined {
    const rows = this.client.query<{ record_json: AgentTrace }>(
      `SELECT record_json FROM agent_traces WHERE trace_id = $1`,
      [traceId],
    );
    return rows[0]?.record_json;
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
    const add = (col: string, val: unknown) => {
      params.push(val);
      clauses.push(`${col} = $${params.length}`);
    };
    if (filter?.namespaceId) add("namespace_id", filter.namespaceId);
    if (filter?.repositoryId) add("repository_id", filter.repositoryId);
    if (filter?.agentId) add("agent_id", filter.agentId);
    if (filter?.taskId) add("task_id", filter.taskId);
    if (filter?.status) add("status", filter.status);
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    let limitSql = "";
    if (filter?.limit) {
      params.push(filter.limit);
      limitSql = `LIMIT $${params.length}`;
    }
    const rows = this.client.query<{ record_json: AgentTrace }>(
      `SELECT record_json FROM agent_traces ${where} ORDER BY started_at DESC, trace_id DESC ${limitSql}`,
      params,
    );
    return rows.map((r) => r.record_json);
  }

  countTracesByStatus(): Record<string, number> {
    const rows = this.client.query<{ status: string; cnt: string | number }>(
      `SELECT status, COUNT(*) as cnt FROM agent_traces GROUP BY status`,
    );
    const out: Record<string, number> = {};
    for (const r of rows) out[r.status] = Number(r.cnt);
    return out;
  }

  saveSpan(span: TraceSpan): void {
    this.client.query(
      `INSERT INTO trace_spans (span_id, trace_id, started_at, record_json)
       VALUES ($1,$2,$3,$4)
       ON CONFLICT (span_id) DO UPDATE SET record_json = excluded.record_json`,
      [span.span_id, span.trace_id, span.started_at, JSON.stringify(span)],
    );
  }

  getSpan(spanId: string): TraceSpan | undefined {
    const rows = this.client.query<{ record_json: TraceSpan }>(
      `SELECT record_json FROM trace_spans WHERE span_id = $1`,
      [spanId],
    );
    return rows[0]?.record_json;
  }

  listSpansForTrace(traceId: string): TraceSpan[] {
    const rows = this.client.query<{ record_json: TraceSpan }>(
      `SELECT record_json FROM trace_spans WHERE trace_id = $1 ORDER BY started_at ASC, span_id ASC`,
      [traceId],
    );
    return rows.map((r) => r.record_json);
  }

  saveDataset(dataset: EvalDataset): void {
    this.client.query(
      `INSERT INTO eval_datasets (dataset_id, namespace_id, repository_id, created_at, record_json)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (dataset_id) DO UPDATE SET record_json = excluded.record_json`,
      [
        dataset.dataset_id,
        dataset.namespace_id,
        dataset.repository_id,
        dataset.created_at,
        JSON.stringify(dataset),
      ],
    );
  }

  getDataset(datasetId: string): EvalDataset | undefined {
    const rows = this.client.query<{ record_json: EvalDataset }>(
      `SELECT record_json FROM eval_datasets WHERE dataset_id = $1`,
      [datasetId],
    );
    return rows[0]?.record_json;
  }

  listDatasets(filter?: { namespaceId?: string; repositoryId?: string }): EvalDataset[] {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter?.namespaceId) {
      params.push(filter.namespaceId);
      clauses.push(`namespace_id = $${params.length}`);
    }
    if (filter?.repositoryId) {
      params.push(filter.repositoryId);
      clauses.push(`repository_id = $${params.length}`);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.client.query<{ record_json: EvalDataset }>(
      `SELECT record_json FROM eval_datasets ${where} ORDER BY created_at ASC, dataset_id ASC`,
      params,
    );
    return rows.map((r) => r.record_json);
  }

  saveDatasetItem(item: EvalDatasetItem): void {
    this.client.query(
      `INSERT INTO eval_dataset_items (item_id, dataset_id, created_at, record_json)
       VALUES ($1,$2,$3,$4)
       ON CONFLICT (item_id) DO UPDATE SET record_json = excluded.record_json`,
      [item.item_id, item.dataset_id, item.created_at, JSON.stringify(item)],
    );
  }

  listDatasetItems(datasetId: string): EvalDatasetItem[] {
    const rows = this.client.query<{ record_json: EvalDatasetItem }>(
      `SELECT record_json FROM eval_dataset_items WHERE dataset_id = $1 ORDER BY created_at ASC, item_id ASC`,
      [datasetId],
    );
    return rows.map((r) => r.record_json);
  }

  saveExperiment(experiment: EvalExperiment): void {
    this.client.query(
      `INSERT INTO eval_experiments (experiment_id, namespace_id, repository_id, dataset_id, status, created_at, record_json)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (experiment_id) DO UPDATE SET
         status = excluded.status,
         record_json = excluded.record_json`,
      [
        experiment.experiment_id,
        experiment.namespace_id,
        experiment.repository_id,
        experiment.dataset_id,
        experiment.status,
        experiment.created_at,
        JSON.stringify(experiment),
      ],
    );
  }

  getExperiment(experimentId: string): EvalExperiment | undefined {
    const rows = this.client.query<{ record_json: EvalExperiment }>(
      `SELECT record_json FROM eval_experiments WHERE experiment_id = $1`,
      [experimentId],
    );
    return rows[0]?.record_json;
  }

  listExperiments(filter?: {
    namespaceId?: string;
    repositoryId?: string;
    datasetId?: string;
  }): EvalExperiment[] {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter?.namespaceId) {
      params.push(filter.namespaceId);
      clauses.push(`namespace_id = $${params.length}`);
    }
    if (filter?.repositoryId) {
      params.push(filter.repositoryId);
      clauses.push(`repository_id = $${params.length}`);
    }
    if (filter?.datasetId) {
      params.push(filter.datasetId);
      clauses.push(`dataset_id = $${params.length}`);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.client.query<{ record_json: EvalExperiment }>(
      `SELECT record_json FROM eval_experiments ${where} ORDER BY created_at DESC, experiment_id DESC`,
      params,
    );
    return rows.map((r) => r.record_json);
  }

  saveEvalResult(result: EvalItemResult): void {
    this.client.query(
      `INSERT INTO eval_results (result_id, experiment_id, item_id, evaluated_at, record_json)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (result_id) DO UPDATE SET
         evaluated_at = excluded.evaluated_at,
         record_json = excluded.record_json`,
      [
        result.result_id,
        result.experiment_id,
        result.item_id,
        result.evaluated_at,
        JSON.stringify(result),
      ],
    );
  }

  listEvalResults(experimentId: string): EvalItemResult[] {
    const rows = this.client.query<{ record_json: EvalItemResult }>(
      `SELECT record_json FROM eval_results WHERE experiment_id = $1 ORDER BY evaluated_at ASC, result_id ASC`,
      [experimentId],
    );
    return rows.map((r) => r.record_json);
  }

  savePromptTemplate(prompt: PromptTemplate): void {
    this.client.query(
      `INSERT INTO prompt_templates (prompt_id, namespace_id, repository_id, name, version, created_at, record_json)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (prompt_id) DO UPDATE SET record_json = excluded.record_json`,
      [
        prompt.prompt_id,
        prompt.namespace_id,
        prompt.repository_id,
        prompt.name,
        prompt.version,
        prompt.created_at,
        JSON.stringify(prompt),
      ],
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
      params.push(filter.namespaceId);
      clauses.push(`namespace_id = $${params.length}`);
    }
    if (filter?.repositoryId) {
      params.push(filter.repositoryId);
      clauses.push(`repository_id = $${params.length}`);
    }
    if (filter?.name) {
      params.push(filter.name);
      clauses.push(`name = $${params.length}`);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.client.query<{ record_json: PromptTemplate }>(
      `SELECT record_json FROM prompt_templates ${where} ORDER BY created_at ASC, prompt_id ASC`,
      params,
    );
    return rows.map((r) => r.record_json);
  }

  saveGuardrailRule(rule: GuardrailRule): void {
    this.client.query(
      `INSERT INTO guardrail_rules (guardrail_id, namespace_id, repository_id, stage, enabled, created_at, record_json)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (guardrail_id) DO UPDATE SET
         stage = excluded.stage,
         enabled = excluded.enabled,
         record_json = excluded.record_json`,
      [
        rule.guardrail_id,
        rule.namespace_id,
        rule.repository_id,
        rule.stage,
        rule.enabled,
        rule.created_at,
        JSON.stringify(rule),
      ],
    );
  }

  getGuardrailRule(guardrailId: string): GuardrailRule | undefined {
    const rows = this.client.query<{ record_json: GuardrailRule }>(
      `SELECT record_json FROM guardrail_rules WHERE guardrail_id = $1`,
      [guardrailId],
    );
    return rows[0]?.record_json;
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
      params.push(filter.namespaceId);
      clauses.push(`namespace_id = $${params.length}`);
    }
    if (filter?.repositoryId) {
      params.push(filter.repositoryId);
      clauses.push(`repository_id = $${params.length}`);
    }
    if (filter?.stage) {
      params.push(filter.stage);
      clauses.push(`stage = $${params.length}`);
    }
    if (filter?.enabledOnly) {
      clauses.push(`enabled = TRUE`);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.client.query<{ record_json: GuardrailRule }>(
      `SELECT record_json FROM guardrail_rules ${where} ORDER BY created_at ASC, guardrail_id ASC`,
      params,
    );
    return rows.map((r) => r.record_json);
  }

  saveRedTeamRun(run: RedTeamRun): void {
    this.client.query(
      `INSERT INTO redteam_runs (run_id, namespace_id, repository_id, agent_id, created_at, record_json)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (run_id) DO UPDATE SET record_json = excluded.record_json`,
      [
        run.run_id,
        run.namespace_id,
        run.repository_id,
        run.agent_id,
        run.created_at,
        JSON.stringify(run),
      ],
    );
  }

  getRedTeamRun(runId: string): RedTeamRun | undefined {
    const rows = this.client.query<{ record_json: RedTeamRun }>(
      `SELECT record_json FROM redteam_runs WHERE run_id = $1`,
      [runId],
    );
    return rows[0]?.record_json;
  }

  listRedTeamRuns(filter?: {
    namespaceId?: string;
    repositoryId?: string;
    agentId?: string;
  }): RedTeamRun[] {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter?.namespaceId) {
      params.push(filter.namespaceId);
      clauses.push(`namespace_id = $${params.length}`);
    }
    if (filter?.repositoryId) {
      params.push(filter.repositoryId);
      clauses.push(`repository_id = $${params.length}`);
    }
    if (filter?.agentId) {
      params.push(filter.agentId);
      clauses.push(`agent_id = $${params.length}`);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.client.query<{ record_json: RedTeamRun }>(
      `SELECT record_json FROM redteam_runs ${where} ORDER BY created_at DESC, run_id DESC`,
      params,
    );
    return rows.map((r) => r.record_json);
  }

  // --- Devices -------------------------------------------------------------
  saveDevice(device: Device): void {
    this.client.query(
      `INSERT INTO devices (device_id, namespace_id, hostname, display_name, capabilities, status, agent_id, last_heartbeat_at, created_at, metadata)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       ON CONFLICT (device_id) DO UPDATE SET
         hostname = excluded.hostname,
         display_name = excluded.display_name,
         capabilities = excluded.capabilities,
         status = excluded.status,
         agent_id = excluded.agent_id,
         last_heartbeat_at = excluded.last_heartbeat_at,
         metadata = excluded.metadata`,
      [
        device.device_id,
        device.namespace_id,
        device.hostname,
        device.display_name,
        JSON.stringify(device.capabilities),
        device.status,
        device.agent_id,
        device.last_heartbeat_at,
        device.created_at,
        JSON.stringify(device.metadata),
      ],
    );
  }

  getDevice(deviceId: string): Device | undefined {
    const rows = this.client.query<Device>(
      `SELECT * FROM devices WHERE device_id = $1`,
      [deviceId],
    );
    return rows[0];
  }

  listDevices(filter?: {
    namespaceId?: string;
    status?: string;
    agentId?: string;
  }): Device[] {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter?.namespaceId) {
      params.push(filter.namespaceId);
      clauses.push(`namespace_id = $${params.length}`);
    }
    if (filter?.status) {
      params.push(filter.status);
      clauses.push(`status = $${params.length}`);
    }
    if (filter?.agentId) {
      params.push(filter.agentId);
      clauses.push(`agent_id = $${params.length}`);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    return this.client.query<Device>(
      `SELECT * FROM devices ${where} ORDER BY created_at ASC, device_id ASC`,
      params,
    );
  }

  listDevicesWithCapability(capability: string): Device[] {
    return this.listDevices().filter((d) => d.capabilities.includes(capability));
  }

  // --- Workflows, Worktrees, WorkspaceSessions, IntegrationCandidates -----
  saveWorkflow(workflow: Workflow): void {
    this.client.query(
      `INSERT INTO workflows (workflow_id, repository_id, name, version, status, correlation_id, created_at, completed_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (workflow_id) DO UPDATE SET
         name = excluded.name,
         version = excluded.version,
         status = excluded.status,
         correlation_id = excluded.correlation_id,
         completed_at = excluded.completed_at`,
      [
        workflow.workflow_id,
        workflow.repository_id,
        workflow.name,
        workflow.version,
        workflow.status,
        workflow.correlation_id,
        workflow.created_at,
        workflow.completed_at,
      ],
    );
  }

  getWorkflow(workflowId: string): Workflow | undefined {
    const rows = this.client.query<Workflow>(
      `SELECT * FROM workflows WHERE workflow_id = $1`,
      [workflowId],
    );
    return rows[0];
  }

  listWorkflows(filter?: { repositoryId?: string; status?: string }): Workflow[] {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter?.repositoryId) {
      params.push(filter.repositoryId);
      clauses.push(`repository_id = $${params.length}`);
    }
    if (filter?.status) {
      params.push(filter.status);
      clauses.push(`status = $${params.length}`);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    return this.client.query<Workflow>(
      `SELECT * FROM workflows ${where} ORDER BY created_at ASC, workflow_id ASC`,
      params,
    );
  }

  saveWorktree(worktree: Worktree): void {
    this.client.query(
      `INSERT INTO worktrees (worktree_id, repository_id, canonical_path, head_sha, branch, detached, dirty, last_seen_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (worktree_id) DO UPDATE SET
         canonical_path = excluded.canonical_path,
         head_sha = excluded.head_sha,
         branch = excluded.branch,
         detached = excluded.detached,
         dirty = excluded.dirty,
         last_seen_at = excluded.last_seen_at`,
      [
        worktree.worktree_id,
        worktree.repository_id,
        worktree.canonical_path,
        worktree.head_sha,
        worktree.branch,
        worktree.detached,
        worktree.dirty,
        worktree.last_seen_at,
      ],
    );
  }

  getWorktree(worktreeId: string): Worktree | undefined {
    const rows = this.client.query<Worktree>(
      `SELECT * FROM worktrees WHERE worktree_id = $1`,
      [worktreeId],
    );
    return rows[0];
  }

  listWorktrees(repositoryId?: string): Worktree[] {
    return repositoryId
      ? this.client.query<Worktree>(
          `SELECT * FROM worktrees WHERE repository_id = $1 ORDER BY worktree_id ASC`,
          [repositoryId],
        )
      : this.client.query<Worktree>(`SELECT * FROM worktrees ORDER BY worktree_id ASC`);
  }

  saveWorkspaceSession(session: WorkspaceSession): void {
    this.client.query(
      `INSERT INTO workspace_sessions (workspace_session_id, repository_id, worktree_id, agent_id, started_at, ended_at, head_sha, branch, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (workspace_session_id) DO UPDATE SET
         worktree_id = excluded.worktree_id,
         ended_at = excluded.ended_at,
         head_sha = excluded.head_sha,
         branch = excluded.branch,
         status = excluded.status`,
      [
        session.workspace_session_id,
        session.repository_id,
        session.worktree_id,
        session.agent_id,
        session.started_at,
        session.ended_at,
        session.head_sha,
        session.branch,
        session.status,
      ],
    );
  }

  getWorkspaceSession(sessionId: string): WorkspaceSession | undefined {
    const rows = this.client.query<WorkspaceSession>(
      `SELECT * FROM workspace_sessions WHERE workspace_session_id = $1`,
      [sessionId],
    );
    return rows[0];
  }

  listWorkspaceSessions(filter?: {
    repositoryId?: string;
    agentId?: string;
    status?: string;
  }): WorkspaceSession[] {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter?.repositoryId) {
      params.push(filter.repositoryId);
      clauses.push(`repository_id = $${params.length}`);
    }
    if (filter?.agentId) {
      params.push(filter.agentId);
      clauses.push(`agent_id = $${params.length}`);
    }
    if (filter?.status) {
      params.push(filter.status);
      clauses.push(`status = $${params.length}`);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    return this.client.query<WorkspaceSession>(
      `SELECT * FROM workspace_sessions ${where} ORDER BY started_at ASC, workspace_session_id ASC`,
      params,
    );
  }

  saveIntegrationCandidate(candidate: IntegrationCandidate): void {
    this.client.query(
      `INSERT INTO integration_candidates (integration_id, repository_id, task_id, source_branch, target_branch, status, claimed_by_agent_id, notes, changed_paths, conflict_reason, created_at, updated_at, completed_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
       ON CONFLICT (integration_id) DO UPDATE SET
         status = excluded.status,
         claimed_by_agent_id = excluded.claimed_by_agent_id,
         notes = excluded.notes,
         changed_paths = excluded.changed_paths,
         conflict_reason = excluded.conflict_reason,
         updated_at = excluded.updated_at,
         completed_at = excluded.completed_at`,
      [
        candidate.integration_id,
        candidate.repository_id,
        candidate.task_id,
        candidate.source_branch,
        candidate.target_branch,
        candidate.status,
        candidate.claimed_by_agent_id,
        candidate.notes,
        JSON.stringify(candidate.changed_paths),
        candidate.conflict_reason,
        candidate.created_at,
        candidate.updated_at,
        candidate.completed_at,
      ],
    );
  }

  getIntegrationCandidate(integrationId: string): IntegrationCandidate | undefined {
    const lockClause = this.inTransaction ? " FOR UPDATE" : "";
    const rows = this.client.query<IntegrationCandidate>(
      `SELECT * FROM integration_candidates WHERE integration_id = $1${lockClause}`,
      [integrationId],
    );
    return rows[0];
  }

  listIntegrationCandidates(filter?: {
    repositoryId?: string;
    status?: string;
    taskId?: string;
  }): IntegrationCandidate[] {
    const lockClause = this.inTransaction ? " FOR UPDATE" : "";
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter?.repositoryId) {
      params.push(filter.repositoryId);
      clauses.push(`repository_id = $${params.length}`);
    }
    if (filter?.status) {
      params.push(filter.status);
      clauses.push(`status = $${params.length}`);
    }
    if (filter?.taskId) {
      params.push(filter.taskId);
      clauses.push(`task_id = $${params.length}`);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    return this.client.query<IntegrationCandidate>(
      `SELECT * FROM integration_candidates ${where} ORDER BY created_at ASC, integration_id ASC${lockClause}`,
      params,
    );
  }

  // --- Tokens (daemon-only) -----------------------------------------------
  saveToken(token: StoredToken): void {
    this.client.query(
      `INSERT INTO tokens (token_id, token_hash, scopes, namespaces, created_at, expires_at, revoked_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (token_id) DO UPDATE SET revoked_at = excluded.revoked_at`,
      [
        token.token_id,
        token.token_hash,
        JSON.stringify(token.scopes),
        token.namespaces ? JSON.stringify(token.namespaces) : null,
        token.created_at,
        token.expires_at,
        token.revoked_at,
      ],
    );
  }

  getTokenByHash(tokenHash: string): StoredToken | undefined {
    const rows = this.client.query<TokenRow>(
      `SELECT * FROM tokens WHERE token_hash = $1`,
      [tokenHash],
    );
    return rows[0] ? tokenFromRow(rows[0]) : undefined;
  }

  listTokens(): StoredToken[] {
    const rows = this.client.query<TokenRow>(
      `SELECT * FROM tokens ORDER BY created_at ASC`,
    );
    return rows.map(tokenFromRow);
  }

  revokeToken(tokenId: string, revokedAtIso: string): boolean {
    const rows = this.client.query<{ token_id: string }>(
      `UPDATE tokens SET revoked_at = $1 WHERE token_id = $2 AND revoked_at IS NULL RETURNING token_id`,
      [revokedAtIso, tokenId],
    );
    return rows.length > 0;
  }

  // --- Property-Graph Projection -----------------------------------------
  upsertGraphNode(node: GraphNode): void {
    this.client.query(
      `INSERT INTO graph_nodes (node_id, label, namespace_id, repository_id, source_id, occurred_at, redacted_at, properties)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (node_id) DO UPDATE SET
         label = excluded.label,
         namespace_id = excluded.namespace_id,
         repository_id = excluded.repository_id,
         source_id = excluded.source_id,
         occurred_at = excluded.occurred_at,
         redacted_at = excluded.redacted_at,
         properties = excluded.properties`,
      [
        node.node_id,
        node.label,
        node.namespace_id,
        node.repository_id,
        node.source_id,
        node.occurred_at,
        node.redacted_at,
        JSON.stringify(node.properties),
      ],
    );
  }

  upsertGraphEdge(edge: GraphEdge): void {
    this.client.query(
      `INSERT INTO graph_edges (edge_id, edge_type, from_node_id, to_node_id, namespace_id, repository_id, source_ref, occurred_at, redacted_at, properties)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       ON CONFLICT (edge_id) DO UPDATE SET
         edge_type = excluded.edge_type,
         from_node_id = excluded.from_node_id,
         to_node_id = excluded.to_node_id,
         namespace_id = excluded.namespace_id,
         repository_id = excluded.repository_id,
         source_ref = excluded.source_ref,
         occurred_at = excluded.occurred_at,
         redacted_at = excluded.redacted_at,
         properties = excluded.properties`,
      [
        edge.edge_id,
        edge.edge_type,
        edge.from_node_id,
        edge.to_node_id,
        edge.namespace_id,
        edge.repository_id,
        edge.source_ref,
        edge.occurred_at,
        edge.redacted_at,
        JSON.stringify(edge.properties),
      ],
    );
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
      args.push(filter.namespaceId);
      clauses.push(`namespace_id = $${args.length}`);
    }
    if (filter?.repositoryId) {
      args.push(filter.repositoryId);
      clauses.push(`repository_id = $${args.length}`);
    }
    if (filter?.label) {
      args.push(filter.label);
      clauses.push(`label = $${args.length}`);
    }
    if (!filter?.includeRedacted) {
      clauses.push(`redacted_at IS NULL`);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    return this.client.query<GraphNode>(
      `SELECT * FROM graph_nodes ${where} ORDER BY node_id ASC`,
      args,
    );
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
      args.push(filter.namespaceId);
      clauses.push(`namespace_id = $${args.length}`);
    }
    if (filter?.repositoryId) {
      args.push(filter.repositoryId);
      clauses.push(`repository_id = $${args.length}`);
    }
    if (filter?.edgeType) {
      args.push(filter.edgeType);
      clauses.push(`edge_type = $${args.length}`);
    }
    if (!filter?.includeRedacted) {
      clauses.push(`redacted_at IS NULL`);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    return this.client.query<GraphEdge>(
      `SELECT * FROM graph_edges ${where} ORDER BY edge_id ASC`,
      args,
    );
  }

  clearGraphProjection(): void {
    this.client.query(`DELETE FROM graph_edges`);
    this.client.query(`DELETE FROM graph_nodes`);
    this.client.query(`DELETE FROM graph_checkpoints`);
  }

  getGraphCheckpoint(projectorId: string): GraphCheckpoint | undefined {
    const rows = this.client.query<{
      projector_id: string;
      projection_version: number;
      last_applied_cursor: number | string;
      updated_at: string;
    }>(`SELECT * FROM graph_checkpoints WHERE projector_id = $1`, [projectorId]);
    if (!rows[0]) return undefined;
    return {
      projector_id: rows[0].projector_id,
      projection_version: rows[0].projection_version,
      last_applied_cursor: num(rows[0].last_applied_cursor),
      updated_at: rows[0].updated_at,
    };
  }

  saveGraphCheckpoint(checkpoint: GraphCheckpoint): void {
    this.client.query(
      `INSERT INTO graph_checkpoints (projector_id, projection_version, last_applied_cursor, updated_at)
       VALUES ($1,$2,$3,$4)
       ON CONFLICT (projector_id) DO UPDATE SET
         projection_version = excluded.projection_version,
         last_applied_cursor = excluded.last_applied_cursor,
         updated_at = excluded.updated_at`,
      [
        checkpoint.projector_id,
        checkpoint.projection_version,
        checkpoint.last_applied_cursor,
        checkpoint.updated_at,
      ],
    );
  }

  // --- Signed Outbound Webhooks & Delivery Ledger -------------------------
  saveWebhook(webhook: WebhookSubscription): void {
    this.client.query(
      `INSERT INTO webhooks (
         webhook_id, namespace_id, repository_id, url, secret, event_types,
         enabled, description, max_attempts, last_dispatched_cursor, created_at, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       ON CONFLICT (webhook_id) DO UPDATE SET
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
      [
        webhook.webhook_id,
        webhook.namespace_id,
        webhook.repository_id,
        webhook.url,
        webhook.secret ?? null,
        JSON.stringify(webhook.event_types),
        webhook.enabled,
        webhook.description,
        webhook.max_attempts,
        webhook.last_dispatched_cursor,
        webhook.created_at,
        webhook.updated_at,
      ],
    );
  }

  getWebhook(webhookId: string): WebhookSubscription | undefined {
    const rows = this.client.query<{
      webhook_id: string;
      namespace_id: string;
      repository_id: string | null;
      url: string;
      secret: string | null;
      event_types: string[];
      enabled: boolean;
      description: string;
      max_attempts: number;
      last_dispatched_cursor: number | string;
      created_at: string;
      updated_at: string;
    }>(`SELECT * FROM webhooks WHERE webhook_id = $1`, [webhookId]);
    const row = rows[0];
    if (!row) return undefined;
    return {
      webhook_id: row.webhook_id,
      namespace_id: row.namespace_id,
      repository_id: row.repository_id,
      url: row.url,
      ...(row.secret != null ? { secret: row.secret } : {}),
      event_types: row.event_types,
      enabled: row.enabled,
      description: row.description,
      max_attempts: row.max_attempts,
      last_dispatched_cursor: num(row.last_dispatched_cursor),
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
      params.push(filter.namespaceId);
      clauses.push(`namespace_id = $${params.length}`);
    }
    if (filter?.repositoryId !== undefined) {
      params.push(filter.repositoryId);
      clauses.push(`repository_id = $${params.length}`);
    }
    if (filter?.enabledOnly) {
      clauses.push(`enabled = TRUE`);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.client.query<{
      webhook_id: string;
      namespace_id: string;
      repository_id: string | null;
      url: string;
      secret: string | null;
      event_types: string[];
      enabled: boolean;
      description: string;
      max_attempts: number;
      last_dispatched_cursor: number | string;
      created_at: string;
      updated_at: string;
    }>(`SELECT * FROM webhooks ${where} ORDER BY created_at ASC, webhook_id ASC`, params);
    return rows.map((row) => ({
      webhook_id: row.webhook_id,
      namespace_id: row.namespace_id,
      repository_id: row.repository_id,
      url: row.url,
      ...(row.secret != null ? { secret: row.secret } : {}),
      event_types: row.event_types,
      enabled: row.enabled,
      description: row.description,
      max_attempts: row.max_attempts,
      last_dispatched_cursor: num(row.last_dispatched_cursor),
      created_at: row.created_at,
      updated_at: row.updated_at,
    }));
  }

  deleteWebhook(webhookId: string): boolean {
    const rows = this.client.query<{ webhook_id: string }>(
      `DELETE FROM webhooks WHERE webhook_id = $1 RETURNING webhook_id`,
      [webhookId],
    );
    if (rows.length > 0) {
      this.client.query(`DELETE FROM webhook_deliveries WHERE webhook_id = $1`, [webhookId]);
      return true;
    }
    return false;
  }

  saveWebhookDelivery(delivery: WebhookDelivery): void {
    this.client.query(
      `INSERT INTO webhook_deliveries (
         delivery_id, webhook_id, event_id, event_type, cursor, status,
         attempt_count, response_status, last_error, next_attempt_at,
         delivered_at, created_at, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
       ON CONFLICT (delivery_id) DO UPDATE SET
         status = excluded.status,
         attempt_count = excluded.attempt_count,
         response_status = excluded.response_status,
         last_error = excluded.last_error,
         next_attempt_at = excluded.next_attempt_at,
         delivered_at = excluded.delivered_at,
         updated_at = excluded.updated_at`,
      [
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
      ],
    );
  }

  getWebhookDelivery(deliveryId: string): WebhookDelivery | undefined {
    const rows = this.client.query<{
      delivery_id: string;
      webhook_id: string;
      event_id: string;
      event_type: string;
      cursor: number | string;
      status: string;
      attempt_count: number;
      response_status: number | null;
      last_error: string | null;
      next_attempt_at: string | null;
      delivered_at: string | null;
      created_at: string;
      updated_at: string;
    }>(`SELECT * FROM webhook_deliveries WHERE delivery_id = $1`, [deliveryId]);
    const row = rows[0];
    if (!row) return undefined;
    return {
      ...row,
      cursor: num(row.cursor),
      status: row.status as WebhookDelivery["status"],
    };
  }

  listWebhookDeliveries(filter?: {
    webhookId?: string;
    status?: string;
    limit?: number;
  }): WebhookDelivery[] {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter?.webhookId !== undefined) {
      params.push(filter.webhookId);
      clauses.push(`webhook_id = $${params.length}`);
    }
    if (filter?.status !== undefined) {
      params.push(filter.status);
      clauses.push(`status = $${params.length}`);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limitSql = filter?.limit ? `LIMIT ${Math.max(1, Math.trunc(filter.limit))}` : "";
    const rows = this.client.query<{
      delivery_id: string;
      webhook_id: string;
      event_id: string;
      event_type: string;
      cursor: number | string;
      status: string;
      attempt_count: number;
      response_status: number | null;
      last_error: string | null;
      next_attempt_at: string | null;
      delivered_at: string | null;
      created_at: string;
      updated_at: string;
    }>(
      `SELECT * FROM webhook_deliveries ${where} ORDER BY created_at DESC, delivery_id DESC ${limitSql}`,
      params,
    );
    return rows.map((row) => ({
      ...row,
      cursor: num(row.cursor),
      status: row.status as WebhookDelivery["status"],
    }));
  }

  /** Cheap reachability check for `GET /readyz`. */
  ping(): boolean {
    const rows = this.client.query<{ ok: number }>(`SELECT 1 as ok`);
    return rows[0]?.ok === 1;
  }

  listSchemaMigrations(): SchemaMigrationRecord[] {
    return this.client.query<SchemaMigrationRecord>(
      `SELECT version, name, applied_at FROM schema_migrations ORDER BY version ASC`,
    );
  }

  pruneRetention(options: PruneRetentionOptions): PruneRetentionCounts {
    return this.transaction(() => {
      const protectedSet = new Set(options.protectedTaskIds ?? []);
      let prunedEvents = 0;
      let prunedDeliveries = 0;
      let prunedIdempotency = 0;
      let prunedLocks = 0;

      if (options.eventsBeforeIso) {
        const params: unknown[] = [options.eventsBeforeIso];
        let cursorSql = "";
        if (options.maxEventCursorInclusive !== undefined) {
          params.push(options.maxEventCursorInclusive);
          cursorSql = `AND cursor <= $2`;
        }
        const rows = this.client.query<{ cursor: number | string; task_id: string | null }>(
          `SELECT cursor, task_id FROM events WHERE occurred_at < $1 ${cursorSql}`,
          params,
        );
        const deletable = rows.filter(
          (r) => r.task_id === null || !protectedSet.has(r.task_id),
        );
        prunedEvents = deletable.length;
        if (!options.dryRun && deletable.length > 0) {
          for (const r of deletable) {
            this.client.query(`DELETE FROM events WHERE cursor = $1`, [num(r.cursor)]);
          }
        }
      }

      if (options.webhookDeliveriesBeforeIso) {
        if (options.dryRun) {
          const rows = this.client.query<{ c: number | string }>(
            `SELECT COUNT(*) as c FROM webhook_deliveries
             WHERE status IN ('delivered', 'dead_letter') AND created_at < $1`,
            [options.webhookDeliveriesBeforeIso],
          );
          prunedDeliveries = num(rows[0]?.c ?? 0);
        } else {
          const rows = this.client.query<{ delivery_id: string }>(
            `DELETE FROM webhook_deliveries
             WHERE status IN ('delivered', 'dead_letter') AND created_at < $1
             RETURNING delivery_id`,
            [options.webhookDeliveriesBeforeIso],
          );
          prunedDeliveries = rows.length;
        }
      }

      if (options.idempotencyBeforeIso) {
        if (options.dryRun) {
          const rows = this.client.query<{ c: number | string }>(
            `SELECT COUNT(*) as c FROM idempotency_keys WHERE created_at < $1`,
            [options.idempotencyBeforeIso],
          );
          prunedIdempotency = num(rows[0]?.c ?? 0);
        } else {
          const rows = this.client.query<{ idempotency_key: string }>(
            `DELETE FROM idempotency_keys WHERE created_at < $1 RETURNING idempotency_key`,
            [options.idempotencyBeforeIso],
          );
          prunedIdempotency = rows.length;
        }
      }

      if (options.releasedLocksBeforeIso) {
        if (options.dryRun) {
          const rows = this.client.query<{ c: number | string }>(
            `SELECT COUNT(*) as c FROM path_locks
             WHERE released_at IS NOT NULL AND released_at < $1`,
            [options.releasedLocksBeforeIso],
          );
          prunedLocks = num(rows[0]?.c ?? 0);
        } else {
          const rows = this.client.query<{ lock_id: string }>(
            `DELETE FROM path_locks
             WHERE released_at IS NOT NULL AND released_at < $1
             RETURNING lock_id`,
            [options.releasedLocksBeforeIso],
          );
          prunedLocks = rows.length;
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
    const rows = this.client.query<{ result_json: T }>(
      `SELECT result_json FROM idempotency_keys WHERE idempotency_key = $1`,
      [key],
    );
    return rows[0]?.result_json;
  }

  recordIdempotentResult<T>(key: string, result: T): void {
    this.client.query(
      `INSERT INTO idempotency_keys (idempotency_key, result_json, created_at)
       VALUES ($1,$2,$3)
       ON CONFLICT (idempotency_key) DO UPDATE SET result_json = excluded.result_json`,
      [key, JSON.stringify(result), this.now()],
    );
  }

  // --- Utilities ----------------------------------------------------------
  generateId(prefix: string): string {
    idCounter += 1;
    const rows = this.client.query<{ next_value: string | number }>(
      `INSERT INTO id_counters (prefix, next_value) VALUES ($1, 1)
       ON CONFLICT (prefix) DO UPDATE SET next_value = id_counters.next_value + 1
       RETURNING next_value`,
      [prefix],
    );
    const nextValue = num(rows[0]!.next_value);
    return `${prefix}_${nextValue.toString(36)}_${idCounter.toString(36)}`;
  }

  now(): string {
    return new Date().toISOString();
  }

  close(): void {
    this.client.close();
  }
}
