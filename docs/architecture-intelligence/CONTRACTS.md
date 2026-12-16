# Architecture integration contracts, version 1

ArchIntel is an in-process library. GitaMesh remains the task, ownership, lock, lease and event authority. AgentGrid remains the execution interface. ADC remains the workflow and delivery gate. Archify remains the renderer and static diagnostic tool. There is no architecture daemon, task database, scheduler, identity registry or model dependency.

The strict Zod contracts in packages/archintel/src/contracts.ts generate the JSON Schemas in contracts/v1. Unknown fields, invalid paths and invalid hashes fail validation. Version changes require a new schema directory and an explicit reader upgrade. EventEnvelope schema_version remains the existing envelope version; the nested architecture payload has schema_version 1.

## Identity and evidence

Execution references resolve to existing TaskAttempt records. execution_id MUST equal attempt_id. repository_id, task_id, agent_id, workspace_session_id, revision and fencing_token must agree with that attempt and task. parent_execution_id, when present, must name an existing attempt in the same repository. It is lineage, never proof of independent review.

Snapshots pin repository, immutable commit, analyzer version, configuration hash, evidence hash, execution and time. The initial analyzer reads committed Git blobs and sets working_tree_fingerprint to null; it does not silently analyze dirty files as the committed revision. Source evidence contains paths, line ranges and SHA256 content hashes, not raw code. Static dependencies and large-file warnings are observations, not runtime failure claims. Omitted sources and unresolved dynamic edges remain coverage limits.

All artifact identifiers are SHA256 over canonical JSON excluding their own ID field. Finding IDs instead use repository/rule/paths so an existing finding survives source changes. Artifact identity and finding identity serve different purposes. An event replay must match its saved input digest. Same key plus different input is a conflict.

## Lifecycle and authority

| Logical stage | Existing GitaMesh state / evidence |
|---|---|
| discovered / diagnosed | pending/queued analysis task, then running claimed attempt |
| proposed | awaiting_approval remediation task, immutable contract event |
| approved | queued remediation task after owner/ADC authorization |
| claimed / executing | existing claiming/running transitions and resource claims |
| verifying | separate verifier task and receipt; implementation completion alone is insufficient |
| resolved | completed task plus independent accepted receipt, recomputed snapshot and absent original finding |
| blocked / conflicted / stale | blocked task and append-only explanatory event; stale proposal cannot be approved |
| rejected / cancelled | cancelled via existing engine; original events remain |
| failed | failed/dead_letter or engine retry policy; verified baseline is retained |
| reopened | finding.reopened event and new proposal against current snapshot; do not rewrite completed task history |

GitaMesh's existing broad bearer scopes authorize callers. Agent labels alone do not provide cryptographic identity. An owner authorization is an external decision reference checked through an admin-gated route; it is not a client-selectable permission escalation. ADC intake is a **proposed contract**, because discovery found no supported architecture intake API. Exported proposals do not mean ADC accepted or executed them. Existing engineering_adapter.py protocol can receive them only after its repository implements intake. No ADC or AgentGrid source changes are made here.

## External bridge proposal

`gitamesh-architecture-proposal/1` contains a RemediationContract, its source-backed finding, input snapshot digest, repository/revision and GitaMesh task reference. Intake must deduplicate contract/finding, enforce repository gates and return a decision reference. `gitamesh-architecture-authorization/1` binds the exact contract, snapshot, revision, decision source and expiry. Version 1 always sets allow_remote=false. A changed revision/config/evidence requires reevaluation, not a reused approval.

AgentGrid submit/status/review remains its own typed execution contract. A future execution bridge must pass the already claimed GitaMesh task/attempt, worktree, bounded role and authorization. It must neither create parallel claims nor recursively spawn unbounded agents. Missing execution support returns a structured unsupported result.

## Validation, replay and invalidation

A verifier owns a separate current fenced attempt. It differs from the implementation and candidate-analysis agent. Its receipt pins the candidate snapshot and exact contract digest, records commands, exit codes, counts and evidence hashes. Reconciliation checks the original finding against the recomputed candidate. A claimed success with a remaining finding reopens it. A failed analysis never replaces a verified baseline. All read projections can be rebuilt from GitaMesh's append-only events.

Only snapshots explicitly accepted by independent validation are verified baselines. Source change invalidates the current snapshot and intersecting proposals; unaffected component hashes can be reused by incremental callers. Global cross-repository scheduling is default OFF. This release has no timer or autonomous remediation loop. On-demand requests are bounded and cancellation uses existing task cancellation plus AbortSignal for local Git/Archify subprocesses.
