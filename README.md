# Gitamesh

The coordination mesh for autonomous coding agents.

Gitamesh prevents duplicate work, conflicting implementations, and
stale-worker races when multiple AI coding agents (Claude Code, Codex,
Cursor, remote workers) operate across repos, branches, and worktrees
concurrently. It is a domain-neutral coordination, observability, and
concurrency-control layer over Git and agent runtimes — not an LLM
provider, not a chatbot, not a CI platform, and not an IDE.

## What's implemented so far (v0.1.0 — foundation milestone)

- **`packages/protocol`** — versioned zod schemas + inferred TypeScript
  types for the domain model (Repository, Worktree, Agent,
  WorkspaceSession, Workflow, Task, TaskAttempt, ResourceClaim, Lease,
  EventEnvelope), the Task/Attempt/Agent/Integration state-name unions,
  generated JSON Schema wire contracts under `packages/protocol/schemas/`,
  and an RFC 9457 problem-details error module.
- **`packages/core`** — pure state-transition graphs for Task, Attempt,
  Agent, and Integration lifecycles, hierarchical resource-path conflict
  detection, resource-key validation/canonicalization, `CoordinationEngine`
  (`claimTask`, `heartbeatAttempt`, `completeAttempt`, `failAttempt`,
  `cancelTask`, `expireStaleLeases`, `sweepOverdueTasks`,
  `requestTaskApproval`, `approveTask`, `rejectTaskApproval`), declarative DAG
  workflow blueprints & critical-path analysis (`instantiateWorkflowBlueprint`,
  `analyzeWorkflowDag`), capability-aware fleet scheduling
  (`planTaskAssignments`), async subtask orchestration (`dispatchSubtasks`,
  `collectSubtaskResults`), `GraphAnalyticsEngine` (event-sourced
  property-graph projection + pattern & bottleneck analytics),
  `exportTraceToOtlpJson` / `importOtlpJsonTraces` (`OTLP/JSON` interop),
  Catalyst experiment regression diffing & trace budget guardrails
  (`compareExperiments`, `evaluateTraceBudget`, `runMeshCoordinationBenchmark`),
  and cursor-safe storage maintenance & cross-backend DR snapshots
  (`auditStorageIntegrity`, `compactStorage`, `exportPortableSnapshot`,
  `importPortableSnapshot`), all implemented against a storage-agnostic
  `StorageAdapter` interface (`CURRENT_SCHEMA_VERSION = 7`).
- **`packages/storage-sqlite`** & **`packages/storage-postgres`** —
  `better-sqlite3` (WAL mode) and PostgreSQL (`pg` + `SELECT ... FOR UPDATE`
  row locking, PGlite-tested) implementations of `StorageAdapter` with
  versioned `schema_migrations` (`v1`–`v7`) and cursor-safe retention pruning.
- **`packages/testkit`** — shared test helpers (in-memory engine
  factory, entity builders).
- **`packages/git-adapter`** — a safe (`--end-of-options`, argument-array,
  never shell-interpolated), read-only-with-respect-to-the-working-tree
  wrapper around the `git` CLI: APFS case-canonical cross-worktree
  repository identity (`getRepositoryIdentity` + `getOrCreateRepositoryId`),
  porcelain-based worktree discovery (`listWorktrees`), changed-path /
  merge-base helpers, base-SHA staleness detection, read-only merge-conflict
  assessment (`assessMergeConflict`, via `git merge-tree`), and dangling-leaf
  + parent symlink-escape checks (`resolveAndValidateResourceKey`).
