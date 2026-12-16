# ADR 0008: Pushgate Human-in-the-Loop Lock-Screen Control Plane Integration

- **Status:** Accepted
- **Date:** 2026-11-10
- **Upstream Reference:** `https://github.com/connorodea/pushgate` (MIT License, Copyright (c) 2026 Connor O'Dea)

## Context

Autonomous coding agents operating in a Gitamesh mesh (Claude Code, Antigravity, Codex, Gemini CLI, Cursor) routinely execute multi-step workflows that occasionally require human operator intervention:

1. **High-risk tool invocations** (`git push --force`, `rm -rf`, `terraform apply`, `kubectl delete`, production database migrations, `npm publish`) or medium-risk mutations when the developer is away from their desk.
2. **Interactive architectural questions** where an agent needs a quick tap-to-answer choice (e.g. `PostgreSQL` vs `SQLite` vs `Redis`) or free-text steering from the operator's phone lock screen.
3. **One-way milestone & error push notifications** (`ntfy` + native macOS/Linux desktop alert chime) when long-running tasks settle or encounter blockers.

Upstream **Pushgate** (`https://github.com/connorodea/pushgate`, MIT-licensed) provides a zero-dependency human-in-the-loop notification, question, and tool-approval gateway over `ntfy` with 24-character HMAC-SHA256 signed lock-screen buttons, smart risk classification (`low` / `medium` / `high`), system idle detection (`ioreg -c IOHIDSystem` on macOS, `xprintidle` on Linux), and custom regex policy routing rules stored in `~/.pushgate`.

## Decision

We integrate Pushgate natively across every layer of Gitamesh while maintaining 100% wire and file-format interoperability with standalone `pushgate` (`~/.pushgate`):

1. **Protocol & OpenAPI 3.1.0 Schemas (`packages/protocol/src/pushgate.ts`)**:
   - Versioned Zod schemas (`PushgateModeSchema`, `PushgateRiskTierSchema`, `PushgatePolicyRuleSchema`, `PushgateConfigSchema`, `PushgatePendingRequestSchema`, `PushgateResolutionSchema`, `PushgateAuditEntrySchema`, `PushgatePolicyEvaluationSchema`) registered in `packages/protocol/src/openapi-schemas.ts`.
2. **Core Engine (`packages/core/src/pushgate.ts`)**:
   - **Smart Risk Tier Classification (`classifyPushgateToolRisk`) & Policy Engine (`evaluatePushgatePolicy`)**:
     - `low`: read-only inspection tools (`Read`, `Glob`, `Grep`, `LS`, safe `git status`/`git diff`/`ls` shell commands) -> auto-allowed in `smart` mode even when the user is away.
     - `medium`: workspace file mutations & standard shell commands -> allowed at desk (`idle_seconds < away_threshold_sec`), gated when away.
     - `high`: destructive/irreversible commands (`rm -rf`, `git push --force`, `git reset --hard`, `DROP TABLE`, `terraform apply`, `kubectl delete`, `npm publish`, `docker system prune`) -> always gated in `smart` and `always` modes.
     - Custom regex `rules` evaluated first with optional per-rule `topic` and `approver` team routing.
   - **Cryptographic Signing (`signPushgateDecision`, `verifyPushgateSignature`)**:
     - Uses Pushgate's exact 24-hex-character HMAC-SHA256 signature (`HMAC_SHA256(secret, "${reqId}:${decision}").slice(0, 24)`) verified via `crypto.timingSafeEqual`.
   - **Dual Durable Persistence + Bidirectional `~/.pushgate` Sync**:
     - All state transitions emit durable Gitamesh events (`pushgate.config_updated`, `pushgate.request_created`, `pushgate.request_resolved`, `pushgate.audit_logged`) so SQLite and PostgreSQL (`pglite`) stay 100% schema-compatible (`CURRENT_SCHEMA_VERSION = 7`) and tenant-isolated by `namespace_id`.
     - For the default namespace, Gitamesh bidirectionally syncs `~/.pushgate/config.json`, `~/.pushgate/pending/<reqId>.json`, `~/.pushgate/pending/<reqId>.resolved.json`, and `~/.pushgate/audit.jsonl`. A gate created by a standalone `pushgate` CLI hook appears in `gitamesh pushgate status` and can be resolved from Gitamesh (and vice versa).
3. **Daemon Control Plane (`apps/daemon/src/routes/pushgate.ts`)**:
   - Exposes 9 endpoints under `/v1/pushgate/{state,config,rules,evaluate,notify,gate,ask,resolve,logs}`.
   - `POST /v1/pushgate/gate` and `POST /v1/pushgate/ask` support optional bounded long-polling (`wait_ms`).
   - `POST /v1/pushgate/resolve` automatically transitions any linked `awaiting_approval` Gitamesh task via `engine.approveTask` (`ALLOW`) or `engine.rejectTaskApproval` (`DENY`).
4. **CLI, Offline SQLite Fallback, TypeScript SDK & MCP Server**:
   - CLI command group: `gitamesh pushgate status|config|mode|bell|rule|evaluate|notify|gate|ask|resolve|logs` with full offline SQLite fallback parity (`wait_ms` coerced to `0` in single-shot fallback).
   - `@gitamesh/sdk`: `getPushgateState`, `configurePushgate`, `managePushgateRules`, `evaluatePushgatePolicy`, `sendPushgateNotification`, `requestPushgateApproval`, `askPushgateQuestion`, `resolvePushgateRequest`, `listPushgateLogs`.
   - `@gitamesh/mcp-server`: 7 MCP tools (`gitamesh_pushgate_status`, `gitamesh_pushgate_configure`, `gitamesh_pushgate_evaluate`, `gitamesh_pushgate_notify`, `gitamesh_pushgate_ask`, `gitamesh_pushgate_gate`, `gitamesh_pushgate_resolve`) + live MCP Resource `gitamesh://pushgate`.

## Consequences

- Any agent connected to Gitamesh via CLI, HTTP/SDK, or MCP can send lock-screen push notifications, ask tap-to-answer multiple-choice questions, evaluate tool risk policies, and request/resolve HMAC-SHA256 signed human approvals.
- Linking a Pushgate approval request to a Gitamesh `task_id` unifies mobile lock-screen approval (`ntfy`) with Gitamesh's `awaiting_approval` task state machine.
