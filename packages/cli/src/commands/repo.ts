import {
  assessMergeConflict,
  getChangedPaths,
  getMergeBase,
  getOrCreateRepositoryId,
  getRepositoryIdentity,
  listWorktrees,
} from "@gitamesh/git-adapter";
import { Command } from "commander";

import { createClient } from "../context.js";
import type { CliDeps } from "../context.js";
import { CliError, printJson, printTable } from "../output.js";
import { pathLockRows, type PathLockRecord } from "./lock.js";
import { taskRows, type TaskRecord } from "./task.js";

interface RepositoryRecord {
  repository_id: string;
  namespace_id?: string;
  display_name: string;
  default_branch: string;
  created_at: string;
  git_common_dir: string;
}

export function registerRepoCommands(program: Command, deps: CliDeps): void {
  const repo = program.command("repo").description("Repository registration and status");

  repo
    .command("register")
    .description("Register this repository with the daemon")
    .option("--display-name <name>", "human-readable name (defaults to the directory name)")
    .option("--namespace-id <id>", "namespace id", "default")
    .option("--json", "machine-readable output", false)
    .action(async (options: { displayName?: string; namespaceId: string; json: boolean }) => {
      const identity = await getRepositoryIdentity(deps.cwd);
      const repositoryId = await getOrCreateRepositoryId(identity.gitCommonDir);
      const displayName = options.displayName ?? deps.cwd.split("/").filter(Boolean).pop() ?? "repository";

      const { client } = await createClient(deps);
      let result: unknown;
      try {
        result = await client.registerRepository({
          namespace_id: options.namespaceId,
          display_name: displayName,
          git_common_dir: identity.gitCommonDir,
          default_branch: identity.defaultBranch,
          metadata: { local_repository_id: repositoryId },
        });
      } catch (error) {
        throw new CliError(
          `repo register failed: ${(error as Error).message}`,
        );
      }

      if (options.json) {
        printJson(deps.sink, result);
      } else {
        deps.sink.log(`Registered repository (local id ${repositoryId}, default branch ${identity.defaultBranch}).`);
      }
    });

  repo
    .command("list")
    .description("List repositories registered with the daemon, oldest first")
    .option("--json", "machine-readable output", false)
    .action(async (options: { json: boolean }) => {
      const { client } = await createClient(deps);
      const result = (await client.listRepositories()) as { repositories?: RepositoryRecord[] };
      const repositories = result.repositories ?? [];
      if (options.json) {
        printJson(deps.sink, repositories);
      } else {
        printTable(
          deps.sink,
          ["repository_id", "display_name", "default_branch", "created_at", "git_common_dir"],
          repositories,
        );
      }
    });

  repo
    .command("show <repoIdOrName>")
    .alias("get")
    .description("Show a registered repository with its tasks and active advisory path locks")
    .option("--json", "machine-readable output", false)
    .action(async (repoIdOrName: string, options: { json: boolean }) => {
      const { client } = await createClient(deps);
      const repoRes = (await client.listRepositories()) as { repositories?: RepositoryRecord[] };
      const repositories = repoRes.repositories ?? [];
      const found =
        repositories.find((r) => r.repository_id === repoIdOrName) ??
        repositories.find((r) => r.display_name.toLowerCase() === repoIdOrName.toLowerCase());
      if (!found) {
        throw new CliError(`no repository found matching "${repoIdOrName}"`);
      }
      const [tasksRes, locksRes] = await Promise.all([
        client.listTasks({ repositoryId: found.repository_id }) as Promise<{ tasks?: TaskRecord[] }>,
        client.listLocks({ repositoryId: found.repository_id }) as Promise<{ locks?: PathLockRecord[] }>,
      ]);
      const tasks = tasksRes.tasks ?? [];
      const locks = locksRes.locks ?? [];
      if (options.json) {
        printJson(deps.sink, { repository: found, tasks, locks });
        return;
      }
      const log = (line: string) => deps.sink.log(line);
      log(`repository_id:   ${found.repository_id}`);
      log(`display_name:    ${found.display_name}`);
      log(`default_branch:  ${found.default_branch}`);
      log(`git_common_dir:  ${found.git_common_dir}`);
      log(`created_at:      ${found.created_at}`);
      log("");
      log(`== tasks (${tasks.length}) ==`);
      printTable(
        deps.sink,
        ["task_id", "title", "status", "ready", "owner", "heartbeat", "priority", "branch"],
        taskRows(tasks),
      );
      log("");
      log(`== active path locks (${locks.length}) ==`);
      printTable(
        deps.sink,
        ["lock_id", "holder", "paths", "task_id", "expires_at"],
        pathLockRows(locks),
      );
    });

  repo
    .command("status")
    .description("Show worktrees for the current repository (no daemon required)")
    .option("--json", "machine-readable output", false)
    .action(async (options: { json: boolean }) => {
      const identity = await getRepositoryIdentity(deps.cwd);
      const repositoryId = await getOrCreateRepositoryId(identity.gitCommonDir);
      const worktrees = await listWorktrees(deps.cwd);

      if (options.json) {
        printJson(deps.sink, { repository_id: repositoryId, default_branch: identity.defaultBranch, worktrees });
        return;
      }

      deps.sink.log(`repository_id: ${repositoryId}`);
      deps.sink.log(`default_branch: ${identity.defaultBranch}`);
      deps.sink.log("");
      printTable(
        deps.sink,
        ["branch", "detached", "dirty", "head_sha", "canonical_path"],
        worktrees.map((w) => ({
          branch: w.branch,
          detached: w.detached,
          dirty: w.dirty,
          head_sha: w.head_sha.slice(0, 12),
          canonical_path: w.canonical_path,
        })),
      );
    });

  repo
    .command("merge-check")
    .description("Assess whether a source branch merges cleanly into target branch (read-only git merge-tree)")
    .requiredOption("--source <branch>", "source branch to integrate")
    .option("--target <branch>", "target branch (defaults to repository default branch)")
    .option("--repository-id <id>", "registered repository id on daemon (omit for local checkout assessment)")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        source: string;
        target?: string;
        repositoryId?: string;
        json: boolean;
      }) => {
        if (options.repositoryId) {
          const { client } = await createClient(deps);
          const result = (await client.checkRepositoryMerge(options.repositoryId, {
            source_branch: options.source,
            ...(options.target ? { target_branch: options.target } : {}),
          })) as {
            repository_id: string;
            target_branch: string;
            source_branch: string;
            status: string;
            changed_paths: string[];
          };
          if (options.json) {
            printJson(deps.sink, result);
          } else {
            deps.sink.log(
              `merge-check ${result.source_branch} -> ${result.target_branch}: ${result.status} (${result.changed_paths.length} changed path(s))`,
            );
          }
          return;
        }

        const identity = await getRepositoryIdentity(deps.cwd);
        const repositoryId = await getOrCreateRepositoryId(identity.gitCommonDir);
        const targetBranch = options.target ?? identity.defaultBranch;
        const status = await assessMergeConflict(deps.cwd, targetBranch, options.source);
        let changedPaths: string[] = [];
        if (status !== "stale") {
          try {
            const mergeBase = await getMergeBase(deps.cwd, targetBranch, options.source);
            changedPaths = await getChangedPaths(deps.cwd, mergeBase, options.source);
          } catch {
            changedPaths = [];
          }
        }
        const payload = {
          repository_id: repositoryId,
          target_branch: targetBranch,
          source_branch: options.source,
          status,
          changed_paths: changedPaths,
        };
        if (options.json) {
          printJson(deps.sink, payload);
        } else {
          deps.sink.log(
            `merge-check ${payload.source_branch} -> ${payload.target_branch}: ${payload.status} (${payload.changed_paths.length} changed path(s))`,
          );
        }
      },
    );
}
