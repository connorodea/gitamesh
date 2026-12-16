import { Command } from "commander";

import { createClient } from "../context.js";
import type { CliDeps } from "../context.js";
import { resolveBody } from "../body.js";
import { CliError, printJson, printTable, printWarnings } from "../output.js";

const PROGRESS_PHASES = ["working", "blocked", "verifying", "ready_for_review"];

export interface TaskOwnerRecord {
  agent_id: string;
  display_name: string;
  attempt_id: string;
  heartbeat_at: string;
  expires_at: string;
}

export interface TaskRecord {
  task_id: string;
  title: string;
  description: string;
  status: string;
  priority: number;
  repository_id: string;
  workflow_id: string;
  branch: string | null;
  base_sha: string | null;
  dependencies: string[];
  join_policy: string;
  owner: TaskOwnerRecord | null;
  readiness: "ready" | "blocked" | null;
  blocked_by: string[];
}

interface TaskNoteRecord {
  note_id: string;
  agent_id: string;
  body: string;
  created_at: string;
}

interface TaskRevisionRecord {
  revision_id: string;
  changed_by: string | null;
  changed_at: string;
  changes: Record<string, { old: unknown; new: unknown }>;
}

/** Flat rows for `task list` / `status`: owner name and last heartbeat as columns. */
export function taskRows(tasks: TaskRecord[]): Array<Record<string, unknown>> {
  return tasks.map((task) => ({
    task_id: task.task_id,
    title: task.title,
    status: task.status,
    ready: task.readiness,
    owner: task.owner?.display_name ?? null,
    heartbeat: task.owner?.heartbeat_at ?? null,
    priority: task.priority,
    branch: task.branch,
  }));
}

