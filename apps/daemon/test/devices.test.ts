import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createInMemorySqliteStorage } from "@gitamesh/storage-sqlite";
import type { SqliteStorageAdapter } from "@gitamesh/storage-sqlite";
import { runCli } from "../../../packages/cli/src/cli.js";
import { DaemonClient } from "../../../packages/mcp-server/src/internal-client.js";
import * as devMcp from "../../../packages/mcp-server/src/tools/devices.js";
import { GitameshClient } from "../../../packages/sdk-typescript/src/index.js";
import { buildServer, type BuiltServer } from "../src/server.js";
import { mintToken, type Scope } from "../src/auth.js";

let storage: SqliteStorageAdapter;
let built: BuiltServer;
let cwd: string;

beforeEach(async () => {
  storage = createInMemorySqliteStorage();
  built = buildServer({ storage, logger: false, rateLimitPerMinute: 10_000 });
  cwd = await fs.mkdtemp(path.join(os.tmpdir(), "gitamesh-dev-"));
});

afterEach(async () => {
  await built.app.close();
  storage.close();
  await fs.rm(cwd, { recursive: true, force: true });
});

function auth(scopes: Scope[]) {
  return { authorization: `Bearer ${mintToken(storage, scopes).rawToken}` };
}

const body = (overrides: Record<string, unknown> = {}) => ({
  hostname: "worker-01.example.com",
  display_name: "Worker 1",
  agent_id: "agent_1",
  capabilities: ["gpu"],
  metadata: {},
  ...overrides,
});

function register(payload: Record<string, unknown>, scopes: Scope[] = ["device:register"]) {
  return built.app.inject({ method: "POST", url: "/v1/devices", headers: auth(scopes), payload });
}

function list(scopes: Scope[] = ["agent:read"], query = "") {
  return built.app.inject({ method: "GET", url: `/v1/devices${query}`, headers: auth(scopes) });
}

function get(deviceId: string, scopes: Scope[] = ["agent:read"]) {
  return built.app.inject({ method: "GET", url: `/v1/devices/${deviceId}`, headers: auth(scopes) });
}

function heartbeat(deviceId: string, scopes: Scope[] = ["device:heartbeat"]) {
  return built.app.inject({ method: "POST", url: `/v1/devices/${deviceId}/heartbeat`, headers: auth(scopes) });
}

describe("POST /v1/devices", () => {
  it("registers a device, replays Idempotency-Key, and emits device.registered", async () => {
    const tokenHeader = auth(["device:register"]);
    const res = await built.app.inject({
      method: "POST",
      url: "/v1/devices",
      headers: { ...tokenHeader, "idempotency-key": "dev-k1" },
      payload: body({ namespace_id: "team-a" }),
    });

    expect(res.statusCode).toBe(201);
    expect(res.json()).toEqual(
      expect.objectContaining({
        device_id: expect.stringMatching(/^device_/),
        namespace_id: "team-a",
        hostname: "worker-01.example.com",
        display_name: "Worker 1",
        status: "registered",
        agent_id: "agent_1",
        capabilities: ["gpu"],
      }),
    );

    const replay = await built.app.inject({
      method: "POST",
      url: "/v1/devices",
      headers: { ...tokenHeader, "idempotency-key": "dev-k1" },
      payload: body({ namespace_id: "team-a" }),
    });
    expect(replay.statusCode).toBe(201);
    expect(replay.json().device_id).toBe(res.json().device_id);

    const events = storage.listAllEvents().filter((e) => e.event_type === "device.registered");
    expect(events).toHaveLength(1);
  });

  it("rejects unauthenticated requests on GET /v1/devices and GET /v1/devices/:id with 401", async () => {
    const unauthList = await built.app.inject({ method: "GET", url: "/v1/devices" });
    expect(unauthList.statusCode).toBe(401);

    const unauthGet = await built.app.inject({ method: "GET", url: "/v1/devices/device_1" });
    expect(unauthGet.statusCode).toBe(401);
  });
});

describe("GET /v1/devices, capability filtering, heartbeat & PATCH", () => {
  it("lists, filters by capability, heartbeats, and updates a device", async () => {
    const reg1 = await register(body({ agent_id: "agent_1", capabilities: ["gpu", "mlx"] }));
    const reg2 = await register(body({ agent_id: "agent_2", hostname: "worker-02", capabilities: ["cpu"] }));
    const id1 = reg1.json().device_id as string;

    expect((await list(["device:read"])).json().devices).toHaveLength(2);
    expect((await list(["agent:read"], "?capability=mlx")).json().devices.map((d: { device_id: string }) => d.device_id)).toEqual([id1]);

    const hb = await heartbeat(id1);
    expect(hb.statusCode).toBe(200);
    expect(hb.json().status).toBe("online");
    expect(hb.json().last_heartbeat_at).toBeTruthy();

    const patched = await built.app.inject({
      method: "PATCH",
      url: `/v1/devices/${reg2.json().device_id}`,
      headers: auth(["device:register"]),
      payload: { status: "offline", capabilities: ["cpu", "docker"] },
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json()).toMatchObject({ status: "offline", capabilities: ["cpu", "docker"] });

    expect((await get("device_nonexistent")).statusCode).toBe(404);
    expect((await heartbeat("device_nonexistent")).statusCode).toBe(404);
  });

  it("works end-to-end via CLI, MCP tools, and GitameshClient SDK", async () => {
    const adminToken = mintToken(storage, ["admin"]).rawToken;
    const injectFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input.toString());
      const res = await built.app.inject({
        method: (init?.method ?? "GET") as "GET" | "POST" | "PATCH",
        url: `${url.pathname}${url.search}`,
        headers: init?.headers as Record<string, string>,
        payload: init?.body as string | undefined,
      });
      return new Response(res.body, {
        status: res.statusCode,
        headers: { "content-type": String(res.headers["content-type"] ?? "") },
      });
    }) as typeof fetch;

    const logs: string[] = [];
    const code = await runCli(
      [
        "node",
        "gitamesh",
        "device",
        "register",
        "--hostname",
        "mac-studio.local",
        "--display-name",
        "Mac Studio",
        "--agent-id",
        "agent_studio",
        "--capability",
        "mlx",
        "--json",
      ],
      {
        cwd,
        env: { GITAMESH_TOKEN: adminToken },
        sink: { log: (l) => logs.push(l), error: () => {} },
        fetchImpl: injectFetch,
      },
    );
    expect(code).toBe(0);
    const cliDev = JSON.parse(logs.join("\n")) as { device_id: string };

    const mcpClient = new DaemonClient({ baseUrl: "http://daemon.test", token: adminToken, fetchImpl: injectFetch });
    const mcpHb = await devMcp.handleHeartbeatDevice({ deviceId: cliDev.device_id }, mcpClient);
    expect(mcpHb).toMatchObject({ ok: true, device: { status: "online" } });

    const sdk = new GitameshClient({ baseUrl: "http://daemon.test", token: adminToken, fetchImpl: injectFetch });
    const sdkList = await sdk.listDevices({ capability: "mlx" });
    expect(sdkList.devices.map((d) => d.device_id)).toEqual([cliDev.device_id]);
  });
});
