# ADR-0006: Workflow Lifecycle Reconciler, Single-Call Session Pulse, Batch Heartbeats, Cohort Multicast Messaging, Trace Curation, and Prompt Version Sweeps

- **Status**: Accepted
- **Date**: 2026-11-10
- **Supersedes / Extends**: ADR-0001, ADR-0002, ADR-0003, ADR-0004, ADR-0005

## Context

During Waves 16–17 of continuous multi-agent dogfooding across 26+ concurrent local `antigravity` and `claude-code` terminal/desktop sessions sharing a single loopback daemon (`127.0.0.1:8787`), five operational bottlenecks surfaced:

1. **Workflow settlement drift** — Ad-hoc task creation via `POST /v1/tasks` with a `workflow_id` left `Workflow` records either unsynthesized or stuck in `"active"` even after all constituent tasks reached terminal states (`completed`, `failed`, `cancelled`, `dead_letter`).
2. **Per-tick HTTP round-trip amplification & shared-token 429 bursts** — Periodic agent ticks previously issued 3–4 sequential requests (`heartbeat` agent, `heartbeat` active attempts, `heartbeat` held locks, `list` unread messages), and host-wide session directory syncs issued 26+ individual heartbeats per minute against a single shared loopback bearer token.
3. **Cohort coordination fan-out** — Notifying all online `claude-code` peers or all agents holding a `"security"` capability required client-side filtering and `N` separate `POST /v1/messages` calls without a shared thread identifier.
4. **Trace-to-dataset promotion noise** — Raw trace ingestion (`POST /v1/datasets/:id/from-traces`) imported incomplete, errored, over-budget, and duplicate-prompt traces directly into golden evaluation datasets.
5. **Multi-version prompt selection** — Selecting the best `PromptTemplate` version (`v1`, `v2`, `v3`) over a golden dataset required manual per-version experiment creation and manual pairwise comparisons.

## Decisions

### 1. Workflow Lifecycle Reconciler (`reconcileWorkflow` / `reconcileWorkflows`)

- Exposed at `POST /v1/workflows/:workflowId/reconcile` and `POST /v1/workflows/reconcile` (with `dry_run` preview).
- Synthesizes missing `Workflow` rows for orphan `workflow_id` task groups and deterministically settles workflow status (`active` when any task is non-settled; `completed` when all settled tasks succeeded; `cancelled` when all settled tasks were cancelled; `failed` when any task failed or entered `dead_letter`), setting `completed_at` on terminal states and clearing it if tasks are later requeued.

### 2. Single-Call `pulseAgentSession` & Fleet `batchHeartbeatAgents` (`packages/core/src/maintenance.ts`)

- `POST /v1/agents/:agentId/pulse` marks an agent `online` (resolving by `agent_id` or case-insensitive `display_name`), renews all active `TaskAttempt` leases and `ResourceClaim`s via `CoordinationEngine.heartbeatAttempt`, renews all unreleased `PathLock`s held by the agent, and returns `unread_message_count` + up to 25 unread messages in one transaction.
- `POST /v1/agents/batch-heartbeat` marks up to 500 agents `online` (merging optional per-agent `metadata` patches, with `binary_path`/`command` gated behind `admin` scope) in one transaction and one HTTP request.
- `apps/daemon/src/index.ts` reads `GITAMESH_RATE_LIMIT_PER_MINUTE` (defaulting to `600/min` for standalone local daemons while preserving `buildServer`'s `60/min` unit-test default), and `emitEvent` in `apps/daemon/src/collab.ts` normalizes `event.namespace_id` through repository tenant resolution so `message.sent`, `lock.*`, and `task.*` events always carry the true tenant namespace.

### 3. Cohort `multicastMessage` (`POST /v1/messages/multicast`)

- Filters target peers in the sender's tenant namespace by union/intersection of explicit `agent_ids` (ID or `display_name`), `runtime`, and `capabilities` (excluding sender and `revoked` agents; defaulting `online_only: true` for runtime/capability selectors).
- Atomically writes individual `Message` records sharing a single `conversation_id` (immediately reconstructable via `GET /v1/conversations/:conversationId`) with `dry_run` preview and `Idempotency-Key` replay safety.

### 4. Catalyst `curateTracesIntoDataset` & `runPromptVersionSweep` (`packages/core/src/catalyst-diff.ts`)

- `POST /v1/datasets/:datasetId/curate-traces` filters candidate `AgentTrace`s by status (`completed` default), `min_output_length`, `exclude_error_spans` (checking both trace error and tool/LLM span statuses), `max_duration_ms` / `max_cost_usd` / `max_tokens` budgets, and `source_trace_id` + whitespace/case-normalized prompt deduplication (`dry_run` supported).
- `POST /v1/evals/prompt-sweep` compiles candidate `PromptTemplate` versions against each `EvalDatasetItem`'s variables/metadata, counts missing template variables, evaluates each version across Catalyst metrics (persisting `EvalExperiment`s unless `dry_run: true`), and ranks versions by `(pass_rate DESC, mean_composite_score DESC, missing_variable_item_count ASC)` with pairwise `vs_baseline` verdicts.
