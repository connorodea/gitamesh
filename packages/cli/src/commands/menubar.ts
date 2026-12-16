import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import * as path from "node:path";
import type { Command } from "commander";
import { resolveSettings } from "../config.js";
import type { CliDeps } from "../context.js";
import { CliError, printJson } from "../output.js";
import { resolveDefaultTokenFromDisk } from "../sqlite-fallback.js";

export interface MenubarCommandOptions {
  status?: boolean;
  webUrl?: string;
  json?: boolean;
}

export function resolveMenubarPaths(cwd: string): {
  swiftSourcePath: string;
  binaryPath: string;
  appBundlePath: string;
} {
  const candidates = [
    path.resolve(cwd, "apps/menubar-macos"),
    path.resolve(cwd, "../menubar-macos"),
    path.resolve(cwd, "../../apps/menubar-macos"),
  ];
  const baseDir =
    candidates.find((dir) => existsSync(path.join(dir, "GitameshMenuBar.swift"))) ??
    candidates[0]!;
  return {
    swiftSourcePath: path.join(baseDir, "GitameshMenuBar.swift"),
    binaryPath: path.join(baseDir, "dist", "GitameshMenuBar"),
    appBundlePath: path.join(baseDir, "dist", "Gitamesh Monitor.app"),
  };
}

export function registerMenubarCommand(program: Command, deps: CliDeps): void {
  program
    .command("menubar")
    .description(
      "Launch or inspect the native macOS Menu Bar & Desktop agent communication monitor",
    )
    .option("--status", "Print macOS menu bar monitor status without launching")
    .option(
      "--web-url <url>",
      "Web frontend monitor URL",
      "http://localhost:3000/monitor",
    )
    .option("--json", "Emit machine-readable JSON")
    .action(async (options: MenubarCommandOptions) => {
      const settings = await resolveSettings(deps.cwd, deps.env);
      const { swiftSourcePath, binaryPath, appBundlePath } = resolveMenubarPaths(deps.cwd);
      const sourceExists = existsSync(swiftSourcePath);
      const binaryExists = existsSync(binaryPath);
      const appBundleExists = existsSync(appBundlePath);
      const isMac = process.platform === "darwin";

      if (options.status) {
        const payload = {
          platform: process.platform,
          supported: isMac,
          daemonUrl: settings.daemonUrl,
          accessMode: settings.accessMode,
          webMonitorUrl: options.webUrl ?? "http://localhost:3000/monitor",
          swiftSourcePath,
          sourceExists,
          binaryPath,
          binaryExists,
          appBundlePath,
          appBundleExists,
        };
        if (options.json) {
          printJson(deps.sink, payload);
        } else {
          deps.sink.log(`macOS Menu Bar Monitor (${isMac ? "supported" : "macOS required"})`);
          deps.sink.log(`  daemonUrl:     ${payload.daemonUrl}`);
          deps.sink.log(`  accessMode:    ${payload.accessMode}`);
          deps.sink.log(`  app bundle:    ${payload.appBundlePath} (${appBundleExists ? "built" : "not built"})`);
          deps.sink.log(`  binary:        ${payload.binaryPath} (${binaryExists ? "built" : "not built"})`);
          deps.sink.log(`  web monitor:   ${payload.webMonitorUrl}`);
        }
        return;
      }

      if (!isMac) {
        throw new CliError(
          `The native menu bar monitor requires macOS (current platform: ${process.platform}). Open the web monitor at ${options.webUrl ?? "http://localhost:3000/monitor"} instead.`,
        );
      }

      if (!binaryExists) {
        if (!sourceExists) {
          throw new CliError(
            `Could not locate GitameshMenuBar.swift at ${swiftSourcePath}.`,
          );
        }
        const buildScript = path.join(path.dirname(swiftSourcePath), "build-app.sh");
        const buildRes = existsSync(buildScript)
          ? spawnSync("bash", [buildScript], { stdio: "pipe", encoding: "utf8" })
          : spawnSync(
              "swiftc",
              ["-parse-as-library", "-O", swiftSourcePath, "-o", binaryPath],
              { stdio: "pipe", encoding: "utf8" },
            );
        if (buildRes.status !== 0) {
          throw new CliError(
            `Failed to compile GitameshMenuBar.swift: ${buildRes.stderr || "swiftc error"}`,
          );
        }
      }

      const effectiveToken = settings.token ?? resolveDefaultTokenFromDisk();
      const child = spawn(binaryPath, [], {
        detached: true,
        stdio: "ignore",
        env: {
          ...deps.env,
          GITAMESH_WORKSPACE: deps.cwd,
          GITAMESH_DAEMON_URL: settings.daemonUrl,
          GITAMESH_ACCESS_MODE: settings.accessMode,
          ...(effectiveToken ? { GITAMESH_TOKEN: effectiveToken } : {}),
        },
      });
      child.unref();

      const payload = {
        launched: true,
        pid: child.pid ?? null,
        binaryPath,
        appBundlePath,
        daemonUrl: settings.daemonUrl,
        accessMode: settings.accessMode,
        webMonitorUrl: options.webUrl ?? "http://localhost:3000/monitor",
      };

      if (options.json) {
        printJson(deps.sink, payload);
      } else {
        deps.sink.log(`Launched Gitamesh macOS Menu Bar monitor (pid: ${payload.pid ?? "background"})`);
        deps.sink.log(`  app bundle:  ${payload.appBundlePath}`);
        deps.sink.log(`  daemonUrl:   ${payload.daemonUrl}`);
        deps.sink.log(`  accessMode:  ${payload.accessMode}`);
        deps.sink.log(`  web monitor: ${payload.webMonitorUrl}`);
      }
    });
}
