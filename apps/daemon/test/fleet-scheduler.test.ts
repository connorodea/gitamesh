import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createInMemorySqliteStorage,
  type SqliteStorageAdapter,
} from "@gitamesh/storage-sqlite";
import { GitameshClient } from "../../../packages/sdk-typescript/src/index.js";
import { runCli } from "../../../packages/cli/src/cli.js";
import { DaemonClient } from "../../../packages/mcp-server/src/internal-client.js";
import { handlePlanTaskAssignments } from "../../../packages/mcp-server/src/tools/collab.js";
import { buildServer, type BuiltServer } from "../src/server.js";
import { mintToken, SCOPES } from "../src/auth.js";

describe("Capability-Aware Fleet Router & Auto-Assignment Planner (POST /v1/tasks/plan-assignments)", () => {
  let storage: SqliteStorageAdapter;
  let built: BuiltServer;
  let adminToken: string;

  beforeEach(async () => {
    storage = createInMemorySqliteStorage();
    built = buildServer({ storage, logger: false });
    await built.app.ready();
    adminToken = mintToken(storage, [...SCOPES]).rawToken;

    storage.saveRepository({
      repository_id: "repo_sched_1",
      namespace_id: "default",
      display_name: "sched-repo",
      git_common_dir: "/tmp/sched-repo/.git",
      default_branch: "main",
      created_at: storage.now(),
      metadata: {},
    });
  });

  afterEach(async () => {
    await built.app.close();
    storage.close();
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

  it("prefers specialist agents, incorporates online Device capabilities, respects max_concurrent_per_agent, explains unassigned tasks, and atomically applies claims", async () => {
    const sdk = new GitameshClient({
      baseUrl: "http://127.0.0.1:8787",
      token: adminToken,
      fetchImpl: makeFetch(adminToken),
    });

    // Agent 1: Specialist with ["code"] ONLY
    const specReg = await sdk.registerAgent({
      displayName: "Specialist Coder",
      runtime: "codex",
      capabilities: ["code"],
    });
    const specialistId = specReg.agent.agent_id;

    // Agent 2: Generalist with ["code", "security"] + attached GPU device ["cuda-gpu"]
    const genReg = await sdk.registerAgent({
      displayName: "Generalist + GPU Host",
      runtime: "claude-code",
      capabilities: ["code", "security"],
    });
    const generalistId = genReg.agent.agent_id;
    await sdk.registerDevice({
      hostname: "gpu-box-01",
      displayName: "RTX Workstation",
      agentId: generalistId,
      capabilities: ["cuda-gpu"],
    });

    // Task A (P90, requires ["code"]): should route to Specialist (preserving Generalist for GPU/security!)
    const tCode = await sdk.createTask({
      repositoryId: "repo_sched_1",
      title: "Standard TypeScript feature",
      priority: 90,
      requiredCapabilities: ["code"],
    });

    // Task B (P80, requires ["code", "cuda-gpu"]): only Generalist + attached GPU device qualifies!
    const tGpu = await sdk.createTask({
      repositoryId: "repo_sched_1",
      title: "CUDA benchmark kernel",
      priority: 80,
      requiredCapabilities: ["code", "cuda-gpu"],
    });

    // Task C (P70, requires ["ios-simulator"]): no agent has ios-simulator -> unassigned("no_capable_agent")
    const tIos = await sdk.createTask({
      repositoryId: "repo_sched_1",
      title: "iOS UI test",
      priority: 70,
      requiredCapabilities: ["ios-simulator"],
    });

    // Task D (P60, requires ["code"]): both Specialist and Generalist already at load=1 -> unassigned("all_capable_agents_at_capacity")
    const tOverflow = await sdk.createTask({
      repositoryId: "repo_sched_1",
      title: "Second TypeScript task",
      priority: 60,
      requiredCapabilities: ["code"],
    });

    // 1. Dry-run preview via SDK
    const preview = await sdk.planTaskAssignments({
      repositoryId: "repo_sched_1",
      maxConcurrentPerAgent: 1,
      dryRun: true,
    });
    expect(preview.dry_run).toBe(true);
    expect(preview.assignments).toHaveLength(2);
    expect(preview.assignments[0]).toMatchObject({
      task_id: tCode.task.task_id,
      agent_id: specialistId,
      applied: false,
      attempt_id: null,
    });
    expect(preview.assignments[1]).toMatchObject({
      task_id: tGpu.task.task_id,
      agent_id: generalistId,
      applied: false,
      attempt_id: null,
    });

    expect(preview.unassigned).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          task_id: tIos.task.task_id,
          reason: "no_capable_agent",
          missing_capabilities: ["ios-simulator"],
        }),
        expect.objectContaining({
          task_id: tOverflow.task.task_id,
          reason: "all_capable_agents_at_capacity",
        }),
      ]),
    );

    // Dry-run mutated nothing
    expect(storage.listActiveAttempts()).toHaveLength(0);

    // 2. Apply via MCP (`dryRun: false`)
    const mcpClient = new DaemonClient({
      baseUrl: "http://127.0.0.1:8787",
      token: adminToken,
      fetchImpl: makeFetch(adminToken),
    });
    const applied = await handlePlanTaskAssignments(
      {
        repositoryId: "repo_sched_1",
        maxConcurrentPerAgent: 1,
        limit: 50,
        dryRun: false,
      },
      mcpClient,
    );
    expect(applied).toMatchObject({ ok: true, dry_run: false });
    const appliedAssignments = (applied as { assignments: Array<{ attempt_id: string | null }> })
      .assignments;
    expect(appliedAssignments).toHaveLength(2);
    expect(appliedAssignments[0]!.attempt_id).toBeTruthy();
    expect(appliedAssignments[1]!.attempt_id).toBeTruthy();
    expect(storage.listActiveAttempts()).toHaveLength(2);

    // 3. CLI `--max-concurrent 2 --apply` claims tOverflow too!
    const logs: string[] = [];
    const cliExit = await runCli(
      [
        "node",
        "gitamesh",
        "task",
        "assign-plan",
        "--repository-id",
        "repo_sched_1",
        "--max-concurrent",
        "2",
        "--apply",
      ],
      {
        cwd: "/tmp",
        env: { GITAMESH_URL: "http://127.0.0.1:8787", GITAMESH_TOKEN: adminToken },
        fetchImpl: makeFetch(adminToken),
        sink: { log: (m) => logs.push(m), error: () => {} },
      },
    );
    expect(cliExit).toBe(0);
    expect(logs[0]).toContain("APPLIED");
    expect(storage.listActiveAttempts()).toHaveLength(3);

    // 4. Verify Prometheus /metrics exposes fleet agent, workflow, lock, and eval gauges
    const metricsRes = await built.app.inject({
      method: "GET",
      url: "/metrics",
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(metricsRes.statusCode).toBe(200);
    expect(metricsRes.body).toContain('gitamesh_agents_total{status="registered",runtime="claude-code"} 1');
    expect(metricsRes.body).toContain('gitamesh_agents_total{status="registered",runtime="codex"} 1');
    expect(metricsRes.body).toContain("gitamesh_active_locks_total 0");
    expect(metricsRes.body).toContain("gitamesh_eval_experiments_total 0");
  });
});
