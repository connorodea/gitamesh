import { describe, expect, it } from "vitest";
import { runCli } from "../src/cli.js";

describe("gitamesh completion <bash|zsh|fish>", () => {
  it("generates dynamic bash, zsh, and fish completion scripts covering all top-level and nested subcommands", async () => {
    for (const shell of ["bash", "zsh", "fish"] as const) {
      const logs: string[] = [];
      const errors: string[] = [];
      const code = await runCli(["node", "gitamesh", "completion", shell], {
        cwd: "/tmp",
        env: {},
        sink: {
          log: (m) => logs.push(m),
          error: (e) => errors.push(e),
        },
      });
      expect(code).toBe(0);
      expect(errors).toEqual([]);
      const script = logs.join("\n");
      // Verify core & Wave 5-8 commands are dynamically discovered
      expect(script).toContain("workflow");
      expect(script).toContain("instantiate");
      expect(script).toContain("assign-plan");
      expect(script).toContain("admin");
      expect(script).toContain("compact");
      expect(script).toContain("openapi");
      expect(script).toContain("webhook");
      expect(script).toContain("compare");
      expect(script).toContain("budget");
    }
  });

  it("exits non-zero with helpful error on unsupported shell name", async () => {
    const errors: string[] = [];
    const code = await runCli(["node", "gitamesh", "completion", "powershell"], {
      cwd: "/tmp",
      env: {},
      sink: {
        log: () => {},
        error: (e) => errors.push(e),
      },
    });
    expect(code).toBe(1);
    expect(errors[0]).toContain("Expected one of: bash, zsh, fish");
  });
});
