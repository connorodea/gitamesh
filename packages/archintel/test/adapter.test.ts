import { afterEach, describe, expect, it } from "vitest";
import { createInMemorySqliteStorage } from "../../storage-sqlite/src/index.js";
import { ArchitectureAdapter, semanticConflicts } from "../src/adapter.js";
import { snapshotFromSources, DEFAULT_ANALYSIS_CONFIG, classifyFindings } from "../src/analyzer.js";
import { digest } from "../src/contracts.js";
import type { Holder, Snapshot, RemediationContract, ValidationReceipt } from "../src/contracts.js";

const stores: ReturnType<typeof createInMemorySqliteStorage>[] = [];
afterEach(() => { for (const store of stores.splice(0)) store.close(); });
const revision = "a".repeat(40), candidateRevision = "b".repeat(40);
const sources = (fixed = false) => new Map([
  ["app/vite.config.ts", "export default {server:{port:5173,strictPort:true}}"],
  ["scripts/smoke.cjs", `const {createServer} = require('vite'); createServer({server:{port:0${fixed ? ",strictPort:false" : ""}}});`],
  ["src/a.ts", "import {shared} from './shared';"], ["src/b.ts", "import {shared} from './shared';"], ["src/shared.ts", "export const shared = 1;"],
]);
function fixture() {
  const storage = createInMemorySqliteStorage(); stores.push(storage);
  let time = Date.parse("2026-12-15T00:00:00.000Z"); storage.now = () => new Date(time).toISOString();
  for (const repository_id of ["repo-one", "repo-two"]) storage.saveRepository({ repository_id, namespace_id: "default", display_name: repository_id, git_common_dir: `/fixture/${repository_id}/.git`, default_branch: "main", metadata: {}, created_at: storage.now() });
  for (const agent_id of ["implementer", "verifier", "other"]) storage.saveAgent({ agent_id, namespace_id: "default", display_name: agent_id, runtime: "fixture", version: "1", capabilities: ["architecture"], status: "online", last_heartbeat_at: storage.now(), metadata: {} });
  const adapter = new ArchitectureAdapter(storage); let request = 0;
  const begin = (agent = "implementer", rev = revision, repo = "repo-one") => {
    const task = adapter.requestAnalysis(repo, rev, digest(DEFAULT_ANALYSIS_CONFIG), `request-${++request}`);
    const claim = adapter.claim(task.task_id, agent, `session-${agent}`);
    const holder: Holder = { task_id: task.task_id, attempt_id: claim.attempt.attempt_id, fencing_token: claim.fencingToken };
    return { task, holder, execution: adapter.execution(holder) };
  };
  const analyze = (fixed = false, agent = "implementer", rev = revision, repo = "repo-one", parent: string | null = null) => {
    const run = begin(agent, rev, repo);
    const snapshot = snapshotFromSources(adapter.execution(run.holder, parent), sources(fixed), { generatedAt: storage.now() });
    adapter.publishSnapshot(run.holder, snapshot, `snapshot-${snapshot.snapshot_id}`);
    return { ...run, snapshot };
  };
  const verify = (snapshot: Snapshot, contract?: RemediationContract, agent = "verifier", passed = true) => {
    const task = adapter.requestVerification(snapshot.repository_id, snapshot.snapshot_id, contract ? "remediation" : "snapshot", contract?.contract_id ?? snapshot.snapshot_id, `verify-${++request}`);
    const claim = adapter.claim(task.task_id, agent, `session-${agent}`);
    const holder = { task_id: task.task_id, attempt_id: claim.attempt.attempt_id, fencing_token: claim.fencingToken };
    const body = { schema_version: 1 as const, repository_id: snapshot.repository_id, target_kind: contract ? "remediation" as const : "snapshot" as const,
      target_id: contract?.contract_id ?? snapshot.snapshot_id, input_snapshot: contract?.input_snapshot ?? snapshot.snapshot_id, candidate_snapshot: snapshot.snapshot_id,
      contract_digest: contract ? digest(contract) : null, execution: adapter.execution(holder), checks: [{ command: "fixture-independent-check", exit_code: passed ? 0 : 1, passed_count: passed ? 1 : 0, evidence_digest: digest("fixture-check-output") }], passed, completed_at: storage.now() };
    const receipt: ValidationReceipt = { ...body, receipt_id: digest(body) };
    return { holder, receipt, record: () => adapter.recordValidation(holder, receipt, `receipt-${receipt.receipt_id}`) };
  };
  const approve = (holder: Holder, contract: RemediationContract) => adapter.approve(holder, { protocol: "gitamesh-architecture-authorization/1", contract_id: contract.contract_id,
    input_snapshot: contract.input_snapshot, expected_revision: contract.expected_revision, authority: "owner", decision_ref: "synthetic owner authorization", expires_at: new Date(time + 600000).toISOString(), allow_remote: false });
  return { storage, adapter, begin, analyze, verify, approve, advance: (ms: number) => { time += ms; } };
}

