import { execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createInMemorySqliteStorage } from "@gitamesh/storage-sqlite";
import type { SqliteStorageAdapter } from "@gitamesh/storage-sqlite";
import { buildServer, type BuiltServer } from "../src/server.js";
import { mintToken, type Scope } from "../src/auth.js";

let storage: SqliteStorageAdapter;
let built: BuiltServer;

beforeEach(() => {
  storage = createInMemorySqliteStorage();
  built = buildServer({ storage, logger: false });
});

afterEach(async () => {
  await built.app.close();
  storage.close();
});

function auth(scopes: Scope[]) {
  return { authorization: `Bearer ${mintToken(storage, scopes).rawToken}` };
}

const body = (overrides: Record<string, unknown> = {}) => ({
  display_name: "gitamesh",
  git_common_dir: "/srv/git/gitamesh/.git",
  default_branch: "main",
  metadata: { local_repository_id: "repo_local_1" },
  ...overrides,
});

function register(payload: Record<string, unknown>, scopes: Scope[] = ["repository:write"]) {
  return built.app.inject({ method: "POST", url: "/v1/repositories", headers: auth(scopes), payload });
}

function list(scopes: Scope[] = ["repository:read"]) {
  return built.app.inject({ method: "GET", url: "/v1/repositories", headers: auth(scopes) });
}

describe("POST /v1/repositories", () => {
  it("registers a repository under its local id and returns 201", async () => {
    const res = await register(body({ namespace_id: "team-a" }));

    expect(res.statusCode).toBe(201);
    expect(res.json()).toEqual({
      repository: {
        repository_id: "repo_local_1",
        namespace_id: "team-a",
        display_name: "gitamesh",
        git_common_dir: "/srv/git/gitamesh/.git",
        default_branch: "main",
        created_at: expect.any(String),
        metadata: { local_repository_id: "repo_local_1" },
      },
      replayed: false,
    });
    expect(storage.getRepository("repo_local_1")).toEqual(res.json().repository);
  });

  it("defaults namespace_id and metadata, and generates an id when no local id is sent", async () => {
    const res = await register({ display_name: "r", git_common_dir: "/a/.git", default_branch: "main" });

    expect(res.statusCode).toBe(201);
    const { repository } = res.json();
    expect(repository.namespace_id).toBe("default");
    expect(repository.metadata).toEqual({});
    expect(repository.repository_id).toMatch(/^repo_/);
  });

  it("emits one repository.registered event", async () => {
    await register(body());

    const events = storage.listAllEvents().filter((e) => e.event_type === "repository.registered");
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      namespace_id: "default",
      repository_id: "repo_local_1",
      payload: { display_name: "gitamesh", default_branch: "main" },
    });
  });

  it("is idempotent on metadata.local_repository_id: the first record is returned unchanged", async () => {
    const first = await register(body());
    const second = await register(body({ display_name: "renamed", git_common_dir: "/moved/.git" }));

    expect(second.statusCode).toBe(200);
    expect(second.json()).toEqual({ repository: first.json().repository, replayed: true });
    expect(storage.listRepositories()).toHaveLength(1);
    expect(storage.listAllEvents().filter((e) => e.event_type === "repository.registered")).toHaveLength(1);
  });

  it("is idempotent on git_common_dir when no local id is sent", async () => {
    const first = await register(body({ metadata: {} }));
    const second = await register(body({ metadata: {}, display_name: "renamed" }));

    expect(second.statusCode).toBe(200);
    expect(second.json().repository).toEqual(first.json().repository);
    expect(storage.listRepositories()).toHaveLength(1);
  });

  it("the same git_common_dir in another namespace is a separate repository", async () => {
    await register(body({ metadata: {} }));
    const other = await register(body({ metadata: {}, namespace_id: "team-b" }));

    expect(other.statusCode).toBe(201);
    expect(storage.listRepositories()).toHaveLength(2);
  });

  it("rejects a body that fails the schema with a one-line 400", async () => {
    const res = await register({ display_name: "", default_branch: "main" });

    expect(res.statusCode).toBe(400);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.json().type).toBe("https://gitamesh.dev/problems/invalid-request");
    expect(res.json().detail).toContain("display_name: ");
    expect(res.json().detail).toContain("git_common_dir: ");
    expect(storage.listRepositories()).toEqual([]);
  });

  it("403s without repository:write", async () => {
    const res = await register(body(), ["repository:read"]);
    expect(res.statusCode).toBe(403);
  });
});

describe("GET /v1/repositories", () => {
  it("lists registered repositories", async () => {
    const a = await register(body());
    const b = await register(body({ git_common_dir: "/b/.git", metadata: { local_repository_id: "repo_local_2" } }));

    const res = await list();
    expect(res.statusCode).toBe(200);
    expect(res.json().repositories).toHaveLength(2);
    expect(res.json().repositories).toEqual(
      expect.arrayContaining([a.json().repository, b.json().repository]),
    );
  });

  it("returns an empty list when nothing is registered", async () => {
    expect((await list()).json()).toEqual({ repositories: [] });
  });

  it("403s without repository:read", async () => {
    expect((await list(["events:read"])).statusCode).toBe(403);
  });
});

