/**
 * Schema for the SQLite storage adapter.
 *
 * Multi-process safety note: this adapter is correct for a single
 * embedded/single-process daemon using one WAL-mode connection —
 * check-then-write sequences are wrapped in real SQLite transactions
 * (`db.transaction(...)`), and SQLite itself serializes writers. It is
 * NOT designed for multiple separate OS processes writing to the same
 * SQLite file concurrently (SQLite's file-level locking makes that slow
 * and, for long-held transactions, prone to `SQLITE_BUSY`). Multi-process
 * / multi-daemon production deployments are expected to use a future
 * Postgres adapter implementing the same `StorageAdapter` interface.
 */
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS repositories (
  repository_id TEXT PRIMARY KEY,
  namespace_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  git_common_dir TEXT NOT NULL,
  default_branch TEXT NOT NULL,
  created_at TEXT NOT NULL,
  metadata TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS worktrees (
  worktree_id TEXT PRIMARY KEY,
  repository_id TEXT NOT NULL,
  canonical_path TEXT NOT NULL,
  head_sha TEXT NOT NULL,
  branch TEXT,
  detached INTEGER NOT NULL,
  dirty INTEGER NOT NULL,
  last_seen_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agents (
  agent_id TEXT PRIMARY KEY,
  namespace_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  runtime TEXT NOT NULL,
  version TEXT NOT NULL,
  capabilities TEXT NOT NULL,
  status TEXT NOT NULL,
  access_mode TEXT,
  last_heartbeat_at TEXT,
  metadata TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workspace_sessions (
  workspace_session_id TEXT PRIMARY KEY,
  repository_id TEXT NOT NULL,
  worktree_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  head_sha TEXT NOT NULL,
  branch TEXT,
  status TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workflows (
  workflow_id TEXT PRIMARY KEY,
  repository_id TEXT NOT NULL,
  name TEXT NOT NULL,
  version TEXT NOT NULL,
  status TEXT NOT NULL,
  correlation_id TEXT,
  created_at TEXT NOT NULL,
  completed_at TEXT
);

CREATE TABLE IF NOT EXISTS tasks (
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
  quorum_count INTEGER,
  base_sha TEXT,
  branch TEXT,
  idempotency_key TEXT,
  deadline_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tasks_repository ON tasks(repository_id);

CREATE TABLE IF NOT EXISTS task_attempts (
  attempt_id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  workspace_session_id TEXT NOT NULL,
  attempt_number INTEGER NOT NULL,
  status TEXT NOT NULL,
  lease_id TEXT,
  fencing_token INTEGER,
  started_at TEXT NOT NULL,
  heartbeat_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  completed_at TEXT,
  error TEXT
);
CREATE INDEX IF NOT EXISTS idx_attempts_task ON task_attempts(task_id);
CREATE INDEX IF NOT EXISTS idx_attempts_status_expiry ON task_attempts(status, expires_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_one_active_attempt_per_task
  ON task_attempts(task_id)
  WHERE status IN ('created', 'leased', 'running');

CREATE TABLE IF NOT EXISTS resource_claims (
  resource_claim_id TEXT PRIMARY KEY,
  repository_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  attempt_id TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_key TEXT NOT NULL,
  mode TEXT NOT NULL,
  lease_id TEXT NOT NULL,
  fencing_token INTEGER NOT NULL,
  expires_at TEXT NOT NULL,
  released INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_claims_repo_active ON resource_claims(repository_id, released);
CREATE INDEX IF NOT EXISTS idx_claims_attempt ON resource_claims(attempt_id);

CREATE TABLE IF NOT EXISTS leases (
  lease_id TEXT PRIMARY KEY,
  owner_agent_id TEXT NOT NULL,
  attempt_id TEXT NOT NULL,
  status TEXT NOT NULL,
  fencing_token INTEGER NOT NULL,
  acquired_at TEXT NOT NULL,
  renewed_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  released_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_leases_attempt ON leases(attempt_id);

CREATE TABLE IF NOT EXISTS events (
  event_id TEXT PRIMARY KEY,
  schema_version INTEGER NOT NULL,
  event_type TEXT NOT NULL,
  repository_sequence INTEGER NOT NULL,
  occurred_at TEXT NOT NULL,
  namespace_id TEXT NOT NULL,
  repository_id TEXT,
  workflow_id TEXT,
  task_id TEXT,
  attempt_id TEXT,
  agent_id TEXT,
  workspace_session_id TEXT,
  correlation_id TEXT,
  causation_id TEXT,
  idempotency_key TEXT,
  payload TEXT NOT NULL,
  metadata TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_repo_seq ON events(repository_id, repository_sequence);

CREATE TABLE IF NOT EXISTS event_sequences (
  scope_key TEXT PRIMARY KEY,
  next_seq INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS fencing_counters (
  repository_id TEXT PRIMARY KEY,
  next_token INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS idempotency_keys (
  idempotency_key TEXT PRIMARY KEY,
  result_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS id_counters (
  prefix TEXT PRIMARY KEY,
  next_value INTEGER NOT NULL
);

-- Daemon-only concern (apps/daemon): opaque bearer tokens for the HTTP API.
-- This is NOT part of the storage-agnostic CoordinationEngine's
-- StorageAdapter interface (packages/core) — auth/token management is a
-- daemon-layer responsibility, not a coordination invariant, so it is
-- implemented as extra methods on the concrete SqliteStorageAdapter that
-- apps/daemon depends on directly. Only the hash is ever stored; the raw
-- token is shown to the caller exactly once, at mint time.
CREATE TABLE IF NOT EXISTS tokens (
  token_id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  scopes TEXT NOT NULL,
  namespaces TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_tokens_hash ON tokens(token_hash);

-- Agent collaboration records. messages, message_acks, task_revisions and
-- task_notes are append-only: the adapter has no UPDATE or DELETE for them.
CREATE TABLE IF NOT EXISTS messages (
  message_id TEXT PRIMARY KEY,
  from_agent_id TEXT NOT NULL,
  to_agent_id TEXT NOT NULL,
  repository_id TEXT,
  task_id TEXT,
  conversation_id TEXT,
  reply_to_id TEXT,
  source_kind TEXT,
  source_ref TEXT,
  redacted_at TEXT,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_to ON messages(to_agent_id);

CREATE TABLE IF NOT EXISTS message_acks (
  message_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  acked_at TEXT NOT NULL,
  PRIMARY KEY (message_id, agent_id)
);

CREATE TABLE IF NOT EXISTS task_revisions (
  revision_id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  changed_by TEXT,
  changed_at TEXT NOT NULL,
  changes TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_task_revisions_task ON task_revisions(task_id);

CREATE TABLE IF NOT EXISTS task_notes (
  note_id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_task_notes_task ON task_notes(task_id);

CREATE TABLE IF NOT EXISTS path_locks (
  lock_id TEXT PRIMARY KEY,
  repository_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  task_id TEXT,
  paths TEXT NOT NULL,
  acquired_at TEXT NOT NULL,
  heartbeat_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  released_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_path_locks_repo ON path_locks(repository_id, released_at);

-- Catalyst Observability, Tracing, Evaluation, Prompts, Guardrails, Red-Teaming
CREATE TABLE IF NOT EXISTS agent_traces (
  trace_id TEXT PRIMARY KEY,
  namespace_id TEXT NOT NULL,
  repository_id TEXT,
  agent_id TEXT,
  task_id TEXT,
  status TEXT NOT NULL,
  started_at TEXT NOT NULL,
  record_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_traces_ns_repo ON agent_traces(namespace_id, repository_id, started_at);
CREATE INDEX IF NOT EXISTS idx_traces_agent ON agent_traces(agent_id);
CREATE INDEX IF NOT EXISTS idx_traces_task ON agent_traces(task_id);

CREATE TABLE IF NOT EXISTS trace_spans (
  span_id TEXT PRIMARY KEY,
  trace_id TEXT NOT NULL,
  started_at TEXT NOT NULL,
  record_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_spans_trace ON trace_spans(trace_id, started_at);

CREATE TABLE IF NOT EXISTS eval_datasets (
  dataset_id TEXT PRIMARY KEY,
  namespace_id TEXT NOT NULL,
  repository_id TEXT,
  created_at TEXT NOT NULL,
  record_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_datasets_ns ON eval_datasets(namespace_id, repository_id);

CREATE TABLE IF NOT EXISTS eval_dataset_items (
  item_id TEXT PRIMARY KEY,
  dataset_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  record_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_dataset_items_ds ON eval_dataset_items(dataset_id, created_at);

CREATE TABLE IF NOT EXISTS eval_experiments (
  experiment_id TEXT PRIMARY KEY,
  namespace_id TEXT NOT NULL,
  repository_id TEXT,
  dataset_id TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  record_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_experiments_ns_ds ON eval_experiments(namespace_id, dataset_id);

CREATE TABLE IF NOT EXISTS eval_results (
  result_id TEXT PRIMARY KEY,
  experiment_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  evaluated_at TEXT NOT NULL,
  record_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_eval_results_exp ON eval_results(experiment_id, evaluated_at);

CREATE TABLE IF NOT EXISTS prompt_templates (
  prompt_id TEXT PRIMARY KEY,
  namespace_id TEXT NOT NULL,
  repository_id TEXT,
  name TEXT NOT NULL,
  version TEXT NOT NULL,
  created_at TEXT NOT NULL,
  record_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_prompts_ns_name ON prompt_templates(namespace_id, name);

CREATE TABLE IF NOT EXISTS guardrail_rules (
  guardrail_id TEXT PRIMARY KEY,
  namespace_id TEXT NOT NULL,
  repository_id TEXT,
  stage TEXT NOT NULL,
  enabled INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  record_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_guardrails_ns ON guardrail_rules(namespace_id, enabled);

CREATE TABLE IF NOT EXISTS redteam_runs (
  run_id TEXT PRIMARY KEY,
  namespace_id TEXT NOT NULL,
  repository_id TEXT,
  agent_id TEXT,
  created_at TEXT NOT NULL,
  record_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_redteam_ns ON redteam_runs(namespace_id, created_at);

CREATE TABLE IF NOT EXISTS integration_candidates (
  integration_id TEXT PRIMARY KEY,
  repository_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  source_branch TEXT NOT NULL,
  target_branch TEXT NOT NULL,
  status TEXT NOT NULL,
  claimed_by_agent_id TEXT,
  notes TEXT NOT NULL,
  changed_paths TEXT NOT NULL,
  conflict_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_integrations_repo_status ON integration_candidates(repository_id, status);

CREATE TABLE IF NOT EXISTS devices (
  device_id TEXT PRIMARY KEY,
  namespace_id TEXT NOT NULL,
  hostname TEXT NOT NULL,
  display_name TEXT NOT NULL,
  capabilities TEXT NOT NULL,
  status TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  last_heartbeat_at TEXT,
  created_at TEXT NOT NULL,
  metadata TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_devices_ns_status ON devices(namespace_id, status);

CREATE TABLE IF NOT EXISTS graph_nodes (
  node_id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  namespace_id TEXT NOT NULL,
  repository_id TEXT,
  source_id TEXT NOT NULL,
  occurred_at TEXT,
  redacted_at TEXT,
  properties TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_graph_nodes_repo_label ON graph_nodes(repository_id, label);
CREATE INDEX IF NOT EXISTS idx_graph_nodes_ns ON graph_nodes(namespace_id);

CREATE TABLE IF NOT EXISTS graph_edges (
  edge_id TEXT PRIMARY KEY,
  edge_type TEXT NOT NULL,
  from_node_id TEXT NOT NULL,
  to_node_id TEXT NOT NULL,
  namespace_id TEXT NOT NULL,
  repository_id TEXT,
  source_ref TEXT NOT NULL,
  occurred_at TEXT,
  redacted_at TEXT,
  properties TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_graph_edges_repo_type ON graph_edges(repository_id, edge_type);
CREATE INDEX IF NOT EXISTS idx_graph_edges_from ON graph_edges(from_node_id);
CREATE INDEX IF NOT EXISTS idx_graph_edges_to ON graph_edges(to_node_id);

CREATE TABLE IF NOT EXISTS graph_checkpoints (
  projector_id TEXT PRIMARY KEY,
  projection_version INTEGER NOT NULL,
  last_applied_cursor INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS webhooks (
  webhook_id TEXT PRIMARY KEY,
  namespace_id TEXT NOT NULL,
  repository_id TEXT,
  url TEXT NOT NULL,
  secret TEXT,
  event_types TEXT NOT NULL,
  enabled INTEGER NOT NULL,
  description TEXT NOT NULL,
  max_attempts INTEGER NOT NULL,
  last_dispatched_cursor INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_webhooks_ns_enabled ON webhooks(namespace_id, enabled);

CREATE TABLE IF NOT EXISTS webhook_deliveries (
  delivery_id TEXT PRIMARY KEY,
  webhook_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  cursor INTEGER NOT NULL,
  status TEXT NOT NULL,
  attempt_count INTEGER NOT NULL,
  response_status INTEGER,
  last_error TEXT,
  next_attempt_at TEXT,
  delivered_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_hook_created ON webhook_deliveries(webhook_id, created_at);
CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_status_next ON webhook_deliveries(status, next_attempt_at);

CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TEXT NOT NULL
);
`;
