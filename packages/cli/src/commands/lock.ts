import { Command } from "commander";

import { createClient } from "../context.js";
import type { CliDeps } from "../context.js";
import { CliError, printJson, printTable, printWarnings } from "../output.js";

interface ClaimRecord {
  resource_claim_id: string;
  resource_type: string;
  resource_key: string;
  mode: string;
  task_id: string;
  expires_at: string;
}

export interface PathLockRecord {
  lock_id: string;
  repository_id: string;
  agent_id: string;
  holder_display_name: string;
  task_id: string | null;
  paths: string[];
  heartbeat_at: string;
  expires_at: string;
}

/** Path-lock ids are minted with this prefix; anything else is a resource claim id. */
const PATH_LOCK_PREFIX = "lock_";

export function pathLockRows(locks: PathLockRecord[]): Array<Record<string, unknown>> {
  return locks.map((lock) => ({
    lock_id: lock.lock_id,
    holder: `${lock.holder_display_name} (${lock.agent_id})`,
    paths: lock.paths.join(", "),
    task_id: lock.task_id,
    expires_at: lock.expires_at,
  }));
}

export function registerLockCommands(program: Command, deps: CliDeps): void {
  const lock = program
    .command("lock")
    .description("Path locks between agents, and the resource claims task attempts hold");

  lock
    .command("acquire")
    .description("Lock path globs so no other agent edits them")
    .requiredOption("--agent-id <id>", "agent taking the lock")
    .requiredOption("--repository-id <id>", "repository id")
    .requiredOption(
      "--path <glob>",
      "repository-relative path or glob; a plain path covers everything under it (repeatable)",
      collect,
      [] as string[],
    )
    .option("--task-id <id>", "task this lock is for")
    .option("--ttl <seconds>", "seconds until the lock expires unless heartbeated (default 900)")
    .option("--ttl-seconds <seconds>", "alias for --ttl <seconds>")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        agentId: string;
        repositoryId: string;
        path: string[];
        taskId?: string;
        ttl?: string;
        ttlSeconds?: string;
        json: boolean;
      }) => {
        const rawTtl = options.ttl ?? options.ttlSeconds;
        const { client } = await createClient(deps);
        const result = (await client.acquireLock({
          agent_id: options.agentId,
          repository_id: options.repositoryId,
          paths: options.path,
          task_id: options.taskId ?? null,
          ttl_seconds: rawTtl === undefined ? undefined : parseTtl(rawTtl),
        })) as { lock?: PathLockRecord };
        printWarnings(deps.sink, result);
        if (options.json) {
          printJson(deps.sink, result);
        } else {
          deps.sink.log(
            `Lock ${result.lock?.lock_id ?? "unknown"} acquired on ${result.lock?.paths.join(", ")}; expires ${result.lock?.expires_at}.`,
          );
        }
      },
    );

  lock
    .command("list")
    .description("List active path locks with their holder (--claims: task resource claims)")
    .option("--repository-id <id>", "filter by repository id")
    .option("--agent-id <id>", "only locks this agent holds")
    .option("--claims", "list the resource claims held by task attempts instead", false)
    .option("--json", "machine-readable output", false)
    .action(
      async (options: { repositoryId?: string; agentId?: string; claims: boolean; json: boolean }) => {
        const { client } = await createClient(deps);
        if (options.claims) {
          const result = (await client.listClaims({ repositoryId: options.repositoryId })) as {
            claims?: ClaimRecord[];
          };
          const claims = result.claims ?? [];
          if (options.json) {
            printJson(deps.sink, claims);
          } else {
            printTable(
              deps.sink,
              ["resource_claim_id", "resource_type", "resource_key", "mode", "task_id", "expires_at"],
              claims,
            );
          }
          return;
        }
        const result = (await client.listLocks({
          repositoryId: options.repositoryId,
          agentId: options.agentId,
        })) as { locks?: PathLockRecord[] };
        const locks = result.locks ?? [];
        if (options.json) {
          printJson(deps.sink, locks);
        } else {
          printTable(deps.sink, ["lock_id", "holder", "paths", "task_id", "expires_at"], pathLockRows(locks));
        }
      },
    );

  lock
    .command("heartbeat <lockId>")
    .description("Keep a path lock alive past its TTL")
    .requiredOption("--agent-id <id>", "agent holding the lock")
    .option("--ttl <seconds>", "new TTL in seconds (default: same as before)")
    .option("--ttl-seconds <seconds>", "alias for --ttl <seconds>")
    .option("--json", "machine-readable output", false)
    .action(
      async (
        lockId: string,
        options: { agentId: string; ttl?: string; ttlSeconds?: string; json: boolean },
      ) => {
        const rawTtl = options.ttl ?? options.ttlSeconds;
        const { client } = await createClient(deps);
        const result = (await client.heartbeatLock(lockId, {
          agent_id: options.agentId,
          ttl_seconds: rawTtl === undefined ? undefined : parseTtl(rawTtl),
        })) as { lock?: PathLockRecord };
      if (options.json) {
        printJson(deps.sink, result);
      } else {
        deps.sink.log(`Lock ${lockId} renewed; expires ${result.lock?.expires_at}.`);
      }
    });

  lock
    .command("release <id>")
    .description("Release a path lock (lock_…, needs --agent-id) or a resource claim (admin)")
    .option("--agent-id <id>", "agent holding the path lock")
    .option("--json", "machine-readable output", false)
    .action(async (id: string, options: { agentId?: string; json: boolean }) => {
      const isPathLock = id.startsWith(PATH_LOCK_PREFIX);
      if (isPathLock && !options.agentId) {
        throw new CliError(`releasing path lock ${id} needs --agent-id <id> (the holder)`);
      }
      const { client } = await createClient(deps);
      const result = isPathLock
        ? await client.releaseLock(id, { agent_id: options.agentId! })
        : await client.releaseClaim(id);
      if (options.json) {
        printJson(deps.sink, result);
      } else {
        deps.sink.log(isPathLock ? `Lock ${id} released.` : `Claim ${id} released.`);
      }
    });

  lock
    .command("check")
    .description("Non-destructively check whether path globs overlap active locks")
    .requiredOption("--repository-id <id>", "repository id")
    .requiredOption(
      "--path <glob>",
      "repository-relative path or glob to check (repeatable)",
      collect,
      [] as string[],
    )
    .option("--agent-id <id>", "exclude locks already held by this agent")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        repositoryId: string;
        path: string[];
        agentId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const result = (await client.checkLockConflicts({
          repository_id: options.repositoryId,
          paths: options.path,
          agent_id: options.agentId,
        })) as {
          conflict: boolean;
          canonical_paths: string[];
          conflicting_locks: Array<
            PathLockRecord & { requested_path: string; conflicting_path: string }
          >;
        };
        if (options.json) {
          printJson(deps.sink, result);
          return;
        }
        if (!result.conflict) {
          deps.sink.log(
            `No lock conflicts on ${result.canonical_paths.join(", ")} in ${options.repositoryId}.`,
          );
          return;
        }
        deps.sink.log(
          `${result.conflicting_locks.length} conflicting lock(s) detected in ${options.repositoryId}:`,
        );
        printTable(
          deps.sink,
          ["lock_id", "holder", "requested_path", "conflicting_path", "expires_at"],
          result.conflicting_locks.map((entry) => ({
            lock_id: entry.lock_id,
            holder: `${entry.holder_display_name} (${entry.agent_id})`,
            requested_path: entry.requested_path,
            conflicting_path: entry.conflicting_path,
            expires_at: entry.expires_at,
          })),
        );
      },
    );

  lock
    .command("force-release <lockId>")
    .description("Administratively force-release a wedged path lock regardless of holder")
    .option("--reason <text>", "audit reason recorded in the lock.force_released event")
    .option("--json", "machine-readable output", false)
    .action(async (lockId: string, options: { reason?: string; json: boolean }) => {
      const { client } = await createClient(deps);
      const result = await client.forceReleaseLock(lockId, {
        reason: options.reason,
      });
      if (options.json) {
        printJson(deps.sink, result);
      } else {
        deps.sink.log(
          `Lock ${lockId} force-released${options.reason ? ` (${options.reason})` : ""}.`,
        );
      }
    });

  lock
    .command("release-all")
    .description(
      "Atomically release all active path locks held by an agent (POST /v1/locks/release-all)",
    )
    .requiredOption("--agent-id <id>", "agent holding the locks")
    .option("--repository-id <id>", "optional repository filter")
    .option("--task-id <id>", "optional task filter")
    .option("--dry-run", "preview matching locks without releasing them", false)
    .option("--idempotency-key <key>", "Idempotency-Key header")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        agentId: string;
        repositoryId?: string;
        taskId?: string;
        dryRun: boolean;
        idempotencyKey?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const result = (await client.releaseAllLocks(
          {
            agent_id: options.agentId,
            ...(options.repositoryId ? { repository_id: options.repositoryId } : {}),
            ...(options.taskId ? { task_id: options.taskId } : {}),
            ...(options.dryRun ? { dry_run: true } : {}),
          },
          options.idempotencyKey,
        )) as {
          dry_run: boolean;
          released_count: number;
          released_lock_ids: string[];
        };
        if (options.json) {
          printJson(deps.sink, result);
          return;
        }
        deps.sink.log(
          `${result.dry_run ? "[DRY RUN] " : ""}Released ${result.released_count} lock(s) for ${options.agentId}: ${result.released_lock_ids.join(", ") || "(none)"}`,
        );
      },
    );

  lock
    .command("transfer <lockId>")
    .description(
      "Atomically transfer ownership of an active path lock between peer agents with zero contention gap (POST /v1/locks/:lockId/transfer)",
    )
    .requiredOption("--from <agentId>", "current holder agent id or display_name")
    .requiredOption("--to <agentId>", "new holder agent id or display_name")
    .option("--ttl <seconds>", "new TTL in seconds")
    .option("--ttl-seconds <seconds>", "alias for --ttl <seconds>")
    .option("--task-id <id>", "optional new task id")
    .option("--idempotency-key <key>", "Idempotency-Key header")
    .option("--json", "machine-readable output", false)
    .action(
      async (
        lockId: string,
        options: {
          from: string;
          to: string;
          ttl?: string;
          ttlSeconds?: string;
          taskId?: string;
          idempotencyKey?: string;
          json: boolean;
        },
      ) => {
        const rawTtl = options.ttl ?? options.ttlSeconds;
        const { client } = await createClient(deps);
        const result = (await client.transferLock(
          lockId,
          {
            from_agent_id: options.from,
            to_agent_id: options.to,
            ...(rawTtl !== undefined ? { ttl_seconds: parseTtl(rawTtl) } : {}),
            ...(options.taskId !== undefined ? { task_id: options.taskId } : {}),
          },
          options.idempotencyKey,
        )) as {
          from_agent_id: string;
          to_agent_id: string;
          lock: PathLockRecord;
        };
        if (options.json) {
          printJson(deps.sink, result);
          return;
        }
        deps.sink.log(
          `Transferred lock ${lockId} (${result.from_agent_id} -> ${result.to_agent_id}); expires ${result.lock.expires_at}.`,
        );
      },
    );
}

function parseTtl(raw: string): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new CliError(`--ttl must be a positive whole number of seconds, got "${raw}"`);
  }
  return value;
}

function collect(value: string, previous: string[]): string[] {
  return [...previous, value];
}
