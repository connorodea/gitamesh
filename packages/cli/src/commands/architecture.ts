import { Command } from "commander";
import {
  ARCHITECTURE,
  architectureReads,
  architectureWrites,
  type ArchitectureAction,
  type ArchitectureRequest,
} from "@gitamesh/protocol";
import { GitameshClientError } from "../client.js";
import { createClient, type CliDeps } from "../context.js";
import { EngineeringExit } from "./engineering.js";

const READ_ACTIONS = new Set<string>(architectureReads);
const ALL_ACTIONS: readonly ArchitectureAction[] = [...architectureReads, ...architectureWrites];

interface ArchCliOptions {
  repo?: string;
  all?: boolean;
  dryRun?: boolean;
  json?: boolean;
  agentId?: string;
  workspaceSessionId?: string;
  findingId?: string;
  snapshot?: string;
  path?: string[];
  component?: string;
  from?: string;
  to?: string;
  taskId?: string;
  attemptId?: string;
}

function collectList(value: string, prev: string[] = []): string[] {
  return [...prev, value];
}

function buildPayload(opts: ArchCliOptions): ArchitectureRequest {
  const payload: ArchitectureRequest = {};
  if (opts.repo) payload.repo = opts.repo;
  if (opts.all) payload.all = true;
  if (opts.dryRun) payload.dryRun = true;
  if (opts.agentId) payload.agentId = opts.agentId;
  if (opts.workspaceSessionId) payload.workspaceSessionId = opts.workspaceSessionId;
  if (opts.findingId) payload.findingId = opts.findingId;
  if (opts.snapshot) payload.snapshot = opts.snapshot;
  if (opts.path && opts.path.length > 0) payload.paths = opts.path;
  if (opts.component) payload.component = opts.component;
  if (opts.from) payload.from = opts.from;
  if (opts.to) payload.to = opts.to;
  if (opts.taskId) payload.taskId = opts.taskId;
  if (opts.attemptId) payload.attemptId = opts.attemptId;
  return payload;
}

async function runArchitectureAction(
  action: ArchitectureAction,
  opts: ArchCliOptions,
  deps: CliDeps,
): Promise<void> {
  const controller = new AbortController();
  const onSignal = () => controller.abort();
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  const emitFailure = (code: string, message: string, status?: number, exitCode = 2): never => {
    const envelope = {
      protocol: ARCHITECTURE,
      command: action,
      ok: false,
      result: null,
      error: {
        code,
        ...(status !== undefined ? { status } : {}),
        message,
      },
    };
    if (opts.json) {
      deps.sink.log(JSON.stringify(envelope));
    } else {
      deps.sink.error(`${code}: ${message}`);
    }
    throw new EngineeringExit(exitCode);
  };

  try {
    const { client } = await createClient(deps);
    const payload = buildPayload(opts);

    const response = READ_ACTIONS.has(action)
      ? await client.architectureRead(action, payload as Record<string, unknown>, controller.signal)
      : await client.architectureWrite(action, payload as Record<string, unknown>, controller.signal);

    if (opts.json) {
      deps.sink.log(
        JSON.stringify({
          protocol: ARCHITECTURE,
          command: action,
          ok: true,
          result: response.result,
          error: null,
        }),
      );
    } else {
      deps.sink.log(JSON.stringify(response.result, null, 2));
    }
  } catch (err) {
    if (err instanceof EngineeringExit) throw err;
    if (controller.signal.aborted) {
      emitFailure("CANCELLED", "architecture command cancelled", undefined, 130);
    }
    if (err instanceof GitameshClientError) {
      const code = err.unreachable
        ? "DAEMON_UNREACHABLE"
        : err.status === 401
          ? "UNAUTHORIZED"
          : err.status === 403
            ? "FORBIDDEN"
            : err.status === 404
              ? "NOT_FOUND"
              : err.status === 409
                ? "CONFLICT"
                : "REQUEST_FAILED";
      emitFailure(code, err.message, err.status, 2);
    }
    emitFailure("ARCHITECTURE_ERROR", err instanceof Error ? err.message : String(err), undefined, 2);
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  }
}

export function registerArchitectureCommands(engineering: Command, deps: CliDeps): void {
  const arch = engineering
    .command("architecture")
    .description("Coordinate source-backed architecture intelligence through the Gitamesh daemon")
    .exitOverride()
    .configureOutput({
      writeOut: (str) => deps.sink.log(str.replace(/\n$/, "")),
      writeErr: (str) => deps.sink.error(str.replace(/\n$/, "")),
    });

  for (const action of ALL_ACTIONS) {
    const cmd = arch
      .command(action)
      .description(`Run architecture ${action} via the Gitamesh daemon`)
      .option("--repo <name-or-id>", "registered repository id or display name")
      .option("--all", "run across all approved registered repositories")
      .option("--dry-run", "preview without mutating state or running analysis")
      .option("--json", "print structured JSON envelope")
      .option("--agent-id <id>", "registered agent id for mutating commands")
      .option("--workspace-session-id <id>", "workspace session id")
      .option("--finding-id <id>", "finding id (propose)")
      .option("--snapshot <sha256>", "snapshot artifact digest")
      .option("--path <path>", "repository-relative path (repeatable)", collectList, [])
      .option("--component <id>", "component id (dependencies)")
      .option("--from <sha>", "base commit SHA (diff)")
      .option("--to <sha>", "target commit SHA (diff)")
      .option("--task-id <id>", "task id (lineage)")
      .option("--attempt-id <id>", "attempt id (lineage)");

    cmd.action(async () => {
      await runArchitectureAction(action, cmd.opts<ArchCliOptions>(), deps);
    });
  }
}
