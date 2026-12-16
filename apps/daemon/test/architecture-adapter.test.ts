import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CoordinationEngine, type StorageAdapter } from "@gitamesh/core";
import { createInMemorySqliteStorage } from "@gitamesh/storage-sqlite";
import { ARCHITECTURE, type ArchitectureFacts, type ArchitectureProvider } from "@gitamesh/protocol";
import { ArchitectureAdapter, project } from "../src/architecture/adapter.js";

let storage: StorageAdapter;
let engine: CoordinationEngine;
let adapter: ArchitectureAdapter;
let rev: string;
let facts: ArchitectureFacts;
let provider: ArchitectureProvider;
const actor = { agentId: "alice", workspaceSessionId: "work" };
const reviewer = { agentId: "bob", workspaceSessionId: "review" };
const run = (repo = "one") => adapter.execute("analyze", { repo, ...actor }, "author");
const read = (repo = "one") => project(storage.listEventsForRepository(repo));
const propose = () => adapter.execute("propose", {
  repo: "one", findingId: "F", snapshot: read().latest!.artifactDigest, ...actor,
}, "author");
const verify = () => adapter.execute("verify", { repo: "one", ...reviewer }, "independent");

beforeEach(() => {
  storage = createInMemorySqliteStorage();
  engine = new CoordinationEngine(storage);
  for (const id of ["one", "two"]) {
    storage.saveRepository({
      repository_id: id,
      namespace_id: "default",
      display_name: id,
      git_common_dir: "/" + id,
      default_branch: "main",
      created_at: storage.now(),
      metadata: {},
    });
  }
  for (const id of ["alice", "bob"]) {
    storage.saveAgent({
      agent_id: id,
      namespace_id: "default",
      display_name: id,
      runtime: "custom",
      version: "1",
      capabilities: [],
      status: "registered",
      last_heartbeat_at: null,
      metadata: {},
    });
  }
  rev = "a".repeat(40);
  facts = {
    analyzer: "fixture/1",
    configDigest: "b".repeat(64),
    evidenceDigest: "c".repeat(64),
    files: { "src/a.ts": "A", "src/b.ts": "B", "db.ts": "DB" },
    edges: [{ from: "A", to: "DB" }, { from: "B", to: "DB" }],
    findings: [{
      id: "F",
      code: "cycle",
      severity: "warning",
      paths: ["src/a.ts"],
      components: ["A"],
      evidenceDigest: "d".repeat(64),
    }],
  };
  provider = {
    schema: ARCHITECTURE,
    revision: () => rev,
    changes: () => ["src/a.ts"],
    analyze: async () => facts,
  };
  adapter = new ArchitectureAdapter(storage, provider, ["one", "two"]);
});

afterEach(() => {
  vi.restoreAllMocks();
  storage.close();
});

it("1. concurrent requests cannot claim the architecture work twice", async () => {
  const first = run();
  await expect(run()).rejects.toThrow();
  await first;
  expect(read().snapshots).toHaveLength(1);
  expect(storage.listTasks()).toHaveLength(1);
});

it("2. duplicate findings produce only one held remediation proposal", async () => {
  await run();
  await Promise.all([propose(), propose()]);
  expect(read().proposals).toHaveLength(1);
  const held = storage.listTasks().filter((t) => t.status === "awaiting_approval");
  expect(held).toHaveLength(1);
  expect(() => engine.claimTask({ taskId: held[0]!.task_id, ...actor, requiredResources: [] })).toThrow();
});

it("3. changing a relevant path invalidates the proposal and keeps its history", async () => {
  await run();
  await propose();
  rev = "e".repeat(40);
  await expect(propose()).rejects.toThrow(/stale/i);
  await adapter.execute("reconcile", { repo: "one", ...actor }, "author");
  expect(read().stale).toContain(read().latest!.artifactDigest);
  expect(read().proposals).toHaveLength(1);
});

it("4. an expired lease cannot publish even before the sweeper runs", async () => {
  provider.analyze = async () => {
    vi.spyOn(storage, "now").mockReturnValue("2099-01-01T00:00:00.000Z");
    return facts;
  };
  await expect(run()).rejects.toThrow();
  expect(read().snapshots).toHaveLength(0);
});

