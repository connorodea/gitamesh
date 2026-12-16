import { expect, it } from "vitest";
import { createInMemorySqliteStorage } from "@gitamesh/storage-sqlite";
import { ARCHITECTURE, type ArchitectureFacts } from "@gitamesh/protocol";
import { buildServer } from "../src/server.js";
import { mintToken } from "../src/auth.js";
import { runCli } from "../../../packages/cli/src/cli.js";
import { createMcpServer } from "../../../packages/mcp-server/src/server.js";
import { registerArchitecture } from "../src/architecture/routes.js";

it("runs the CLI, separates MCP capabilities and refuses unauthorized requests", async () => {
  const storage = createInMemorySqliteStorage();
  const built = buildServer({ storage, logger: false });
  const admin = mintToken(storage, ["admin"]).rawToken;
  const reader = mintToken(storage, ["task:read", "events:read", "repository:read"]).rawToken;
  storage.saveRepository({
    repository_id: "r",
    namespace_id: "default",
    display_name: "demo",
    git_common_dir: "/fixture",
    default_branch: "main",
    created_at: storage.now(),
    metadata: {},
  });
  registerArchitecture(
    built.app,
    storage,
    built.broadcaster,
    {
      schema: ARCHITECTURE,
      revision: () => "a".repeat(40),
      changes: () => [],
      analyze: async () => {
        throw Error("dry-run executed");
      },
    },
    ["r"],
  );
  const url = await built.app.listen({ host: "127.0.0.1", port: 0 });
  try {
    async function cli(args: string[], token = admin) {
      const logs: string[] = [];
      const code = await runCli(["node", "gitamesh", "engineering", "architecture", ...args, "--json"], {
        cwd: process.cwd(),
        env: { GITAMESH_DAEMON_URL: url, GITAMESH_TOKEN: token },
        sink: { log: (x) => logs.push(x), error: (x) => logs.push(x) },
      });
      return { code, ...JSON.parse(logs.join("")) };
    }

    expect(await cli(["analyze", "--repo", "demo", "--dry-run"])).toMatchObject({
      code: 0,
      ok: true,
      result: { mutations: 0 },
    });
    expect(await cli(["analyze", "--all", "--dry-run"])).toMatchObject({
      code: 0,
      ok: true,
      result: [{ repo: "r" }],
    });
    expect(await cli(["status", "--repo", "demo"], reader)).toMatchObject({ code: 0, ok: true });
    expect(await cli(["discover", "--repo", "demo"], reader)).toMatchObject({ code: 0, ok: true });
    expect(await cli(["doctor"], reader)).toMatchObject({ code: 0, ok: true, result: { providerConfigured: true } });
    expect(await cli(["open", "--repo", "demo"], reader)).toMatchObject({ code: 0, ok: true });
    expect(await cli(["analyze", "--repo", "demo"], reader)).toMatchObject({ code: 2, ok: false });
    expect(await cli(["analyze", "--repo", "missing"])).toMatchObject({ code: 2, ok: false });

    const mcp = createMcpServer({ daemonUrl: url, token: reader, tokenSource: "none" });
    const tools = (mcp as unknown as { _registeredTools: Record<string, { annotations?: { readOnlyHint?: boolean }; handler: (input: Record<string, unknown>, extra: { signal: AbortSignal }) => Promise<{ structuredContent: Record<string, unknown> }> }> })._registeredTools;

    for (const name of ["get", "dependencies", "findings", "affected", "evidence", "lineage"]) {
      expect(tools["gitamesh_architecture_" + name]?.annotations?.readOnlyHint).toBe(true);
    }
    for (const name of ["analyze", "propose"]) {
      expect(tools["gitamesh_architecture_" + name]?.annotations?.readOnlyHint).toBe(false);
    }

    const call = (name: string) =>
      tools["gitamesh_architecture_" + name]!.handler(
        { repo: "demo" },
        { signal: new AbortController().signal },
      );

    expect((await call("get")).structuredContent.ok).toBe(true);
    expect((await call("analyze")).structuredContent.ok).toBe(false);
    expect(storage.listTasks()).toHaveLength(0);
  } finally {
    await built.app.close();
    storage.close();
  }
});