describe("no delete route", () => {
  it("DELETE /v1/repositories/:id is not routed", async () => {
    await register(body());
    const res = await built.app.inject({
      method: "DELETE",
      url: "/v1/repositories/repo_local_1",
      headers: auth(["admin"]),
    });
    expect(res.statusCode).toBe(404);
    expect(storage.listRepositories()).toHaveLength(1);
  });
});

describe("on-disk git-adapter routes: GET /v1/repositories/:id, merge-check, task staleness, and claim symlink guard", () => {
  let repoDir: string;
  let outsideDir: string;

  beforeEach(async () => {
    repoDir = await fs.mkdtemp(path.join(os.tmpdir(), "gitamesh-daemon-git-"));
    outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), "gitamesh-daemon-outside-"));
    const git = (args: string[]) => execFileSync("git", args, { cwd: repoDir, stdio: "pipe" }).toString().trim();
    git(["init", "-b", "main"]);
    git(["config", "user.email", "test@gitamesh.dev"]);
    git(["config", "user.name", "Gitamesh Test"]);
    await fs.writeFile(path.join(repoDir, "file.txt"), "line 1\n");
    git(["add", "."]);
    git(["commit", "-m", "initial"]);
  });

  afterEach(async () => {
    await fs.rm(repoDir, { recursive: true, force: true });
    await fs.rm(outsideDir, { recursive: true, force: true });
  });

  it("evaluates merge-check, task base_sha staleness, and rejects dangling symlink claims", async () => {
    const adminHeaders = auth(["admin"]);
    const git = (args: string[]) => execFileSync("git", args, { cwd: repoDir, stdio: "pipe" }).toString().trim();
    const baseSha = git(["rev-parse", "HEAD"]);

    // Create a clean feature branch and a diverged branch
    git(["checkout", "-b", "feat/clean"]);
    await fs.writeFile(path.join(repoDir, "feature.txt"), "clean feature\n");
    git(["add", "."]);
    git(["commit", "-m", "add feature"]);
    const divergedSha = git(["rev-parse", "HEAD"]);
    git(["checkout", "main"]);
    await fs.writeFile(path.join(repoDir, "main-only.txt"), "advance main\n");
    git(["add", "."]);
    git(["commit", "-m", "advance main"]);

    const regRes = await built.app.inject({
      method: "POST",
      url: "/v1/repositories",
      headers: adminHeaders,
      payload: {
        display_name: "temp-repo",
        git_common_dir: path.join(repoDir, ".git"),
        default_branch: "main",
        metadata: { local_repository_id: "repo_on_disk" },
      },
    });
    expect(regRes.statusCode).toBe(201);

    const getRes = await built.app.inject({
      method: "GET",
      url: "/v1/repositories/repo_on_disk",
      headers: adminHeaders,
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.json().repository.repository_id).toBe("repo_on_disk");

    // Merge check: feat/clean into main -> ready
    const mergeRes = await built.app.inject({
      method: "POST",
      url: "/v1/repositories/repo_on_disk/merge-check",
      headers: adminHeaders,
      payload: { source_branch: "feat/clean" },
    });
    expect(mergeRes.statusCode).toBe(200);
    expect(mergeRes.json()).toMatchObject({
      repository_id: "repo_on_disk",
      target_branch: "main",
      source_branch: "feat/clean",
      status: "ready",
      changed_paths: ["feature.txt"],
    });

    // Task staleness: baseSha is an ancestor of main (not stale), divergedSha is not an ancestor of main (stale)
    const freshTask = (
      await built.app.inject({
        method: "POST",
        url: "/v1/tasks",
        headers: adminHeaders,
        payload: { repository_id: "repo_on_disk", title: "fresh", base_sha: baseSha, branch: "main" },
      })
    ).json().task.task_id as string;
    const staleTask = (
      await built.app.inject({
        method: "POST",
        url: "/v1/tasks",
        headers: adminHeaders,
        payload: { repository_id: "repo_on_disk", title: "stale", base_sha: divergedSha, branch: "main" },
      })
    ).json().task.task_id as string;

    const freshCheck = await built.app.inject({
      method: "GET",
      url: `/v1/tasks/${freshTask}/staleness`,
      headers: adminHeaders,
    });
    expect(freshCheck.statusCode).toBe(200);
    expect(freshCheck.json().stale).toBe(false);

    const staleCheck = await built.app.inject({
      method: "GET",
      url: `/v1/tasks/${staleTask}/staleness`,
      headers: adminHeaders,
    });
    expect(staleCheck.statusCode).toBe(200);
    expect(staleCheck.json().stale).toBe(true);

    // Plant a dangling symlink inside repoDir pointing outside -> claim must reject with 400
    await fs.symlink(
      path.join(outsideDir, "nonexistent-secret.txt"),
      path.join(repoDir, "escape-link.txt"),
    );
    const badClaim = await built.app.inject({
      method: "POST",
      url: `/v1/tasks/${freshTask}/claim`,
      headers: adminHeaders,
      payload: {
        agentId: "agent_test",
        workspaceSessionId: "ws_test",
        requiredResources: [{ resourceType: "path", resourceKey: "escape-link.txt", mode: "write" }],
      },
    });
    expect(badClaim.statusCode).toBe(400);
    expect(badClaim.json().type).toContain("invalid-resource-key");
  });
});
