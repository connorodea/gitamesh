# Agent context lifecycle

Gitamesh uses `context-checkpoint` for durable session state in `.agent/`.

## Setup and automatic behavior

Run `python3 scripts/install-context-lifecycle.py` to configure this
workstation. The installer preserves other Codex and Claude Code hooks and
installs an OpenCode plugin. Codex may ask for trust for newly installed hooks.

- Claude Code has global `PreCompact`, `SessionStart`, `Stop`, and
  `SessionEnd` checkpoint hooks on Connor's workstation. The `PreCompact`
  guard asks Claude to block compaction if an initialized repository's
  checkpoint cannot be verified.
- Codex uses global `PreCompact` and `SessionStart` hooks for repositories
  with `.agent/`. They save a checkpoint before compaction and reload it at
  startup, resume, clear, or compaction. The host must trust the hooks.
  The `PreCompact` guard stops the turn if a checkpoint is locked, deferred,
  invalid, or missing. An uninitialized or disabled repository receives a
  warning in Codex; initialize it explicitly to enable checkpointing.
- OpenCode v1 uses a global plugin to load a briefing at session start,
  checkpoint before compaction, and include the briefing in the summary
  request. Its compaction hook raises an error if the save cannot be verified;
  the host's behavior on that error has not been verified. Its existing
  lifecycle plugin covers other session boundaries.
- The `context-checkpoint` scheduled sweep saves changed repository state.
  It cannot capture conversation-only decisions; agents must record those as
  events when they occur.

These hooks operate on repositories with an existing `.agent/` checkpoint
directory. Other lifecycle hooks use `context-checkpoint hook`, which logs
errors and returns success even if a checkpoint fails. Agents must record
conversation-only facts as events; the guards and scheduler cannot extract
them from the conversation. Check `context-checkpoint validate` when a saved
checkpoint is required.

## Clear boundary

These integrations do not issue `/clear` in a live session. Automatic
compaction is the supported unattended context reset. Other coding agents need
an adapter for their own lifecycle API; the scheduled sweep and the
`context-checkpoint` command remain available as a fallback.

Before a deliberate `/clear`, run `context-checkpoint precompact` and confirm
that it succeeds. Then use `/clear`. The `SessionStart` hook loads the saved
state. Do not clear while a merge, migration, or test run is in progress.

## Check

Run `context-checkpoint status` to see the last checkpoint and
`context-checkpoint validate` to check its consistency with Git.

Run `python3 -m unittest scripts.test_context_lifecycle` for the lifecycle
tests. When `context-checkpoint` is installed, the suite also creates an
isolated checkpoint, runs the Codex guard, and checks that a saved decision
appears in the session-start briefing. This invokes the hook directly; it
does not verify that an agent host runs it during compaction or honors its
response.
