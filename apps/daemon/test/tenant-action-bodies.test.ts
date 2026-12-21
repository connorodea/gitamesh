import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CoordinationEngine } from "@gitamesh/core";
import { createInMemorySqliteStorage, type SqliteStorageAdapter } from "@gitamesh/storage-sqlite";
import { mintToken, type Scope } from "../src/auth.js";
import { buildServer, type BuiltServer } from "../src/server.js";

let storage: SqliteStorageAdapter;
let built: BuiltServer;
let attemptId: string;
let fencingToken: number;

beforeEach(() => {
  storage = createInMemorySqliteStorage();
  const now = storage.now();
  for (const suffix of ["alpha", "beta"]) {
    storage.saveRepository({
      repository_id: `repo_${suffix}`, namespace_id: `tenant-${suffix}`,
      display_name: suffix, git_common_dir: `/synthetic/${suffix}/.git`,
      default_branch: "main", created_at: now, metadata: {},
    });
    storage.saveTask({
      task_id: `task_${suffix}`, workflow_id: `wf_${suffix}`, repository_id: `repo_${suffix}`,
      parent_task_id: null, title: `Synthetic ${suffix}`, description: "", status: "pending",
      priority: 0, required_capabilities: [], dependencies: [], join_policy: "all", base_sha: null,
      branch: null, idempotency_key: null, deadline_at: null, created_at: now, updated_at: now,
    });
  }
  storage.saveAgent({
    agent_id: "agent_alpha", namespace_id: "tenant-alpha", display_name: "Synthetic worker",
    runtime: "custom", version: "1", capabilities: [], status: "online",
    last_heartbeat_at: now, metadata: {},
  });
  const claim = new CoordinationEngine(storage).claimTask({
    taskId: "task_alpha", agentId: "agent_alpha", workspaceSessionId: "synthetic_ws",
    requiredResources: [], leaseDurationMs: 600_000,
  });
  attemptId = claim.attempt.attempt_id;
  fencingToken = claim.fencingToken;
  built = buildServer({ storage, logger: false, rateLimitPerMinute: 10_000 });
});

afterEach(async () => {
  await built.app.close();
  storage.close();
});

function headers(scopes: Scope[], namespaces: string[] = ["tenant-alpha"]) {
  return { authorization: `Bearer ${mintToken(storage, scopes, { namespaces }).rawToken}` };
}

function report(extra: object = {}) {
  return { attemptId, fencingToken, summary: "Synthetic scoped progress", phase: "working", ...extra };
}

describe("namespace-scoped strict action bodies", () => {
  it("records and replays valid scoped progress without renewing the attempt", async () => {
    const auth = { ...headers(["task:claim", "task:read"]), "idempotency-key": "scoped-progress" };
    const before = storage.getAttempt(attemptId);
    const first = await built.app.inject({ method: "POST", url: "/v1/tasks/task_alpha/progress", headers: auth, payload: report() });
    expect(first.statusCode).toBe(201);
    expect(first.json().replayed).toBe(false);
    const replay = await built.app.inject({ method: "POST", url: "/v1/tasks/task_alpha/progress", headers: auth, payload: report() });
    expect(replay.statusCode).toBe(201);
    expect(replay.json().replayed).toBe(true);
    expect(replay.json().progress).toEqual(first.json().progress);
    const listed = await built.app.inject({ method: "GET", url: "/v1/tasks/task_alpha/progress", headers: auth });
    expect(listed.statusCode).toBe(200);
    expect(listed.json().events).toHaveLength(1);
    expect(listed.json().events[0]).toMatchObject({ task_id: "task_alpha", attempt_id: attemptId, payload: { summary: "Synthetic scoped progress", phase: "working", evidence: [] } });
    expect(storage.getAttempt(attemptId)).toEqual(before);
  });

  it("rebuilds the existing graph with a valid scoped writer", async () => {
    const response = await built.app.inject({ method: "POST", url: "/v1/analytics/project", headers: headers(["task:create"]), payload: { rebuild: true } });
    expect(response.statusCode).toBe(200);
    expect(storage.listGraphNodes().map((node) => node.node_id)).toContain("Task:tenant-alpha:task_alpha");
  });

  it.each(["/v1/tasks/task_alpha/progress", "/v1/analytics/project"])("still rejects explicit foreign namespaces at %s", async (url) => {
    const payload = url.endsWith("progress") ? report({ namespace_id: "tenant-beta" }) : { rebuild: true, namespace_id: "tenant-beta" };
    const before = storage.getAttempt(attemptId);
    const response = await built.app.inject({ method: "POST", url, headers: headers(["task:claim", "task:create"]), payload });
    expect(response.statusCode).toBe(403);
    expect(response.json().type).toMatch(/namespace-isolation-violation/);
    expect(storage.getAttempt(attemptId)).toEqual(before);
    expect(storage.listGraphNodes()).toEqual([]);
  });

  it("still rejects a foreign task before accepting its progress", async () => {
    const response = await built.app.inject({ method: "POST", url: "/v1/tasks/task_beta/progress", headers: headers(["task:claim"]), payload: report() });
    expect(response.statusCode).toBe(403);
    expect(response.json().type).toMatch(/namespace-isolation-violation/);
  });

  it.each(["/v1/tasks/task_alpha/progress", "/v1/analytics/project"])("keeps strict unknown-field refusal at %s", async (url) => {
    const payload = url.endsWith("progress") ? report({ unexpected: true }) : { rebuild: true, unexpected: true };
    const response = await built.app.inject({ method: "POST", url, headers: headers(["task:claim", "task:create"]), payload });
    expect(response.statusCode).toBe(400);
    expect(response.json().extensions.issues).toContainEqual(expect.objectContaining({ code: "unrecognized_keys", keys: ["unexpected"] }));
  });

  it.each(["/v1/tasks/task_alpha/progress", "/v1/analytics/project"])("still rejects a read-only token at %s", async (url) => {
    const payload = url.endsWith("progress") ? report() : { rebuild: true };
    const response = await built.app.inject({ method: "POST", url, headers: headers(["task:read"]), payload });
    expect(response.statusCode).toBe(403);
    expect(storage.listGraphNodes()).toEqual([]);
  });

  it("preserves omitted namespace defaults on ordinary agent creation", async () => {
    const response = await built.app.inject({ method: "POST", url: "/v1/agents", headers: headers(["agent:register"]), payload: { display_name: "New synthetic worker", runtime: "custom" } });
    expect(response.statusCode).toBe(201);
    expect(response.json().agent.namespace_id).toBe("tenant-alpha");
    expect(storage.getAgent(response.json().agent.agent_id)?.namespace_id).toBe("tenant-alpha");
  });
});
