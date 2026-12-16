import { promises as fs } from "node:fs";
import * as path from "node:path";
import { AccessModeSchema, type AccessMode } from "@gitamesh/protocol";

/**
 * Default daemon base URL, used when no `.gitamesh/config.yaml` exists yet
 * and `GITAMESH_DAEMON_URL` is unset.
 *
 * Matches the port `apps/daemon` binds by default (`GITAMESH_PORT`, see
 * `apps/daemon/README.md`) and `packages/mcp-server`'s default, so the
 * CLI, MCP server and daemon agree out of the box. (This was previously a
 * `4477` placeholder chosen before the daemon had an HTTP entry point.)
 */
export const DEFAULT_DAEMON_URL = "http://127.0.0.1:8787";

export const CONFIG_DIR_NAME = ".gitamesh";
export const CONFIG_FILE_NAME = "config.yaml";
export const TOKEN_ENV_VAR = "GITAMESH_TOKEN";
export const DAEMON_URL_ENV_VAR = "GITAMESH_DAEMON_URL";
export const ACCESS_MODE_ENV_VAR = "GITAMESH_ACCESS_MODE";
export const DEFAULT_ACCESS_MODE: AccessMode = "default";

export interface GitameshConfig {
  daemonUrl: string;
  /**
   * Intentionally almost never populated. `gitamesh init` never writes a
   * token field into the config file (config files get committed; tokens
   * must not). This field exists only so a user who deliberately opts in
   * by hand-editing the file is still respected — `resolveToken` always
   * prefers `GITAMESH_TOKEN` from the environment first.
   */
  token?: string;
  /**
   * Active agent access/permission mode (`default`, `auto_edit`, `plan`,
   * or `full_access` / bypass permissions). Toggled interactively with
   * Shift+Tab (`gitamesh mode --interactive` or `gitamesh mode --toggle`).
   */
  accessMode?: AccessMode;
  /** Optional shared LoopMem store root path (`GITAMESH_LOOPMEM_STORE` takes precedence). */
  loopmemStore?: string;
  /** Optional LoopMem binary path (`GITAMESH_LOOPMEM_BIN` takes precedence). */
  loopmemBin?: string;
}

export function configDirPath(cwd: string): string {
  return path.join(cwd, CONFIG_DIR_NAME);
}

export function configFilePath(cwd: string): string {
  return path.join(configDirPath(cwd), CONFIG_FILE_NAME);
}

/**
 * Minimal hand-rolled parser for the CLI's own flat `key: value`
 * configuration format. Deliberately not a general YAML parser (this repo
 * carries no YAML dependency anywhere else): the config file only ever has
 * a couple of top-level string keys and comment lines starting with `#`.
 * If richer config needs ever arise, swap this for a real YAML library —
 * the file's syntax is a valid subset of YAML either way, so nothing that
 * reads it today would need to change.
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

export function serializeConfig(config: GitameshConfig): string {
  const lines = [
    "# Gitamesh CLI configuration.",
    "#",
    "# Do NOT put a token here — this file is meant to be committed.",
    `# Set ${TOKEN_ENV_VAR} in your shell environment instead:`,
    `#   export ${TOKEN_ENV_VAR}=gm_...`,
    "",
    `daemonUrl: ${config.daemonUrl}`,
  ];
  if (config.token && config.token.length > 0) {
    lines.push(`token: ${config.token}`);
  }
  if (config.accessMode && config.accessMode !== DEFAULT_ACCESS_MODE) {
    lines.push(`accessMode: ${config.accessMode}`);
  }
  if (config.loopmemStore && config.loopmemStore.length > 0) {
    lines.push(`loopmemStore: ${config.loopmemStore}`);
  }
  if (config.loopmemBin && config.loopmemBin.length > 0) {
    lines.push(`loopmemBin: ${config.loopmemBin}`);
  }
  return `${lines.join("\n")}\n`;
}

export async function configExists(cwd: string): Promise<boolean> {
  try {
    await fs.access(configFilePath(cwd));
    return true;
  } catch {
    return false;
  }
}

export async function writeConfig(cwd: string, config: GitameshConfig): Promise<string> {
  const dir = configDirPath(cwd);
  await fs.mkdir(dir, { recursive: true });
  const filePath = configFilePath(cwd);
  await fs.writeFile(filePath, serializeConfig(config), "utf8");
  return filePath;
}

/**
 * Loads `.gitamesh/config.yaml` if present. Returns `null` (not a throw)
 * when the file does not exist — callers decide whether that is fatal
 * (`doctor` reports it as a failed check; most daemon-talking commands
 * fall back to `GITAMESH_DAEMON_URL` / `DEFAULT_DAEMON_URL`).
 */
