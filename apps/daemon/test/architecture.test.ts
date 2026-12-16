import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createInMemorySqliteStorage } from "@gitamesh/storage-sqlite";
import type { SqliteStorageAdapter } from "@gitamesh/storage-sqlite";
import { snapshotFromSources, DEFAULT_ANALYSIS_CONFIG, digest } from "@gitamesh/archintel";
import type { Execution, ValidationReceipt } from "@gitamesh/archintel";
import { buildServer, type BuiltServer } from "../src/server.js";
import { mintToken, type Scope } from "../src/auth.js";

const REV_1 = "1".repeat(40);
const REV_2 = "2".repeat(40);

const sampleSources = (fixed = false) =>
  new Map([
    ["app/vite.config.ts", "export default { server: { port: 5173, strictPort: true } };"],
    [
      "scripts/overlay-live-smoke.cjs",
      `const { createServer } = require("vite"); createServer({ server: { port: 0${fixed ? ", strictPort: false" : ""} } });`,
    ],
    ["src/a.ts", "import { shared } from './shared'; export const a = shared;"],
    ["src/b.ts", "import { shared } from './shared'; export const b = shared;"],
    ["src/shared.ts", "export const shared = 42;"],
  ]);

let storage: SqliteStorageAdapter;
let built: BuiltServer;

beforeEach(() => {
  storage = createInMemorySqliteStorage();
  built = buildServer({ storage, logger: false });
  const now = storage.now();
  for (const repoId of ["repo_a", "repo_b"]) {
    storage.saveRepository({
      repository_id: repoId,
      namespace_id: "default",
      display_name: repoId,
      git_common_dir: `/fixture/${repoId}/.git`,
      default_branch: "main",
      metadata: {},
      created_at: now,
    });
  }
  for (const agentId of ["agent_impl", "agent_verifier"]) {
    storage.saveAgent({
      agent_id: agentId,
      namespace_id: "default",
      display_name: agentId,
      runtime: "fixture",
      version: "1",
      capabilities: ["architecture"],
      status: "online",
      last_heartbeat_at: now,
      metadata: {},
    });
  }
});

afterEach(async () => {
  await built.app.close();
  storage.close();
});

function auth(scopes: Scope[]) {
  return { authorization: `Bearer ${mintToken(storage, scopes).rawToken}` };
}