- **`packages/cli`** — the `gitamesh` command-line interface: `init`,
  `doctor`, `schema`, `openapi`, `status`, `repo`, `agent`, `device`, `task`
  (including `quorum_count`, `dispatch`/`subtasks`/`wait`/`cancel-subtasks`,
  `request-approval`/`approve`/`reject`, `sweep-overdue`, `staleness`,
  `impact`, `audit-deps`, and `run`), `workflow` (`bottlenecks`), `integration`,
  `msg` (`ack --all`, `redact`, `multicast`), `lock` (`release-all`, `transfer`),
  `claim`, `memory` (LoopMem shared memory), `events` (`watch` WebSocket
  stream), `analytics` (`freshness`, `project`, `ingest`, `summary`, `graph`,
  `patterns`, `scorecard`), `webhook` (`create`, `list`, `show`, `test`, `delete`,
  `dispatch`, `health`, `redrive`, `redrive-all`), `pushgate` (`status`, `config`,
  `mode`, `bell`, `rule`, `evaluate`, `notify`, `gate`, `ask`, `resolve`, `logs`),
  `admin` (`integrity`, `compact`, `snapshot`), `token`
  (`--namespace`), `metrics`, `simulate`, `mode`, `steer`, `menubar`, and
  Catalyst `trace` (`export-otlp`, `import-otlp`, `anomalies`) / `dataset`
  (`curate-traces`, `split`) / `eval` (`benchmark`, `prompt-sweep`) / `prompt` /
  `guardrail` (`audit`) / `redteam` (`compare`) commands.
- **`apps/daemon`** — the Fastify HTTP/WebSocket coordination daemon:
  `/healthz`, `/readyz`, `/openapi.json` (OpenAPI 3.1.0), `/v1/schema`,
  `/metrics`, `/v1/tokens*` (with multi-tenant `namespaces` isolation),
  `/v1/admin/{integrity,compact,snapshot}`, `/v1/repositories*` (including
  `merge-check` and `worktrees/sync`), `/v1/agents*`, `/v1/devices*`,
  `/v1/workflows*`, `/v1/worktrees`, `/v1/workspace-sessions*`, `/v1/tasks*`
  (async subtask orchestration, approval gates, deadline sweeping, and
  `staleness`), `/v1/integrations*` (verified integration queue),
  `/v1/messages*`, `/v1/locks*`, `/v1/claims*`, `/v1/events` +
  `/v1/events/stream` WebSocket (with optional Redis cross-process signaling),
  `/v1/analytics*`, `/v1/webhooks*` (SSRF-hardened HMAC-SHA256 event sinks),
  and Catalyst observability (`/v1/traces*` including OTLP/JSON and `/v1/traces/budget`,
  `/v1/datasets*` including JSONL/CSV `/export` and deduplicated `/curate-traces`, `/v1/evals*` including `/v1/evals/benchmark`,
  `/v1/evals/prompt-sweep`, and `/v1/evals/experiments/compare`, `/v1/prompts*` including `/v1/prompts/diff`,
  `/v1/guardrails*` including `/v1/guardrails/audit`, `/v1/redteam*` including `/v1/redteam/runs/compare`), plus unified cross-mesh search (`/v1/search`),
  agent wakeup digests, single-call session pulses, batch heartbeats & stale-agent sweeping (`/v1/agents/:id/digest`, `/v1/agents/:id/pulse`, `/v1/agents/batch-heartbeat`, `/v1/agents/sweep-stale`), cohort multicast & threaded conversations (`/v1/messages/multicast`, `/v1/conversations/:id`),
  filtered entity event audit trails (`/v1/events/audit-trail`),
  DAG blueprints, blueprint reverse-export, partial-replay workflow cloning, auto-settlement reconciliation & CPM critical-path/bottleneck analysis (`/v1/workflows/instantiate`, `/v1/workflows/:id/blueprint`, `/v1/workflows/:id/clone`, `/v1/workflows/reconcile`, `/v1/workflows/:id/dag`, `/v1/workflows/:id/bottlenecks`),
  parallel merge-wave integration planning (`/v1/integrations/plan-merge-order`),
  fleet SLA & Catalyst cost scorecards (`/v1/analytics/scorecard`),
  webhook fleet health & bulk dead-letter redrive (`/v1/webhooks/health`, `/v1/webhooks/redrive-all`, `/v1/webhooks/:id/redrive`),
  Pushgate human-in-the-loop lock-screen approvals, tap-to-answer questions, smart risk classification, native agent hooks, Catalyst guardrail escalation & SLA analytics (`/v1/pushgate/{state,config,rules,evaluate,notify,gate,ask,resolve,logs,hook,analytics}`),
  Cloud Relay & Universal Internet Agent Mesh (`mesh://<node>/<agent>` addressing, 3-tier `local`/`direct-https`/`reverse-tunnel` RPC, WebSocket & HTTP long-poll NAT-traversing tunnels, SSH reverse/forward tunnel bridge, and Cloudflare Worker + Durable Object / Fly.io deployment manifests at `/v1/relay/{state,config,peers,rpc,poll,respond,tunnel,ssh,deploy-manifest}`),
  capability/device fleet routing & readiness (`/v1/tasks/plan-assignments`, `/v1/agents/readiness`), atomic multi-agent task handoffs (`/v1/tasks/:id/handoff`), task dependency impact blast-radius & cycle/stranded-task auditing (`/v1/tasks/:id/impact`, `/v1/tasks/audit-dependencies`), zero-gap lock ownership transfer & bulk release (`/v1/locks/:id/transfer`, `/v1/locks/release-all`), and failed-task requeue revival
  (`/v1/tasks/:id/requeue`, `/v1/tasks/retry-failed`).
