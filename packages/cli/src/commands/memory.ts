import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { Command } from "commander";

import { loadConfig } from "../config.js";
import type { CliDeps, LoopMemExecFn } from "../context.js";
import { resolveBody } from "../body.js";
import { CliError, printJson, printTable } from "../output.js";

const MEMORY_KINDS = ["constraint", "decision", "fact", "failure", "next"] as const;
type MemoryKind = (typeof MEMORY_KINDS)[number];

export interface LoopMemEntry {
  id: number;
  kind: MemoryKind;
  text: string;
  evidence: string[];
  supersedes: number | null;
  provenance?: {
    agent_id: string;
    session_id: string;
    recorded_at_unix_ms: number;
  } | null;
}

export interface LoopMemStoreInfo {
  namespace: string;
  description: string;
  store: string;
  stored_memories: number;
  active_memories: number;
  max_context_bytes: number;
}

export interface LoopMemRecallResult {
  namespace: string;
  memories: LoopMemEntry[];
  total_matches: number;
  has_more: boolean;
}

const DEFAULT_LIMITS = {
  timeoutMs: 10_000,
  maxOutputBytes: 1_048_576,
};

function isPosSafeInt(v: unknown): v is number {
  return typeof v === "number" && Number.isSafeInteger(v) && v > 0;
}

function isNonNegSafeInt(v: unknown): v is number {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function parseLoopMemEntry(raw: unknown): LoopMemEntry {
  if (!isPlainObject(raw)) throw new Error("expected object");
  if (!isPosSafeInt(raw.id)) throw new Error("invalid id");
  if (typeof raw.kind !== "string" || !MEMORY_KINDS.includes(raw.kind as MemoryKind)) {
    throw new Error("invalid kind");
  }
  if (typeof raw.text !== "string" || raw.text.length === 0) throw new Error("invalid text");
  if (!Array.isArray(raw.evidence) || !raw.evidence.every((e) => typeof e === "string")) {
    throw new Error("invalid evidence");
  }
  if (raw.supersedes !== null && !isPosSafeInt(raw.supersedes)) {
    throw new Error("invalid supersedes");
  }
  let provenance: LoopMemEntry["provenance"];
  if (raw.provenance === null || raw.provenance === undefined) {
    provenance = raw.provenance ?? undefined;
  } else if (isPlainObject(raw.provenance)) {
    if (
      typeof raw.provenance.agent_id !== "string" ||
      raw.provenance.agent_id.length === 0 ||
      typeof raw.provenance.session_id !== "string" ||
      raw.provenance.session_id.length === 0 ||
      !isNonNegSafeInt(raw.provenance.recorded_at_unix_ms)
    ) {
      throw new Error("invalid provenance");
    }
    provenance = {
      agent_id: raw.provenance.agent_id,
      session_id: raw.provenance.session_id,
      recorded_at_unix_ms: raw.provenance.recorded_at_unix_ms,
    };
  } else {
    throw new Error("invalid provenance");
  }
  return {
    id: raw.id,
    kind: raw.kind as MemoryKind,
    text: raw.text,
    evidence: raw.evidence as string[],
    supersedes: raw.supersedes as number | null,
    ...(provenance !== undefined ? { provenance } : {}),
  };
}

function parseLoopMemStore(raw: unknown, expectedNs: string): LoopMemStoreInfo {
  if (!isPlainObject(raw)) throw new Error("expected object");
  if (
    raw.namespace !== expectedNs ||
    typeof raw.description !== "string" ||
    typeof raw.store !== "string" ||
    !isNonNegSafeInt(raw.stored_memories) ||
    !isNonNegSafeInt(raw.active_memories) ||
    !isPosSafeInt(raw.max_context_bytes)
  ) {
    throw new Error("invalid store info");
  }
  return {
    namespace: raw.namespace,
    description: raw.description,
    store: raw.store,
    stored_memories: raw.stored_memories,
    active_memories: raw.active_memories,
    max_context_bytes: raw.max_context_bytes,
  };
}

function parseLoopMemRecall(raw: unknown, expectedNs: string): LoopMemRecallResult {
  if (!isPlainObject(raw)) throw new Error("expected object");
  if (
    raw.namespace !== expectedNs ||
    !Array.isArray(raw.memories) ||
    !isNonNegSafeInt(raw.total_matches) ||
    typeof raw.has_more !== "boolean"
  ) {
    throw new Error("invalid recall result");
  }
  return {
    namespace: raw.namespace,
    memories: raw.memories.map(parseLoopMemEntry),
    total_matches: raw.total_matches,
    has_more: raw.has_more,
  };
}

/** Repository IDs, not cwd, choose memory namespaces across agent worktrees. */
export function memoryNamespace(repositoryId: string): string {
  return `repo-${createHash("sha256").update(repositoryId, "utf8").digest("hex")}`;
}

const defaultLoopMemExec: LoopMemExecFn = (executable, args, limits) =>
  new Promise((resolve, reject) => {
    execFile(
      executable,
      args,
      {
        encoding: "utf8",
        timeout: limits.timeoutMs,
        maxBuffer: limits.maxOutputBytes,
        killSignal: "SIGKILL",
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error) {
          if (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
            reject(new CliError("LoopMem output exceeded the 1 MiB byte limit."));
          } else if (error.killed) {
            reject(new CliError("LoopMem exceeded the 10-second command timeout."));
          } else if (error.code === "ENOENT") {
            reject(
              new CliError(
                `LoopMem executable "${executable}" was not found. Set GITAMESH_LOOPMEM_BIN or pass --bin <path>.`,
              ),
            );
          } else if (/^LoopMem error: memory \d+ is already superseded\s*$/m.test(stderr)) {
            reject(new CliError("Memory conflict: recall latest memory before superseding an entry."));
          } else {
            reject(new CliError("LoopMem command failed. Check the shared store path and arguments."));
          }
          return;
        }
        resolve(stdout);
      },
    );
  });

