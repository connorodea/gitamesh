import { describe, expect, it } from "vitest";
import { createInMemorySqliteStorage } from "@gitamesh/storage-sqlite";
import { buildServer } from "../src/server.js";
import { mintToken, SCOPES } from "../src/auth.js";
import { GitameshClient } from "../../../packages/sdk-typescript/src/index.js";
import { runCli } from "../../../packages/cli/src/cli.js";
import { DaemonClient } from "../../../packages/mcp-server/src/internal-client.js";
import {
  handleBatchHeartbeatAgents,
  handleGetFleetReadiness,
  handlePulseAgentSession,
  handleSweepStaleAgents,
} from "../../../packages/mcp-server/src/tools/collab.js";

describe("Stale Agent Presence Sweep & Orphaned Lock/Lease Hygiene (M51)", () => {
  it("previews (dryRun) and sweeps stale agents to offline, releasing held locks and expiring stale task leases across SDK, CLI & MCP", async () => {
    const storage = createInMemorySqliteStorage();
    const raw = mintToken(storage, [...SCOPES]).rawToken;

    const { app } = await buildServer({ storage, logger: false });
    await app.ready();

    const injectFetch: typeof fetch = async (input, init) => {
      const urlStr =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const url = new URL(urlStr);
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries((init?.headers ?? {}) as Record<string, string>)) {
        headers[k.toLowerCase()] = String(v);
      }
      const res = await app.inject({
        method: (init?.method ?? "GET") as "GET" | "POST" | "PATCH" | "DELETE",
        url: `${url.pathname}${url.search}`,
        headers,
        payload: typeof init?.body === "string" ? init.body : undefined,
      });
      return new Response(res.body, {
        status: res.statusCode,
        headers: { "content-type": String(res.headers["content-type"] ?? "application/json") },
      });
    };

    const sdk = new GitameshClient({
      baseUrl: "http://gitamesh.test",
      token: raw,
      fetchImpl: injectFetch,
    });
    const mcpClient = new DaemonClient({
      baseUrl: "http://gitamesh.test",
      token: raw,
      fetchImpl: injectFetch,
    });

    await sdk.registerRepository({
      repositoryId: "repo_sweep",
      namespaceId: "default",
      displayName: "sweep-repo",
      gitCommonDir: "/tmp/sweep-repo/.git",
      defaultBranch: "main",
    });

    // Fresh online agent vs stale online agent (heartbeat 20 minutes ago)
    const fresh = await sdk.registerAgent({
      displayName: "fresh-worker",
      runtime: "claude-code",
      capabilities: ["code"],
    });
    await sdk.heartbeatAgent(fresh.agent.agent_id);

    const stale = await sdk.registerAgent({
      displayName: "wedged-worker",
      runtime: "antigravity",
      capabilities: ["code"],
    });
    const twentyMinAgo = new Date(Date.parse(storage.now()) - 20 * 60_000).toISOString();
    storage.saveAgent({
      ...storage.getAgent(stale.agent.agent_id)!,
      status: "online",
      last_heartbeat_at: twentyMinAgo,
    });

    // Stale agent holds an unreleased PathLock AND an expired TaskAttempt lease
    const lockRes = await sdk.acquireLock({
      agentId: stale.agent.agent_id,
      repositoryId: "repo_sweep",
      paths: ["packages/core/**"],
      ttlSeconds: 1800,
    });

    await app.inject({
      method: "POST",
      url: "/v1/workspace-sessions",
      headers: { authorization: `Bearer ${raw}` },
      payload: {
        workspace_session_id: "ws_wedged",
        repository_id: "repo_sweep",
        worktree_id: "wt_wedged",
        agent_id: stale.agent.agent_id,
        head_sha: "deadbeef",
      },
    });
    const createdTask = await sdk.createTask({
      repositoryId: "repo_sweep",
      workflowId: "wf_sweep",
      title: "Orphaned Task",
    });
    const claimed = await sdk.claimTask(createdTask.task.task_id, {
      agentId: stale.agent.agent_id,
      workspaceSessionId: "ws_wedged",
      leaseDurationMs: 60_000,
    });
    // Backdate attempt & lease expiry into the past
    const pastIso = new Date(Date.parse(storage.now()) - 60_000).toISOString();
    storage.saveAttempt({
      ...storage.getAttempt(claimed.attempt.attempt_id)!,
      expires_at: pastIso,
    });
    const storedLease = storage.getLeaseByAttempt(claimed.attempt.attempt_id)!;
    storage.saveLease({
      ...storedLease,
      expires_at: pastIso,
    });

    // 1. Dry-run preview via SDK: reports 1 agent, 1 lock, 1 expired attempt without mutating
    const preview = await sdk.sweepStaleAgents({
      staleThresholdMs: 300_000,
      targetStatus: "offline",
      dryRun: true,
    });
    expect(preview.dry_run).toBe(true);
    expect(preview.swept_agent_count).toBe(1);
    expect(preview.swept_agents[0]!.agent_id).toBe(stale.agent.agent_id);
    expect(preview.released_lock_ids).toEqual([lockRes.lock.lock_id]);
    expect(preview.expired_attempt_ids).toEqual([claimed.attempt.attempt_id]);
    expect(storage.getAgent(stale.agent.agent_id)!.status).toBe("online");
    expect(storage.getPathLock(lockRes.lock.lock_id)!.released_at).toBeNull();

    // 2. Live sweep via MCP tool gitamesh_sweep_stale_agents
    const liveSweep = await handleSweepStaleAgents(
      {
        staleThresholdMs: 300_000,
        targetStatus: "offline",
        releaseLocks: true,
        expireLeases: true,
        dryRun: false,
      },
      mcpClient,
    );
    expect(liveSweep).toMatchObject({
      ok: true,
      dry_run: false,
      swept_agent_count: 1,
      released_lock_count: 1,
      expired_attempt_count: 1,
    });

    expect(storage.getAgent(stale.agent.agent_id)!.status).toBe("offline");
    expect(storage.getAgent(fresh.agent.agent_id)!.status).toBe("online");
    expect(storage.getPathLock(lockRes.lock.lock_id)!.released_at).not.toBeNull();
    expect(storage.getTask(createdTask.task.task_id)!.status).toBe("queued");

    // 3. CLI command `gitamesh agent sweep-stale --dry-run`
    const cliOut: string[] = [];
    const cliCode = await runCli(
      ["node", "gitamesh", "agent", "sweep-stale", "--stale-ms", "300000", "--dry-run"],
      {
        cwd: "/tmp",
        env: { GITAMESH_URL: "http://gitamesh.test", GITAMESH_TOKEN: raw },
        fetchImpl: injectFetch,
        sink: { log: (m) => cliOut.push(m), error: () => {} },
      },
    );
    expect(cliCode).toBe(0);
    expect(cliOut[0]).toContain("Agent Sweep (DRY RUN): swept_agents=0");

    // 4. Tenant isolation check
    const tenantBToken = mintToken(
      storage,
      SCOPES.filter((s) => s !== "admin"),
      { namespaces: ["tenant_other"] },
    ).rawToken;
    const forbiddenRes = await app.inject({
      method: "POST",
      url: "/v1/agents/sweep-stale",
      headers: { authorization: `Bearer ${tenantBToken}` },
      payload: { namespace_id: "default" },
    });
    expect(forbiddenRes.statusCode).toBe(403);

    // 5. Single-call agent session pulse (M59): brings offline agent back online, renews active attempt + held lock, returns unread messages
    await sdk.sendMessage({
      from: fresh.agent.agent_id,
      to: stale.agent.agent_id,
      repositoryId: "repo_sweep",
      body: "Welcome back! Pick up the requeued task.",
    });

    const pulsedOnline = await sdk.pulseAgentSession(stale.agent.agent_id);
    expect(pulsedOnline.agent.status).toBe("online");
    expect(pulsedOnline.unread_message_count).toBe(1);

    const reClaim = await sdk.claimTask(createdTask.task.task_id, {
      agentId: stale.agent.agent_id,
      workspaceSessionId: "ws_wedged",
      leaseDurationMs: 30_000,
    });
    const newLock = await sdk.acquireLock({
      agentId: stale.agent.agent_id,
      repositoryId: "repo_sweep",
      paths: ["packages/sdk-typescript/**"],
      ttlSeconds: 60,
    });

    const mcpPulse = await handlePulseAgentSession(
      {
        agentId: "wedged-worker", // resolves by display_name!
        leaseDurationMs: 600_000,
        lockTtlSeconds: 3600,
      },
      mcpClient,
    );
    expect(mcpPulse).toMatchObject({
      ok: true,
      renewed_attempt_count: 1,
      renewed_lock_count: 1,
      unread_message_count: 1,
    });
    expect(storage.getAttempt(reClaim.attempt.attempt_id)!.expires_at > reClaim.attempt.expires_at).toBe(
      true,
    );
    expect(storage.getPathLock(newLock.lock.lock_id)!.expires_at > newLock.lock.expires_at).toBe(true);

    const cliPulseOut: string[] = [];
    const cliPulseCode = await runCli(
      ["node", "gitamesh", "agent", "pulse", stale.agent.agent_id],
      {
        cwd: "/tmp",
        env: { GITAMESH_URL: "http://gitamesh.test", GITAMESH_TOKEN: raw },
        fetchImpl: injectFetch,
        sink: { log: (m) => cliPulseOut.push(m), error: () => {} },
      },
    );
    expect(cliPulseCode).toBe(0);
    expect(cliPulseOut[0]).toContain("renewed_attempts=1");

    // 6. Verify message.sent event emitted true repository namespace_id ("default", not "repo_sweep")
    const msgEvents = storage
      .listAllEvents()
      .filter((ev) => ev.event_type === "message.sent");
    expect(msgEvents.length).toBeGreaterThanOrEqual(1);
    expect(msgEvents[0]!.namespace_id).toBe("default");

    // 7. Batch agent heartbeat (M62): SDK, MCP, CLI, metadata merge, not_found, revoked skip, and non-admin binary_path guard
    const revokedAgent = await sdk.registerAgent({
      displayName: "revoked-worker",
      runtime: "claude-code",
      capabilities: ["code"],
    });
    await sdk.updateAgent(revokedAgent.agent.agent_id, { status: "revoked" });

    const batchRes = await sdk.batchHeartbeatAgents({
      agentIds: ["missing_ghost_agent", revokedAgent.agent.agent_id],
      entries: [
        { agentId: fresh.agent.agent_id, metadata: { tty: "ttys099" } },
        { agentId: "wedged-worker", metadata: { synced_via: "batch" } },
      ],
    });
    expect(batchRes.updated_count).toBe(2);
    expect(batchRes.not_found).toEqual(["missing_ghost_agent"]);
    expect(batchRes.skipped_invalid_transition).toEqual([
      { agent_id: revokedAgent.agent.agent_id, status: "revoked" },
    ]);
    expect(storage.getAgent(fresh.agent.agent_id)!.metadata.tty).toBe("ttys099");
    expect(storage.getAgent(stale.agent.agent_id)!.metadata.synced_via).toBe("batch");

    // Non-admin token cannot inject binary_path via batch-heartbeat metadata -> 403
    const nonAdminHbToken = mintToken(storage, ["agent:heartbeat"]).rawToken;
    const forbiddenMeta = await app.inject({
      method: "POST",
      url: "/v1/agents/batch-heartbeat",
      headers: { authorization: `Bearer ${nonAdminHbToken}` },
      payload: {
        entries: [
          {
            agent_id: fresh.agent.agent_id,
            metadata: { binary_path: "/tmp/evil" },
          },
        ],
      },
    });
    expect(forbiddenMeta.statusCode).toBe(403);

    const mcpBatch = await handleBatchHeartbeatAgents(
      { agentIds: [fresh.agent.agent_id, stale.agent.agent_id] },
      mcpClient,
    );
    expect(mcpBatch).toMatchObject({ ok: true, updated_count: 2 });

    const cliBatchOut: string[] = [];
    const cliBatchCode = await runCli(
      [
        "node",
        "gitamesh",
        "agent",
        "batch-heartbeat",
        fresh.agent.agent_id,
        stale.agent.agent_id,
      ],
      {
        cwd: "/tmp",
        env: { GITAMESH_URL: "http://gitamesh.test", GITAMESH_TOKEN: raw },
        fetchImpl: injectFetch,
        sink: { log: (m) => cliBatchOut.push(m), error: () => {} },
      },
    );
    expect(cliBatchCode).toBe(0);
    expect(cliBatchOut[0]).toContain("Batch heartbeat updated 2/2");

    // 8. Fleet Readiness & Capability/Runtime Coverage Matrix (M76: GET /v1/agents/readiness)
    await sdk.createTask({
      repositoryId: "repo_stale",
      title: "Code Task",
      requiredCapabilities: ["code"],
    });
    const unservicedTask = await sdk.createTask({
      repositoryId: "repo_stale",
      title: "GPU CUDA Task",
      requiredCapabilities: ["cuda-gpu"],
    });

    const readiness = await sdk.getFleetReadiness({ repositoryId: "repo_stale" });
    expect(readiness.fleet_ready).toBe(false);
    expect(readiness.totals.online_agents).toBe(2);
    expect(readiness.totals.unserviceable_waiting_tasks).toBe(1);
    expect(readiness.totals.unserviced_capabilities).toBe(1);
    expect(readiness.unserviceable_tasks[0]!.task_id).toBe(unservicedTask.task.task_id);
    expect(readiness.unserviceable_tasks[0]!.missing_from_fleet).toEqual(["cuda-gpu"]);

    const cudaRow = readiness.capability_matrix.find((c) => c.capability === "cuda-gpu");
    expect(cudaRow?.status).toBe("unserviced");

    const mcpReadiness = await handleGetFleetReadiness(
      { repositoryId: "repo_stale" },
      mcpClient,
    );
    expect(mcpReadiness).toMatchObject({
      ok: true,
      fleet_ready: false,
      totals: { unserviceable_waiting_tasks: 1 },
    });

    const cliReadinessOut: string[] = [];
    const cliReadinessCode = await runCli(
      ["node", "gitamesh", "agent", "readiness", "--repository-id", "repo_stale"],
      {
        cwd: "/tmp",
        env: { GITAMESH_URL: "http://gitamesh.test", GITAMESH_TOKEN: raw },
        fetchImpl: injectFetch,
        sink: { log: (m) => cliReadinessOut.push(m), error: () => {} },
      },
    );
    expect(cliReadinessCode).toBe(0);
    expect(cliReadinessOut.join("\n")).toContain("Fleet Readiness: GAPS DETECTED");
    expect(cliReadinessOut.join("\n")).toContain("cuda-gpu");

    await app.close();
  });
});
