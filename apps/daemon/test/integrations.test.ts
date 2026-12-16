import { execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createInMemorySqliteStorage, type SqliteStorageAdapter } from "@gitamesh/storage-sqlite";
import { GitameshClient } from "../../../packages/sdk-typescript/src/index.js";
import { buildServer, type BuiltServer } from "../src/server.js";
import { mintToken, SCOPES } from "../src/auth.js";

describe("Workflows, Worktrees, WorkspaceSessions & Verified Integration Queue", () => {
  let storage: SqliteStorageAdapter;
  let built: BuiltServer;
  let sdk: GitameshClient;
  let repoDir: string;

  beforeEach(async () => {
    storage = createInMemorySqliteStorage();
    built = buildServer({ storage, logger: false, rateLimitPerMinute: 10_000 });
    const token = mintToken(storage, [...SCOPES]).rawToken;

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

    sdk = new GitameshClient({
      baseUrl: "http://daemon.test",
      token,
      fetchImpl: injectFetch,
    });

    repoDir = await fs.mkdtemp(path.join(os.tmpdir(), "gitamesh-integ-e2e-"));
    const git = (args: string[]) =>
      execFileSync("git", args, { cwd: repoDir, stdio: "pipe" }).toString().trim();
    git(["init", "-b", "main"]);
    git(["config", "user.email", "test@gitamesh.dev"]);
    git(["config", "user.name", "Gitamesh Test"]);
    await fs.writeFile(path.join(repoDir, "shared.txt"), "base\n");
    git(["add", "."]);
    git(["commit", "-m", "initial"]);

    git(["checkout", "-b", "feat/alpha"]);
    await fs.writeFile(path.join(repoDir, "alpha.txt"), "alpha work\n");
    git(["add", "."]);
    git(["commit", "-m", "alpha"]);

    git(["checkout", "main"]);
    git(["checkout", "-b", "feat/beta"]);
    await fs.writeFile(path.join(repoDir, "beta.txt"), "beta work\n");
    git(["add", "."]);
    git(["commit", "-m", "beta"]);
    git(["checkout", "main"]);
  });

  afterEach(async () => {
    await built.app.close();
    storage.close();
    await fs.rm(repoDir, { recursive: true, force: true });
  });

  it("manages workflows, syncs git worktrees, tracks workspace sessions, and verifies integration candidates end-to-end", async () => {
    const { repository } = await sdk.registerRepository({
      repositoryId: "repo_integ_1",
      displayName: "integ-repo",
      gitCommonDir: path.join(repoDir, ".git"),
      defaultBranch: "main",
    });

    // 1. First-class Workflow CRUD
    const { workflow } = await sdk.createWorkflow({
      workflowId: "wf_release_1",
      repositoryId: repository.repository_id,
      name: "Release 1.0",
      version: "1.0.0",
    });
    expect(workflow.workflow_id).toBe("wf_release_1");

    const { task: taskAlpha } = await sdk.createTask({
      repositoryId: repository.repository_id,
      workflowId: workflow.workflow_id,
      title: "Ship Alpha",
      branch: "feat/alpha",
    });
    const { task: taskBeta } = await sdk.createTask({
      repositoryId: repository.repository_id,
      workflowId: workflow.workflow_id,
      title: "Ship Beta",
      branch: "feat/beta",
    });

    const wfList = await sdk.listWorkflows({ repositoryId: repository.repository_id });
    expect(wfList.workflows).toHaveLength(1);
    expect(wfList.workflows[0]?.task_counts?.total).toBe(2);

    const wfUpdated = await sdk.updateWorkflow(workflow.workflow_id, { status: "completed" });
    expect(wfUpdated.workflow.status).toBe("completed");
    expect(wfUpdated.workflow.completed_at).toBeTruthy();

    // 2. Live on-disk Worktree sync & WorkspaceSession lifecycle
    const synced = await sdk.syncRepositoryWorktrees(repository.repository_id);
    expect(synced.worktrees.length).toBeGreaterThanOrEqual(1);
    const mainWt = synced.worktrees[0]!;
    expect(mainWt.branch).toBe("main");

    const { agent } = await sdk.registerAgent({
      displayName: "integrator-bot",
      runtime: "claude-code",
    });
    const { session } = await sdk.createWorkspaceSession({
      repositoryId: repository.repository_id,
      worktreeId: mainWt.worktree_id,
      agentId: agent.agent_id,
      headSha: mainWt.head_sha,
      branch: "feat/alpha",
    });
    expect(session.status).toBe("active");
    const closedSession = await sdk.updateWorkspaceSession(session.workspace_session_id, {
      status: "ended",
    });
    expect(closedSession.session.ended_at).toBeTruthy();

    // 3. Verified Integration Candidate Queue (auto git merge-tree + sibling invalidation)
    const { candidate: candAlpha } = await sdk.enqueueIntegration({
      repositoryId: repository.repository_id,
      taskId: taskAlpha.task_id,
      notes: "Alpha ready",
    });
    expect(candAlpha.source_branch).toBe("feat/alpha");
    expect(candAlpha.target_branch).toBe("main");
    expect(candAlpha.status).toBe("queued");

    const { candidate: candBeta } = await sdk.enqueueIntegration({
      repositoryId: repository.repository_id,
      taskId: taskBeta.task_id,
    });

    await sdk.claimIntegration(candAlpha.integration_id, agent.agent_id);
    // Automatic on-disk git merge-tree verification (no explicit outcome passed!)
    const verifiedAlpha = await sdk.verifyIntegration(candAlpha.integration_id);
    expect(verifiedAlpha.candidate.status).toBe("ready");
    expect(verifiedAlpha.candidate.changed_paths).toEqual(["alpha.txt"]);

    // Verify Beta -> also ready (disjoint file beta.txt), then mark Beta with empty paths or test explicit resolve
    const verifiedBeta = await sdk.verifyIntegration(candBeta.integration_id);
    expect(verifiedBeta.candidate.status).toBe("ready");
    expect(verifiedBeta.candidate.changed_paths).toEqual(["beta.txt"]);

    // Resolve Alpha -> integrated
    const resolvedAlpha = await sdk.resolveIntegration(candAlpha.integration_id, {
      resolution: "integrated",
    });
    expect(resolvedAlpha.candidate.status).toBe("integrated");
    expect(resolvedAlpha.candidate.completed_at).toBeTruthy();
  });
});