export function registerTaskCommands(program: Command, deps: CliDeps): void {
  const task = program.command("task").description("Task lifecycle: create, list, claim, complete, fail, cancel");

  task
    .command("create")
    .description("Create a new task")
    .option("--workflow-id <id>", "workflow id this task belongs to", "wf_default")
    .requiredOption("--repository-id <id>", "repository id")
    .requiredOption("--title <title>", "task title")
    .option("--parent-task-id <id>", "optional parent task id for hierarchical workflows")
    .option("--description <text|@file|->", "task description: text, @path, or - for stdin", "")
    .option("--priority <n>", "priority (higher runs first)", "0")
    .option("--branch <branch>", "target branch, if any")
    .option("--base-sha <sha>", "base commit SHA this task was scheduled against")
    .option("--deadline-at <iso>", "optional ISO-8601 deadline timestamp")
    .option(
      "--required-capability <cap>",
      "a required agent capability (repeatable)",
      collect,
      [] as string[],
    )
    .option(
      "--depends-on <taskId>",
      "a task that must complete before this one can be claimed (repeatable)",
      collect,
      [] as string[],
    )
    .option("--join-policy <all|any|quorum>", "claimable when all (default), any, or quorum dependencies complete")
    .option("--quorum-count <n>", "positive integer threshold when --join-policy is quorum")
    .option("--idempotency-key <key>", "idempotency key for safe retries")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        dependsOn: string[];
        joinPolicy?: string;
        quorumCount?: string;
        workflowId: string;
        repositoryId: string;
        parentTaskId?: string;
        title: string;
        description: string;
        priority: string;
        branch?: string;
        baseSha?: string;
        deadlineAt?: string;
        requiredCapability: string[];
        idempotencyKey?: string;
        json: boolean;
      }) => {
        const description =
          options.description.length > 0 ? await resolveBody(options.description, deps) : "";
        const { client } = await createClient(deps);
        const result = (await client.createTask(
          {
            workflow_id: options.workflowId,
            repository_id: options.repositoryId,
            ...(options.parentTaskId ? { parent_task_id: options.parentTaskId } : {}),
            title: options.title,
            description,
            priority: Number(options.priority),
            branch: options.branch ?? null,
            base_sha: options.baseSha ?? null,
            ...(options.deadlineAt ? { deadline_at: options.deadlineAt } : {}),
            required_capabilities: options.requiredCapability,
            dependencies: options.dependsOn,
            ...(options.joinPolicy ? { join_policy: options.joinPolicy } : {}),
            ...(options.quorumCount ? { quorum_count: Number(options.quorumCount) } : {}),
          },
          { idempotencyKey: options.idempotencyKey },
        )) as { task?: TaskRecord; replayed?: boolean };
        printWarnings(deps.sink, result);
        if (options.json) {
          printJson(deps.sink, result);
        } else {
          deps.sink.log(result.task ? `Task ${result.task.task_id} created.` : "Task created.");
        }
      },
    );

  task
    .command("list")
    .description("List tasks with owner, last heartbeat and blocked/ready state")
    .option("--repository-id <id>", "filter by repository id")
    .option("--status <status>", "filter by task status")
    .option("--mine", "only tasks --agent-id currently holds", false)
    .option("--agent-id <id>", "filter by active owner agent id")
    .option("--unclaimed", "only tasks nobody holds that still wait to be claimed", false)
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        repositoryId?: string;
        status?: string;
        mine: boolean;
        agentId?: string;
        unclaimed: boolean;
        json: boolean;
      }) => {
        if (options.mine && !options.agentId) {
          throw new CliError("--mine needs --agent-id <id>");
        }
        if ((options.mine || options.agentId) && options.unclaimed) {
          throw new CliError("--mine / --agent-id and --unclaimed cannot be used together");
        }
        const { client } = await createClient(deps);
        const result = (await client.listTasks({
          repositoryId: options.repositoryId,
          status: options.status,
          agentId: options.agentId,
          unclaimed: options.unclaimed ? "true" : undefined,
        })) as { tasks?: TaskRecord[] };
        const tasks = result.tasks ?? [];
        if (options.json) {
          printJson(deps.sink, tasks);
        } else {
          printTable(
            deps.sink,
            ["task_id", "title", "status", "ready", "owner", "heartbeat", "priority", "branch"],
            taskRows(tasks),
          );
        }
      },
    );

  task
    .command("show <taskId>")
    .alias("get")
    .description("Show a single task with its notes and revision history")
    .option("--json", "machine-readable output", false)
    .action(async (taskId: string, options: { json: boolean }) => {
      const { client } = await createClient(deps);
      const result = (await client.getTask(taskId)) as {
        task: TaskRecord;
        notes?: TaskNoteRecord[];
        revisions?: TaskRevisionRecord[];
      };
      if (options.json) {
        printJson(deps.sink, result);
        return;
      }
      const { task } = result;
      const log = (line: string) => deps.sink.log(line);
      log(`task_id:      ${task.task_id}`);
      log(`title:        ${task.title}`);
      log(`status:       ${task.status}${task.readiness ? ` (${task.readiness})` : ""}`);
      log(
        `owner:        ${
          task.owner
            ? `${task.owner.display_name} (${task.owner.agent_id}), last heartbeat ${task.owner.heartbeat_at}`
            : "-"
        }`,
      );
      log(`priority:     ${task.priority}`);
      log(`branch:       ${task.branch ?? "-"}`);
      log(`base_sha:     ${task.base_sha ?? "-"}`);
      log(`depends_on:   ${task.dependencies.join(", ") || "-"}`);
      if (task.blocked_by.length > 0) log(`blocked_by:   ${task.blocked_by.join(", ")}`);
      log(`workflow_id:  ${task.workflow_id}`);
      log(`repository:   ${task.repository_id}`);
      log("description:");
      for (const line of (task.description || "-").split("\n")) log(`    ${line}`);
      log("");
      log("== notes ==");
      const notes = result.notes ?? [];
      if (notes.length === 0) log("(none)");
      for (const note of notes) {
        log(`${note.created_at}  ${note.agent_id}`);
        for (const line of note.body.split("\n")) log(`    ${line}`);
      }
      log("");
      log("== revisions ==");
      const revisions = result.revisions ?? [];
      if (revisions.length === 0) log("(none)");
      for (const revision of revisions) {
        log(`${revision.changed_at}  ${revision.changed_by ?? "unknown"}`);
        for (const [field, change] of Object.entries(revision.changes)) {
          log(`    ${field}: ${JSON.stringify(change.old)} -> ${JSON.stringify(change.new)}`);
        }
      }
    });

  task
    .command("progress <taskId>")
    .description("Report progress on a task you hold. Needs the attempt id and fencing token from `claim`; never renews the lease")
    .requiredOption("--attempt-id <id>", "attempt id returned by the claim")
    .requiredOption("--fencing-token <n>", "fencing token returned by the claim")
    .requiredOption("--summary <text|@file|->", "what happened: text, @path, or - for stdin")
    .requiredOption("--phase <phase>", "working | blocked | verifying | ready_for_review")
    .option("--evidence <text>", "supporting detail such as a log line or test name (repeatable)", collect, [] as string[])
    .option("--idempotency-key <key>", "idempotency key for safe retries")
    .option("--json", "machine-readable output", false)
    .action(
      async (
        taskId: string,
        options: {
          attemptId: string;
          fencingToken: string;
          summary: string;
          phase: string;
          evidence: string[];
          idempotencyKey?: string;
          json: boolean;
        },
      ) => {
        const fencingToken = Number(options.fencingToken);
        if (!Number.isInteger(fencingToken) || fencingToken < 0) {
          throw new CliError(`--fencing-token must be a non-negative integer, got "${options.fencingToken}"`);
        }
        if (!PROGRESS_PHASES.includes(options.phase)) {
          throw new CliError(`--phase must be one of ${PROGRESS_PHASES.join(", ")}, got "${options.phase}"`);
        }
        const summary = await resolveBody(options.summary, deps);
        const { client } = await createClient(deps);
        const result = (await client.reportTaskProgress(
          taskId,
          {
            attemptId: options.attemptId,
            fencingToken,
            summary,
            phase: options.phase,
            evidence: options.evidence,
          },
          { idempotencyKey: options.idempotencyKey },
        )) as { replayed: boolean };
        if (options.json) {
          printJson(deps.sink, result);
        } else {
          deps.sink.log(
            result.replayed
              ? `Progress for ${taskId} was already recorded (retry).`
              : `Progress recorded for ${taskId} (${options.phase}).`,
          );
        }
      },
    );

  task
    .command("progress-list <taskId>")
    .description("List the progress reports recorded for a task, oldest first")
    .option("--since <cursor>", "only events after this cursor (use nextCursor from a previous call)")
    .option("--limit <n>", "maximum events to scan")
    .option("--json", "machine-readable output", false)
    .action(async (taskId: string, options: { since?: string; limit?: string; json: boolean }) => {
      const { client } = await createClient(deps);
      const result = (await client.listTaskProgress(taskId, {
        since: options.since,
        limit: options.limit,
      })) as {
        events: Array<{ occurred_at: string; agent_id: string | null; payload: { summary: string; phase: string } }>;
        nextCursor: number;
      };
      if (options.json) {
        printJson(deps.sink, result);
        return;
      }
      if (result.events.length === 0) deps.sink.log("(no progress reports)");
      for (const e of result.events) {
        deps.sink.log(`${e.occurred_at}  ${e.agent_id ?? "-"}  [${e.payload.phase}]`);
        for (const line of e.payload.summary.split("\n")) deps.sink.log(`    ${line}`);
      }
    });

  task
    .command("dispatch <parentTaskId>")
    .description("Fan out: create child tasks under a parent and return at once (async orchestration)")
    .option("--subtask <title>", "a child task title (repeatable)", collect, [] as string[])
    .option("--from <@file|->", "JSON array of {title, description?, priority?, required_capabilities?, branch?}")
    .option("--deadline <iso>", "shared deadline; unsettled children past it show as overdue")
    .option("--workflow-id <id>", "workflow for the children (default: the parent's)")
    .option("--idempotency-key <key>", "idempotency key for safe retries")
    .option("--json", "machine-readable output", false)
    .action(
      async (
        parentTaskId: string,
        options: {
          subtask: string[];
          from?: string;
          deadline?: string;
          workflowId?: string;
          idempotencyKey?: string;
          json: boolean;
        },
      ) => {
        const specs: unknown[] = options.subtask.map((title) => ({ title }));
        if (options.from) {
          const raw = await resolveBody(options.from, deps);
          let parsed: unknown;
          try {
            parsed = JSON.parse(raw);
          } catch {
            throw new CliError("--from must contain a JSON array of subtasks");
          }
          if (!Array.isArray(parsed)) throw new CliError("--from must contain a JSON array of subtasks");
          specs.push(...parsed);
        }
        if (specs.length === 0) throw new CliError("give at least one --subtask or --from");
        const { client } = await createClient(deps);
        const result = (await client.dispatchSubtasks(
          parentTaskId,
          {
            subtasks: specs,
            ...(options.deadline ? { deadline_at: options.deadline } : {}),
            ...(options.workflowId ? { workflow_id: options.workflowId } : {}),
          },
          { idempotencyKey: options.idempotencyKey },
        )) as { subtasks: Array<{ task_id: string; title: string }> };
        if (options.json) {
          printJson(deps.sink, result);
          return;
        }
        deps.sink.log(`Dispatched ${result.subtasks.length} subtask(s) under ${parentTaskId}.`);
        for (const child of result.subtasks) deps.sink.log(`  ${child.task_id}  ${child.title}`);
      },
    );

  task
    .command("subtasks <parentTaskId>")
    .description("Fan in: each child's status and result, with counts and an outcome. Does not wait")
    .option("--json", "machine-readable output", false)
    .action(async (parentTaskId: string, options: { json: boolean }) => {
      const { client } = await createClient(deps);
      const summary = (await client.getSubtaskResults(parentTaskId)) as SubtaskSummary;
      if (options.json) printJson(deps.sink, summary);
      else printSubtaskSummary(deps, summary);
    });

  task
    .command("wait <parentTaskId>")
    .description("Block until a parent's children settle, one completes (--until any) or one fails (--fail-fast)")
    .option("--until <all|any>", "all (default): every child settled; any: first completed child", "all")
    .option("--fail-fast", "also wake on the first child that failed for good", false)
    .option("--timeout <seconds>", "give up after this many seconds (max 120); not an error", "30")
    .option("--cancel-remaining", "after waking, cancel every child that has not settled", false)
    .option("--json", "machine-readable output", false)
    .action(
      async (
        parentTaskId: string,
        options: { until: string; failFast: boolean; timeout: string; cancelRemaining: boolean; json: boolean },
      ) => {
        if (options.until !== "all" && options.until !== "any") {
          throw new CliError(`--until must be all or any, got "${options.until}"`);
        }
        const seconds = Number(options.timeout);
        if (!Number.isFinite(seconds) || seconds < 0 || seconds > 120) {
          throw new CliError(`--timeout must be between 0 and 120 seconds, got "${options.timeout}"`);
        }
        const { client } = await createClient(deps);
        const result = (await client.waitForSubtasks(parentTaskId, {
          until: options.until,
          fail_fast: options.failFast,
          timeout_ms: Math.round(seconds * 1000),
        })) as { woke: string; waited_ms: number; summary: SubtaskSummary; cancelled?: unknown[] };
        if (options.cancelRemaining && !result.summary.all_settled) {
          const cancelled = (await client.cancelSubtasks(parentTaskId)) as {
            cancelled: unknown[];
            summary: SubtaskSummary;
          };
          result.cancelled = cancelled.cancelled;
          result.summary = cancelled.summary;
        }
        if (options.json) {
          printJson(deps.sink, result);
          return;
        }
        deps.sink.log(`Woke: ${result.woke} after ${result.waited_ms} ms.`);
        if (result.cancelled) deps.sink.log(`Cancelled ${result.cancelled.length} unsettled subtask(s).`);
        printSubtaskSummary(deps, result.summary);
      },
    );

  task
    .command("cancel-subtasks <parentTaskId>")
    .description("Cancel every child of a parent that has not settled, including running ones")
    .option("--json", "machine-readable output", false)
    .action(async (parentTaskId: string, options: { json: boolean }) => {
      const { client } = await createClient(deps);
      const result = (await client.cancelSubtasks(parentTaskId)) as {
        cancelled: unknown[];
        summary: SubtaskSummary;
      };
      if (options.json) {
        printJson(deps.sink, result);
        return;
      }
      deps.sink.log(`Cancelled ${result.cancelled.length} subtask(s).`);
      printSubtaskSummary(deps, result.summary);
    });

  task
    .command("update <taskId>")
    .description("Change a task's title, description, priority, branch, base SHA or dependencies")
    .option("--title <title>", "new title")
    .option("--description <text|@file|->", "new description: text, @path, or - for stdin")
    .option("--priority <n>", "new priority")
    .option("--branch <branch>", "new target branch")
    .option("--clear-branch", "clear target branch (set to null)", false)
    .option("--base-sha <sha>", "new base commit SHA")
    .option("--clear-base-sha", "clear base commit SHA (set to null)", false)
    .option(
      "--depends-on <taskId>",
      "replace the dependency list with these tasks (repeatable)",
      collect,
      [] as string[],
    )
    .option("--clear-dependencies", "remove every dependency", false)
    .option(
      "--expect-depends-on <taskId>",
      "only apply if the task's current dependencies are exactly these (repeatable); refuses with 409 if someone else changed them",
      collect,
      [] as string[],
    )
    .option("--expect-no-dependencies", "only apply if the task currently has no dependencies", false)
    .option("--agent-id <id>", "agent making the change (recorded in the revision history)")
    .option("--json", "machine-readable output", false)
    .action(
      async (
        taskId: string,
        options: {
          title?: string;
          description?: string;
          priority?: string;
          branch?: string;
          clearBranch: boolean;
          baseSha?: string;
          clearBaseSha: boolean;
          dependsOn: string[];
          clearDependencies: boolean;
          expectDependsOn: string[];
          expectNoDependencies: boolean;
          agentId?: string;
          json: boolean;
        },
      ) => {
        if (options.clearBranch && options.branch !== undefined) {
          throw new CliError("--clear-branch and --branch cannot be used together");
        }
        if (options.clearBaseSha && options.baseSha !== undefined) {
          throw new CliError("--clear-base-sha and --base-sha cannot be used together");
        }
        if (options.clearDependencies && options.dependsOn.length > 0) {
          throw new CliError("--clear-dependencies and --depends-on cannot be used together");
        }
        if (options.expectNoDependencies && options.expectDependsOn.length > 0) {
          throw new CliError("--expect-no-dependencies and --expect-depends-on cannot be used together");
        }
        const expecting = options.expectNoDependencies || options.expectDependsOn.length > 0;
        if (expecting && options.dependsOn.length === 0 && !options.clearDependencies) {
          throw new CliError("--expect-depends-on / --expect-no-dependencies need --depends-on or --clear-dependencies");
        }
        const body: Record<string, unknown> = {};
        if (options.title !== undefined) body.title = options.title;
        if (options.description !== undefined) {
          body.description = await resolveBody(options.description, deps);
        }
        if (options.priority !== undefined) {
          const priority = Number(options.priority);
          if (!Number.isFinite(priority)) {
            throw new CliError(`--priority must be a number, got "${options.priority}"`);
          }
          body.priority = priority;
        }
        if (options.branch !== undefined) body.branch = options.branch;
        if (options.clearBranch) body.branch = null;
        if (options.baseSha !== undefined) body.base_sha = options.baseSha;
        if (options.clearBaseSha) body.base_sha = null;
        if (options.dependsOn.length > 0) body.dependencies = options.dependsOn;
        if (options.clearDependencies) body.dependencies = [];
        if (expecting) body.expected_dependencies = options.expectNoDependencies ? [] : options.expectDependsOn;
        if (Object.keys(body).length === 0) {
          throw new CliError(
            "nothing to update: give --title, --description, --priority, --branch, --clear-branch, --base-sha, --clear-base-sha, --depends-on or --clear-dependencies",
          );
        }
        if (options.agentId !== undefined) body.updated_by = options.agentId;

        const { client } = await createClient(deps);
        const result = (await client.updateTask(taskId, body)) as {
          revision: TaskRevisionRecord | null;
        };
        if (options.json) {
          printJson(deps.sink, result);
        } else if (result.revision) {
          deps.sink.log(
            `Task ${taskId} updated: ${Object.keys(result.revision.changes).join(", ")} (revision ${result.revision.revision_id}).`,
          );
        } else {
          deps.sink.log(`Task ${taskId} unchanged: the given values match the current ones.`);
        }
      },
    );

  task
    .command("note <taskId>")
    .description("Add a progress note to a task (append-only; shown by `task show`)")
    .requiredOption("--agent-id <id>", "agent writing the note")
    .requiredOption("--body <text|@file|->", "note text, @path to read a file, or - for stdin")
    .option("--json", "machine-readable output", false)
    .action(async (taskId: string, options: { agentId: string; body: string; json: boolean }) => {
      const body = await resolveBody(options.body, deps);
      const { client } = await createClient(deps);
      const result = (await client.addTaskNote(taskId, { agent_id: options.agentId, body })) as {
        note?: TaskNoteRecord;
      };
      if (options.json) {
        printJson(deps.sink, result);
      } else {
        deps.sink.log(`Note ${result.note?.note_id ?? "unknown"} added to task ${taskId}.`);
      }
    });

  task
    .command("claim <taskId>")
    .description("Claim a task for an agent/workspace session")
    .requiredOption("--agent-id <id>", "claiming agent id")
    .option("--workspace-session-id <id>", "workspace session id (defaults to ws_<agentId>)")
    .option("--lease-duration-ms <ms>", "lease duration in milliseconds (default 30000)")
    .option("--idempotency-key <key>", "idempotency key for safe retries")
    .option(
      "--resource <type:mode:key>",
      "a resource to lock with the claim, e.g. path:write:src/app.ts (repeatable)",
      collect,
      [] as string[],
    )
    .option("--json", "machine-readable output", false)
    .action(
      async (
        taskId: string,
        options: {
          agentId: string;
          workspaceSessionId?: string;
          leaseDurationMs?: string;
          idempotencyKey?: string;
          resource: string[];
          json: boolean;
        },
      ) => {
        const requiredResources = options.resource.map(parseResource);
        const leaseDurationMs =
          options.leaseDurationMs !== undefined
            ? parsePositiveInt(options.leaseDurationMs, "--lease-duration-ms")
            : undefined;
        const { client } = await createClient(deps);
        const result = (await client.claimTask(
          taskId,
          {
            agentId: options.agentId,
            workspaceSessionId: options.workspaceSessionId ?? `ws_${options.agentId}`,
            requiredResources,
            ...(leaseDurationMs !== undefined ? { leaseDurationMs } : {}),
          },
          { idempotencyKey: options.idempotencyKey },
        )) as { attempt?: { attempt_id?: string }; fencingToken?: number };
        if (options.json) {
          printJson(deps.sink, result);
        } else {
          // The attempt id + fencing token are required by heartbeat/complete/fail.
          deps.sink.log(
            `Task ${taskId} claimed. attempt_id=${result.attempt?.attempt_id ?? "unknown"} fencing_token=${result.fencingToken ?? "unknown"}`,
          );
        }
      },
    );

  task
    .command("heartbeat <taskId>")
    .description("Heartbeat the active attempt on a task")
    .requiredOption("--attempt-id <id>", "attempt id")
    .requiredOption("--fencing-token <n>", "fencing token returned by `task claim`")
    .option("--lease-duration-ms <ms>", "extended lease duration in milliseconds")
    .option("--json", "machine-readable output", false)
    .action(
      async (
        taskId: string,
        options: { attemptId: string; fencingToken: string; leaseDurationMs?: string; json: boolean },
      ) => {
        const fencingToken = parseFencingToken(options.fencingToken);
        const leaseDurationMs =
          options.leaseDurationMs !== undefined
            ? parsePositiveInt(options.leaseDurationMs, "--lease-duration-ms")
            : undefined;
        const { client } = await createClient(deps);
        const result = await client.heartbeatTask(taskId, {
          attemptId: options.attemptId,
          fencingToken,
          ...(leaseDurationMs !== undefined ? { leaseDurationMs } : {}),
        });
        if (options.json) {
          printJson(deps.sink, result);
        } else {
          deps.sink.log(`Heartbeat sent for task ${taskId}.`);
        }
      },
    );

  task
    .command("complete <taskId>")
    .description("Mark a task's active attempt complete")
    .requiredOption("--attempt-id <id>", "attempt id")
    .requiredOption("--fencing-token <n>", "fencing token returned by `task claim`")
    .option("--result <json|@file|->", "optional JSON object describing completion artifacts/metrics")
    .option("--json", "machine-readable output", false)
    .action(
      async (
        taskId: string,
        options: { attemptId: string; fencingToken: string; result?: string; json: boolean },
      ) => {
        const fencingToken = parseFencingToken(options.fencingToken);
        const parsedResult =
          options.result !== undefined
            ? parseJsonObject(await resolveBody(options.result, deps), "--result")
            : undefined;
        const { client } = await createClient(deps);
        const result = await client.completeTask(taskId, {
          attemptId: options.attemptId,
          fencingToken,
          ...(parsedResult !== undefined ? { result: parsedResult } : {}),
        });
        if (options.json) {
          printJson(deps.sink, result);
        } else {
          deps.sink.log(`Task ${taskId} marked complete.`);
        }
      },
    );

  task
    .command("fail <taskId>")
    .description("Mark a task's active attempt failed")
    .requiredOption("--attempt-id <id>", "attempt id")
    .requiredOption("--fencing-token <n>", "fencing token returned by `task claim`")
    .requiredOption("--error <message>", "error message")
    .option("--json", "machine-readable output", false)
    .action(
      async (
        taskId: string,
        options: { attemptId: string; fencingToken: string; error: string; json: boolean },
      ) => {
        const fencingToken = parseFencingToken(options.fencingToken);
        const { client } = await createClient(deps);
        const result = await client.failTask(taskId, {
          attemptId: options.attemptId,
          fencingToken,
          error: options.error,
        });
        if (options.json) {
          printJson(deps.sink, result);
        } else {
          deps.sink.log(`Task ${taskId} marked failed.`);
        }
      },
    );

  task
    .command("cancel <taskId>")
    .description("Cancel a task")
    .option("--reason <reason>", "cancellation reason", "")
    .option("--json", "machine-readable output", false)
    .action(async (taskId: string, options: { reason: string; json: boolean }) => {
      const { client } = await createClient(deps);
      const result = await client.cancelTask(taskId, { reason: options.reason });
      if (options.json) {
        printJson(deps.sink, result);
      } else {
        deps.sink.log(`Task ${taskId} cancelled.`);
      }
    });

  task
    .command("run <taskId>")
    .description("Claim (if queued) and execute a task on a live AI agent CLI")
    .option("--agent-id <id>", "target agent id (defaults to task owner or first online agent)")
    .option("--cwd <dir>", "working directory for the agent CLI")
    .option("--async", "dispatch in the background without waiting for completion", false)
    .option("--json", "machine-readable output", false)
    .action(
      async (
        taskId: string,
        options: { agentId?: string; cwd?: string; async: boolean; json: boolean },
      ) => {
        const { client } = await createClient(deps);
        const result = (await client.runTask(taskId, {
          agent_id: options.agentId,
          cwd: options.cwd,
          wait: !options.async,
        })) as {
          agent_id?: string;
          execution?: {
            execution_id?: string;
            agent_id?: string;
            command?: string;
            output?: string;
          };
        };
        if (options.json) {
          printJson(deps.sink, result);
        } else if (result.execution?.output) {
          deps.sink.log(result.execution.output);
        } else {
          deps.sink.log(
            `Running task ${taskId} on agent ${result.execution?.agent_id ?? result.agent_id ?? options.agentId ?? "auto"}.`,
          );
        }
      },
    );

  task
    .command("staleness <taskId>")
    .description("Check whether a task's recorded base_sha has diverged from its target branch tip")
    .option("--branch <branch>", "override target branch to compare against")
    .option("--json", "machine-readable output", false)
    .action(async (taskId: string, options: { branch?: string; json: boolean }) => {
      const { client } = await createClient(deps);
      const result = (await client.checkTaskStaleness(taskId, options.branch)) as {
        task_id: string;
        base_sha: string | null;
        branch: string;
        stale: boolean;
        reason: string;
      };
      if (options.json) {
        printJson(deps.sink, result);
      } else {
        deps.sink.log(
          `Task ${result.task_id} against branch "${result.branch}" (base_sha=${result.base_sha ?? "none"}): ${result.stale ? "STALE" : "FRESH"} (${result.reason})`,
        );
      }
    });

  task
    .command("sweep-overdue")
    .description("Evaluate overdue task deadlines (warn_only or auto_cancel) and optional escalation alerts")
    .option("--repository-id <id>", "scope sweep to a single repository")
    .option("--workflow-id <id>", "scope sweep to a single workflow")
    .option("--policy <warn_only|auto_cancel>", "deadline enforcement policy", "warn_only")
    .option("--escalate-to <agentId|all>", "send an idempotent alert message to this agent or all")
    .option("--escalate-from <agentId>", "sender ID for escalation messages", "system")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        repositoryId?: string;
        workflowId?: string;
        policy: string;
        escalateTo?: string;
        escalateFrom: string;
        json: boolean;
      }) => {
        if (options.policy !== "warn_only" && options.policy !== "auto_cancel") {
          throw new CliError(`--policy must be warn_only or auto_cancel, got "${options.policy}"`);
        }
        const { client } = await createClient(deps);
        const result = (await client.sweepOverdueTasks({
          ...(options.repositoryId ? { repository_id: options.repositoryId } : {}),
          ...(options.workflowId ? { workflow_id: options.workflowId } : {}),
          policy: options.policy,
          ...(options.escalateTo
            ? { escalate_to: options.escalateTo, escalate_from: options.escalateFrom }
            : {}),
        })) as {
          overdue_task_ids: string[];
          newly_warned_task_ids: string[];
          auto_cancelled_task_ids: string[];
          escalation_message_ids: string[];
        };
        if (options.json) {
          printJson(deps.sink, result);
        } else {
          deps.sink.log(
            `Overdue sweep (${options.policy}): overdue=${result.overdue_task_ids.length}, newly_warned=${result.newly_warned_task_ids.length}, auto_cancelled=${result.auto_cancelled_task_ids.length}, escalations=${result.escalation_message_ids.length}`,
          );
        }
      },
    );

  task
    .command("request-approval <taskId>")
    .description("Transition a running task into awaiting_approval and extend its lease for review")
    .requiredOption("--attempt-id <id>", "active attempt id")
    .requiredOption("--fencing-token <n>", "active fencing token")
    .requiredOption("--summary <text>", "summary of work/plan requesting approval")
    .option("--approver <agentId>", "optional approver agent ID (or 'all') to message")
    .option("--extend-lease-ms <ms>", "lease extension duration in ms (default 3600000)")
    .option("--idempotency-key <key>", "idempotency key")
    .option("--json", "machine-readable output", false)
    .action(
      async (
        taskId: string,
        options: {
          attemptId: string;
          fencingToken: string;
          summary: string;
          approver?: string;
          extendLeaseMs?: string;
          idempotencyKey?: string;
          json: boolean;
        },
      ) => {
        const fencingToken = parseFencingToken(options.fencingToken);
        const extendMs = options.extendLeaseMs
          ? parsePositiveInt(options.extendLeaseMs, "--extend-lease-ms")
          : undefined;
        const { client } = await createClient(deps);
        const result = (await client.requestTaskApproval(
          taskId,
          {
            attempt_id: options.attemptId,
            fencing_token: fencingToken,
            summary: options.summary,
            ...(options.approver ? { approver_agent_id: options.approver } : {}),
            ...(extendMs ? { extend_lease_duration_ms: extendMs } : {}),
          },
          { idempotencyKey: options.idempotencyKey },
        )) as { task: { task_id: string; status: string } };
        if (options.json) {
          printJson(deps.sink, result);
        } else {
          deps.sink.log(`Task ${result.task.task_id} -> ${result.task.status}`);
        }
      },
    );

  task
    .command("approve <taskId>")
    .description("Approve an awaiting_approval task (resume running or complete & unblock fan-in)")
    .requiredOption("--by <agentId>", "approving agent or operator ID")
    .option("--mode <resume|complete>", "resume (default) or complete", "resume")
    .option("--note <text>", "optional approval note")
    .option("--result <json>", "optional JSON result object when --mode complete")
    .option("--idempotency-key <key>", "idempotency key")
    .option("--json", "machine-readable output", false)
    .action(
      async (
        taskId: string,
        options: {
          by: string;
          mode: string;
          note?: string;
          result?: string;
          idempotencyKey?: string;
          json: boolean;
        },
      ) => {
        if (options.mode !== "resume" && options.mode !== "complete") {
          throw new CliError(`--mode must be resume or complete, got "${options.mode}"`);
        }
        const parsedResult = options.result ? parseJsonObject(options.result, "--result") : undefined;
        const { client } = await createClient(deps);
        const result = (await client.approveTask(
          taskId,
          {
            approved_by: options.by,
            mode: options.mode,
            ...(options.note ? { note: options.note } : {}),
            ...(parsedResult ? { result: parsedResult } : {}),
          },
          { idempotencyKey: options.idempotencyKey },
        )) as { task: { task_id: string; status: string } };
        if (options.json) {
          printJson(deps.sink, result);
        } else {
          deps.sink.log(`Task ${result.task.task_id} approved (${options.mode}) -> ${result.task.status}`);
        }
      },
    );

  task
    .command("reject <taskId>")
    .description("Reject an awaiting_approval task (rework, requeue, or cancel)")
    .requiredOption("--by <agentId>", "rejecting agent or operator ID")
    .requiredOption("--reason <text>", "feedback/rejection reason")
    .option("--disposition <rework|requeue|cancel>", "rework (default), requeue, or cancel", "rework")
    .option("--idempotency-key <key>", "idempotency key")
    .option("--json", "machine-readable output", false)
    .action(
      async (
        taskId: string,
        options: {
          by: string;
          reason: string;
          disposition: string;
          idempotencyKey?: string;
          json: boolean;
        },
      ) => {
        if (
          options.disposition !== "rework" &&
          options.disposition !== "requeue" &&
          options.disposition !== "cancel"
        ) {
          throw new CliError(
            `--disposition must be rework, requeue, or cancel, got "${options.disposition}"`,
          );
        }
        const { client } = await createClient(deps);
        const result = (await client.rejectTaskApproval(
          taskId,
          {
            rejected_by: options.by,
            reason: options.reason,
            disposition: options.disposition,
          },
          { idempotencyKey: options.idempotencyKey },
        )) as { task: { task_id: string; status: string } };
        if (options.json) {
          printJson(deps.sink, result);
        } else {
          deps.sink.log(
            `Task ${result.task.task_id} rejected (${options.disposition}) -> ${result.task.status}`,
          );
        }
      },
    );

  task
    .command("assign-plan")
    .description("Plan or apply capability-aware task assignments across online agents (POST /v1/tasks/plan-assignments)")
    .option("--repository-id <id>", "filter by repository id")
    .option("--workflow-id <id>", "filter by workflow id")
    .option("--max-concurrent <n>", "max active tasks per agent", "1")
    .option("--limit <n>", "max tasks to assign in this batch", "50")
    .option("--lease-duration-ms <ms>", "lease duration when applying claims")
    .option("--apply", "atomically claim all planned assignments (dry-run by default)", false)
    .option("--idempotency-key <key>", "idempotency key when --apply is set")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        repositoryId?: string;
        workflowId?: string;
        maxConcurrent: string;
        limit: string;
        leaseDurationMs?: string;
        apply: boolean;
        idempotencyKey?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const result = (await client.planTaskAssignments(
          {
            ...(options.repositoryId ? { repository_id: options.repositoryId } : {}),
            ...(options.workflowId ? { workflow_id: options.workflowId } : {}),
            max_concurrent_per_agent: parsePositiveInt(options.maxConcurrent, "--max-concurrent"),
            limit: parsePositiveInt(options.limit, "--limit"),
            ...(options.leaseDurationMs
              ? { lease_duration_ms: parsePositiveInt(options.leaseDurationMs, "--lease-duration-ms") }
              : {}),
            dry_run: !options.apply,
          },
          options.idempotencyKey,
        )) as {
          dry_run: boolean;
          assignments: Array<Record<string, unknown>>;
          unassigned: Array<Record<string, unknown>>;
        };

        if (options.json) {
          printJson(deps.sink, result);
          return;
        }

        deps.sink.log(
          `Assignment plan (${result.dry_run ? "dry-run" : "APPLIED"}): matched=${result.assignments.length}, unassigned=${result.unassigned.length}`,
        );
        if (result.assignments.length > 0) {
          printTable(
            deps.sink,
            ["task_id", "priority", "agent_id", "agent_display_name", "applied", "attempt_id"],
            result.assignments,
          );
        }
      },
    );

  task
    .command("requeue <taskId>")
    .description("Requeue a failed or blocked task (or --force-terminal for cancelled/dead_letter) back to queued")
    .option("--agent-id <id>", "agent or operator id recorded on the revision")
    .option("--reason <text>", "audit reason recorded on task note and task.requeued event")
    .option("--priority <n>", "optional updated priority")
    .option("--force-terminal", "allow rescuing a cancelled or dead_letter task", false)
    .option("--idempotency-key <key>", "idempotency key for safe retries")
    .option("--json", "machine-readable output", false)
    .action(
      async (
        taskId: string,
        options: {
          agentId?: string;
          reason?: string;
          priority?: string;
          forceTerminal: boolean;
          idempotencyKey?: string;
          json: boolean;
        },
      ) => {
        const { client } = await createClient(deps);
        const result = (await client.requeueTask(
          taskId,
          {
            ...(options.agentId ? { requeued_by: options.agentId } : {}),
            ...(options.reason ? { reason: options.reason } : {}),
            ...(options.priority !== undefined ? { priority: Number(options.priority) } : {}),
            force_terminal: options.forceTerminal,
          },
          options.idempotencyKey,
        )) as { task: { task_id: string; status: string }; previous_status: string };
        if (options.json) {
          printJson(deps.sink, result);
          return;
        }
        deps.sink.log(
          `Task ${result.task.task_id} requeued (${result.previous_status} -> ${result.task.status}).`,
        );
      },
    );

  task
    .command("retry-failed")
    .description("Bulk requeue failed tasks in a repository or workflow")
    .option("--repository-id <id>", "filter by repository id")
    .option("--workflow-id <id>", "filter by workflow id")
    .option("--include-cancelled", "also requeue cancelled tasks", false)
    .option("--include-dead-letter", "also requeue dead_letter tasks", false)
    .option("--agent-id <id>", "agent or operator id recorded on revisions")
    .option("--reason <text>", "audit reason")
    .option("--limit <n>", "max tasks to requeue", "100")
    .option("--dry-run", "preview matched tasks without mutating", false)
    .option("--idempotency-key <key>", "idempotency key")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        repositoryId?: string;
        workflowId?: string;
        includeCancelled: boolean;
        includeDeadLetter: boolean;
        agentId?: string;
        reason?: string;
        limit: string;
        dryRun: boolean;
        idempotencyKey?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const result = (await client.retryFailedTasks(
          {
            ...(options.repositoryId ? { repository_id: options.repositoryId } : {}),
            ...(options.workflowId ? { workflow_id: options.workflowId } : {}),
            include_cancelled: options.includeCancelled,
            include_dead_letter: options.includeDeadLetter,
            ...(options.agentId ? { requeued_by: options.agentId } : {}),
            ...(options.reason ? { reason: options.reason } : {}),
            limit: parsePositiveInt(options.limit, "--limit"),
            dry_run: options.dryRun,
          },
          options.idempotencyKey,
        )) as {
          dry_run: boolean;
          matched_count: number;
          requeued_count: number;
          tasks: Array<{ task_id: string; title: string; status: string }>;
        };
        if (options.json) {
          printJson(deps.sink, result);
          return;
        }
        deps.sink.log(
          result.dry_run
            ? `Dry-run: ${result.matched_count} task(s) eligible for retry.`
            : `Requeued ${result.requeued_count}/${result.matched_count} task(s).`,
        );
      },
    );

  task
    .command("handoff <taskId>")
    .description("Atomically hand off a task to another agent session, releasing locks, yielding active lease, recording a handoff note, and messaging the recipient (POST /v1/tasks/:id/handoff)")
    .requiredOption("--from <agentId>", "handing-off agent id")
    .requiredOption("--to <agentId>", "recipient agent id (or 'all')")
    .requiredOption("--summary <text>", "handoff context summary")
    .option("--next-step <step>", "recommended next step (repeatable)", collect, [] as string[])
    .option("--attempt-id <id>", "optional active attempt id to verify")
    .option("--fencing-token <n>", "optional active fencing token to verify")
    .option("--no-release-locks", "keep held path locks instead of releasing them")
    .option("--branch <name>", "optional branch ref update")
    .option("--base-sha <sha>", "optional base sha update")
    .option("--idempotency-key <key>", "idempotency key for safe retries")
    .option("--json", "machine-readable output", false)
    .action(
      async (
        taskId: string,
        options: {
          from: string;
          to: string;
          summary: string;
          nextStep: string[];
          attemptId?: string;
          fencingToken?: string;
          releaseLocks: boolean;
          branch?: string;
          baseSha?: string;
          idempotencyKey?: string;
          json: boolean;
        },
      ) => {
        const { client } = await createClient(deps);
        const result = (await client.handoffTask(
          taskId,
          {
            from_agent_id: options.from,
            to_agent_id: options.to,
            summary: options.summary,
            ...(options.nextStep.length > 0 ? { next_steps: options.nextStep } : {}),
            ...(options.attemptId ? { attempt_id: options.attemptId } : {}),
            ...(options.fencingToken !== undefined
              ? { fencing_token: parseFencingToken(options.fencingToken) }
              : {}),
            release_locks: options.releaseLocks,
            ...(options.branch !== undefined ? { branch: options.branch } : {}),
            ...(options.baseSha !== undefined ? { base_sha: options.baseSha } : {}),
          },
          options.idempotencyKey,
        )) as {
          task: { task_id: string; status: string };
          yielded_attempt_id: string | null;
          released_lock_ids: string[];
          message: { message_id: string; to: string };
          replayed: boolean;
        };

        if (options.json) {
          printJson(deps.sink, result);
          return;
        }
        deps.sink.log(
          `Handed off ${result.task.task_id} -> ${result.message.to} (status=${result.task.status}, released_locks=${result.released_lock_ids.length}, msg=${result.message.message_id})${result.replayed ? " (replayed)" : ""}.`,
        );
      },
    );

  task
    .command("impact <taskId>")
    .description(
      "Analyze upstream blockers and transitive downstream cancellation blast radius across all/any/quorum join policies (GET /v1/tasks/:taskId/impact)",
    )
    .option("--json", "machine-readable output", false)
    .action(async (taskId: string, options: { json: boolean }) => {
      const { client } = await createClient(deps);
      const result = (await client.getTaskImpact(taskId)) as {
        task: { task_id: string; title: string; status: string };
        unfinished_upstream_ids: string[];
        child_subtask_ids: string[];
        direct_dependent_count: number;
        transitive_dependent_count: number;
        will_dead_letter_count: number;
        alternate_path_survivor_count: number;
        affected_agent_ids: string[];
        active_lock_ids: string[];
        downstream_dependents: Array<Record<string, unknown>>;
      };
      if (options.json) {
        printJson(deps.sink, result);
        return;
      }
      deps.sink.log(
        `Impact for ${result.task.task_id} ("${result.task.title}", status=${result.task.status}): direct=${result.direct_dependent_count}, transitive=${result.transitive_dependent_count}, will_dead_letter=${result.will_dead_letter_count}, alternate_survivors=${result.alternate_path_survivor_count}, children=${result.child_subtask_ids.length}, affected_agents=${result.affected_agent_ids.length}`,
      );
      if (result.downstream_dependents.length > 0) {
        printTable(
          deps.sink,
          [
            "task_id",
            "distance",
            "join_policy",
            "surviving_possible_deps",
            "total_deps",
            "cancellation_disposition",
            "status",
          ],
          result.downstream_dependents,
        );
      }
    });

  task
    .command("audit-deps")
    .description(
      "Audit task dependency graphs for circular cycles, self-dependencies, dangling upstream IDs, invalid quorum thresholds, and stranded ready/doomed blocked tasks (POST /v1/tasks/audit-dependencies)",
    )
    .option("--repository-id <id>", "filter by repository id")
    .option("--workflow-id <id>", "filter by workflow id")
    .option("--auto-repair", "automatically repair self-dependencies, quorum bounds, and stranded ready/doomed tasks", false)
    .option("--dry-run", "preview auto-repair mutations without persisting", false)
    .option("--idempotency-key <key>", "idempotency key for safe retries")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        repositoryId?: string;
        workflowId?: string;
        autoRepair: boolean;
        dryRun: boolean;
        idempotencyKey?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const result = (await client.auditTaskDependencies(
          {
            ...(options.repositoryId ? { repository_id: options.repositoryId } : {}),
            ...(options.workflowId ? { workflow_id: options.workflowId } : {}),
            auto_repair: options.autoRepair,
            dry_run: options.dryRun,
          },
          options.idempotencyKey,
        )) as {
          healthy: boolean;
          scanned_task_count: number;
          issue_count: number;
          repaired_count: number;
          dry_run: boolean;
          issues: Array<Record<string, unknown>>;
        };
        if (options.json) {
          printJson(deps.sink, result);
          return;
        }
        deps.sink.log(
          `Task Dependency Audit: ${result.healthy ? "HEALTHY" : "ISSUES FOUND"} (scanned=${result.scanned_task_count}, issues=${result.issue_count}, repaired=${result.repaired_count}${result.dry_run ? ", dry_run=true" : ""})`,
        );
        if (result.issues.length > 0) {
          printTable(
            deps.sink,
            ["task_id", "workflow_id", "status", "kind", "auto_repairable", "repaired", "new_status", "detail"],
            result.issues,
          );
        }
      },
    );
}

