# ADR 0007: Zero-Gap Lock Transfer, DAG Impact Blast-Radius Analysis, Critical-Path Bottlenecks & Statistical Trace Anomalies

- **Status**: Accepted
- **Date**: 2026-11-10
- **Milestones**: `M66`–`M73` (Waves 18–19)

## Context

As multi-agent meshes (`antigravity`, `claude-code`, `codex`) collaborate across larger DAG workflows and share path locks across worktrees, four operational questions arise continuously:

1. **Zero-Gap Lock Handoff & Bulk Cleanup (`M66`)**: When one agent hands off a file or directory tree to a peer session, releasing a `PathLock` and letting the peer call `acquire` opens a contention window where a third agent can interpose, while preserving append-only lock holder immutability on existing `lock_id` rows is required by the storage contract (`collab-storage-contract.ts`).
2. **Downstream Cancellation Blast Radius (`M67`)**: Before cancelling or failing an upstream task, operators and lead agents need to know which downstream tasks will deterministically transition to `dead_letter` versus which downstream tasks can still survive via alternate paths under `any` or `quorum` fan-in policies.
3. **Critical Path Method (CPM) Slack & Bottlenecks (`M72`)**: Standard topological depth (`analyzeWorkflowDag`) does not distinguish zero-slack critical-path tasks from parallel side-branches that have positive float (`total_slack > 0`).
4. **Statistical & Structural Trace Anomaly Triage + Webhook Fleet Health (`M68`, `M70`, `M71`)**: Operators need automated outlier detection over `AgentTrace` latency/tokens/cost and tool-retry loops, live zero-side-effect MCP resource URIs (`gitamesh://scorecard`, `gitamesh://anomalies`, `gitamesh://workflows`, `gitamesh://integrity`), and fleet-wide webhook lag/dead-letter redrive controls.

## Decision

1. **Atomic Lock Ownership Transfer & Bulk Agent Lock Release (`packages/core/src/maintenance.ts`)**:
   - `transferPathLock` executes inside a single `storage.transaction(...)`, marking the previous `PathLock` row `released_at = nowIso` (preserving immutable `agent_id` history per `lock_id`) and inserting a new active `PathLock` owned by `to_agent_id` on the identical canonical `paths` with zero gap in between.
   - `releaseAgentPathLocks` releases all active locks held by an agent (optionally scoped by `repositoryId` and/or `taskId`) with `dryRun` support.
   - Exposed via `POST /v1/locks/:lockId/transfer` and `POST /v1/locks/release-all`.

2. **Fixed-Point Downstream Blast-Radius Analyzer (`analyzeTaskImpact` in `packages/core/src/blueprints.ts`)**:
   - Computes upstream dependency blockers, child subtasks, and a fixed-point propagation of hypothetical terminal failure across `all`, `any`, and `quorum` (`quorum_count`) join policies, classifying every transitive dependent as `will_dead_letter`, `has_alternate_paths`, or `already_settled` (`GET /v1/tasks/:taskId/impact`).

3. **Critical Path Method (CPM) Bottleneck & Slack-Time Analyzer (`analyzeWorkflowBottlenecks` in `packages/core/src/blueprints.ts`)**:
   - Assigns settled tasks `remaining_weight = 0` and unsettled tasks `remaining_weight = 1`, runs a Kahn topological forward pass (`earliest_start`, `earliest_finish`) and reverse topological backward pass (`latest_start`, `latest_finish`, `total_slack`, `free_slack`), identifies `critical_path_task_ids` (`total_slack === 0 && !settled`) and `ready_critical_task_ids`, and ranks `top_bottlenecks` (`GET /v1/workflows/:workflowId/bottlenecks`).

4. **Hybrid Statistical + Structural Trace Anomaly Detector (`detectTraceAnomalies` in `packages/core/src/catalyst-diff.ts`)**:
   - Combines z-score + Tukey IQR / median-multiplier fences for `latency_outlier`, `token_outlier`, and `cost_outlier` with deterministic structural detectors (`tool_retry_storm`, `error_span_cascade`, `silent_empty_completion`) (`GET /v1/traces/anomalies`).

5. **Webhook Fleet Health & Cross-Webhook Bulk Redrive (`apps/daemon/src/webhooks.ts`)**:
   - `summarizeFleetHealth` (`GET /v1/webhooks/health`) computes event-ledger head cursor lag, per-webhook delivery counts, and `healthy` / `degraded` / `unhealthy` / `disabled` status with strict tenant namespace filtering.
   - `redriveAllDeliveries` (`POST /v1/webhooks/redrive-all`) resets `dead_letter` (and optionally `retrying`) deliveries across all matching webhooks with `dry_run` preview and optional immediate flush.

## Consequences

- Verified across SQLite, Postgres (`pglite`), offline SQLite CLI fallback (`sqlite-fallback-wave11.test.ts`), SDK contract (`sdk-contract.test.ts`), MCP resources/prompts (`resources-and-prompts.test.ts`), and Simulator Scenario 20 (`lock-transfer-impact-anomalies-and-bottlenecks.ts`, `20` scenarios × `100` seeds = `2,000` fuzz runs).