export async function loadConfig(cwd: string): Promise<GitameshConfig | null> {
  const filePath = configFilePath(cwd);
  let contents: string;
  try {
    contents = await fs.readFile(filePath, "utf8");
  } catch {
    return null;
  }
  const parsed = parseFlatYaml(contents);
  const daemonUrl = parsed.daemonUrl ?? DEFAULT_DAEMON_URL;
  const config: GitameshConfig = { daemonUrl };
  if (parsed.token) {
    config.token = parsed.token;
  }
  if (parsed.accessMode) {
    const parsedMode = AccessModeSchema.safeParse(parsed.accessMode);
    if (parsedMode.success) {
      config.accessMode = parsedMode.data;
    }
  }
  if (parsed.loopmemStore) {
    config.loopmemStore = parsed.loopmemStore;
  }
  if (parsed.loopmemBin) {
    config.loopmemBin = parsed.loopmemBin;
  }
  return config;
}

export interface ResolvedSettings {
  daemonUrl: string;
  token: string | null;
  /** Where the token came from, for `doctor`/`status` diagnostics. */
  tokenSource: "env" | "config" | "none";
  accessMode: AccessMode;
  loopmemStore?: string;
  loopmemBin?: string;
}

/**
 * Resolves the effective daemon URL + token for a command run from `cwd`.
 *
 * Precedence: `GITAMESH_URL` > `GITAMESH_DAEMON_URL` > config file's `daemonUrl` >
 * `DEFAULT_DAEMON_URL`. For the token: `GITAMESH_TOKEN` env var always
 * wins over a (deliberately unusual) `token:` line hand-added to the
 * config file.
 */
export async function resolveSettings(
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<ResolvedSettings> {
  const config = await loadConfig(cwd);

  const daemonUrl = env.GITAMESH_URL ?? env[DAEMON_URL_ENV_VAR] ?? config?.daemonUrl ?? DEFAULT_DAEMON_URL;

  const envModeRaw = env[ACCESS_MODE_ENV_VAR];
  const envModeParsed = envModeRaw ? AccessModeSchema.safeParse(envModeRaw) : null;
  const accessMode: AccessMode =
    (envModeParsed?.success ? envModeParsed.data : undefined) ??
    config?.accessMode ??
    DEFAULT_ACCESS_MODE;

  const loopmemExtras: Pick<ResolvedSettings, "loopmemStore" | "loopmemBin"> = {
    ...(env.GITAMESH_LOOPMEM_STORE ?? config?.loopmemStore
      ? { loopmemStore: env.GITAMESH_LOOPMEM_STORE ?? config?.loopmemStore }
      : {}),
    ...(env.GITAMESH_LOOPMEM_BIN ?? config?.loopmemBin
      ? { loopmemBin: env.GITAMESH_LOOPMEM_BIN ?? config?.loopmemBin }
      : {}),
  };

  const envToken = env[TOKEN_ENV_VAR];
  if (envToken && envToken.length > 0) {
    return { daemonUrl, token: envToken, tokenSource: "env", accessMode, ...loopmemExtras };
  }
  if (config?.token && config.token.length > 0) {
    return { daemonUrl, token: config.token, tokenSource: "config", accessMode, ...loopmemExtras };
  }
  return { daemonUrl, token: null, tokenSource: "none", accessMode, ...loopmemExtras };
}

/** Masks a token for display: shows only its last 4 characters. */
export function maskToken(token: string): string {
  if (token.length <= 4) {
    return "*".repeat(token.length);
  }
  return `${"*".repeat(token.length - 4)}${token.slice(-4)}`;
}
