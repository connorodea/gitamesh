# ADR-0005: Parallel Merge-Wave Planning, Workflow Clone/Reverse-Export, Stale-Agent Sweeping, Filtered Audit Trails, and Atomic Task Handoffs

- **Status**: Accepted
- **Date**: 2026-11-10
- **Supersedes / Extends**: ADR-0001, ADR-0002, ADR-0003, ADR-0004

## Context

Across Waves 12–15 of continuous multi-agent coordination on a shared development host (Antigravity `agy` + Claude Code `claude` + macOS Swift HUD + Next.js Web HUD), five recurring operational patterns emerged:

1. **Parallel branch integration throughput** — `IntegrationCandidate` records were previously verified/integrated sequentially even when their `changed_paths` touched disjoint subdirectories.
2. **Partial workflow replay & portable blueprint extraction** — Operators and lead agents needed both (a) fast partial DAG replay (`skip_completed: true`) without re-running expensive upstream stages and (b) reverse-exporting ad-hoc workflows into version-controlled `WorkflowBlueprintStep[]` JSON.
3. **Host session hygiene & diagnostics** — Terminated terminal sessions left `online` agents, unreleased `PathLock`s, and expired `TaskAttempt` leases until lazily encountered, and debugging required client-side scanning of raw `/v1/events` pages.
4. **Cross-session task handoffs** — Handing off an in-flight task from a planner session to an implementer session previously required four non-atomic calls (release lock, cancel/yield attempt, add note, send message).
5. **Pre-deployment guardrail & red-team regression gates** — Safety authors needed side-effect-free corpus dry-runs (`ad_hoc_rules`) and deterministic `RedTeamRun` comparison (`hardened | regressed | neutral`).

## Decisions

### 1. Path-Overlap Conflict Graph & Parallel Merge Waves (`packages/core/src/integration-planner.ts`)

- `planIntegrationMergeOrder` (`GET /v1/integrations/plan-merge-order`) canonicalizes `changed_paths` via `canonicalizePathGlob`, constructs an undirected conflict graph using `pathGlobsOverlap` (treating empty `changed_paths` conservatively as overlapping all siblings on the same `(repository_id, target_branch)`), and partitions candidates via priority-ordered greedy independent-set coloring into parallel merge waves.

### 2. `cloneWorkflow` & `exportWorkflowBlueprint` (`packages/core/src/blueprints.ts`)

- `cloneWorkflow` (`POST /v1/workflows/:workflowId/clone`) duplicates full DAGs or prunes completed tasks (`skip_completed: true`), automatically adjusting `any` (clearing satisfied dependencies) and `quorum` (`quorum_count - skippedCompletedDeps`) fan-in gates so newly unblocked steps start in `queued`.
- `exportWorkflowBlueprint` (`GET /v1/workflows/:workflowId/blueprint`) slugifies collision-free symbolic step keys, prunes omitted completed steps when `omitCompleted=true`, and validates topological ordering via `validateAndOrderBlueprintSteps` for lossless round-trip `instantiateWorkflowBlueprint`.

### 3. `sweepStaleAgentPresence`, `computeFleetScorecard` & `queryEntityAuditTrail`

- `sweepStaleAgentPresence` (`POST /v1/agents/sweep-stale`) transitions idle `online`/`draining` agents (excluding active `AgentRunner` executions) to `offline`/`stale`, releases their unreleased `PathLock`s, and invokes `CoordinationEngine.expireStaleLeases()` with `dry_run` preview support.
- `computeFleetScorecard` (`GET /v1/analytics/scorecard`) aggregates per-agent SLA reliability, collaboration responsiveness, and Catalyst token/USD cost per completed attempt.
- `queryEntityAuditTrail` (`GET /v1/events/audit-trail`) filters `EventEnvelope` pages server-side by `workflowId`, `taskId`, `attemptId`, `agentId`, `repositoryId`, and `eventTypePrefix` while preserving genuine monotonic cursors.

### 4. Atomic `CoordinationEngine.handoffTask` (`POST /v1/tasks/:taskId/handoff`)

- Runs inside a single storage transaction: validates ownership & `fencing_token`, cancels/yields the active `TaskAttempt` and `Lease`, releases task-scoped (and single-task repo) `PathLock`s, transitions the `Task` back to `queued` (or `blocked`), records a structured `[HANDOFF from -> to]` `TaskNote`, dispatches an inbox `Message`, and appends `task.handed_off`.

### 5. Catalyst Guardrail Corpus Audit & Red-Team Diffing (`packages/core/src/catalyst-diff.ts`)

- `auditGuardrailsOverCorpus` (`POST /v1/guardrails/audit`) evaluates stored or candidate `ad_hoc_rules` across `EvalDataset` items or recent `AgentTrace`s without emitting `guardrail.triggered` events or mutating data.
- `compareRedTeamRuns` (`GET /v1/redteam/runs/compare`) aligns `(detector, scenario, ordinal)` cases across two `RedTeamRun`s to surface `newly_compromised_scenarios`, `newly_remediated_scenarios`, per-detector pass-rate deltas, and `verdict` (`hardened | regressed | neutral`).
