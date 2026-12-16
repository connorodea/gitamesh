import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createInMemorySqliteStorage,
  type SqliteStorageAdapter,
} from "@gitamesh/storage-sqlite";
import { GitameshClient } from "../../../packages/sdk-typescript/src/index.js";
import { runCli } from "../../../packages/cli/src/cli.js";
import { buildServer, type BuiltServer } from "../src/server.js";
import { normalizeFastifyPathToOpenApi } from "../src/openapi.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * Scans `apps/daemon/src/openapi.ts` and every route module under
 * `apps/daemon/src/routes/*.ts` for `app.(get|post|patch|delete)("/...", ...)`
 * declarations. Comparing this independent source-level inventory against
 * `GET /openapi.json` guarantees BOTH that every route file is wired in
 * `buildServer()` AND that `GET /openapi.json` documents 100% of routes.
 */
function extractDeclaredSourceOperations(): Set<string> {
  const srcDir = path.resolve(__dirname, "..", "src");
  const routesDir = path.join(srcDir, "routes");
  const files = [
    path.join(srcDir, "openapi.ts"),
    ...readdirSync(routesDir)
      .filter((f) => f.endsWith(".ts"))
      .map((f) => path.join(routesDir, f)),
  ];

  const ops = new Set<string>();
  const callRegex = /\bapp\.(get|post|patch|delete|put)\(\s*["'`]([^"'`]+)["'`]/g;
  for (const file of files) {
    const content = readFileSync(file, "utf8");
    let match: RegExpExecArray | null;
    while ((match = callRegex.exec(content)) !== null) {
      const method = match[1]!.toLowerCase();
      const rawPath = match[2]!;
      const { openApiPath } = normalizeFastifyPathToOpenApi(rawPath);
      ops.add(`${method} ${openApiPath}`);
    }
  }
  return ops;
}

describe("OpenAPI 3.1.0 Specification (GET /openapi.json) & Zero-Drift Route Contract", () => {
  let storage: SqliteStorageAdapter;
  let built: BuiltServer;
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = mkdtempSync(path.join(os.tmpdir(), "gitamesh-openapi-"));
    storage = createInMemorySqliteStorage();
    built = buildServer({ storage, logger: false });
    await built.app.ready();
  });

  afterEach(async () => {
    await built.app.close();
    storage.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("serves a valid OpenAPI 3.1.0 document with all 23 protocol schemas, valid $refs, unique operationIds, and 100% Fastify router parity", async () => {
    // Unauthenticated discovery
    const res = await built.app.inject({
      method: "GET",
      url: "/openapi.json",
    });
    expect(res.statusCode).toBe(200);

    const spec = res.json() as {
      openapi: string;
      info: { title: string; version: string };
      paths: Record<string, Record<string, Record<string, unknown>>>;
      components: {
        securitySchemes: Record<string, unknown>;
        schemas: Record<string, Record<string, unknown>>;
      };
    };

    expect(spec.openapi).toBe("3.1.0");
    expect(spec.info.title).toContain("Gitamesh");
    expect(spec.components.securitySchemes.bearerAuth).toMatchObject({
      type: "http",
      scheme: "bearer",
    });

    const expectedSchemas = [
      "ProblemDetails",
      "EventEnvelope",
      "Task",
      "Agent",
      "Device",
      "Repository",
      "Worktree",
      "WorkspaceSession",
      "Workflow",
      "IntegrationCandidate",
      "ResourceClaim",
      "AgentTrace",
      "TraceSpan",
      "EvalDataset",
      "EvalExperiment",
      "PromptTemplate",
      "GuardrailRule",
      "RedTeamRun",
      "GraphNode",
      "GraphEdge",
      "GraphCheckpoint",
      "WebhookSubscription",
      "WebhookDelivery",
      "PushgateConfig",
      "PushgatePolicyRule",
      "PushgatePendingRequest",
      "PushgateAuditEntry",
      "PushgatePolicyEvaluation",
      "PushgateAnalytics",
      "RelayNodeConfig",
      "RelayPeerNode",
      "RelayFederatedAgent",
      "RelayExposedTool",
      "RelayFrame",
      "RelaySshSpec",
    ];
    for (const schemaName of expectedSchemas) {
      expect(
        spec.components.schemas[schemaName],
        `missing components.schemas.${schemaName}`,
      ).toBeDefined();
    }

    // Zero-drift check against every declared route across apps/daemon/src/routes/*.ts
    const sourceOps = extractDeclaredSourceOperations();
    expect(sourceOps.size).toBeGreaterThanOrEqual(123);

    const specOps = new Set<string>();
    const operationIds = new Set<string>();

    for (const [openApiPath, pathItem] of Object.entries(spec.paths)) {
      const placeholderMatches = [...openApiPath.matchAll(/\{([^}]+)\}/g)].map(
        (m) => m[1]!,
      );
      for (const [method, operation] of Object.entries(pathItem)) {
        specOps.add(`${method} ${openApiPath}`);

        const opId = String(operation.operationId ?? "");
        expect(opId.length).toBeGreaterThan(0);
        expect(operationIds.has(opId), `duplicate operationId ${opId}`).toBe(false);
        operationIds.add(opId);

        // Every {param} in path must have a matching required path parameter
        const params = (operation.parameters ?? []) as Array<{
          name: string;
          in: string;
          required: boolean;
        }>;
        for (const p of placeholderMatches) {
          expect(
            params.some((param) => param.in === "path" && param.name === p && param.required),
            `missing path param "${p}" on ${method.toUpperCase()} ${openApiPath}`,
          ).toBe(true);
        }

        // Every internal $ref in operation JSON must resolve in components.schemas
        const serializedOp = JSON.stringify(operation);
        for (const refMatch of serializedOp.matchAll(
          /#\/components\/schemas\/([A-Za-z0-9_]+)/g,
        )) {
          const refTarget = refMatch[1]!;
          expect(
            spec.components.schemas[refTarget],
            `unresolved $ref #/components/schemas/${refTarget}`,
          ).toBeDefined();
        }
      }
    }

    expect([...specOps].sort()).toEqual([...sourceOps].sort());
    expect(spec.paths["/v1/events/stream"]?.get?.["x-websocket"]).toBe(true);
  });

  it("exports OpenAPI 3.1.0 via SDK getOpenApiSpec() and CLI `gitamesh openapi --out`", async () => {
    const injectFetch: typeof fetch = async (input, init) => {
      const u = new URL(String(input));
      const res = await built.app.inject({
        method: (init?.method ?? "GET") as "GET" | "POST" | "PATCH" | "DELETE",
        url: u.pathname + u.search,
        headers: (init?.headers ?? {}) as Record<string, string>,
      });
      return new Response(res.body, {
        status: res.statusCode,
        headers: {
          "content-type": String(res.headers["content-type"] ?? "application/json"),
        },
      });
    };

    const sdk = new GitameshClient({
      baseUrl: "http://127.0.0.1:8787",
      fetchImpl: injectFetch,
    });
    const sdkSpec = await sdk.getOpenApiSpec();
    expect(sdkSpec.openapi).toBe("3.1.0");
    expect(Object.keys(sdkSpec.paths).length).toBeGreaterThan(50);

    const outPath = path.join(tmpDir, "openapi.json");
    const logs: string[] = [];
    const errors: string[] = [];
    const exitCode = await runCli(["node", "gitamesh", "openapi", "--out", outPath], {
      cwd: tmpDir,
      env: { GITAMESH_URL: "http://127.0.0.1:8787" },
      fetchImpl: injectFetch,
      sink: {
        log: (msg) => logs.push(msg),
        error: (msg) => errors.push(msg),
      },
    });
    expect(exitCode).toBe(0);
    expect(errors).toEqual([]);
    expect(logs[0]).toContain("Wrote OpenAPI 3.1.0 spec");

    const written = JSON.parse(readFileSync(outPath, "utf8")) as { openapi: string };
    expect(written.openapi).toBe("3.1.0");
  });
});
