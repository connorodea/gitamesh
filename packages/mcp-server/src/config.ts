import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { AccessModeSchema, type AccessMode } from "@gitamesh/protocol";

/**
 * Configuration resolution for the MCP server process.
 *
 * `packages/cli` already has a `.gitamesh/config.yaml` file format and a
 * `resolveSettings()` loader (`packages/cli/src/config.ts`). This package
 * deliberately does NOT take a `workspace:*` dependency on `@gitamesh/cli`
 * to reuse it: `@gitamesh/cli` is an application package (its `index.ts`
 * barrel re-exports `cli.ts`, which imports `commander` and wires up every
 * CLI subcommand) rather than a focused library, and pulling in an
 * unrelated command-parsing surface just to reuse ~20 lines of flat-YAML
 * parsing would be the wrong coupling for a small MCP adapter. Instead this
 * file re-implements the same minimal parser and the same file
 * location/format (`.gitamesh/config.yaml`, `daemonUrl:` key) so a repo that
 * already has one from `gitamesh init` "just works" for the MCP server too,
 * without creating a cross-package dependency. If `@gitamesh/cli` ever
 * grows a slimmer `@gitamesh/cli-config`-style extraction, switch this file
 * to depend on that instead of duplicating.
 */

export const CONFIG_DIR_NAME = ".gitamesh";
export const CONFIG_FILE_NAME = "config.yaml";

/**
 * This package's own documented env vars, per its tool spec.
 * `GITAMESH_DAEMON_URL` / `GITAMESH_TOKEN` (the CLI's names) are also
 * accepted as a compatibility fallback, since the two adapters commonly
 * run in the same environment.
 */
export const DAEMON_URL_ENV_VAR = "GITAMESH_URL";
export const DAEMON_URL_ENV_VAR_CLI_COMPAT = "GITAMESH_DAEMON_URL";
export const TOKEN_ENV_VAR = "GITAMESH_TOKEN";
export const ACCESS_MODE_ENV_VAR = "GITAMESH_ACCESS_MODE";

/**
 * Default daemon base URL. `apps/daemon` binds to `127.0.0.1:8787` by
 * default (`GITAMESH_PORT`, see `apps/daemon/README.md`) — this matches
 * that, as does `packages/cli/src/config.ts`'s `DEFAULT_DAEMON_URL`.
 */
export const DEFAULT_DAEMON_URL = "http://127.0.0.1:8787";

export interface GitameshMcpConfig {
  /** Explicit shared memory configuration; absent means no memory subprocesses. */
  loopmem?: { executable: string; storeRoot: string };
  daemonUrl: string;
  token: string | null;
  tokenSource: "env" | "config" | "none";
  accessMode?: AccessMode;
}

function configFilePath(cwd: string): string {
  return path.join(cwd, CONFIG_DIR_NAME, CONFIG_FILE_NAME);
}

/**
 * Minimal duplicate of `packages/cli/src/config.ts`'s `parseFlatYaml` —
 * see that file's own doc comment for why this repo hand-rolls this
 * instead of carrying a YAML dependency. Kept byte-for-byte equivalent in
 * behavior (not import) so both packages read the same config file
 * identically.
 */
export function parseFlatYaml(contents: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const rawLine of contents.split("\n")) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("#")) continue;
    const colonIndex = line.indexOf(":");
    if (colonIndex === -1) continue;
    const key = line.slice(0, colonIndex).trim();
    let value = line.slice(colonIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (key.length > 0) {
      result[key] = value;
    }
  }
  return result;
}

async function loadConfigFile(cwd: string): Promise<Record<string, string> | null> {
  try {
    const contents = await fs.readFile(configFilePath(cwd), "utf8");
    return parseFlatYaml(contents);
  } catch {
    return null;
  }
}

async function isDirectoryPresent(dirPath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(dirPath);
    return stat.isDirectory();
  } catch {
    return false;
  }
}

