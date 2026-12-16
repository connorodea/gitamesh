# ADR-0003: Namespace-Scoped Tenant Isolation, Event-Sourced Graph Analytics, Signed Outbound Webhooks, Approval Gates, and Cursor-Safe Compaction

- **Status**: Accepted
- **Date**: 2026-11-10
- **Supersedes / Extends**: ADR-0001 (Protocol-first storage-agnostic core), ADR-0002 (Async multi-agent orchestration)

## Context

As Gitamesh grew from a single-team coordination daemon into a multi-agent operational substrate supporting Catalyst observability/evals, property-graph analytics, multi-device workers, and external event consumers, five architectural tensions had to be resolved without violating ADR-0001's synchronous `StorageAdapter` contract:

1. **Multi-tenant namespace isolation** — Scoped bearer tokens previously controlled *operations* (`task:read`, `task:claim`, `admin`), not *data partitions* (`namespace_id`).
2. **Graph & bottleneck analytics** — Querying handoffs, bottlenecks, and conversational clusters directly over raw append-only event/message tables would either degrade write throughput or produce stale ad-hoc metrics.
3. **External event delivery** — Polling `/v1/events` or holding open a WebSocket is awkward for serverless/CI/ticketing consumers, while naive webhook URL registration introduces SSRF risks.
4. **Human & lead-agent approval gates** — `awaiting_approval` existed in `TASK_STATES` from the initial protocol design, but needed deterministic lease, rework/requeue, and downstream fan-in semantics.
5. **Bounded storage growth vs. replay cursors** — Pruning historical `events` rows naively would silently break unprojected graph checkpoints, undispatched webhook cursors, and `collectSubtaskResults()` on active parent orchestrations.

## Decisions

### 1. Namespace-Scoped Tokens + Defense-in-Depth Filtering (`apps/daemon/src/tenant.ts`)

- `tokens.namespaces` (migration `0006_namespace_scoped_tokens`) stores an optional JSON array of authorized `namespace_id` strings on `StoredToken`. Tokens with `namespaces: null` or the `admin` scope remain unrestricted for backward compatibility.
- Isolation is enforced at **two layers**:
  1. **Route boundary**: Mutating and single-entity routes call `assertNamespaceAccess()` / `assertEntityRepoAccess()` before applying changes, returning `403 namespace-forbidden` on cross-tenant access.
  2. **Serialization boundary**: Fastify's `preSerialization` hook (`filterPayloadForTenant`) strips unauthorized repositories, tasks, workflows, worktrees, workspace sessions, claims, locks, messages, events, traces, datasets, experiments, prompts, guardrails, red-team runs, and webhooks from list/page responses — and `/v1/messages` applies tenant filtering *before* `offset`/`limit` slicing so pagination never returns under-filled pages.

### 2. Event-Sourced Property-Graph Projection & OTLP Interoperability (`packages/core/src/analytics.ts`, `packages/core/src/otlp.ts`)

- `GraphAnalyticsEngine` projects append-only coordination events and messages into durable `graph_nodes`, `graph_edges`, and `graph_checkpoints` (`0005_property_graph_and_message_redaction`) inside atomic `storage.transaction()` batches.
- `rebuildGraph()` deterministically reconstructs the identical property graph from cursor `0`, verified under mid-projection crash simulation (`Scenario 13`).
- `exportTraceToOtlpJson` and `importOtlpJsonTraces` provide dependency-free OpenTelemetry `ExportTraceServiceRequest` (`OTLP/JSON`) round-tripping with `gen_ai.*` semantic attributes and deterministic W3C hex trace/span ID normalization.

### 3. SSRF-Hardened, HMAC-SHA256–Signed Outbound Webhooks (`apps/daemon/src/webhooks.ts`)

- Webhook targets (`0007_signed_outbound_webhooks`) are validated both syntactically (`assertSafeWebhookUrl`) and post-DNS-resolution (`assertSafeWebhookHostnameResolved`) to block loopback (`127.0.0.0/8`, `::1`), RFC1918 (`10/8`, `172.16/12`, `192.168/16`), CGNAT (`100.64/10`), link-local/cloud metadata (`169.254.169.254`), IPv4-mapped IPv6 (`::ffff:*`), `.internal`/`.local` mDNS, embedded credentials, and HTTP redirects (`redirect: "manual"`).
- Every outbound payload carries `X-Gitamesh-Timestamp` and `X-Gitamesh-Signature-256: sha256=<hex>` (`HMAC-SHA256("<timestamp>.<rawBody>")`) with constant-time `timingSafeEqual` verification, exponential backoff retries, and dead-lettering (`webhook_deliveries`). Signing secrets are redacted from all `GET`/`LIST` responses and portable snapshots.

### 4. Approval Gate State Machine (`packages/core/src/engine.ts`)

- `requestTaskApproval` transitions a `running` task to `awaiting_approval` while extending its active attempt's lease so the background lease sweeper does not prematurely expire pending human/lead reviews, and optionally posts an inbox notification to `approverAgentId`.
- `approveTask` supports `mode: "resume"` (`awaiting_approval -> running`, keeping the worker's attempt) and `mode: "complete"` (`awaiting_approval -> completed`, completing the attempt, releasing resource claims, and running `evaluateFanIn` to unblock downstream DAG dependents).
- `rejectTaskApproval` supports `disposition: "rework"` (keep worker & lease, transition back to `running`), `"requeue"` (fail current attempt, release claims, transition `awaiting_approval -> queued` so another worker can claim with a higher fencing token), and `"cancel"` (cascade cancel + fan-in evaluation).

### 5. Cursor-Safe Compaction & Zero-Drift OpenAPI 3.1 (`packages/core/src/maintenance.ts`, `apps/daemon/src/openapi.ts`)

- `compactStorage` syncs `GraphAnalyticsEngine` first, computes `safe_max_event_cursor = min(graphCheckpoint.last_applied_cursor, ...enabledWebhooks.map(w => w.last_dispatched_cursor))`, and builds a `protectedTaskIds` set containing every non-settled task *and* every child of a non-settled parent task. `StorageAdapter.pruneRetention` never deletes events past `safe_max_event_cursor` or belonging to `protectedTaskIds`.
- `attachOpenApiCollector` hooks Fastify's `onRoute` lifecycle directly and embeds `@gitamesh/protocol`'s canonical Zod-derived JSON Schemas into `GET /openapi.json` (`3.1.0`), verified against a static source-file route scanner (`apps/daemon/test/openapi.test.ts`) so zero endpoints can ever go undocumented.
