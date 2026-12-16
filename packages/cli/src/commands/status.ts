import { getOrCreateRepositoryId, getRepositoryIdentity } from "@gitamesh/git-adapter";
import { Command } from "commander";

import { createClient } from "../context.js";
import type { CliDeps } from "../context.js";
import { printCheck, printJson, printTable } from "../output.js";
import { runDoctorChecks } from "./doctor.js";
import { pathLockRows, type PathLockRecord } from "./lock.js";
import { taskRows, type TaskRecord } from "./task.js";

export function registerStatusCommand(program: Command, deps: CliDeps): void {
  program
    .command("status")
    .description(
      "Combined dashboard: doctor checks plus this repository's tasks, who holds them, and locks",
    )
    .option("--json", "machine-readable output", false)
    .action(async (options: { json: boolean }) => {
      const doctorReport = await runDoctorChecks(deps);

      let repositoryId: string | undefined;
      let gitCommonDir: string | undefined;
      try {
        const identity = await getRepositoryIdentity(deps.cwd);
        gitCommonDir = identity.gitCommonDir;
        repositoryId = await getOrCreateRepositoryId(identity.gitCommonDir);
      } catch {
        repositoryId = undefined;
      }

      let agents: Array<{
        agent_id: string;
        display_name: string;
        runtime: string;
        status: string;
        access_mode?: string;
        last_heartbeat_at: string | null;
      }> = [];
      let activeExecutions: Array<Record<string, unknown>> = [];
      let tasks: TaskRecord[] = [];
      let claims: unknown[] = [];
      let locks: PathLockRecord[] = [];
      const daemonReachable = doctorReport.checks.find((c) => c.name === "daemon reachable")?.ok;

      if (daemonReachable) {
        const { client } = await createClient(deps);
        try {
          const agentResult = (await client.listAgents()) as {
            agents?: typeof agents;
          };
          agents = agentResult.agents ?? [];
        } catch {
          agents = [];
        }
        try {
          const runtimesResult = (await client.listRuntimes()) as {
            active_executions?: Array<Record<string, unknown>>;
          };
          activeExecutions = runtimesResult.active_executions ?? [];
        } catch {
          activeExecutions = [];
        }
        if (gitCommonDir) {
          try {
            const repoRes = (await client.listRepositories()) as {
              repositories?: Array<{ repository_id: string; git_common_dir: string }>;
            };
            const matchedRepo = (repoRes.repositories ?? []).find(
              (r) => r.git_common_dir.toLowerCase() === gitCommonDir!.toLowerCase(),
            );
            if (matchedRepo) {
              repositoryId = matchedRepo.repository_id;
            }
          } catch {
            // Keep local marker repositoryId when /v1/repositories is not mocked or accessible
          }
        }
        if (repositoryId) {
          try {
            const taskResult = (await client.listTasks({ repositoryId })) as {
              tasks?: TaskRecord[];
            };
            tasks = taskResult.tasks ?? [];
          } catch {
            tasks = [];
          }
          try {
            const claimResult = (await client.listClaims({ repositoryId })) as {
              claims?: unknown[];
            };
            claims = claimResult.claims ?? [];
          } catch {
            claims = [];
          }
          try {
            const lockResult = (await client.listLocks({ repositoryId })) as {
              locks?: PathLockRecord[];
            };
            locks = lockResult.locks ?? [];
          } catch {
            locks = [];
          }
        }
      }

      // A "claim" on a task is its live attempt: who holds it and when
      // that agent last heartbeated.
      const taskClaims = tasks
        .filter((task) => task.owner)
        .map((task) => ({
          task_id: task.task_id,
          title: task.title,
          owner: task.owner!.display_name,
          agent_id: task.owner!.agent_id,
          heartbeat: task.owner!.heartbeat_at,
          expires_at: task.owner!.expires_at,
        }));

      if (options.json) {
        printJson(deps.sink, {
          doctor: doctorReport,
          repository_id: repositoryId,
          agents,
          active_executions: activeExecutions,
          tasks,
          task_claims: taskClaims,
          locks,
          claims,
        });
        return;
      }

      deps.sink.log("== doctor ==");
      for (const check of doctorReport.checks) {
        printCheck(deps.sink, check.name, check.ok, check.detail);
      }
      deps.sink.log("");
      deps.sink.log("== agents ==");
      printTable(
        deps.sink,
        ["agent_id", "display_name", "runtime", "status", "access_mode", "last_heartbeat_at"],
        agents,
      );
      if (activeExecutions.length > 0) {
        deps.sink.log("");
        deps.sink.log("== active executions ==");
        printTable(
          deps.sink,
          ["execution_id", "agent_id", "pid", "access_mode", "command"],
          activeExecutions,
        );
      }
      deps.sink.log("");
      deps.sink.log(`== tasks (repository_id=${repositoryId ?? "unknown"}) ==`);
      printTable(deps.sink, ["task_id", "title", "status", "ready", "owner", "heartbeat"], taskRows(tasks));
      deps.sink.log("");
      deps.sink.log("== claims ==");
      printTable(
        deps.sink,
        ["task_id", "title", "owner", "agent_id", "heartbeat", "expires_at"],
        taskClaims,
      );
      deps.sink.log("");
      deps.sink.log("== path locks ==");
      printTable(deps.sink, ["lock_id", "holder", "paths", "task_id", "expires_at"], pathLockRows(locks));
      deps.sink.log("");
      deps.sink.log("== resource claims ==");
      printTable(
        deps.sink,
        ["resource_claim_id", "resource_key", "mode"],
        claims as Array<Record<string, unknown>>,
      );
    });
}
