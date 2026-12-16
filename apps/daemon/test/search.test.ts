import { describe, expect, it } from "vitest";

import { createInMemorySqliteStorage } from "@gitamesh/storage-sqlite";
import { GitameshClient } from "../../../packages/sdk-typescript/src/index.js";
import { runCli } from "../../../packages/cli/src/cli.js";
import { DaemonClient } from "../../../packages/mcp-server/src/internal-client.js";
import { handleSearchMesh } from "../../../packages/mcp-server/src/tools/collab.js";
import { mintToken, SCOPES } from "../src/auth.js";
import { buildServer } from "../src/server.js";

function createInjectFetch(
  app: Awaited<ReturnType<typeof buildServer>>["app"],
  fallbackToken?: string,
) {
  return async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const urlStr =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const u = new URL(urlStr);
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries((init?.headers ?? {}) as Record<string, string>)) {
      headers[k.toLowerCase()] = String(v);
    }
    if (!headers.authorization && fallbackToken) {
      headers.authorization = `Bearer ${fallbackToken}`;
    }
    const res = await app.inject({
      method: (init?.method ?? "GET") as "GET" | "POST" | "PATCH" | "DELETE",
      url: u.pathname + u.search,
      headers,
      payload: typeof init?.body === "string" ? init.body : undefined,
    });
    return new Response(res.body, {
      status: res.statusCode,
      headers: {
        "content-type": String(res.headers["content-type"] ?? "application/json"),
      },
    });
  };
}

describe("Unified cross-mesh search engine (GET /v1/search)", () => {
  it("ranks hits across tasks, notes, messages, and traces while honoring redaction and tenant isolation", async () => {
    const storage = createInMemorySqliteStorage();
    const adminToken = mintToken(storage, [...SCOPES]).rawToken;
    const tenantBToken = mintToken(
      storage,
      SCOPES.filter((s) => s !== "admin"),
      { namespaces: ["tenant_b"] },
    ).rawToken;

    const server = await buildServer({ storage, logger: false });
    const adminFetch = createInjectFetch(server.app, adminToken);
    const tenantBFetch = createInjectFetch(server.app, tenantBToken);

    const sdk = new GitameshClient({
      baseUrl: "http://gitamesh.test",
      token: adminToken,
      fetchImpl: adminFetch,
    });
    const tenantBSdk = new GitameshClient({
      baseUrl: "http://gitamesh.test",
      token: tenantBToken,
      fetchImpl: tenantBFetch,
    });
    const mcpClient = new DaemonClient({
      baseUrl: "http://gitamesh.test",
      token: adminToken,
      fetchImpl: adminFetch,
    });

    await sdk.registerRepository({
      repositoryId: "repo_alpha",
      namespaceId: "default",
      displayName: "repo-alpha",
      gitCommonDir: "/tmp/repo-alpha/.git",
      defaultBranch: "main",
    });

    const a1 = await sdk.registerAgent({
      displayName: "claude-search-lead",
      runtime: "claude-code",
    });
    const a2 = await sdk.registerAgent({
      displayName: "agy-search-worker",
      runtime: "antigravity",
    });

    const createdTask = await sdk.createTask({
      workflowId: "wf_search",
      repositoryId: "repo_alpha",
      title: "Harden fencing quorum invariant",
      description: "Verify monotonic fencing token on PostgreSQL failover",
    });

    await sdk.addTaskNote(createdTask.task.task_id, {
      agentId: a2.agent.agent_id,
      body: "Confirmed fencing quorum invariant holds across 100 seeds.",
    });

    const normalMsg = await sdk.sendMessage({
      from: a1.agent.agent_id,
      to: a2.agent.agent_id,
      repositoryId: "repo_alpha",
      body: "Please audit the fencing quorum edge case before merge.",
    });

    const secretMsg = await sdk.sendMessage({
      from: a1.agent.agent_id,
      to: a2.agent.agent_id,
      repositoryId: "repo_alpha",
      body: "fencing quorum ultra-secret-token-xyz",
    });
    await server.app.inject({
      method: "POST",
      url: `/v1/messages/${secretMsg.message.message_id}/redact`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { reason: "contained test secret" },
    });

    await sdk.startTrace({
      namespace_id: "default",
      repository_id: "repo_alpha",
      agent_id: a2.agent.agent_id,
      name: "fencing quorum verification trace",
      input: "run differential parity check",
    });

    const allHits = await sdk.searchMesh({ q: "fencing quorum" });
    expect(allHits.total_matches).toBe(4); // task + note + normalMsg + trace (redacted message excluded!)
    expect(allHits.counts_by_type).toEqual({
      tasks: 1,
      notes: 1,
      messages: 1,
      traces: 1,
      relay_memories: 0,
      relay_sessions: 0,
    });
    expect(allHits.hits.map((h) => h.entity_id)).not.toContain(secretMsg.message.message_id);
    expect(allHits.hits.map((h) => h.entity_id)).toContain(normalMsg.message.message_id);

    // Filter to specific entity types via MCP
    const mcpFiltered = await handleSearchMesh(
      { q: "fencing", types: ["tasks", "traces"] },
      mcpClient,
    );
    expect(mcpFiltered).toMatchObject({
      ok: true,
      total_matches: 2,
    });

    // Tenant B sees zero hits from default namespace
    const tenantBHits = await tenantBSdk.searchMesh({ q: "fencing quorum" });
    expect(tenantBHits.total_matches).toBe(0);
    expect(tenantBHits.hits).toHaveLength(0);

    // CLI search output
    const cliLogs: string[] = [];
    const code = await runCli(["node", "gitamesh", "search", "fencing quorum"], {
      cwd: "/tmp",
      env: { GITAMESH_URL: "http://gitamesh.test", GITAMESH_TOKEN: adminToken },
      fetchImpl: adminFetch,
      sink: { log: (m) => cliLogs.push(m), error: () => {} },
    });
    expect(code).toBe(0);
    expect(cliLogs[0]).toContain('4 match(es) for "fencing quorum"');

    // Federated LoopMem memories and virtual SSH sessions are also indexed in unified search
    await sdk.syncRelayFederation({
      memories: [
        {
          memory_id: "mem_fencing_quorum_1",
          key: "fencing.quorum.runbook",
          content: "Fencing quorum recovery playbook for edge nodes",
          tags: ["fencing", "quorum"],
          source_node_id: "node_eu_west",
        },
      ],
    });
    await sdk.execRelayCommand({
      session_id: "rsess_fencing_quorum_1",
      target_agent: `mesh://local/${a2.agent.agent_id}`,
      command: "status fencing quorum",
      operator: a1.agent.agent_id,
    });

    const withRelayHits = await sdk.searchMesh({ q: "fencing quorum" });
    expect(withRelayHits.total_matches).toBe(6);
    expect(withRelayHits.counts_by_type).toEqual({
      tasks: 1,
      notes: 1,
      messages: 1,
      traces: 1,
      relay_memories: 1,
      relay_sessions: 1,
    });

    await server.app.close();
    storage.close();
  });
});
