import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { runCli } from "../src/cli.js";
import { handleInteractiveKey } from "../src/commands/mode.js";
import { loadConfig } from "../src/config.js";
import { createFakeSink } from "./support/fake-sink.js";

describe("gitamesh mode", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "gitamesh-cli-mode-"));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("displays default permissions mode when unconfigured", async () => {
    const sink = createFakeSink();
    const code = await runCli(["node", "gitamesh", "mode"], { cwd: dir, env: {}, sink });
    expect(code).toBe(0);
    expect(sink.logs.join("\n")).toContain("Default permissions");
  });

  it("sets full_access mode via argument or --bypass and persists to config", async () => {
    const sink = createFakeSink();
    const code = await runCli(["node", "gitamesh", "mode", "--bypass"], {
      cwd: dir,
      env: {},
      sink,
    });
    expect(code).toBe(0);
    const out = sink.logs.join("\n");
    expect(out).toContain("Full access");
    expect(out).toContain("Unrestricted access to the internet and any file on your computer");

    const cfg = await loadConfig(dir);
    expect(cfg?.accessMode).toBe("full_access");

    const jsonSink = createFakeSink();
    const jsonCode = await runCli(["node", "gitamesh", "mode", "--json"], {
      cwd: dir,
      env: {},
      sink: jsonSink,
    });
    expect(jsonCode).toBe(0);
    const parsed = JSON.parse(jsonSink.logs.join("\n"));
    expect(parsed).toEqual({
      mode: "full_access",
      label: "Full access",
      description: "Unrestricted access to the internet and any file on your computer",
      bypassPermissions: true,
    });
  });

  it("cycles through all modes with --toggle (Shift+Tab equivalent)", async () => {
    const step = async () => {
      const sink = createFakeSink();
      const code = await runCli(["node", "gitamesh", "mode", "--toggle", "--json"], {
        cwd: dir,
        env: {},
        sink,
      });
      expect(code).toBe(0);
      return JSON.parse(sink.logs.join("\n")).mode as string;
    };

    expect(await step()).toBe("auto_edit");
    expect(await step()).toBe("plan");
    expect(await step()).toBe("full_access");
    expect(await step()).toBe("default");
  });

  it("handles Shift+Tab (\\x1b[Z) in handleInteractiveKey to cycle into full_access", () => {
    const s1 = handleInteractiveKey("default", "\x1b[Z");
    expect(s1).toEqual({ mode: "auto_edit", done: false, cancelled: false });

    const s2 = handleInteractiveKey(s1.mode, "\x1b[Z");
    expect(s2).toEqual({ mode: "plan", done: false, cancelled: false });

    const s3 = handleInteractiveKey(s2.mode, "\x1b[Z");
    expect(s3).toEqual({ mode: "full_access", done: false, cancelled: false });

    const confirm = handleInteractiveKey(s3.mode, "\r");
    expect(confirm).toEqual({ mode: "full_access", done: true, cancelled: false });
  });

  it("fails with exit code 1 on an invalid mode name", async () => {
    const sink = createFakeSink();
    const code = await runCli(["node", "gitamesh", "mode", "not_a_mode"], {
      cwd: dir,
      env: {},
      sink,
    });
    expect(code).toBe(1);
    expect(sink.errors.join("\n")).toContain('Invalid access mode "not_a_mode"');
  });
});