it("5. an existing path lock prevents conflicting edits from being proposed", async () => {
  await run();
  storage.savePathLock({
    lock_id: "L",
    repository_id: "one",
    agent_id: "bob",
    task_id: null,
    paths: ["src/**"],
    acquired_at: storage.now(),
    heartbeat_at: storage.now(),
    expires_at: "2099-01-01T00:00:00.000Z",
    released_at: null,
  });
  await expect(propose()).rejects.toThrow(/lock/i);
  expect(read().proposals).toHaveLength(0);
});

it("6. advisory conflict names the shared dependency", async () => {
  await run();
  expect(await adapter.execute("affected", { repo: "one", paths: ["src/a.ts", "src/b.ts"] }, "author"))
    .toMatchObject({ shared: ["DB"], advisory: true, enforceable: false });
  expect(storage.listActiveResourceClaims()).toHaveLength(0);
});

it("7. a failed analysis preserves the verified baseline and allows retry", async () => {
  await run();
  await verify();
  const before = read().baseline;
  expect(before).toBeTruthy();
  rev = "e".repeat(40);
  const good = provider.analyze;
  provider.analyze = async () => {
    throw new Error("offline");
  };
  await expect(run()).rejects.toThrow();
  expect(read().baseline).toEqual(before);
  provider.analyze = good;
  await run();
  expect(read().latest?.revision).toBe(rev);
});

it("8. duplicate event delivery changes neither artifacts nor proposals", async () => {
  await run();
  await propose();
  const log = storage.listEventsForRepository("one");
  expect(project([...log, ...log])).toEqual(project(log));
});

it("9. neither self-review nor a completion claim resolves the finding, while independent recomputation confirms resolution", async () => {
  await run();
  await propose();
  await expect(adapter.execute("verify", { repo: "one", ...actor }, "author")).rejects.toThrow(/independent/i);
  await expect(adapter.execute("verify", { repo: "one", ...reviewer }, "author")).rejects.toThrow(/independent/i);
  await expect(adapter.execute("verify", { repo: "one", ...actor }, "independent")).rejects.toThrow(/independent/i);
  await verify();
  expect(read().resolved).toEqual([]);

  // Now simulate real remediation removing the finding and independent recomputation confirming it.
  rev = "f".repeat(40);
  facts = { ...facts, evidenceDigest: "9".repeat(64), findings: [] };
  await verify();
  expect(read().resolved).toEqual(["F"]);
  expect(read().receipts.at(-1)?.resolvedFindingIds).toEqual(["F"]);
});

it("10. artifact execution maps to the actual repository, Git revision and attempt", async () => {
  await run();
  const s = read().latest!;
  expect(s).toMatchObject({ repositoryId: "one", revision: rev, ...actor });
  expect(storage.getAttempt(s.attemptId)).toMatchObject({
    task_id: s.taskId,
    agent_id: "alice",
    status: "completed",
  });
  expect(storage.getTask(s.taskId)?.base_sha).toBe(rev);

  const lineage = await adapter.execute("lineage", { repo: "one", snapshot: s.artifactDigest }, "author");
  expect(lineage).toMatchObject({
    repositoryId: "one",
    revision: rev,
    task: { task_id: s.taskId, base_sha: rev },
    attempt: { attempt_id: s.attemptId, agent_id: "alice", status: "completed" },
  });
});

it("11. identical inputs in different repos stay isolated", async () => {
  await Promise.all([run(), run("two")]);
  await propose();
  expect(read("two").proposals).toEqual([]);
  expect(read("two").latest?.artifactDigest).not.toBe(read().latest?.artifactDigest);
});

it("12. ordinary engine tasks still claim and complete after architecture work", async () => {
  await run();
  const base = storage.getTask(read().latest!.taskId)!;
  storage.saveTask({
    ...base,
    task_id: "ordinary",
    workflow_id: "wf_default",
    status: "pending",
    idempotency_key: null,
  });
  const claim = engine.claimTask({ taskId: "ordinary", ...actor, requiredResources: [] });
  expect(engine.completeAttempt({
    attemptId: claim.attempt.attempt_id,
    fencingToken: claim.fencingToken,
  }).task.status).toBe("completed");
});