async function resolveUnplugSafeStoreRoot(
  rawStoreRoot: string,
  env: NodeJS.ProcessEnv,
): Promise<string | undefined> {
  if (!path.isAbsolute(rawStoreRoot)) {
    throw new Error("GITAMESH_LOOPMEM_STORE must be an absolute shared store path.");
  }
  const resolved = path.resolve(rawStoreRoot);
  const volumeMatch = /^\/Volumes\/([^/]+)(?:\/|$)/.exec(resolved);
  if (!volumeMatch) {
    return resolved;
  }
  const volumeRoot = `/Volumes/${volumeMatch[1]}`;
  if (await isDirectoryPresent(volumeRoot)) {
    return resolved;
  }

  const rawFallback = env.GITAMESH_LOOPMEM_FALLBACK_STORE;
  if (rawFallback === "") {
    process.stderr.write(
      `[gitamesh-mcp] External volume ${volumeRoot} is not mounted; leaving LoopMem disabled.\n`,
    );
    return undefined;
  }
  const fallbackStore =
    rawFallback !== undefined
      ? rawFallback.trim()
      : path.join(os.homedir(), ".gitamesh", "memory", "loopmem");
  if (!path.isAbsolute(fallbackStore)) {
    throw new Error("GITAMESH_LOOPMEM_FALLBACK_STORE must be an absolute shared store path.");
  }
  const resolvedFallback = path.resolve(fallbackStore);
  process.stderr.write(
    `[gitamesh-mcp] External volume ${volumeRoot} is not mounted; falling back GITAMESH_LOOPMEM_STORE to ${resolvedFallback}\n`,
  );
  return resolvedFallback;
}

/**
 * Resolves the effective daemon URL + token for this MCP server process.
 *
 * Precedence for the URL: `GITAMESH_URL` > `GITAMESH_DAEMON_URL`
 * (cli-compat) > `.gitamesh/config.yaml`'s `daemonUrl` > `DEFAULT_DAEMON_URL`.
 * Precedence for the token: `GITAMESH_TOKEN` env var > a `token:` line
 * hand-added to the config file (same deliberately-unusual escape hatch
 * `packages/cli` supports — config files get committed, tokens must not).
 */
export async function resolveConfig(
  cwd: string = process.cwd(),
  env: NodeJS.ProcessEnv = process.env,
): Promise<GitameshMcpConfig> {
  const fileConfig = await loadConfigFile(cwd);
  const rawStoreRoot = env.GITAMESH_LOOPMEM_STORE ?? fileConfig?.loopmemStore;
  let memoryConfig: Pick<GitameshMcpConfig, "loopmem"> = {};
  if (rawStoreRoot !== undefined && rawStoreRoot !== "") {
    const effectiveStoreRoot = await resolveUnplugSafeStoreRoot(rawStoreRoot, env);
    if (effectiveStoreRoot !== undefined) {
      const executable = env.GITAMESH_LOOPMEM_BIN ?? fileConfig?.loopmemBin ?? "loopmem";
      if (!executable.trim()) throw new Error("GITAMESH_LOOPMEM_BIN must not be blank.");
      memoryConfig = { loopmem: { executable, storeRoot: effectiveStoreRoot } };
    }
  }

  const daemonUrl =
    env[DAEMON_URL_ENV_VAR] ??
    env[DAEMON_URL_ENV_VAR_CLI_COMPAT] ??
    fileConfig?.daemonUrl ??
    DEFAULT_DAEMON_URL;

  const rawAccessMode = env[ACCESS_MODE_ENV_VAR] ?? fileConfig?.accessMode;
  const parsedAccessMode = rawAccessMode
    ? AccessModeSchema.safeParse(rawAccessMode)
    : undefined;
  const accessModeConfig: Pick<GitameshMcpConfig, "accessMode"> =
    parsedAccessMode?.success ? { accessMode: parsedAccessMode.data } : {};

  const envToken = env[TOKEN_ENV_VAR];
  if (envToken && envToken.length > 0) {
    return { daemonUrl, token: envToken, tokenSource: "env", ...memoryConfig, ...accessModeConfig };
  }
  if (fileConfig?.token && fileConfig.token.length > 0) {
    return { daemonUrl, token: fileConfig.token, tokenSource: "config", ...memoryConfig, ...accessModeConfig };
  }
  return { daemonUrl, token: null, tokenSource: "none", ...memoryConfig, ...accessModeConfig };
}
