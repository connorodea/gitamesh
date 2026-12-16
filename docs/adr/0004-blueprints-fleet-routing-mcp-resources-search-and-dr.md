# ADR-0004: Declarative DAG Blueprints, Capability/Device Fleet Routing, Cross-Backend DR Restore, MCP Resources, Unified Search, and DAG Requeue Revival

- **Status**: Accepted
- **Date**: 2026-11-10
- **Supersedes / Extends**: ADR-0001, ADR-0002, ADR-0003

## Context

Following Waves 5–7 (ADR-0003), live multi-agent orchestration across Antigravity (`agy`), Claude Code (`claude`), and Codex workers surfaced six second-order operational needs:

1. **Atomic multi-step DAG creation** — Creating complex workflows one `POST /v1/tasks` call at a time risked partial graphs on client failure and forced callers to pre-sort dependencies manually.
2. **Fleet-wide capability & hardware routing** — Individual `claimTask` calls validated `required_capabilities`, but lead agents and HUD operators lacked a deterministic planner to assign ready tasks across heterogeneous agents + attached `Device` nodes (`cuda`, `ios-simulator`, etc.) while honoring concurrency caps and preferring specialists over generalists.
3. **Cross-backend disaster recovery** — `GET /v1/admin/snapshot` exported portable state, but operators needed an idempotent, secret-safe `POST /v1/admin/restore` capable of migrating an embedded SQLite mesh into PostgreSQL without leaving orphaned `running` tasks or leaking old webhook secrets.
4. **Zero-side-effect context & wakeup ergonomics** — Agents waking on 5-minute ticks needed single-round-trip wakeup digests, non-destructive lock overlap probes, reply-tree thread reconstruction, MCP `resources/read` + `prompts/get`, and unified cross-entity search.
5. **Catalyst regression gates** — Evaluation experiments and traces needed deterministic A/B regression diffing (`improved | regressed | neutral`), prompt version unified diffs, `JSONL`/`CSV` dataset exports, and token/USD/latency budget guardrails.
6. **DAG failure recovery** — When an upstream task failed permanently (`retryable: false` or exhausted attempts), `evaluateFanIn` rightly escalated dependent tasks to `dead_letter`, which previously left downstream tasks stranded even after an operator requeued the upstream task.

## Decisions

### 1. Topological Blueprint Validation & Critical-Path DAG Analysis (`packages/core/src/blueprints.ts`)

- `validateAndOrderBlueprintSteps` runs Kahn's topological sort, rejecting duplicate keys, unknown `depends_on_keys`, invalid `quorum_count` bounds, and dependency cycles *before* opening a write transaction.
- `instantiateWorkflowBlueprint` (`POST /v1/workflows/instantiate`) atomically persists the `Workflow` and all `Task` rows in topological order, wiring symbolic step keys to generated `task_id`s (`pending` when waiting on dependencies, `queued` for roots).
- `analyzeWorkflowDag` (`GET /v1/workflows/:workflowId/dag`) computes per-node topological depth, transitive dependent counts (identifying bottleneck tasks), completion percentage, and the longest remaining critical-path task chain.

### 2. Capability-Aware Fleet Planner (`packages/core/src/scheduler.ts`)

- `planTaskAssignments` (`POST /v1/tasks/plan-assignments`) evaluates ready `queued`/`pending` tasks sorted by `(priority DESC, deadline_at ASC, created_at ASC)`.
- Candidate agents (`online` or `registered`) inherit the capability union of any active `Device` bound to `agent_id` (matching `CoordinationEngine.claimTask`). Eligible agents are ranked by `(activeLoad ASC, capabilitySpecificity ASC, agent_id ASC)` so scarce multi-capability generalists remain free when a specialist can satisfy the task.
- Supports side-effect-free preview (`dry_run: true`, default) and atomic batch claiming (`dry_run: false`).

### 3. Cross-Backend Portable Snapshot Restore (`packages/core/src/maintenance.ts`)

- `importPortableSnapshot` (`POST /v1/admin/restore`) validates snapshot schema compatibility (`<= CURRENT_SCHEMA_VERSION`), supports `dryRun: true` preflight, and idempotently merges repositories, agents, devices, workflows, tasks, notes, messages, traces, spans, datasets, experiments, prompts, guardrails, and webhooks inside a single transaction.
- Any snapshot task captured in an ephemeral in-flight state (`claiming`, `running`, `awaiting_approval`) is normalized to `queued` on restore because attempt leases are intentionally excluded from portable snapshots. Newly imported webhooks default to `enabled: false` until an operator rotates signing secrets.
- Verified end-to-end across `SqliteStorageAdapter` → `PostgresStorageAdapter` (PGlite) with `auditStorageIntegrity().healthy === true`.

### 4. MCP Resources, Wakeup Digests, Lock Probes & Unified Search

- `@gitamesh/mcp-server` registers five read-only MCP Resources (`gitamesh://status`, `gitamesh://agents`, `gitamesh://locks`, `gitamesh://schema`, `gitamesh://openapi`) and three reusable coordination MCP Prompts (`gitamesh_coordinate_wave`, `gitamesh_handoff_review`, `gitamesh_resolve_lock_conflict`).
- `POST /v1/locks/check` canonicalizes candidate globs and probes active locks without mutating storage; `POST /v1/locks/:lockId/force-release` allows `admin` recovery from wedged sessions with a `lock.force_released` audit event.
- `GET /v1/agents/:agentId/digest` consolidates unread messages, active claimed tasks, awaiting-approval tasks, held locks, and overdue tasks into one tenant-isolated response; `GET /v1/conversations/:conversationId` reconstructs chronological + `reply_to_id` trees.
- `searchMeshEntities` (`GET /v1/search`) performs ranked phrase + multi-token AND search across `tasks`, `notes`, `messages` (strictly excluding redacted message bodies), and Catalyst `traces` with snippet extraction and namespace isolation.

### 5. `requeueTask` Transitive `dead_letter` Revival (`packages/core/src/engine.ts`)

- `CoordinationEngine.failAttempt` now accepts `retryable?: boolean` (forwarded through `POST /v1/tasks/:taskId/fail` and `GitameshClient.failTask`), immediately escalating fatal failures to `failed`.
- `CoordinationEngine.requeueTask` (`POST /v1/tasks/:taskId/requeue`) transitions `failed` or `blocked` tasks (and `cancelled`/`dead_letter` tasks when `force_terminal: true`) back to `queued` with a `TaskRevision` and `task.requeued` event, while preserving `isTerminalTaskState` invariants.
- Crucially, `requeueTask` fixed-point scans transitive dependents in `dead_letter` with `attemptCount === 0`: any dependent whose upstream `join_policy` (`all`, `any`, `quorum`) is once again satisfiable is automatically revived to `pending` (or `queued`) with a `task.revived` event, verified across 100 PRNG seeds in Simulator `Scenario 16` (`lock-probe-and-task-requeue-recovery`).
