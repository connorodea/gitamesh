# Analytics metadata visibility

The existing coordination graph projector is global. A namespace-scoped token
can read authorized graph entities and run the existing projection operation,
but it cannot see global activity counters, cursors or checkpoint times.

Successful scoped analytics responses retain `projector_id` and
`projection_version`. Their `freshness` object contains
`metadata_visibility: "redacted"` and explicit `null` values for
`last_applied_cursor`, `latest_source_cursor`, `lag_events`, `is_current` and
`updated_at`. A projection receipt also redacts `previous_cursor`,
`last_applied_cursor`, `nodes_upserted` and `edges_upserted` and marks its
top-level `metadata_visibility` as `"redacted"`.

These nulls mean withheld. They do not claim zero events, zero lag, currentness,
or a namespace-local projection. Scoped projection still performs the existing
operation and returns HTTP200; entity filters, strict action bodies, token
scopes and namespace/fencing checks continue to apply. Error responses keep
their existing shape. No canonical task, event, checkpoint or history is
rewritten by response redaction.

Unrestricted legacy tokens (including an empty namespace list) and admin tokens
keep the original numeric/boolean response shape. A global response may omit
`metadata_visibility`; an explicit `"global"` is also supported. A scoped
response always includes `"redacted"`. All bounded namespace lists receive
redacted global metadata, including callers with multiple allowed namespaces
or no currently visible repositories.

`GraphFreshnessSchema` is the canonical public union and is included in the
existing OpenAPI components. The TypeScript SDK's existing freshness and graph
methods import that type, so consumers must handle its redacted variant before
using counters. Internal `GraphCheckpoint` and the existing projector remain
unchanged. The CLI prints a restricted-metadata state for text output and keeps
the explicit-null wire receipt in JSON output.

This contract repairs the paired-world activity-metadata observation in
`task_d1_5l` / Gitamesh PR30. It does not claim entity-content exposure, timing
side-channel resistance, a namespace-local cursor stream, a second projector,
or real-store recovery/activation/integration approval. Existing delivery and
independent qualification gates remain effective.
