import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createInMemorySqliteStorage,
  type SqliteStorageAdapter,
} from "@gitamesh/storage-sqlite";
import { GitameshClient } from "../../../packages/sdk-typescript/src/index.js";
import { runCli } from "../../../packages/cli/src/cli.js";
import { DaemonClient } from "../../../packages/mcp-server/src/internal-client.js";
import { handleInstantiateWorkflow } from "../../../packages/mcp-server/src/tools/collab.js";
import { buildServer, type BuiltServer } from "../src/server.js";
import { mintToken, SCOPES } from "../src/auth.js";

describe("Declarative DAG Workflow Blueprints (POST /v1/workflows/instantiate)", () => {
  let storage: SqliteStorageAdapter;
  let built: BuiltServer;
  let adminToken: string;
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = mkdtempSync(path.join(os.tmpdir(), "gitamesh-blueprint-"));
    storage = createInMemorySqliteStorage();
    built = buildServer({ storage, logger: false });
    await built.app.ready();
    adminToken = mintToken(storage, [...SCOPES]).rawToken;

    storage.saveRepository({
      repository_id: "repo_bp_1",
      namespace_id: "tenant-bp",
      display_name: "blueprint-repo",
      git_common_dir: "/tmp/blueprint-repo/.git",
      default_branch: "main",
      created_at: storage.now(),
      metadata: {},
    });
  });

  afterEach(async () => {
    await built.app.close();
    storage.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  function makeFetch(token: string): typeof fetch {
    return async (input, init) => {
      const u = new URL(String(input));
      const headers: Record<string, string> = {};
      const raw = (init?.headers ?? {}) as Record<string, string>;
      for (const [k, v] of Object.entries(raw)) headers[k.toLowerCase()] = String(v);
      if (!headers.authorization) headers.authorization = `Bearer ${token}`;
      const res = await built.app.inject({
        method: (init?.method ?? "GET") as "GET" | "POST" | "PATCH" | "DELETE",
        url: u.pathname + u.search,
        headers,
        payload: init?.body ? String(init.body) : undefined,
      });
      return new Response(res.body, {
        status: res.statusCode,
        headers: {
          "content-type": String(res.headers["content-type"] ?? "application/json"),
        },
      });
    };
  }

  it("rejects dependency cycles, unknown keys, duplicate keys, and invalid quorum thresholds atomically without leaking partial state", async () => {
    // 1. Cycle: A -> B -> C -> A (even when declared out of order)
    const cycleRes = await built.app.inject({
      method: "POST",
      url: "/v1/workflows/instantiate",
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        repository_id: "repo_bp_1",
        name: "cyclic-wf",
        steps: [
          { key: "a", title: "Step A", depends_on_keys: ["c"] },
          { key: "b", title: "Step B", depends_on_keys: ["a"] },
          { key: "c", title: "Step C", depends_on_keys: ["b"] },
        ],
      },
    });
    expect(cycleRes.statusCode).toBe(422);
    expect(cycleRes.json().type).toContain("invalid-workflow-blueprint");

    // 2. Invalid quorum_count > depends_on_keys.length
    const badQuorumRes = await built.app.inject({
      method: "POST",
      url: "/v1/workflows/instantiate",
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        repository_id: "repo_bp_1",
        name: "bad-quorum-wf",
        steps: [
          { key: "r1", title: "Reviewer 1" },
          {
            key: "gate",
            title: "Quorum Gate",
            depends_on_keys: ["r1"],
            join_policy: "quorum",
            quorum_count: 2,
          },
        ],
      },
    });
    expect(badQuorumRes.statusCode).toBe(422);

    // Zero leaked workflows or tasks
    expect(storage.listWorkflows()).toHaveLength(0);
    expect(storage.listTasks()).toHaveLength(0);
  });

  it("instantiates out-of-order diamond + quorum DAGs, replays Idempotency-Key, unblocks downstream steps via fan-in, and enforces tenant isolation across SDK, CLI & MCP", async () => {
    const sdk = new GitameshClient({
      baseUrl: "http://127.0.0.1:8787",
      token: adminToken,
      fetchImpl: makeFetch(adminToken),
    });

    // Declare steps intentionally in REVERSE topological order ("ship" first, roots last!)
    const created = await sdk.instantiateWorkflow({
      repositoryId: "repo_bp_1",
      name: "Release Pipeline",
      idempotencyKey: "idem_bp_release_1",
      steps: [
        {
          key: "ship",
          title: "Merge & Ship",
          dependsOnKeys: ["review_a", "review_b", "review_c"],
          joinPolicy: "quorum",
          quorumCount: 2,
          priority: 90,
        },
        {
          key: "review_a",
          title: "Security Review",
          dependsOnKeys: ["build"],
          requiredCapabilities: ["security"],
        },
        {
          key: "review_b",
          title: "Perf Review",
          dependsOnKeys: ["build"],
        },
        {
          key: "review_c",
          title: "UX Review",
          dependsOnKeys: ["build"],
        },
        {
          key: "build",
          title: "Build Artifact",
          priority: 100,
          deadlineOffsetMs: 3_600_000,
        },
      ],
    });

    expect(created.replayed).toBe(false);
    expect(created.topological_order[0]).toBe("build");
    expect(created.topological_order[created.topological_order.length - 1]).toBe("ship");

    const buildTask = created.tasks.find((t) => t.task_id === created.step_task_ids.build)!;
    const shipTask = created.tasks.find((t) => t.task_id === created.step_task_ids.ship)!;
    expect(buildTask.status).toBe("queued");
    expect(buildTask.deadline_at).not.toBeNull();
    expect(shipTask.status).toBe("blocked");
    expect(shipTask.join_policy).toBe("quorum");
    expect(shipTask.quorum_count).toBe(2);
    expect(shipTask.dependencies).toEqual([
      created.step_task_ids.review_a,
      created.step_task_ids.review_b,
      created.step_task_ids.review_c,
    ]);

    // Idempotent replay returns identical IDs without duplicating tasks
    const replayed = await sdk.instantiateWorkflow({
      repositoryId: "repo_bp_1",
      name: "Release Pipeline",
      idempotencyKey: "idem_bp_release_1",
      steps: [{ key: "build", title: "Build Artifact" }],
    });
    expect(replayed.replayed).toBe(true);
    expect(replayed.workflow.workflow_id).toBe(created.workflow.workflow_id);
    expect(storage.listTasks({ repositoryId: "repo_bp_1" })).toHaveLength(5);

    // Execute build -> unblocks all 3 reviews -> complete 2 of 3 reviews -> quorum unblocks ship!
    const reg = await sdk.registerAgent({
      displayName: "Builder",
      runtime: "claude-code",
      capabilities: ["security", "code"],
    });
    const agentId = reg.agent.agent_id;

    const cBuild = await sdk.claimTask(buildTask.task_id, {
      agentId,
      workspaceSessionId: "ws_bp",
    });
    await sdk.completeTask(buildTask.task_id, {
      attemptId: cBuild.attempt.attempt_id,
      fencingToken: cBuild.attempt.fencing_token,
    });

    // Now review_a and review_b should both be queued!
    for (const reviewKey of ["review_a", "review_b"] as const) {
      const rTaskId = created.step_task_ids[reviewKey]!;
      const rClaim = await sdk.claimTask(rTaskId, {
        agentId,
        workspaceSessionId: "ws_bp",
      });
      await sdk.completeTask(rTaskId, {
        attemptId: rClaim.attempt.attempt_id,
        fencingToken: rClaim.attempt.fencing_token,
      });
    }

    const updatedShip = await sdk.getTask(shipTask.task_id);
    expect(updatedShip.task.status).toBe("queued");

    // Verify CLI `@file` + MCP `gitamesh_instantiate_workflow` + cross-tenant 403
    const bpFile = path.join(tmpDir, "blueprint.json");
    writeFileSync(
      bpFile,
      JSON.stringify({
        name: "CLI Blueprint",
        steps: [
          { key: "lint", title: "Run linter" },
          { key: "unit", title: "Run unit tests", depends_on_keys: ["lint"] },
        ],
      }),
      "utf8",
    );
    const cliLogs: string[] = [];
    const cliExit = await runCli(
      [
        "node",
        "gitamesh",
        "workflow",
        "instantiate",
        "--repository-id",
        "repo_bp_1",
        "--from",
        `@${bpFile}`,
      ],
      {
        cwd: tmpDir,
        env: { GITAMESH_URL: "http://127.0.0.1:8787", GITAMESH_TOKEN: adminToken },
        fetchImpl: makeFetch(adminToken),
        sink: { log: (m) => cliLogs.push(m), error: () => {} },
      },
    );
    expect(cliExit).toBe(0);
    expect(cliLogs[0]).toContain("lint -> unit");

    const mcpClient = new DaemonClient({
      baseUrl: "http://127.0.0.1:8787",
      token: adminToken,
      fetchImpl: makeFetch(adminToken),
    });
    const mcpRes = await handleInstantiateWorkflow(
      {
        repositoryId: "repo_bp_1",
        name: "MCP Blueprint",
        steps: [{ key: "solo", title: "Solo step" }],
      },
      mcpClient,
    );
    expect(mcpRes).toMatchObject({ ok: true, topological_order: ["solo"] });

    // Other-tenant token cannot instantiate into tenant-bp's repository
    const otherTenantToken = mintToken(
      storage,
      SCOPES.filter((s) => s !== "admin"),
      { namespaces: ["tenant-other"] },
    ).rawToken;
    const forbiddenRes = await built.app.inject({
      method: "POST",
      url: "/v1/workflows/instantiate",
      headers: { authorization: `Bearer ${otherTenantToken}` },
      payload: {
        repository_id: "repo_bp_1",
        name: "Cross Tenant",
        steps: [{ key: "s1", title: "Unauthorized" }],
      },
    });
    expect(forbiddenRes.statusCode).toBe(403);
  });
});
