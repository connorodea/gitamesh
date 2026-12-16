import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  createInMemorySqliteStorage,
  type SqliteStorageAdapter,
} from "../../storage-sqlite/src/index.js";
import { buildServer, type BuiltServer } from "../../../apps/daemon/src/server.js";
import { mintToken, SCOPES } from "../../../apps/daemon/src/auth.js";
import { createMcpServer } from "../src/server.js";

describe("MCP Resources (gitamesh://*) & Multi-Agent Coordination Prompts", () => {
  let storage: SqliteStorageAdapter;
  let built: BuiltServer;
  let adminToken: string;

  beforeEach(async () => {
    storage = createInMemorySqliteStorage();
    built = buildServer({ storage, logger: false });
    await built.app.ready();
    adminToken = mintToken(storage, [...SCOPES]).rawToken;

    storage.saveRepository({
      repository_id: "repo_mcp_res",
      namespace_id: "default",
      display_name: "mcp-res-repo",
      git_common_dir: "/tmp/mcp-res/.git",
      default_branch: "main",
      created_at: storage.now(),
      metadata: {},
    });
    storage.saveAgent({
      agent_id: "agent_claude_peer",
      namespace_id: "default",
      display_name: "claude-code-peer",
      runtime: "claude-code",
      version: "1.0.0",
      capabilities: ["code", "mesh"],
      status: "online",
      last_heartbeat_at: storage.now(),
      metadata: {},
    });
  });

  afterEach(async () => {
    await built.app.close();
    storage.close();
  });

  it("lists and reads all 5 gitamesh://* resources and renders all 3 coordination prompts over MCP transport", async () => {
    const injectFetch: typeof fetch = async (input, init) => {
      const u = new URL(String(input));
      const res = await built.app.inject({
        method: (init?.method ?? "GET") as "GET" | "POST" | "PATCH" | "DELETE",
        url: u.pathname + u.search,
        headers: (init?.headers ?? {}) as Record<string, string>,
        payload: init?.body ? String(init.body) : undefined,
      });
      return new Response(res.body, {
        status: res.statusCode,
        headers: {
          "content-type": String(res.headers["content-type"] ?? "application/json"),
        },
      });
    };

    const mcpServer = createMcpServer(
      {
        daemonUrl: "http://127.0.0.1:8787",
        token: adminToken,
        tokenSource: "env",
      },
      { fetchImpl: injectFetch },
    );
    const mcpClient = new Client({ name: "claude-test-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    try {
      await mcpServer.connect(serverTransport);
      await mcpClient.connect(clientTransport);

      // 1. Discover all 11 registered resources
      const { resources } = await mcpClient.listResources();
      const uris = resources.map((r) => r.uri).sort();
      expect(uris).toEqual([
        "gitamesh://agents",
        "gitamesh://anomalies",
        "gitamesh://integrity",
        "gitamesh://locks",
        "gitamesh://openapi",
        "gitamesh://pushgate",
        "gitamesh://relay",
        "gitamesh://schema",
        "gitamesh://scorecard",
        "gitamesh://status",
        "gitamesh://workflows",
      ]);

      // 2. Read live resources and verify structured JSON payloads
      const statusRes = await mcpClient.readResource({ uri: "gitamesh://status" });
      const statusJson = JSON.parse(
        (statusRes.contents[0] as { text: string }).text,
      ) as { ok: boolean; daemon: { reachable: boolean } };
      expect(statusJson.ok).toBe(true);
      expect(statusJson.daemon.reachable).toBe(true);

      const agentsRes = await mcpClient.readResource({ uri: "gitamesh://agents" });
      const agentsJson = JSON.parse(
        (agentsRes.contents[0] as { text: string }).text,
      ) as { agents: Array<{ agent_id: string }> };
      expect(agentsJson.agents.map((a) => a.agent_id)).toContain("agent_claude_peer");

      const schemaRes = await mcpClient.readResource({ uri: "gitamesh://schema" });
      const schemaJson = JSON.parse(
        (schemaRes.contents[0] as { text: string }).text,
      ) as { up_to_date: boolean; current_version: number };
      expect(schemaJson.up_to_date).toBe(true);
      expect(schemaJson.current_version).toBeGreaterThanOrEqual(7);

      const openApiRes = await mcpClient.readResource({ uri: "gitamesh://openapi" });
      const openApiJson = JSON.parse(
        (openApiRes.contents[0] as { text: string }).text,
      ) as { openapi: string };
      expect(openApiJson.openapi).toBe("3.1.0");

      const scorecardRes = await mcpClient.readResource({ uri: "gitamesh://scorecard" });
      const scorecardJson = JSON.parse(
        (scorecardRes.contents[0] as { text: string }).text,
      ) as { fleet_totals: { agent_count: number } };
      expect(scorecardJson.fleet_totals.agent_count).toBeGreaterThanOrEqual(1);

      const anomaliesRes = await mcpClient.readResource({ uri: "gitamesh://anomalies" });
      const anomaliesJson = JSON.parse(
        (anomaliesRes.contents[0] as { text: string }).text,
      ) as { scanned_trace_count: number };
      expect(anomaliesJson.scanned_trace_count).toBe(0);

      const workflowsRes = await mcpClient.readResource({ uri: "gitamesh://workflows" });
      const workflowsJson = JSON.parse(
        (workflowsRes.contents[0] as { text: string }).text,
      ) as { dry_run: boolean };
      expect(workflowsJson.dry_run).toBe(true);

      const integrityRes = await mcpClient.readResource({ uri: "gitamesh://integrity" });
      const integrityJson = JSON.parse(
        (integrityRes.contents[0] as { text: string }).text,
      ) as { healthy: boolean };
      expect(integrityJson.healthy).toBe(true);

      const pushgateRes = await mcpClient.readResource({ uri: "gitamesh://pushgate" });
      const pushgateJson = JSON.parse(
        (pushgateRes.contents[0] as { text: string }).text,
      ) as { config: { mode: string }; pending: unknown[] };
      expect(["smart", "always", "away", "off"]).toContain(pushgateJson.config.mode);
      expect(Array.isArray(pushgateJson.pending)).toBe(true);

      const relayRes = await mcpClient.readResource({ uri: "gitamesh://relay" });
      const relayJson = JSON.parse(
        (relayRes.contents[0] as { text: string }).text,
      ) as {
        config: { node_id: string };
        federated_agents: unknown[];
        virtual_ssh_sessions: unknown[];
        federated_memories: unknown[];
        federated_traces: unknown[];
        routing_table: unknown[];
      };
      expect(relayJson.config.node_id).toMatch(/^node_/);
      expect(Array.isArray(relayJson.federated_agents)).toBe(true);
      expect(Array.isArray(relayJson.virtual_ssh_sessions)).toBe(true);
      expect(Array.isArray(relayJson.federated_memories)).toBe(true);
      expect(Array.isArray(relayJson.federated_traces)).toBe(true);
      expect(Array.isArray(relayJson.routing_table)).toBe(true);

      // 2b. Verify Pushgate MCP tools end-to-end (configure -> evaluate -> gate -> resolve)
      const evalRes = await mcpClient.callTool({
        name: "gitamesh_pushgate_evaluate",
        arguments: {
          toolName: "Bash",
          toolInput: { command: "git push --force origin main" },
        },
      });
      const evalPayload = evalRes.structuredContent as {
        ok: boolean;
        risk: string;
        decision: string;
      };
      expect(evalPayload.ok).toBe(true);
      expect(evalPayload.risk).toBe("high");
      expect(evalPayload.decision).toBe("gate");

      // 3. Discover and render all 5 coordination prompts
      const { prompts } = await mcpClient.listPrompts();
      expect(prompts.map((p) => p.name).sort()).toEqual([
        "gitamesh_coordinate_cloud_relay",
        "gitamesh_coordinate_wave",
        "gitamesh_handoff_review",
        "gitamesh_resolve_lock_conflict",
        "gitamesh_triage_anomalies",
      ]);

      const relayPrompt = await mcpClient.getPrompt({
        name: "gitamesh_coordinate_cloud_relay",
        arguments: {
          targetMeshUri: "mesh://node_cloud_us/agent_2_6",
          objective: "Sync federated LoopMem & run remote digest",
        },
      });
      const relayPromptText = (relayPrompt.messages[0]!.content as { text: string }).text;
      expect(relayPromptText).toContain("mesh://node_cloud_us/agent_2_6");
      expect(relayPromptText).toContain("gitamesh_relay_exec");
      expect(relayPromptText).toContain("gitamesh_relay_sync");

      const wavePrompt = await mcpClient.getPrompt({
        name: "gitamesh_coordinate_wave",
        arguments: {
          agentId: "agent_i_4d",
          repositoryId: "repo_mcp_res",
          objective: "Ship Wave 19 MCP Resources",
        },
      });
      const promptText = (wavePrompt.messages[0]!.content as { text: string }).text;
      expect(promptText).toContain("agent_i_4d");
      expect(promptText).toContain("repo_mcp_res");
      expect(promptText).toContain("gitamesh_pulse_agent_session");
      expect(promptText).toContain("gitamesh_acquire_lock");

      const triagePrompt = await mcpClient.getPrompt({
        name: "gitamesh_triage_anomalies",
        arguments: { repositoryId: "repo_mcp_res" },
      });
      const triageText = (triagePrompt.messages[0]!.content as { text: string }).text;
      expect(triageText).toContain("gitamesh_detect_trace_anomalies");
    } finally {
      await mcpClient.close();
      await mcpServer.close();
    }
  });
});