describe("daemon architecture routes", () => {
  it("enforces auth scopes on read and admin approval routes", async () => {
    const noRead = await built.app.inject({ method: "GET", url: "/v1/architecture", headers: auth(["task:read"]) });
    expect(noRead.statusCode).toBe(403);

    const okList = await built.app.inject({ method: "GET", url: "/v1/architecture", headers: auth(["repository:read"]) });
    expect(okList.statusCode).toBe(200);
    expect(okList.json()).toMatchObject({ ok: true, scheduling_enabled: false, adc_intake: "contract-only" });

    const noAdmin = await built.app.inject({
      method: "POST",
      url: "/v1/architecture/repo_a/approve",
      headers: auth(["task:complete"]),
      payload: {
        holder: { task_id: "t", attempt_id: "a", fencing_token: 1 },
        authorization: {
          protocol: "gitamesh-architecture-authorization/1",
          contract_id: "a".repeat(64),
          input_snapshot: "b".repeat(64),
          expected_revision: REV_1,
          authority: "owner",
          decision_ref: "test",
          expires_at: "2027-01-01T00:00:00.000Z",
          allow_remote: false,
        },
      },
    });
    expect(noAdmin.statusCode).toBe(403);
  });

  it("blocks direct POST /v1/tasks/:id/complete on unresolved remediation and completes full closed loop over HTTP", async () => {
    const headers = auth(["repository:read", "task:read", "task:create", "task:claim", "task:complete", "admin"]);

    // 1. Request + claim + publish initial snapshot
    const req1 = await built.app.inject({
      method: "POST",
      url: "/v1/architecture/repo_a/request",
      headers,
      payload: { revision: REV_1, configuration_digest: digest(DEFAULT_ANALYSIS_CONFIG), key: "req-1" },
    });
    expect(req1.statusCode).toBe(200);
    const task1 = req1.json().result;

    const claim1 = await built.app.inject({
      method: "POST",
      url: "/v1/architecture/repo_a/claim",
      headers,
      payload: { task_id: task1.task_id, agent_id: "agent_impl", workspace_session_id: "sess_1" },
    });
    expect(claim1.statusCode).toBe(200);
    const c1 = claim1.json().result;
    const holder1 = { task_id: task1.task_id, attempt_id: c1.attempt.attempt_id, fencing_token: c1.fencingToken };
    const exec1: Execution = {
      repository_id: "repo_a",
      revision: REV_1,
      task_id: task1.task_id,
      execution_id: c1.attempt.attempt_id,
      attempt_id: c1.attempt.attempt_id,
      workspace_session_id: "sess_1",
      agent_id: "agent_impl",
      fencing_token: c1.fencingToken,
      parent_execution_id: null,
    };
    const snap1 = snapshotFromSources(exec1, sampleSources(false), { generatedAt: storage.now() });
    expect(snap1.findings).toHaveLength(1);

    const pub1 = await built.app.inject({
      method: "POST",
      url: "/v1/architecture/repo_a/publish",
      headers,
      payload: { holder: holder1, snapshot: snap1, key: `snap-${snap1.snapshot_id}` },
    });
    expect(pub1.statusCode).toBe(200);

    // 2. Propose remediation + approve via admin scope
    const prop = await built.app.inject({
      method: "POST",
      url: "/v1/architecture/repo_a/propose",
      headers,
      payload: { holder: holder1, snapshot_id: snap1.snapshot_id, finding_id: snap1.findings[0]!.finding_id },
    });
    expect(prop.statusCode).toBe(200);
    const contractView = prop.json().result;
    expect(contractView.state).toBe("proposed");

    const appr = await built.app.inject({
      method: "POST",
      url: "/v1/architecture/repo_a/approve",
      headers,
      payload: {
        holder: holder1,
        authorization: {
          protocol: "gitamesh-architecture-authorization/1",
          contract_id: contractView.contract.contract_id,
          input_snapshot: snap1.snapshot_id,
          expected_revision: REV_1,
          authority: "owner",
          decision_ref: "http-owner-approval",
          expires_at: new Date(Date.now() + 600_000).toISOString(),
          allow_remote: false,
        },
      },
    });
    expect(appr.statusCode).toBe(200);

    await built.app.inject({
      method: "POST",
      url: "/v1/architecture/repo_a/finish",
      headers,
      payload: { holder: holder1, result: { snapshot_id: snap1.snapshot_id } },
    });

    // 3. Claim remediation task; direct /v1/tasks/:id/complete MUST fail before independent reconciliation
    const remClaimRes = await built.app.inject({
      method: "POST",
      url: "/v1/architecture/repo_a/claim",
      headers,
      payload: { task_id: contractView.task_id, agent_id: "agent_impl", workspace_session_id: "sess_rem" },
    });
    expect(remClaimRes.statusCode).toBe(200);
    const remClaim = remClaimRes.json().result;
    const remHolder = {
      task_id: contractView.task_id,
      attempt_id: remClaim.attempt.attempt_id,
      fencing_token: remClaim.fencingToken,
    };

    const prematureComplete = await built.app.inject({
      method: "POST",
      url: `/v1/tasks/${contractView.task_id}/complete`,
      headers,
      payload: { attemptId: remHolder.attempt_id, fencingToken: remHolder.fencing_token, result: {} },
    });
    expect(prematureComplete.statusCode).toBe(409);

    // 4. Recompute candidate snapshot with parent_execution_id = implementation attempt
    const req2 = await built.app.inject({
      method: "POST",
      url: "/v1/architecture/repo_a/request",
      headers,
      payload: { revision: REV_2, configuration_digest: digest(DEFAULT_ANALYSIS_CONFIG), key: "req-2" },
    });
    const task2 = req2.json().result;
    const claim2 = (
      await built.app.inject({
        method: "POST",
        url: "/v1/architecture/repo_a/claim",
        headers,
        payload: { task_id: task2.task_id, agent_id: "agent_impl", workspace_session_id: "sess_2" },
      })
    ).json().result;
    const holder2 = { task_id: task2.task_id, attempt_id: claim2.attempt.attempt_id, fencing_token: claim2.fencingToken };
    const exec2: Execution = {
      repository_id: "repo_a",
      revision: REV_2,
      task_id: task2.task_id,
      execution_id: claim2.attempt.attempt_id,
      attempt_id: claim2.attempt.attempt_id,
      workspace_session_id: "sess_2",
      agent_id: "agent_impl",
      fencing_token: claim2.fencingToken,
      parent_execution_id: remHolder.attempt_id,
    };
    const snap2 = snapshotFromSources(exec2, sampleSources(true), { generatedAt: storage.now() });
    expect(snap2.findings).toHaveLength(0);
    expect(
      (
        await built.app.inject({
          method: "POST",
          url: "/v1/architecture/repo_a/publish",
          headers,
          payload: { holder: holder2, snapshot: snap2, key: `snap-${snap2.snapshot_id}` },
        })
      ).statusCode,
    ).toBe(200);

    // 5. Independent verifier validates and reconciles
    const verTask = (
      await built.app.inject({
        method: "POST",
        url: "/v1/architecture/repo_a/verification",
        headers,
        payload: {
          candidate_snapshot: snap2.snapshot_id,
          target_kind: "remediation",
          target_id: contractView.contract.contract_id,
          key: "ver-1",
        },
      })
    ).json().result;
    const verClaim = (
      await built.app.inject({
        method: "POST",
        url: "/v1/architecture/repo_a/claim",
        headers,
        payload: { task_id: verTask.task_id, agent_id: "agent_verifier", workspace_session_id: "sess_ver" },
      })
    ).json().result;
    const verHolder = { task_id: verTask.task_id, attempt_id: verClaim.attempt.attempt_id, fencing_token: verClaim.fencingToken };
    const receiptBody = {
      schema_version: 1 as const,
      repository_id: "repo_a",
      target_kind: "remediation" as const,
      target_id: contractView.contract.contract_id,
      input_snapshot: snap1.snapshot_id,
      candidate_snapshot: snap2.snapshot_id,
      contract_digest: digest(contractView.contract),
      execution: {
        repository_id: "repo_a",
        revision: REV_2,
        task_id: verTask.task_id,
        execution_id: verClaim.attempt.attempt_id,
        attempt_id: verClaim.attempt.attempt_id,
        workspace_session_id: "sess_ver",
        agent_id: "agent_verifier",
        fencing_token: verClaim.fencingToken,
        parent_execution_id: null,
      },
      checks: [{ command: "node scripts/overlay-live-smoke.cjs", exit_code: 0, passed_count: 1, evidence_digest: digest("ok") }],
      passed: true,
      completed_at: storage.now(),
    };
    const receipt: ValidationReceipt = { ...receiptBody, receipt_id: digest(receiptBody) };

    expect(
      (
        await built.app.inject({
          method: "POST",
          url: "/v1/architecture/repo_a/validate",
          headers,
          payload: { holder: verHolder, receipt, key: `val-${receipt.receipt_id}` },
        })
      ).statusCode,
    ).toBe(200);

    const rec = await built.app.inject({
      method: "POST",
      url: "/v1/architecture/repo_a/reconcile",
      headers,
      payload: { holder: verHolder, contract_id: contractView.contract.contract_id, receipt_id: receipt.receipt_id },
    });
    expect(rec.statusCode).toBe(200);
    expect(rec.json().result.resolved).toBe(true);

    // 6. Now remediation completion succeeds and GET /v1/architecture/repo_a reflects verified baseline + semantic conflicts
    const done = await built.app.inject({
      method: "POST",
      url: "/v1/architecture/repo_a/finish",
      headers,
      payload: { holder: remHolder, result: { verified: true } },
    });
    expect(done.statusCode).toBe(200);

    // Add two active path locks touching src/a.ts and src/b.ts to confirm advisory semantic conflict surfacing
    storage.savePathLock({
      lock_id: "lock_a",
      repository_id: "repo_a",
      task_id: "task_lock_a",
      agent_id: "agent_impl",
      paths: ["src/a.ts"],
      acquired_at: storage.now(),
      heartbeat_at: storage.now(),
      expires_at: new Date(Date.now() + 600_000).toISOString(),
      released_at: null,
    });
    storage.savePathLock({
      lock_id: "lock_b",
      repository_id: "repo_a",
      task_id: "task_lock_b",
      agent_id: "agent_verifier",
      paths: ["src/b.ts"],
      acquired_at: storage.now(),
      heartbeat_at: storage.now(),
      expires_at: new Date(Date.now() + 600_000).toISOString(),
      released_at: null,
    });

    const viewRes = await built.app.inject({ method: "GET", url: "/v1/architecture/repo_a", headers });
    expect(viewRes.statusCode).toBe(200);
    const view = viewRes.json();
    expect(view.verified_baseline).toBe(snap2.snapshot_id);
    expect(view.findings[0].state).toBe("resolved");
    expect(view.semantic_conflicts).toEqual([
      { left: "task_lock_a", right: "task_lock_b", shared: ["src/shared.ts"], advisory: true },
    ]);
  });

  it("rejects cross-repository task writes with 403 and missing tasks with 404", async () => {
    const headers = auth(["task:create", "task:claim"]);
    const task = (
      await built.app.inject({
        method: "POST",
        url: "/v1/architecture/repo_a/request",
        headers,
        payload: { revision: REV_1, configuration_digest: digest(DEFAULT_ANALYSIS_CONFIG), key: "cross-1" },
      })
    ).json().result;

    const cross = await built.app.inject({
      method: "POST",
      url: "/v1/architecture/repo_b/claim",
      headers,
      payload: { task_id: task.task_id, agent_id: "agent_impl", workspace_session_id: "s" },
    });
    expect(cross.statusCode).toBe(403);

    const missing = await built.app.inject({
      method: "POST",
      url: "/v1/architecture/repo_a/claim",
      headers,
      payload: { task_id: "task_does_not_exist", agent_id: "agent_impl", workspace_session_id: "s" },
    });
    expect(missing.statusCode).toBe(404);
  });
});