async function isDirectoryPresent(dirPath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(dirPath);
    return stat.isDirectory();
  } catch {
    return false;
  }
}

async function resolveLoopMemSettings(
  deps: CliDeps,
  opts: { store?: string; bin?: string },
): Promise<{ storeRoot: string; executable: string; exec: LoopMemExecFn }> {
  const fileConfig =
    opts.store === undefined || opts.bin === undefined ? await loadConfig(deps.cwd) : null;
  const rawStoreRoot = (
    opts.store ??
    deps.env.GITAMESH_LOOPMEM_STORE ??
    fileConfig?.loopmemStore ??
    ""
  ).trim();
  if (!rawStoreRoot || !isAbsolute(rawStoreRoot)) {
    throw new CliError(
      "LoopMem requires an absolute shared store path: set GITAMESH_LOOPMEM_STORE or pass --store <abs-path>.",
    );
  }
  let storeRoot = resolve(rawStoreRoot);
  if (opts.store === undefined) {
    const volumeMatch = /^\/Volumes\/([^/]+)(?:\/|$)/.exec(storeRoot);
    if (volumeMatch) {
      const volumeRoot = `/Volumes/${volumeMatch[1]}`;
      if (!(await isDirectoryPresent(volumeRoot))) {
        const rawFallback = deps.env.GITAMESH_LOOPMEM_FALLBACK_STORE;
        if (rawFallback === "") {
          throw new CliError(
            `External LoopMem volume ${volumeRoot} is not mounted and fallback store is disabled.`,
          );
        }
        const fallbackCandidate = (
          rawFallback ?? join(os.homedir(), ".gitamesh", "memory", "loopmem")
        ).trim();
        if (!fallbackCandidate || !isAbsolute(fallbackCandidate)) {
          throw new CliError("GITAMESH_LOOPMEM_FALLBACK_STORE must be an absolute shared store path.");
        }
        storeRoot = resolve(fallbackCandidate);
        deps.sink.error(
          `[gitamesh] External volume ${volumeRoot} is not mounted; falling back LoopMem store to ${storeRoot}`,
        );
      }
    }
  }
  const executable = (
    opts.bin ??
    deps.env.GITAMESH_LOOPMEM_BIN ??
    fileConfig?.loopmemBin ??
    "loopmem"
  ).trim();
  if (!executable) {
    throw new CliError("LoopMem executable cannot be empty.");
  }
  return {
    storeRoot,
    executable,
    exec: deps.loopmemExec ?? defaultLoopMemExec,
  };
}

async function runLoopMemJson<T>(
  deps: CliDeps,
  opts: { store?: string; bin?: string },
  repositoryId: string,
  subArgs: string[],
  parse: (parsed: unknown) => T,
): Promise<T> {
  const { storeRoot, executable, exec } = await resolveLoopMemSettings(deps, opts);
  const raw = await exec(
    executable,
    ["--store", storeRoot, "--namespace", memoryNamespace(repositoryId), ...subArgs],
    DEFAULT_LIMITS,
  );
  try {
    return parse(JSON.parse(raw));
  } catch {
    throw new CliError("LoopMem returned a response that does not match the shared-memory protocol.");
  }
}