- **`packages/sdk-typescript`** (`@gitamesh/sdk`) — typed, injectable
  TypeScript client with async pagination iterators (`paginateEvents`,
  `paginateMessages`) for the full HTTP + WebSocket API (`apps/daemon/test/sdk-contract.test.ts`).
- **`packages/mcp-server`** (`@gitamesh/mcp-server`) — stdio MCP server
  exposing coordination, 11 live MCP Resources (`gitamesh://status|agents|locks|schema|openapi|scorecard|anomalies|workflows|integrity|pushgate|relay`),
  4 MCP Prompts (`gitamesh_coordinate_wave`, `gitamesh_handoff_task`, `gitamesh_resolve_lock_conflict`, `gitamesh_triage_anomalies`), Pushgate human-in-the-loop lock-screen tools (`gitamesh_pushgate_*`), Cloud Relay internet agent mesh tools (`gitamesh_relay_*`), wakeup digests, session pulse, batch-heartbeat, cohort multicast, stale-agent sweeps, filtered event audit trails, atomic task handoffs,
  reply-tree threads, unified search, lock conflict probes & atomic lock transfer,
  approval gates, task requeue/retry-failed, dependency graph auditing & DAG impact analysis, fleet routing & readiness, DAG blueprints & workflow clone/export/reconcile/bottlenecks,
  verified integration queue & merge-wave planner, multi-device mesh, property-graph & SLA scorecard analytics,
  webhooks & fleet health/dead-letter redrive, admin storage maintenance & DR restore, LoopMem shared memory, and Catalyst
  observability/OTLP/eval/diff/budget/anomalies/curate-traces/split-dataset/prompt-sweep/guardrail-audit/redteam-compare tools.
- **`packages/simulator`** (`@gitamesh/simulator`) — deterministic, seedable
  adversarial scenario harness covering 22 coordination, orchestration,
  property-graph crash-replay, integration, approval-gate, blueprint/fleet-routing,
  lock-probe/requeue-revival, merge-wave/workflow-clone, task-handoff/stale-sweep/audit-trail, workflow-reconciler/session-pulse/multicast/prompt-sweep, lock-transfer/impact/anomalies/bottlenecks, Pushgate smart-policy/HMAC-approval, and Cloud Relay federated internet agent mesh scenarios (plus 100-seed fuzzing in
  `packages/simulator/test/fuzz-100-seeds.test.ts`).
- **`apps/menubar-macos`** & **`apps/site`** — native macOS menu bar / desktop
  HUD (`Gitamesh Monitor.app`) and Next.js interactive HUD with live Agents,
  Tasks (including one-click Approval Gate, `⚡ Auto-Assign`, `🔄 Reconcile`, `📲 Pushgate`, and `📣 Ping Claude` controls), Feed,
  Analytics Graph, and Catalyst Traces views.

All of the above ship with real, passing tests — see each package's
`test/` directory. See `docs/adr/` (`0001` through `0009`)
for the key architectural decisions across milestones.

**Nothing in this repository has been deployed or published anywhere.**
This is a foundation-layer milestone, not a production-ready system.

## Operational notes

- Production TLS / remote exposure hardening: the daemon binds to `127.0.0.1`
  by default; put Caddy or an equivalent TLS reverse proxy in front of it for
  remote worker networks (see `docker/`).

## Development

The Git adapter tests create disposable repositories and linked worktrees in
the operating system's temporary directory. Set `TMPDIR` to a directory on
the approved worktree disk before running tests if your machine restricts
where worktrees may be created.

```bash
pnpm install
pnpm -r build
pnpm -r typecheck
pnpm -r test
```