function collect(value: string, previous: string[]): string[] {
  return [...previous, value];
}

function parseFencingToken(raw: string): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) {
    throw new CliError(`--fencing-token must be a non-negative integer, got "${raw}"`);
  }
  return value;
}

function parsePositiveInt(raw: string, flagName: string): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new CliError(`${flagName} must be a positive integer, got "${raw}"`);
  }
  return value;
}

function parseJsonObject(raw: string, flagName: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new CliError(`${flagName} must be a JSON object`);
    }
    return parsed as Record<string, unknown>;
  } catch (err) {
    if (err instanceof CliError) throw err;
    throw new CliError(`${flagName} is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Parses `<type>:<mode>:<key>`; the key itself may contain colons. */
function parseResource(raw: string): { resourceType: string; mode: string; resourceKey: string } {
  const [resourceType, mode, ...rest] = raw.split(":");
  const resourceKey = rest.join(":");
  if (!resourceType || !mode || !resourceKey) {
    throw new CliError(`--resource must look like <type>:<mode>:<key>, got "${raw}"`);
  }
  return { resourceType, mode, resourceKey };
}

interface SubtaskSummary {
  total: number;
  settled: number;
  succeeded: number;
  failed: number;
  cancelled: number;
  overdue: number;
  all_settled: boolean;
  outcome: string;
  subtasks: Array<{
    task_id: string;
    title: string;
    status: string;
    result: Record<string, unknown> | null;
    error: string | null;
    overdue: boolean;
  }>;
}

function printSubtaskSummary(deps: CliDeps, summary: SubtaskSummary): void {
  deps.sink.log(
    `Outcome: ${summary.outcome} (${summary.settled}/${summary.total} settled: ` +
      `${summary.succeeded} succeeded, ${summary.failed} failed, ${summary.cancelled} cancelled, ${summary.overdue} overdue)`,
  );
  if (summary.subtasks.length === 0) return;
  printTable(
    deps.sink,
    ["task_id", "title", "status", "result", "error"],
    summary.subtasks.map((s) => ({
      task_id: s.task_id,
      title: s.title,
      status: s.overdue ? `${s.status} (overdue)` : s.status,
      result: s.result ? JSON.stringify(s.result) : null,
      error: s.error,
    })),
  );
}
