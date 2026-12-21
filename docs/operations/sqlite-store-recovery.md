# Offline SQLite store recovery

This is an internal, one-shot recovery helper for `task_cq_1` / `task_d1_5l`, an engineering prerequisite to QA-3305. It is not a daemon endpoint, scheduler, recurring synchronization service, legal Matter State writer, or authority switch.

The owner selected the larger existing HTTP4477 registry and removed the Neon approval wait. That decision does not waive snapshot preservation, claim/fencing continuity, independent verification, writer maintenance, or integration requirements. The original 48-hour deadline is 2026-12-22T05:40:22Z.

## Inputs and output

`packages/storage-sqlite/src/recovery.ts` operates on two explicit **closed, private, consistent snapshot files**. Use the supported SQLite backup facility to obtain and restore-check them. Do not pass a live database. The helper refuses public files, nonempty WAL/journal files, unsupported schema objects, missing primary keys, incompatible logical schemas and unsafe counter/cursor values. Different physical column order is permitted when the logical schema is equivalent.

`inspectRecovery` opens both inputs read-only and produces a plan. It does not create a candidate. Plans contain row identities and digests, not task payloads, token hashes, webhook secrets or credentials. Keep the original raw snapshots and their hashes as permanent protected provenance. A normalized candidate does not replace the original immutable records.

`stageRecovery` requires the exact source and target file hashes from the reviewed plan. It creates a new mode0600 candidate and a private `.recovery-manifest.json` sidecar. It never overwrites an existing path, edits an input, imports into a daemon or starts an application. Target backup and incoming inserts are separate phases: a failed insert transaction leaves the target copy and a `STAGING_NOT_READY` manifest, not a usable recovery result. Do not reuse that candidate path. The failed candidate still contains the complete protected target copy, including authentication records, and remains mode0600. Retain it only with protected recovery artifacts or discard that exact owned temporary candidate after operational review. It is not an activation or rollback authority.

The successful status is `STAGED_REQUIRES_ACTIVATION_REVIEW`. `activationReady` is always false.

## Conflict decisions

There is no unconditional upsert. Equal records can be skipped. Different same-key records require a decision bound to the exact source and target row digests. A decision from another snapshot is refused.

- `alias-source` uses a new identity beginning `recovered_`. The selected target keeps its identity and original row. The source raw record stays in its original snapshot, and the manifest records the transformed row digest and alias.
- Historical task aliasing requires settled tasks with no potentially active attempt in either input. Current task IDs and potentially active attempt/lease/resource-claim records cannot be relabelled.
- `retain-target` is limited to repository `display_name`/`created_at` differences with equivalent authority metadata, or migration `applied_at` differences with otherwise identical migration identity. It cannot discard a different task or credential.
- Token identity aliases retain the exact token hash, scopes and revocation values. They are not credential rotation or permission expansion. Unique-hash conflicts still refuse staging.
- Existing orphan references remain historical gaps. They must not silently acquire a different identity from the other origin. For example, an incoming workflow can require an explicit source alias to avoid binding a target's missing workflow to the wrong origin. Missing workspace history is never fabricated.

Aliases are scoped by entity table and identity. A task and an agent may share an original spelling without sharing an alias. Declared scalar references, typed JSON objects and typed identity dictionaries use their own entity kind. Unattributed JSON/scalar identity fields or dictionary keys that would require guessing refuse recovery. Inherited JavaScript object properties are not registered identity types. Free text and capability/scope arrays are preserved. Attempt error strings remain byte-identical, including JSON-shaped text; they are not structured identity records. Unsupported or unresolved relationships remain blockers; a matching count is not proof of correct identity.

## History and counters

The selected target's event rowids and rows remain unchanged. Incoming events retain source order and gaps beyond the target cursor high water. The plan records source-to-candidate cursors. Shared repository/global sequence streams require `remapHistory: true`; source sequences receive an explicit target high-water offset. This is a provenance-linked normalized transfer, not a claim that the original source ledger was modified or that two colliding stream positions were identical.

Event sequence scopes match the existing SQLite adapter: a repository ID for repository events, or `ns:<namespace_id>` for events without a repository. Each namespace receives its own offset and counter high water, so the adapter's next append continues above the imported events.

Counter high waters account for imported sequence and fencing witnesses and generated-ID prefixes. Nonzero lease and attempt tokens use consistent typed task, session, claim or event-envelope repository witnesses, including legacy orphan attempts supported by their retained claims. Unattributed or conflicting repository witnesses, or contradictory lease/attempt/claim identity links, refuse staging; no task or repository history is invented. Existing active fencing values, attempts, errors and expiry history are preserved. The helper does not sweep, fail, retry, requeue or renew an attempt. This bounded recovery requires a target with no potentially active attempts, active leases or unreleased resource claims, regardless of their expiry or associated attempt status. Stale target authority records require separate coordinator maintenance and review; the helper does not resolve competing active authorities automatically.

Graph data is derived. Nonconflicting graph rows are retained, but an explicit `rebuildProjections: true` policy is required and checkpoints are reset to zero in the candidate. `requiresProjectionRebuild` remains true. Graph nodes and edges retain their original source identifiers and properties as inactive historical projections; the helper does not implement a second graph identity rewrite. Their references must not be queried as current before the existing projector rebuilds from the normalized authoritative records. Copying rows does not prove reconstruction. Before activation, use the existing graph projector to prove reconstruction and cursor behavior on synthetic fixtures and complete the operational projection rebuild under the accepted maintenance procedure. Unknown graph conflicts are not silently overwritten.

Webhook delivery/secret recovery is outside this bounded repair. Nonempty webhook or delivery stores are refused rather than activating duplicate external effects.

## Verification and use

All application tests use synthetic disposable SQLite data. Actual registry snapshots may be read for operational integrity, restoration and reconciliation; they are not application test fixtures.

```ts
// Internal local use from a separately approved operational driver.
import { inspectRecovery, stageRecovery } from "./packages/storage-sqlite/dist/recovery.js";

const options = {
  source: "/approved/private/source.snapshot.db",
  target: "/approved/private/target.snapshot.db",
  decisions: [], // Replace with reviewed, digest-bound decisions. Never guess.
  remapHistory: true,
  rebuildProjections: true,
};
const plan = inspectRecovery(options);
if (plan.issues.length) throw new Error("Recovery decisions remain unresolved");
const staged = await stageRecovery({
  ...options,
  candidate: "/owned/private/new-candidate.db",
  expectedSourceSha256: plan.source.sha256,
  expectedTargetSha256: plan.target.sha256,
});
// This result grants no activation or merge authority.
console.log(staged.status, staged.activationReady);
```

Run relevant build/typecheck and the complete workspace regression suite, then independently verify the exact commit with OpenRouter Haiku5.5. Test live claim/fence/auth behavior only against disposable synthetic candidate services with known runtime revisions. Preserve failed results and unexpected skips. The author's source tests alone are not independent verification.

Before a real authority switch, separately complete the current writer inventory, coordinated drain/fencing, final restorable snapshots, exact reconciliation, projection rebuild, independent operational review, supported client changes, selected/retired-route and offline checks, lease continuity and rollback. Long-lived MCP fallback clients remain writers until actually fenced; changing a launcher does not change their current environment. Keep the selected target, original histories, source holds and original deadline. A staged file, PR or green component test does not complete the recovery, `task_cq_1`, or the 14-stage Juricratic goal.
