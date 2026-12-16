import { afterEach, describe, expect, it } from "vitest";
import { createInMemorySqliteStorage } from "../../storage-sqlite/src/index.js";
import { ArchitectureAdapter, incrementalInvalidation } from "../src/adapter.js";
import { snapshotFromSources, DEFAULT_ANALYSIS_CONFIG } from "../src/analyzer.js";
import { ARCHITECTURE_EVENTS, digest } from "../src/contracts.js";
import type { Holder, ValidationReceipt } from "../src/contracts.js";

const stores: ReturnType<typeof createInMemorySqliteStorage>[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

const REV_1 = "1".repeat(40);
const REV_2 = "2".repeat(40);
const REV_3 = "3".repeat(40);

function setup() {
  const storage = createInMemorySqliteStorage();
  stores.push(storage);
  let clock = Date.parse("2026-12-15T12:00:00.000Z");
  storage.now = () => new Date(clock).toISOString();
  storage.saveRepository({
    repository_id: "repo_prov",
    namespace_id: "default",
    display_name: "provenance-fixture",
    git_common_dir: "/fixture/repo_prov/.git",
    default_branch: "main",
    metadata: {},
    created_at: storage.now(),
  });
  for (const agent_id of ["analyzer_agent", "impl_agent", "verifier_agent"]) {
    storage.saveAgent({
      agent_id,
      namespace_id: "default",
      display_name: agent_id,
      runtime: "fixture",
      version: "1",
      capabilities: ["architecture"],
      status: "online",
      last_heartbeat_at: storage.now(),
      metadata: {},
    });
  }
  const adapter = new ArchitectureAdapter(storage);
  let seq = 0;

  const runAnalysis = (
    files: Map<string, string>,
    revision: string,
    agent = "analyzer_agent",
    parent: string | null = null,
  ) => {
    const task = adapter.requestAnalysis("repo_prov", revision, digest(DEFAULT_ANALYSIS_CONFIG), `req-${++seq}`);
    const claim = adapter.claim(task.task_id, agent, `sess-${seq}`);
    const holder: Holder = { task_id: task.task_id, attempt_id: claim.attempt.attempt_id, fencing_token: claim.fencingToken };
    const snap = snapshotFromSources(adapter.execution(holder, parent), files, { generatedAt: storage.now() });
    adapter.publishSnapshot(holder, snap, `snap-${snap.snapshot_id}`);
    return { task, holder, snapshot: snap };
  };

  return { storage, adapter, runAnalysis, advance: (ms: number) => { clock += ms; } };
}

describe("Phase 5: execution identity, all 12 events, incremental invalidation, and provenance", () => {
  it("computes incremental invalidation preserving unaffected reusable components", () => {
    const f = setup();
    const baseFiles = new Map([
      ["app/vite.config.ts", "export default { server: { port: 5173, strictPort: true } };"],
      ["scripts/smoke.cjs", "const { createServer } = require('vite'); createServer({ server: { port: 0 } });"],
      ["src/shared.ts", "export const v = 1;"],
      ["src/consumer.ts", "import { v } from './shared'; export const c = v;"],
      ["docs/helper.ts", "export const untouched = true;"],
    ]);
    const nextFiles = new Map(baseFiles);
    nextFiles.set("src/shared.ts", "export const v = 2;");

    const r1 = f.runAnalysis(baseFiles, REV_1);
    const r2 = f.runAnalysis(nextFiles, REV_2);

    const inv = incrementalInvalidation(r1.snapshot, r2.snapshot);
    expect(inv.changed_paths).toEqual(["src/shared.ts"]);
    expect(inv.affected_paths).toEqual(["src/consumer.ts", "src/shared.ts"]);
    expect(inv.affected_components).toEqual(["src/consumer.ts", "src/shared.ts"]);
    expect(inv.reusable_components.map((c) => c.component_id)).toContain("docs/helper.ts");
    expect(inv.reusable_components.map((c) => c.component_id)).toContain("app/vite.config.ts");

    const invalidationEvents = f.adapter.events("repo_prov").filter((e) => e.event_type === "architecture.snapshot.invalidated");
    expect(invalidationEvents).toHaveLength(1);
    expect(invalidationEvents[0]!.data.affected_paths).toEqual(["src/consumer.ts", "src/shared.ts"]);
    expect((invalidationEvents[0]!.data.reusable_components as unknown[]).length).toBeGreaterThanOrEqual(2);
    // Historical snapshot is preserved in append-only event history.
    expect(f.adapter.view("repo_prov").snapshots).toHaveLength(2);
  });

  it("exercises all 12 SPEC 11 events, reopens unresolved findings, and resolves full provenance lineage", () => {
    const f = setup();
    const broken = new Map([
      ["app/vite.config.ts", "export default { server: { port: 5173, strictPort: true } };"],
      ["scripts/smoke.cjs", "const { createServer } = require('vite'); createServer({ server: { port: 0 } });"],
    ]);
    const stillBroken = new Map([
      ["app/vite.config.ts", "export default { server: { port: 5173, strictPort: true } };"],
      ["scripts/smoke.cjs", "const { createServer } = require('vite'); /* comment */ createServer({ server: { port: 0 } });"],
    ]);
    const fixed = new Map([
      ["app/vite.config.ts", "export default { server: { port: 5173, strictPort: true } };"],
      ["scripts/smoke.cjs", "const { createServer } = require('vite'); createServer({ server: { port: 0, strictPort: false } });"],
    ]);

    // 1. Initial analysis (requested, started, snapshot.created, finding.detected)
    const initial = f.runAnalysis(broken, REV_1);
    const findingId = initial.snapshot.findings[0]!.finding_id;

    // 2. Propose + approve remediation (remediation.proposed, remediation.approved)
    const proposal = f.adapter.propose(initial.holder, initial.snapshot.snapshot_id, findingId);
    f.adapter.approve(initial.holder, {
      protocol: "gitamesh-architecture-authorization/1",
      contract_id: proposal.contract.contract_id,
      input_snapshot: initial.snapshot.snapshot_id,
      expected_revision: REV_1,
      authority: "owner",
      decision_ref: "phase5-test-approval",
      expires_at: "2026-12-16T00:00:00.000Z",
      allow_remote: false,
    });
    f.adapter.finish(initial.holder);

    // 3. Implementer claims remediation
    const implClaim = f.adapter.claim(proposal.task_id, "impl_agent", "sess-impl");
    const implHolder: Holder = {
      task_id: proposal.task_id,
      attempt_id: implClaim.attempt.attempt_id,
      fencing_token: implClaim.fencingToken,
    };

    // 4. First candidate STILL has the finding -> finding.updated + snapshot.invalidated + verification.completed + finding.reopened
    const badCandidate = f.runAnalysis(stillBroken, REV_2, "analyzer_agent", implHolder.attempt_id);
    const badVerTask = f.adapter.requestVerification("repo_prov", badCandidate.snapshot.snapshot_id, "remediation", proposal.contract.contract_id, "ver-bad");
    const badVerClaim = f.adapter.claim(badVerTask.task_id, "verifier_agent", "sess-ver-bad");
    const badVerHolder: Holder = {
      task_id: badVerTask.task_id,
      attempt_id: badVerClaim.attempt.attempt_id,
      fencing_token: badVerClaim.fencingToken,
    };
    const badReceiptBody = {
      schema_version: 1 as const,
      repository_id: "repo_prov",
      target_kind: "remediation" as const,
      target_id: proposal.contract.contract_id,
      input_snapshot: initial.snapshot.snapshot_id,
      candidate_snapshot: badCandidate.snapshot.snapshot_id,
      contract_digest: digest(proposal.contract),
      execution: f.adapter.execution(badVerHolder),
      checks: [{ command: "check-repro", exit_code: 0, passed_count: 1, evidence_digest: digest("still-broken") }],
      passed: true,
      completed_at: f.storage.now(),
    };
    const badReceipt: ValidationReceipt = { ...badReceiptBody, receipt_id: digest(badReceiptBody) };
    f.adapter.recordValidation(badVerHolder, badReceipt, `val-${badReceipt.receipt_id}`);
    const reopened = f.adapter.reconcile(badVerHolder, proposal.contract.contract_id, badReceipt.receipt_id);
    expect(reopened.resolved).toBe(false);
    expect(f.adapter.view("repo_prov").findings[0]?.state).toBe("reopened");
    // Remediation STILL cannot finish because finding was reopened!
    expect(() => f.adapter.finish(implHolder)).toThrow();

    // 5. Failed analysis emits architecture.analysis.failed without corrupting state
    const failedTask = f.adapter.requestAnalysis("repo_prov", REV_3, digest(DEFAULT_ANALYSIS_CONFIG), "req-fail");
    const failedClaim = f.adapter.claim(failedTask.task_id, "analyzer_agent", "sess-fail");
    f.adapter.fail(
      { task_id: failedTask.task_id, attempt_id: failedClaim.attempt.attempt_id, fencing_token: failedClaim.fencingToken },
      "simulated transient failure",
    );

    // 6. Fixed candidate resolves the finding (finding.resolved) and allows remediation finish
    const goodCandidate = f.runAnalysis(fixed, REV_3, "analyzer_agent", implHolder.attempt_id);
    const goodVerTask = f.adapter.requestVerification("repo_prov", goodCandidate.snapshot.snapshot_id, "remediation", proposal.contract.contract_id, "ver-good");
    const goodVerClaim = f.adapter.claim(goodVerTask.task_id, "verifier_agent", "sess-ver-good");
    const goodVerHolder: Holder = {
      task_id: goodVerTask.task_id,
      attempt_id: goodVerClaim.attempt.attempt_id,
      fencing_token: goodVerClaim.fencingToken,
    };
    const goodReceiptBody = {
      schema_version: 1 as const,
      repository_id: "repo_prov",
      target_kind: "remediation" as const,
      target_id: proposal.contract.contract_id,
      input_snapshot: initial.snapshot.snapshot_id,
      candidate_snapshot: goodCandidate.snapshot.snapshot_id,
      contract_digest: digest(proposal.contract),
      execution: f.adapter.execution(goodVerHolder),
      checks: [{ command: "check-fixed", exit_code: 0, passed_count: 1, evidence_digest: digest("fixed-ok") }],
      passed: true,
      completed_at: f.storage.now(),
    };
    const goodReceipt: ValidationReceipt = { ...goodReceiptBody, receipt_id: digest(goodReceiptBody) };
    f.adapter.recordValidation(goodVerHolder, goodReceipt, `val-${goodReceipt.receipt_id}`);
    const resolved = f.adapter.reconcile(goodVerHolder, proposal.contract.contract_id, goodReceipt.receipt_id);
    expect(resolved.resolved).toBe(true);
    expect(f.adapter.finish(implHolder).task.status).toBe("completed");

    // Verify ALL 12 SPEC §11 event types were emitted and are replay-consistent
    const observedTypes = new Set(f.adapter.events("repo_prov").map((e) => e.event_type));
    for (const expectedType of ARCHITECTURE_EVENTS) {
      expect(observedTypes.has(expectedType)).toBe(true);
    }

    // Verify SPEC §9 provenance resolution across snapshot, contract, and receipt
    const snapProv = f.adapter.resolveProvenance("repo_prov", goodCandidate.snapshot.snapshot_id);
    expect(snapProv).toMatchObject({
      artifact_kind: "snapshot",
      repository_id: "repo_prov",
      revision: REV_3,
      execution_id: snapProv.attempt_id,
      parent_execution_id: implHolder.attempt_id,
      parent_chain: [implHolder.attempt_id],
      agent_id: "analyzer_agent",
    });

    const receiptProv = f.adapter.resolveProvenance("repo_prov", goodReceipt.receipt_id);
    expect(receiptProv).toMatchObject({
      artifact_kind: "receipt",
      repository_id: "repo_prov",
      revision: REV_3,
      contract_digest: digest(proposal.contract),
      input_snapshot: initial.snapshot.snapshot_id,
      validation_results: { passed: true, checks_count: 1 },
      agent_id: "verifier_agent",
    });

    // Fresh adapter instance rebuilds identical lineage from SQLite events alone
    const rebuilt = new ArchitectureAdapter(f.storage);
    expect(rebuilt.lineage("repo_prov")).toEqual(f.adapter.lineage("repo_prov"));
  });
});
