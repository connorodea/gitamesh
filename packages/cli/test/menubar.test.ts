import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli, type CliDeps } from "../src/cli.js";

describe("gitamesh menubar command", () => {
  const tmpDirs: string[] = [];

  afterEach(async () => {
    await Promise.all(
      tmpDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })),
    );
  });

  async function makeTmpDir(): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "gitamesh-menubar-test-"));
    tmpDirs.push(dir);
    return dir;
  }

  function createHarness(cwd: string, env: NodeJS.ProcessEnv = {}) {
    const out: string[] = [];
    const err: string[] = [];
    const deps: CliDeps = {
      cwd,
      env,
      sink: {
        log: (line) => out.push(line),
        error: (line) => err.push(line),
      },
    };
    return { deps, out, err };
  }

  it("reports macOS menu bar monitor status in human and JSON modes", async () => {
    const cwd = await makeTmpDir();
    const h1 = createHarness(cwd, { GITAMESH_ACCESS_MODE: "full_access" });
    const code1 = await runCli(["node", "gitamesh", "menubar", "--status"], h1.deps);
    expect(code1).toBe(0);
    expect(h1.out.join("\n")).toContain("macOS Menu Bar Monitor");
    expect(h1.out.join("\n")).toContain("accessMode:    full_access");

    const h2 = createHarness(cwd, { GITAMESH_ACCESS_MODE: "full_access" });
    const code2 = await runCli(
      ["node", "gitamesh", "menubar", "--status", "--json"],
      h2.deps,
    );
    expect(code2).toBe(0);
    const parsed = JSON.parse(h2.out.join("\n"));
    expect(parsed.accessMode).toBe("full_access");
    expect(parsed.webMonitorUrl).toBe("http://localhost:3000/monitor");
  });
});