export function registerMemoryCommands(program: Command, deps: CliDeps): void {
  const memory = program
    .command("memory")
    .description("Shared cross-agent repository memory via LoopMem (init, remember, recall, get, context)");

  memory
    .command("init")
    .description("Initialize a repository memory namespace in the shared LoopMem store")
    .requiredOption("--repository-id <id>", "repository id")
    .option("--goal <text>", "optional repository memory goal/description")
    .option("--store <absPath>", "override GITAMESH_LOOPMEM_STORE")
    .option("--bin <executable>", "override GITAMESH_LOOPMEM_BIN")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        repositoryId: string;
        goal?: string;
        store?: string;
        bin?: string;
        json: boolean;
      }) => {
        const expectedNs = memoryNamespace(options.repositoryId);
        const store = await runLoopMemJson(
          deps,
          options,
          options.repositoryId,
          ["init", ...(options.goal !== undefined ? [`--goal=${options.goal}`] : [])],
          (raw) => parseLoopMemStore(raw, expectedNs),
        );
        if (options.json) {
          printJson(deps.sink, { store });
        } else {
          deps.sink.log(
            `Initialized LoopMem namespace ${store.namespace} (${store.active_memories} active / ${store.stored_memories} total).`,
          );
        }
      },
    );

  memory
    .command("remember")
    .description("Save a durable fact, decision, constraint, failure, or next action with provenance")
    .requiredOption("--repository-id <id>", "repository id")
    .requiredOption("--kind <kind>", "constraint | decision | fact | failure | next")
    .requiredOption("--text <text|@file|->", "memory text, @path, or - for stdin")
    .requiredOption("--agent-id <id>", "recording agent id")
    .option("--workspace-session-id <id>", "workspace session id (defaults to ws_<agentId>)")
    .option("--evidence <ref>", "supporting reference (repeatable)", collect, [] as string[])
    .option("--task-id <id>", "optional task id added to evidence as gitamesh:task:<id>")
    .option("--attempt-id <id>", "optional attempt id added to evidence as gitamesh:attempt:<id>")
    .option("--supersedes <id>", "numeric memory id this entry replaces")
    .option("--store <absPath>", "override GITAMESH_LOOPMEM_STORE")
    .option("--bin <executable>", "override GITAMESH_LOOPMEM_BIN")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        repositoryId: string;
        kind: string;
        text: string;
        agentId: string;
        workspaceSessionId?: string;
        evidence: string[];
        taskId?: string;
        attemptId?: string;
        supersedes?: string;
        store?: string;
        bin?: string;
        json: boolean;
      }) => {
        if (!MEMORY_KINDS.includes(options.kind as MemoryKind)) {
          throw new CliError(`--kind must be one of ${MEMORY_KINDS.join(", ")}, got "${options.kind}"`);
        }
        const sessionId = options.workspaceSessionId ?? `ws_${options.agentId}`;
        const text = await resolveBody(options.text, deps);
        const evidence = [...options.evidence];
        if (options.taskId) evidence.push(`gitamesh:task:${options.taskId}`);
        if (options.attemptId) evidence.push(`gitamesh:attempt:${options.attemptId}`);

        const args = [
          "remember",
          "--kind",
          options.kind,
          `--text=${text}`,
          `--agent=${options.agentId}`,
          `--session=${sessionId}`,
        ];
        for (const ref of evidence) args.push(`--evidence=${ref}`);
        if (options.supersedes !== undefined) {
          const sup = Number(options.supersedes);
          if (!Number.isInteger(sup) || sup <= 0) {
            throw new CliError(`--supersedes must be a positive integer, got "${options.supersedes}"`);
          }
          args.push(`--supersedes=${sup}`);
        }

        const saved = await runLoopMemJson(deps, options, options.repositoryId, args, (raw) => {
          const entry = parseLoopMemEntry(raw);
          if (
            entry.provenance?.agent_id !== options.agentId ||
            entry.provenance.session_id !== sessionId
          ) {
            throw new Error("provenance mismatch");
          }
          return entry;
        });
        const payload = { namespace: memoryNamespace(options.repositoryId), memory: saved };
        if (options.json) {
          printJson(deps.sink, payload);
        } else {
          deps.sink.log(`Saved memory #${saved.id} [${saved.kind}] in ${payload.namespace}.`);
        }
      },
    );

  memory
    .command("recall")
    .description("Query shared repository memory")
    .requiredOption("--repository-id <id>", "repository id")
    .option("--query <text>", "substring/text filter")
    .option("--kind <kind>", "constraint | decision | fact | failure | next")
    .option("--agent-id <id>", "filter by provenance agent id")
    .option("--workspace-session-id <id>", "filter by provenance session id")
    .option("--include-superseded", "include superseded entries", false)
    .option("--before-id <id>", "exclusive upper id cursor for pagination")
    .option("--limit <n>", "max entries to return (1..500)")
    .option("--store <absPath>", "override GITAMESH_LOOPMEM_STORE")
    .option("--bin <executable>", "override GITAMESH_LOOPMEM_BIN")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        repositoryId: string;
        query?: string;
        kind?: string;
        agentId?: string;
        workspaceSessionId?: string;
        includeSuperseded: boolean;
        beforeId?: string;
        limit?: string;
        store?: string;
        bin?: string;
        json: boolean;
      }) => {
        if (options.kind !== undefined && !MEMORY_KINDS.includes(options.kind as MemoryKind)) {
          throw new CliError(`--kind must be one of ${MEMORY_KINDS.join(", ")}, got "${options.kind}"`);
        }
        const args = ["recall"];
        if (options.query !== undefined) args.push(`--query=${options.query}`);
        if (options.kind !== undefined) args.push("--kind", options.kind);
        if (options.agentId !== undefined) args.push(`--agent=${options.agentId}`);
        if (options.workspaceSessionId !== undefined) args.push(`--session=${options.workspaceSessionId}`);
        if (options.includeSuperseded) args.push("--include-superseded");
        if (options.beforeId !== undefined) {
          const bid = Number(options.beforeId);
          if (!Number.isInteger(bid) || bid <= 0) {
            throw new CliError(`--before-id must be a positive integer, got "${options.beforeId}"`);
          }
          args.push(`--before-id=${bid}`);
        }
        if (options.limit !== undefined) {
          const lim = Number(options.limit);
          if (!Number.isInteger(lim) || lim < 1 || lim > 500) {
            throw new CliError(`--limit must be an integer in 1..500, got "${options.limit}"`);
          }
          args.push(`--limit=${lim}`);
        }

        const expectedNs = memoryNamespace(options.repositoryId);
        const recalled = await runLoopMemJson(deps, options, options.repositoryId, args, (raw) =>
          parseLoopMemRecall(raw, expectedNs),
        );
        if (options.json) {
          printJson(deps.sink, recalled);
        } else {
          printTable(
            deps.sink,
            ["id", "kind", "agent_id", "supersedes", "text"],
            recalled.memories.map((m) => ({
              id: m.id,
              kind: m.kind,
              agent_id: m.provenance?.agent_id ?? null,
              supersedes: m.supersedes,
              text: m.text,
            })),
          );
        }
      },
    );

  memory
    .command("get <id>")
    .description("Read one memory entry by numeric id")
    .requiredOption("--repository-id <id>", "repository id")
    .option("--store <absPath>", "override GITAMESH_LOOPMEM_STORE")
    .option("--bin <executable>", "override GITAMESH_LOOPMEM_BIN")
    .option("--json", "machine-readable output", false)
    .action(
      async (
        rawId: string,
        options: { repositoryId: string; store?: string; bin?: string; json: boolean },
      ) => {
        const id = Number(rawId);
        if (!Number.isInteger(id) || id <= 0) {
          throw new CliError(`<id> must be a positive integer, got "${rawId}"`);
        }
        const entry = await runLoopMemJson(
          deps,
          options,
          options.repositoryId,
          ["get", String(id)],
          (raw) => {
            const parsed = parseLoopMemEntry(raw);
            if (parsed.id !== id) throw new Error("id mismatch");
            return parsed;
          },
        );
        printJson(deps.sink, { namespace: memoryNamespace(options.repositoryId), memory: entry });
      },
    );

  memory
    .command("context")
    .description("Build a bounded Markdown context packet from shared repository memory")
    .requiredOption("--repository-id <id>", "repository id")
    .option("--store <absPath>", "override GITAMESH_LOOPMEM_STORE")
    .option("--bin <executable>", "override GITAMESH_LOOPMEM_BIN")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: { repositoryId: string; store?: string; bin?: string; json: boolean }) => {
        const { storeRoot, executable, exec } = await resolveLoopMemSettings(deps, options);
        const ns = memoryNamespace(options.repositoryId);
        const output = await exec(
          executable,
          ["--store", storeRoot, "--namespace", ns, "context"],
          DEFAULT_LIMITS,
        );
        if (!output.trim()) {
          throw new CliError("LoopMem returned empty context.");
        }
        if (options.json) {
          printJson(deps.sink, { namespace: ns, context: output });
        } else {
          deps.sink.log(output.replace(/\n$/, ""));
        }
      },
    );
}

function collect(value: string, previous: string[]): string[] {
  return [...previous, value];
}