it("executes end-to-end architecture workflow across CLI and MCP with cancellation and event replay safety", async () => {
  const storage = createInMemorySqliteStorage();
  const built = buildServer({ storage, logger: false });
  const admin = mintToken(storage, ["admin"]).rawToken;

  storage.saveRepository({
    repository_id: "r",
    namespace_id: "default",
    display_name: "demo",
    git_common_dir: "/fixture",
    default_branch: "main",
    created_at: storage.now(),
    metadata: {},
  });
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

  let currentRev = "a".repeat(40);
  const facts: ArchitectureFacts = {
    analyzer: "fixture/1",
    configDigest: "b".repeat(64),
    evidenceDigest: "c".repeat(64),
    files: { "src/a.ts": "A", "src/b.ts": "B", "src/db.ts": "DB" },
    edges: [{ from: "A", to: "DB" }, { from: "B", to: "DB" }],
    findings: [{
      id: "F-1",
      code: "arch/cycle",
      severity: "warning",
      paths: ["src/a.ts"],
      components: ["A"],
      evidenceDigest: "d".repeat(64),
    }],
  };

  registerArchitecture(
    built.app,
    storage,
    built.broadcaster,
    {
      schema: ARCHITECTURE,
      revision: () => currentRev,
      changes: () => ["src/a.ts"],
      analyze: async () => facts,
    },
    ["r"],
  );

  const url = await built.app.listen({ host: "127.0.0.1", port: 0 });
  try {
    async function cli(args: string[]) {
      const logs: string[] = [];
      const code = await runCli(["node", "gitamesh", "engineering", "architecture", ...args, "--json"], {
        cwd: process.cwd(),
        env: { GITAMESH_DAEMON_URL: url, GITAMESH_TOKEN: admin },
        sink: { log: (x) => logs.push(x), error: (x) => logs.push(x) },
      });
      return { code, ...JSON.parse(logs.join("")) };
    }

    const analyzed = await cli(["analyze", "--repo", "demo", "--agent-id", "alice", "--workspace-session-id", "ws-1"]);
    expect(analyzed).toMatchObject({ code: 0, ok: true });
    const snapshotDigest = analyzed.result.snapshot.artifactDigest as string;

    const findings = await cli(["findings", "--repo", "demo"]);
    expect(findings).toMatchObject({ code: 0, ok: true, result: { findings: [{ id: "F-1" }] } });

    const mcp = createMcpServer({ daemonUrl: url, token: admin, tokenSource: "none" });
    const tools = (mcp as unknown as { _registeredTools: Record<string, { handler: (input: Record<string, unknown>, extra: { signal: AbortSignal }) => Promise<{ structuredContent: Record<string, unknown> }> }> })._registeredTools;

    const affected = await tools.gitamesh_architecture_affected!.handler(
      { repo: "demo", paths: ["src/a.ts", "src/b.ts"] },
      { signal: new AbortController().signal },
    );
    expect(affected.structuredContent).toMatchObject({ ok: true, result: { shared: ["DB"], advisory: true } });

    const proposed = await tools.gitamesh_architecture_propose!.handler(
      { repo: "demo", findingId: "F-1", snapshot: snapshotDigest, agentId: "alice", workspaceSessionId: "ws-1" },
      { signal: new AbortController().signal },
    );
    expect(proposed.structuredContent).toMatchObject({ ok: true, result: { replayed: false } });

    const contracts = await cli(["contracts", "--repo", "demo"]);
    expect(contracts.result.proposals).toHaveLength(1);

    // Self-verification via CLI must be refused; independent verifier succeeds.
    expect(await cli(["verify", "--repo", "demo", "--agent-id", "alice", "--workspace-session-id", "ws-1"]))
      .toMatchObject({ code: 2, ok: false });
    const verified = await cli(["verify", "--repo", "demo", "--agent-id", "bob", "--workspace-session-id", "ws-2"]);
    expect(verified).toMatchObject({ code: 0, ok: true, result: { receipt: { verdict: "verified" } } });

    const lineage = await tools.gitamesh_architecture_lineage!.handler(
      { repo: "demo", snapshot: snapshotDigest },
      { signal: new AbortController().signal },
    );
    expect(lineage.structuredContent).toMatchObject({
      ok: true,
      result: { repositoryId: "r", revision: currentRev },
    });

    const diff = await cli(["diff", "--repo", "demo"]);
    expect(diff).toMatchObject({ code: 0, ok: true });

    // Cancelled MCP call returns structured ok:false error rather than throwing.
    const ac = new AbortController();
    ac.abort();
    const cancelled = await tools.gitamesh_architecture_get!.handler({ repo: "demo" }, { signal: ac.signal });
    expect(cancelled.structuredContent.ok).toBe(false);

    // Reconcile marks prior snapshots stale after revision moves.
    currentRev = "f".repeat(40);
    const reconciled = await cli(["reconcile", "--repo", "demo", "--agent-id", "alice", "--workspace-session-id", "ws-1"]);
    expect(reconciled).toMatchObject({ code: 0, ok: true });
    expect(reconciled.result.invalidated.length).toBeGreaterThanOrEqual(1);
  } finally {
    await built.app.close();
    storage.close();
  }
});
