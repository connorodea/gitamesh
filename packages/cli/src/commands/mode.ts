import {
  ACCESS_MODES,
  ACCESS_MODE_DESCRIPTORS,
  AccessModeSchema,
  nextAccessMode,
  type AccessMode,
} from "@gitamesh/protocol";
import { Command } from "commander";

import { DEFAULT_DAEMON_URL, loadConfig, resolveSettings, writeConfig } from "../config.js";
import type { CliDeps } from "../context.js";
import { CliError, printJson } from "../output.js";

export function formatAccessModeBanner(mode: AccessMode): string[] {
  const descriptor = ACCESS_MODE_DESCRIPTORS[mode];
  const icon = descriptor.bypassPermissions ? "[!]" : "[*]";
  return [
    "╭──────────────────────────────────────────────────────────────────────────╮",
    `│  ${icon} ${descriptor.label.padEnd(64)} ✓  │`,
    `│      ${descriptor.description.padEnd(67)} │`,
    "╰──────────────────────────────────────────────────────────────────────────╯",
    `Mode: ${descriptor.mode} (bypassPermissions=${descriptor.bypassPermissions}) · Shift+Tab to toggle`,
  ];
}

export interface InteractiveKeyResult {
  mode: AccessMode;
  done: boolean;
  cancelled: boolean;
}

/**
 * Pure keystroke reducer for interactive mode selection.
 * `\x1b[Z` is the standard ANSI escape sequence for `Shift+Tab`.
 */
export function handleInteractiveKey(current: AccessMode, chunk: string): InteractiveKeyResult {
  if (chunk === "\x1b[Z" || chunk === "\t") {
    return { mode: nextAccessMode(current), done: false, cancelled: false };
  }
  if (chunk === "\r" || chunk === "\n") {
    return { mode: current, done: true, cancelled: false };
  }
  if (chunk === "\x03" || chunk === "\x1b") {
    return { mode: current, done: true, cancelled: true };
  }
  return { mode: current, done: false, cancelled: false };
}

export function registerModeCommand(program: Command, deps: CliDeps): void {
  program
    .command("mode [targetMode]")
    .description(
      "View or set the agent permission mode (default, auto_edit, plan, full_access) or toggle with Shift+Tab",
    )
    .option("--toggle", "Cycle to the next access mode (equivalent to pressing Shift+Tab)", false)
    .option("--bypass", "Shortcut to enable full_access (bypass permissions) mode", false)
    .option("-i, --interactive", "Interactive raw-mode selector (press Shift+Tab to cycle, Enter to save)", false)
    .option("--json", "Machine-readable output", false)
    .action(
      async (
        targetMode: string | undefined,
        options: { toggle: boolean; bypass: boolean; interactive: boolean; json: boolean },
      ) => {
        const settings = await resolveSettings(deps.cwd, deps.env);
        let finalMode: AccessMode = settings.accessMode;
        let mutated = false;

        if (options.interactive && process.stdin.isTTY && typeof process.stdin.setRawMode === "function") {
          finalMode = await runInteractiveModePrompt(finalMode, deps);
          mutated = finalMode !== settings.accessMode;
        } else if (options.bypass) {
          finalMode = "full_access";
          mutated = true;
        } else if (options.toggle) {
          finalMode = nextAccessMode(settings.accessMode);
          mutated = true;
        } else if (targetMode !== undefined) {
          const parsed = AccessModeSchema.safeParse(targetMode);
          if (!parsed.success) {
            throw new CliError(
              `Invalid access mode "${targetMode}". Expected one of: ${ACCESS_MODES.join(", ")}`,
            );
          }
          finalMode = parsed.data;
          mutated = true;
        }

        if (mutated) {
          const existing = await loadConfig(deps.cwd);
          await writeConfig(deps.cwd, {
            daemonUrl: existing?.daemonUrl ?? settings.daemonUrl ?? DEFAULT_DAEMON_URL,
            ...(existing?.token ? { token: existing.token } : {}),
            accessMode: finalMode,
          });
        }

        if (options.json) {
          printJson(deps.sink, ACCESS_MODE_DESCRIPTORS[finalMode]);
          return;
        }

        for (const line of formatAccessModeBanner(finalMode)) {
          deps.sink.log(line);
        }
      },
    );
}

async function runInteractiveModePrompt(initial: AccessMode, deps: CliDeps): Promise<AccessMode> {
  let current = initial;
  const stdin = process.stdin;
  const wasRaw = stdin.isRaw;
  stdin.setRawMode(true);
  stdin.resume();
  stdin.setEncoding("utf8");

  const render = () => {
    for (const line of formatAccessModeBanner(current)) {
      deps.sink.log(line);
    }
  };
  render();

  return new Promise<AccessMode>((resolve) => {
    const onData = (chunk: string | Buffer) => {
      const str = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      const next = handleInteractiveKey(current, str);
      current = next.mode;
      if (next.done) {
        stdin.off("data", onData);
        stdin.setRawMode(Boolean(wasRaw));
        stdin.pause();
        resolve(next.cancelled ? initial : current);
        return;
      }
      render();
    };
    stdin.on("data", onData);
  });
}
