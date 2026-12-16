import { execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { runCli } from "../src/cli.js";
import { createFakeFetch } from "./support/fake-fetch.js";
import { createFakeSink } from "./support/fake-sink.js";

describe("gitamesh engineering architecture", () => {
  let tmpDir: string;
  let repoDir: string;
  let revision: string;
  let commonDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "gitamesh-arch-cli-"));
    repoDir = path.join(tmpDir, "repo");
    await fs.mkdir(path.join(repoDir, "app"), { recursive: true });
    await fs.mkdir(path.join(repoDir, "scripts"), { recursive: true });
    await fs.writeFile(path.join(repoDir, "app/vite.config.ts"), "export default { server: { port: 5173, strictPort: true } };\n");
    await fs.writeFile(path.join(repoDir, "scripts/smoke.cjs"), "const { createServer } = require('vite'); createServer({ server: { port: 0 } });\n");
    execFileSync("git", ["init", "-b", "main"], { cwd: repoDir });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repoDir });
    execFileSync("git", ["config", "user.name", "Test User"], { cwd: repoDir });
    execFileSync("git", ["add", "."], { cwd: repoDir });
    execFileSync("git", ["commit", "-m", "initial"], { cwd: repoDir });
    revision = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repoDir, encoding: "utf8" }).trim();
    commonDir = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: repoDir, encoding: "utf8" }).trim();
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  const baseEnv = () => ({
    PATH: process.env.PATH,
    GITAMESH_DAEMON_URL: "http://127.0.0.1:8787",
    GITAMESH_TOKEN: "super-secret-token",
  });

  it.each(["", "status", "discover", "analyze", "diagnose", "diff", "findings", "contracts", "verify", "reconcile", "open", "doctor"])(
    "renders help for engineering architecture %s without calling the daemon",
    async (sub) => {
      const sink = createFakeSink();
      const code = await runCli(
        ["node", "gitamesh", "engineering", "architecture", ...(sub ? [sub] : []), "--help"],
        { cwd: tmpDir, env: {}, sink },
      );
      expect(code).toBe(0);
      expect(sink.logs.join("\n")).toContain(`Usage: gitamesh engineering architecture${sub ? ` ${sub}` : ""}`);
    },
  );

  it("supports doctor, discover, status, reconcile summary, and analyze --dry-run without mutating state", async () => {
    const repo = { repository_id: "repo_local", display_name: "local-repo", git_common_dir: commonDir, metadata: {} };
    const { fetchImpl, calls } = createFakeFetch({
      "GET /v1/architecture": {
        status: 200,
        body: { ok: true, repositories: [repo], scheduling_enabled: false, adc_intake: "contract-only" },
      },
      "GET /v1/architecture/repo_local": {
        status: 200,
        body: {
          ok: true,
          repository_id: "repo_local",
          snapshots: [],
          current_snapshot: null,
          verified_baseline: null,
          findings: [],
          contracts: [],
          receipts: [],
          invalidated: [],
        },
      },
    });

    const run = async (args: string[]) => {
      const sink = createFakeSink();
      const code = await runCli(["node", "gitamesh", "engineering", "architecture", ...args], {
        cwd: repoDir,
        env: baseEnv(),
        fetchImpl,
        sink,
      });
      return { code, envelope: JSON.parse(sink.logs[0]!) };
    };

    const doc = await run(["doctor", "--json"]);
    expect(doc.code).toBe(0);
    expect(doc.envelope).toMatchObject({ ok: true, command: "doctor", result: { scheduling_enabled: false, adc_intake: "contract-only" } });

    const disc = await run(["discover", "--json"]);
    expect(disc.code).toBe(0);
    expect(disc.envelope.result.repositories).toHaveLength(1);

    const status = await run(["status", "--json"]);
    expect(status.code).toBe(0);
    expect(status.envelope.result).toMatchObject({ registered_repositories: 1, scheduling_enabled: false });

    const dry = await run(["analyze", "--repo", "repo_local", "--checkout", repoDir, "--dry-run", "--json"]);
    expect(dry.code).toBe(0);
    expect(dry.envelope).toMatchObject({
      ok: true,
      mutations: 0,
      result: { repository_id: "repo_local", revision, mutations: 0 },
    });

    const rec = await run(["reconcile", "--json"]);
    expect(rec.code).toBe(0);
    expect(rec.envelope.result).toMatchObject({ mutations: 0, repositories: [{ repository_id: "repo_local", open_contracts: 0 }] });

    expect(calls.every((c) => c.method === "GET")).toBe(true);
  });

  it("runs analyze --repo end-to-end and publishes a source-backed snapshot without leaking tokens", async () => {
    const repo = { repository_id: "repo_local", display_name: "local-repo", git_common_dir: commonDir, metadata: {} };
    const { fetchImpl, calls } = createFakeFetch({
      "GET /v1/architecture": { status: 200, body: { ok: true, repositories: [repo], scheduling_enabled: false, adc_intake: "contract-only" } },
      "POST /v1/architecture/repo_local/request": { status: 200, body: { ok: true, result: { task_id: "task_1", status: "pending" } } },
      "GET /v1/architecture/repo_local": { status: 200, body: { ok: true, snapshots: [], findings: [], contracts: [], receipts: [], invalidated: [], current_snapshot: null, verified_baseline: null } },
      "POST /v1/architecture/repo_local/claim": {
        status: 200,
        body: {
          ok: true,
          result: {
            attempt: { attempt_id: "attempt_1", agent_id: "agent_1", workspace_session_id: "sess_1" },
            fencingToken: 7,
          },
        },
      },
      "POST /v1/architecture/repo_local/publish": { status: 200, body: { ok: true, result: { published: true } } },
      "POST /v1/architecture/repo_local/finish": { status: 200, body: { ok: true, result: { completed: true } } },
    });

    const sink = createFakeSink();
    const code = await runCli(
      [
        "node",
        "gitamesh",
        "engineering",
        "architecture",
        "analyze",
        "--repo",
        "repo_local",
        "--checkout",
        repoDir,
        "--agent-id",
        "agent_1",
        "--workspace-session-id",
        "sess_1",
        "--json",
      ],
      { cwd: repoDir, env: baseEnv(), fetchImpl, sink },
    );

    expect(code).toBe(0);
    const out = JSON.parse(sink.logs[0]!);
    expect(out.ok).toBe(true);
    expect(out.result.snapshot.revision).toBe(revision);
    expect(out.result.snapshot.findings[0].rule_id).toBe("vite-ephemeral-strict-port");
    expect(JSON.stringify(sink)).not.toContain("super-secret-token");
    expect(calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
      "GET /v1/architecture",
      "POST /v1/architecture/repo_local/request",
      "GET /v1/architecture/repo_local",
      "POST /v1/architecture/repo_local/claim",
      "POST /v1/architecture/repo_local/publish",
      "POST /v1/architecture/repo_local/finish",
    ]);
  });

  it("refuses analyze --all without explicit GITAMESH_ARCHITECTURE_REPOS and resolves open artifact path", async () => {
    const repo = { repository_id: "repo_local", display_name: "local-repo", git_common_dir: commonDir, metadata: {} };
    const artifactsDir = path.join(tmpDir, "archify-out");
    await fs.mkdir(path.join(artifactsDir, "analysis"), { recursive: true });
    await fs.writeFile(path.join(artifactsDir, "analysis/repo.analysis.html"), "<html></html>");

    const { fetchImpl } = createFakeFetch({
      "GET /v1/architecture": { status: 200, body: { ok: true, repositories: [repo], scheduling_enabled: false, adc_intake: "contract-only" } },
      "GET /v1/architecture/repo_local": { status: 200, body: { ok: true, snapshots: [], findings: [], contracts: [], receipts: [], invalidated: [], current_snapshot: null, verified_baseline: null } },
    });

    const sinkErr = createFakeSink();
    const errCode = await runCli(["node", "gitamesh", "engineering", "architecture", "analyze", "--all", "--json"], {
      cwd: repoDir,
      env: baseEnv(),
      fetchImpl,
      sink: sinkErr,
    });
    expect(errCode).toBe(2);
    expect(JSON.parse(sinkErr.logs[0]!).error.code).toBe("CHECKOUTS_REQUIRED");

    const sinkOpen = createFakeSink();
    const openCode = await runCli(
      ["node", "gitamesh", "engineering", "architecture", "open", "--repo", "repo_local", "--artifacts", artifactsDir, "--json"],
      { cwd: repoDir, env: baseEnv(), fetchImpl, sink: sinkOpen },
    );
    expect(openCode).toBe(0);
    expect(JSON.parse(sinkOpen.logs[0]!).result).toEqual({
      path: path.join(artifactsDir, "analysis/repo.analysis.html"),
      opened: false,
    });
  });
});
