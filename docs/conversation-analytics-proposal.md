# Agent conversation storage and analytics

Status: Proposed architecture; graph database required by Connor. Database
implementation choice remains open.
Requested: 2026-10-15.

## Goal

Capture conversations between agents inside Gitamesh and use the collected
records for reproducible statistical and mathematical analysis. Include a real
graph database for relationship queries and pattern analysis, not only graph
visualizations or SQL-generated edge lists.

## Verified starting point

- The inspected local checkout already has SQLite tables for messages,
  acknowledgments, task notes, task revisions, events, tasks, and attempts.
- `packages/storage-sqlite/src/schema.ts` defines those tables.
- `docs/adr/0001-protocol-first-storage-agnostic-core.md` keeps coordination
  behavior behind the core StorageAdapter interface.
- The cortex-works/cortex-db GitHub contents API still lists only README.md,
  LICENSE, .gitignore, and release.sh. Cortex DB cannot currently be installed
  as an executable database dependency.
- Local main and origin/main differ. Implementation must start from a fresh
  verified base, not assume this inspected checkout is the current release.
- The local Gitamesh CLI could not reach its configured daemon and found no
  configured token. Active claims and locks could not be verified.

## Recommended design

Extend Gitamesh's storage through its existing interfaces. Keep coordination
transactions authoritative. Build analytics as derived, replayable results.
Do not introduce a second writer for tasks, leases, or locks.

1. Capture explicit agent messages with stable source IDs, repository, task,
   attempt, session, sender, recipient, conversation ID, reply-to ID, source
   timestamp, ingestion timestamp, and source reference.
2. Make ingestion idempotent. Keep imported runtime transcripts distinct from
   native Gitamesh messages. Only messages routed through Gitamesh exist today;
   arbitrary agent conversations require explicit import adapters.
3. Query a bounded repository and time window. Record source IDs, query window,
   metric version, and data coverage with each result.
4. Use SQL for transactional records and aggregate statistics. Project committed
   records into a graph database for relationship queries and pattern analysis.
   Add a derived semantic-search index only when needed. Neither derived store
   replaces the transactional database.

## Graph database requirement

Connor explicitly requested a graph database on 2026-10-15. The engine has not
been selected or installed. This requirement does not resolve whether Cortex DB
will be built as a separate package or Gitamesh storage will be extended directly.

### Initial property graph

| Node | Stable identity | Example relationships |
| --- | --- | --- |
| Agent | Namespace and source agent ID | SENT Message; PERFORMED Attempt |
| Message | Namespace and source message ID | TO Agent; REPLIES_TO Message; ABOUT Task; IN Conversation |
| Conversation | Namespace and source conversation ID | CONTAINS Message |
| Task | Namespace and source task ID | DEPENDS_ON Task; HAS_ATTEMPT Attempt |
| Attempt | Namespace and source attempt ID | HAS_OUTCOME Outcome |
| Outcome | Source completion/failure event ID | SUPPORTED_BY source event reference |

Every relationship carries its source reference and relevant timestamp. Each
repository-scoped node and relationship carries its repository identity. Model
shared agents without granting traversal into repositories the caller cannot
access. Do not infer a reply or handoff merely because two messages are adjacent.
Topics or extracted decisions can be added later as explicitly labeled inferred
nodes with extraction version, evidence, and confidence, separate from facts.

### Pattern queries

- Communication communities: weighted agent-to-agent interactions within a
  specified repository and time window.
- Coordination bottlenecks: agents with high betweenness centrality, compared
  with observed acknowledgment delays and task waiting time. Centrality alone
  is not evidence of a bottleneck.
- Repeated handoff loops: time-ordered A-to-B-to-A sequences tied to one task,
  with explicit handoff links. A structural cycle alone is not a temporal loop.
- Dependency chains: task paths associated with retries, failure, or delay.
- Successful collaboration patterns: recurring interaction sequences compared
  across completed and failed attempts, with sample sizes and task context.

For each algorithm record graph direction, edge weighting, filters, algorithm
version, and parameters. Report association rather than causal conclusions.

### Reliable graph updates

Commit source changes and an outbox record in one transaction, or use an
equivalently durable committed change stream. An asynchronous projector writes
idempotent nodes and edges keyed by stable source identities, then advances its
checkpoint only after successful graph writes. A crash before checkpointing may
replay records but must not create duplicates.

Graph downtime must not stop coordination writes. Report graph freshness,
projection version, and the last applied source position; never present a stale
projection as current. Rebuild the graph from retained source data. Apply
redaction/deletion events to the graph and retain tombstones as needed so replay
cannot restore deleted content.

Graph queries must be bounded by authorized repositories, time range, traversal
depth, and result limits. Engine selection must verify these needs, local setup,
backup/restore, compatible licensing, and required graph algorithms before
adding a dependency.

## Initial reports

- Message volume by agent, task, and time interval.
- Directed interaction graph: agents as nodes, messages as weighted edges.
- Acknowledgment latency: median, p95, sample count, and missing-ack count.
  An acknowledgment is not a reply; reply latency requires explicit reply IDs.
- Task completion, failure, and retry rates alongside conversation activity.
  Comparisons are associations, not evidence that conversation caused success.
- Token use and monetary cost only when source runtimes provide measured usage
  and the applicable price basis. Missing measurements remain unknown.

Record denominators, excluded records, missing timestamps, and small-sample
limits. Do not rank agent quality from message count alone.

## Data boundaries

Capture exchanged messages and observable tool results, not hidden reasoning.
Preserve repository access boundaries on imports, reports, and search results.
Define retention and redaction before importing real transcript history.
Derived indexes must honor source deletion/redaction. Raw conversation data
must not enter public reports or git commits by default.

## Acceptance checks for implementation

- Reimporting the same source does not increase record or metric counts.
- Capture survives a process restart and remains tied to source IDs.
- A known fixture produces exact counts, graph weights, and latency quantiles.
- Missing acknowledgments and invalid timestamps are reported explicitly.
- Repository filters prevent records from other repositories appearing.
- Replaying a pinned dataset with the same metric version reproduces results.
- A fixture with a known path, cycle, and disconnected component produces exact
  graph query results; temporal-loop queries reject reversed timestamps.
- A projector restart after graph writes but before checkpointing creates no
  duplicate nodes or edges. Rebuilding reproduces the same graph.
- Graph outages leave coordination operational and make freshness visible.
- Unauthorized repository paths cannot be reached through shared agent nodes.
- Source redaction/deletion removes graph content and remains effective on replay.
- Existing coordination tests still pass.

## Open implementation choice

Connor has been asked to choose between extending Gitamesh's existing database,
building Cortex DB first as a separate package, or retaining this design only.
No dependency, schema migration, runtime import, or analytics feature has been
installed by this proposal.