describe("SPEC 15: architecture coordination using real SQLite", () => {
  it("1: only one agent can claim an architecture task", async () => {
    const f = fixture(), task = f.adapter.requestAnalysis("repo-one", revision, digest(DEFAULT_ANALYSIS_CONFIG), "race");
    const results = await Promise.allSettled(["implementer", "other"].map(agent => Promise.resolve().then(() => f.adapter.claim(task.task_id, agent, agent))));
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(f.storage.getActiveAttemptsForTask(task.task_id)).toHaveLength(1);
  });
  it("2: duplicate findings yield one remediation task", () => {
    const f = fixture(), run = f.analyze(), finding = run.snapshot.findings[0]!;
    const first = f.adapter.propose(run.holder, run.snapshot.snapshot_id, finding.finding_id);
    expect(f.adapter.propose(run.holder, run.snapshot.snapshot_id, finding.finding_id).task_id).toBe(first.task_id);
    expect(f.storage.listTasks({ repositoryId: "repo-one" })).toHaveLength(2);
    expect(f.storage.getTask(first.task_id)?.status).toBe("awaiting_approval");
    expect(() => f.adapter.claim(first.task_id, "other", "s")).toThrow();
  });
  it("3: new evidence invalidates a proposal and blocks stale approval", () => {
    const f = fixture(), run = f.analyze(), contract = f.adapter.propose(run.holder, run.snapshot.snapshot_id, run.snapshot.findings[0]!.finding_id);
    f.analyze(true, "implementer", candidateRevision);
    expect(f.adapter.view("repo-one").contracts[0]?.state).toBe("stale");
    expect(f.storage.getTask(contract.task_id)?.status).toBe("blocked");
    expect(() => f.approve(run.holder, contract.contract)).toThrow();
  });
  it("4: expired leases prevent authoritative publication without partial events", () => {
    const f = fixture(), run = f.begin(), snapshot = snapshotFromSources(run.execution, sources(), { generatedAt: f.storage.now() });
    const count = f.storage.listAllEvents().length; f.advance(30001);
    expect(() => f.adapter.publishSnapshot(run.holder, snapshot, "late")).toThrow();
    expect(f.storage.listAllEvents()).toHaveLength(count);
    expect(f.adapter.view("repo-one").snapshots).toEqual([]);
  });
  it("5: remediation claims respect another agent's existing path lock", () => {
    const f = fixture(), run = f.analyze(), c = f.adapter.propose(run.holder, run.snapshot.snapshot_id, run.snapshot.findings[0]!.finding_id);
    f.approve(run.holder, c.contract); f.adapter.finish(run.holder);
    f.storage.savePathLock({ lock_id: "held", repository_id: "repo-one", agent_id: "other", task_id: null, paths: ["scripts/**"], acquired_at: f.storage.now(), heartbeat_at: f.storage.now(), expires_at: "2026-12-16T00:00:00.000Z", released_at: null });
    expect(() => f.adapter.claim(c.task_id, "implementer", "s")).toThrow();
    expect(f.storage.getActiveAttemptsForTask(c.task_id)).toHaveLength(0);
  });
  it("6: different files sharing an imported contract produce advisory warnings", () => {
    const f = fixture(), run = f.analyze();
    expect(semanticConflicts(run.snapshot, [{ task_id: "a", paths: ["src/a.ts"] }, { task_id: "b", paths: ["src/b.ts"] }])).toEqual([{ left: "a", right: "b", shared: ["src/shared.ts"], advisory: true }]);
  });
  it("7: failed analysis preserves independently verified baseline and can retry", () => {
    const f = fixture(), good = f.analyze(), verification = f.verify(good.snapshot); verification.record(); f.adapter.finish(verification.holder); f.adapter.finish(good.holder);
    const next = f.begin("implementer", candidateRevision); f.adapter.fail(next.holder, "synthetic interrupted analyzer");
    expect(f.adapter.view("repo-one").verified_baseline).toBe(good.snapshot.snapshot_id);
    expect(f.storage.getTask(next.task.task_id)?.status).toBe("queued");
    expect(f.adapter.claim(next.task.task_id, "other", "recovery").attempt.attempt_number).toBe(2);
  });
  it("8: event replay does not duplicate tasks or artifacts; changed replay input is refused", () => {
    const f = fixture(), task = f.adapter.requestAnalysis("repo-one", revision, digest(DEFAULT_ANALYSIS_CONFIG), "same");
    expect(f.adapter.requestAnalysis("repo-one", revision, digest(DEFAULT_ANALYSIS_CONFIG), "same").task_id).toBe(task.task_id);
    expect(() => f.adapter.requestAnalysis("repo-one", candidateRevision, digest(DEFAULT_ANALYSIS_CONFIG), "same")).toThrow();
    const claim = f.adapter.claim(task.task_id, "implementer", "s"), holder = { task_id: task.task_id, attempt_id: claim.attempt.attempt_id, fencing_token: claim.fencingToken };
    const snapshot = snapshotFromSources(f.adapter.execution(holder), sources(), { generatedAt: f.storage.now() });
    f.adapter.publishSnapshot(holder, snapshot, "same"); const count = f.storage.listAllEvents().length;
    f.adapter.publishSnapshot(holder, snapshot, "same"); expect(f.storage.listAllEvents()).toHaveLength(count);
    expect(new ArchitectureAdapter(f.storage).view("repo-one")).toEqual(f.adapter.view("repo-one"));
  });
  it("9: closed-loop completion requires independent verification and absent original finding", () => {
    const f = fixture(), before = f.analyze(), c = f.adapter.propose(before.holder, before.snapshot.snapshot_id, before.snapshot.findings[0]!.finding_id);
    f.approve(before.holder, c.contract); f.adapter.finish(before.holder);
    const claim = f.adapter.claim(c.task_id, "implementer", "implementation"), implementation = { task_id: c.task_id, attempt_id: claim.attempt.attempt_id, fencing_token: claim.fencingToken };
    expect(() => f.adapter.finish(implementation)).toThrow();
    const candidate = f.analyze(true, "implementer", candidateRevision, "repo-one", implementation.attempt_id);
    expect(() => f.verify(candidate.snapshot, c.contract, "implementer").record()).toThrow();
    const verification = f.verify(candidate.snapshot, c.contract); verification.record();
    expect(f.adapter.reconcile(verification.holder, c.contract.contract_id, verification.receipt.receipt_id).resolved).toBe(true);
    expect(f.adapter.finish(implementation).task.status).toBe("completed");
    expect(f.adapter.view("repo-one").verified_baseline).toBe(candidate.snapshot.snapshot_id);
  });
  it("10: lineage cannot be rebound to a different repo, revision, agent or execution", () => {
    const f = fixture(), run = f.begin(), snapshot = snapshotFromSources(run.execution, sources(), { generatedAt: f.storage.now() });
    for (const patch of [{ agent_id: "other" }, { execution_id: "invented" }, { revision: candidateRevision }, { repository_id: "repo-two" }]) {
      const changed = { ...snapshot, execution: { ...snapshot.execution, ...patch } }; const { snapshot_id, ...body } = changed;
      expect(() => f.adapter.publishSnapshot(run.holder, { ...body, snapshot_id: digest(body) }, "bad")).toThrow();
    }
    expect(f.adapter.view("repo-one").snapshots).toHaveLength(0);
  });
  it("11: repository isolation covers events, findings, proposals and parent execution", () => {
    const f = fixture(), one = f.analyze(), two = f.analyze(false, "other", revision, "repo-two");
    expect(one.snapshot.findings[0]!.finding_id).not.toBe(two.snapshot.findings[0]!.finding_id);
    expect(f.adapter.view("repo-one").snapshots).toHaveLength(1);
    expect(() => f.adapter.execution(one.holder, two.holder.attempt_id)).toThrow();
    expect(() => f.adapter.propose(two.holder, one.snapshot.snapshot_id, one.snapshot.findings[0]!.finding_id)).toThrow();
  });
  it("12: non-architecture GitaMesh tasks retain their existing engine lifecycle", () => {
    const f = fixture(), run = f.begin();
    const ordinary = { ...run.task, task_id: "ordinary", description: "Existing generic coordination task" };
    f.storage.saveTask(ordinary);
    const claim = f.adapter.engine.claimTask({ taskId: ordinary.task_id, agentId: "other", workspaceSessionId: "ordinary-session", requiredResources: [{ resourceType: "path", resourceKey: "src/ordinary.ts", mode: "write" }] });
    f.adapter.engine.completeAttempt({ attemptId: claim.attempt.attempt_id, fencingToken: claim.fencingToken, result: { unchanged: true } });
    expect(f.storage.getTask(ordinary.task_id)?.status).toBe("completed");
    expect(f.storage.listActiveResourceClaims("repo-one").filter(c => c.attempt_id === claim.attempt.attempt_id)).toHaveLength(0);
  });
  it("keeps failed checks and remaining findings unresolved", () => {
    const f = fixture(), run = f.analyze();
    const failed = f.verify(run.snapshot, undefined, "verifier", false); failed.record();
    expect(f.adapter.view("repo-one").verified_baseline).toBeNull();
    expect(classifyFindings(run.snapshot).findings[0]?.classification).toBe("unclassified");
  });
  it("does not accept an unauthorized stale proposal as a verified remediation", () => {
    const f = fixture(), run = f.analyze(), c = f.adapter.propose(run.holder, run.snapshot.snapshot_id, run.snapshot.findings[0]!.finding_id);
    const next = f.analyze(true, "implementer", candidateRevision);
    expect(() => f.verify(next.snapshot, c.contract).record()).toThrow();
  });
});
