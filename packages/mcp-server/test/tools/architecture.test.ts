import { describe, expect, it } from "vitest";
import { createMcpServer } from "../../src/server.js";
import { DaemonClient } from "../../src/internal-client.js";
import { readArchitecture } from "../../src/tools/architecture.js";

const SNAP_ID = "a".repeat(64);
const FINDING_ID = "b".repeat(64);
const REV = "c".repeat(40);

const sampleView = {
  ok: true,
  repository_id: "repo_aside",
  current_snapshot: SNAP_ID,
  verified_baseline: SNAP_ID,
  snapshots: [
    {
      snapshot_id: SNAP_ID,
      execution: { repository_id: "repo_aside", revision: REV, task_id: "task_1", execution_id: "att_1", attempt_id: "att_1" },
      components: [
        { component_id: "app/src", paths: ["app/src/a.ts", "app/src/b.ts", "app/src/shared.ts"] },
        { component_id: "scripts/smoke", paths: ["scripts/smoke.cjs"] },
      ],
      dependencies: [
        { from: "app/src/a.ts", to: "app/src/shared.ts", line: 1, kind: "import" },
        { from: "app/src/b.ts", to: "app/src/shared.ts", line: 1, kind: "import" },
      ],
    },
  ],
  findings: [{ finding: { finding_id: FINDING_ID, rule_id: "vite-ephemeral-strict-port" }, snapshot_id: SNAP_ID, state: "detected" }],
  contracts: [],
  receipts: [{ receipt_id: "d".repeat(64), execution: { attempt_id: "att_2" }, input_snapshot: SNAP_ID, candidate_snapshot: SNAP_ID }],
  semantic_conflicts: [{ left: "t1", right: "t2", shared: ["app/src/shared.ts"], advisory: true }],
  invalidated: [],
};

describe("MCP architecture tools", () => {
  it("registers all 8 read and write tools with strict readOnlyHint separation", () => {
    const server = createMcpServer({ daemonUrl: "http://127.0.0.1:8787", token: null, tokenSource: "none" });
    const tools = (server as unknown as { _registeredTools: Record<string, { annotations?: { readOnlyHint?: boolean } }> })._registeredTools;

    const readTools = [
      "gitamesh_get_architecture",
      "gitamesh_component_dependencies",
      "gitamesh_architecture_findings",
      "gitamesh_architecture_affected_components",
      "gitamesh_architecture_evidence",
      "gitamesh_architecture_lineage",
    ];
    const writeTools = [
      "gitamesh_architecture_request_analysis",
      "gitamesh_architecture_propose_remediation",
    ];

    for (const name of readTools) {
      expect(tools[name]).toBeDefined();
      expect(tools[name]?.annotations?.readOnlyHint).toBe(true);
    }
    for (const name of writeTools) {
      expect(tools[name]).toBeDefined();
      expect(tools[name]?.annotations?.readOnlyHint).toBe(false);
    }
  });

  it("computes affected components, dependencies, findings, evidence, and lineage read-only", async () => {
    const calls: string[] = [];
    const client = new DaemonClient({
      baseUrl: "http://127.0.0.1:8787",
      token: "tok",
      fetchImpl: async (url, init) => {
        calls.push(`${init?.method ?? "GET"} ${new URL(String(url)).pathname}`);
        return new Response(JSON.stringify(sampleView), { status: 200, headers: { "content-type": "application/json" } });
      },
    });

    const affected = await readArchitecture(client, { repositoryId: "repo_aside", paths: ["app/src/shared.ts"] }, "affected");
    expect(affected.ok).toBe(true);
    expect(affected.data).toEqual({
      paths: ["app/src/a.ts", "app/src/b.ts", "app/src/shared.ts"],
      components: [{ component_id: "app/src", paths: ["app/src/a.ts", "app/src/b.ts", "app/src/shared.ts"] }],
      shared_dependencies: ["app/src/shared.ts"],
      advisory_conflicts: [{ left: "t1", right: "t2", shared: ["app/src/shared.ts"], advisory: true }],
      advisory: true,
    });

    const lineage = await readArchitecture(client, { repositoryId: "repo_aside", paths: [] }, "lineage");
    expect(lineage.ok).toBe(true);
    expect((lineage.data as any).snapshots).toHaveLength(1);
    expect((lineage.data as any).receipts).toHaveLength(1);
    expect(calls).toEqual(["GET /v1/architecture/repo_aside", "GET /v1/architecture/repo_aside"]);
  });

  it("routes state-changing MCP writes to the daemon request and propose endpoints", async () => {
    const requests: { method: string; path: string; body: unknown }[] = [];
    const client = new DaemonClient({
      baseUrl: "http://127.0.0.1:8787",
      token: "tok",
      fetchImpl: async (url, init) => {
        requests.push({
          method: init?.method ?? "GET",
          path: new URL(String(url)).pathname,
          body: init?.body ? JSON.parse(String(init.body)) : undefined,
        });
        return new Response(JSON.stringify({ ok: true, result: { accepted: true } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    });

    const reqRes = await client.architectureWrite("repo_aside", "request", {
      revision: REV,
      configuration_digest: SNAP_ID,
      key: "mcp-req-1",
    });
    expect(reqRes.ok).toBe(true);

    const propRes = await client.architectureWrite("repo_aside", "propose", {
      holder: { task_id: "task_1", attempt_id: "att_1", fencing_token: 4 },
      snapshot_id: SNAP_ID,
      finding_id: FINDING_ID,
    });
    expect(propRes.ok).toBe(true);

    expect(requests).toEqual([
      {
        method: "POST",
        path: "/v1/architecture/repo_aside/request",
        body: { revision: REV, configuration_digest: SNAP_ID, key: "mcp-req-1" },
      },
      {
        method: "POST",
        path: "/v1/architecture/repo_aside/propose",
        body: {
          holder: { task_id: "task_1", attempt_id: "att_1", fencing_token: 4 },
          snapshot_id: SNAP_ID,
          finding_id: FINDING_ID,
        },
      },
    ]);
  });
});
