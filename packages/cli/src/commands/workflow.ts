import { writeFileSync } from "node:fs";
import { Command } from "commander";

import { createClient } from "../context.js";
import type { CliDeps } from "../context.js";
import { resolveBody } from "../body.js";
import { CliError, printJson, printTable } from "../output.js";
import { taskRows, type TaskRecord } from "./task.js";

export interface WorkflowSummary {
  workflow_id: string;
  repository_id: string;
  total_tasks: number;
  pending: number;
  running: number;
  completed: number;
  failed: number;
  cancelled: number;
}

export function summarizeWorkflows(tasks: TaskRecord[]): WorkflowSummary[] {
  const byWorkflow = new Map<string, WorkflowSummary>();
  for (const task of tasks) {
    let summary = byWorkflow.get(task.workflow_id);
    if (!summary) {
      summary = {
        workflow_id: task.workflow_id,
        repository_id: task.repository_id,
        total_tasks: 0,
        pending: 0,
        running: 0,
        completed: 0,
        failed: 0,
        cancelled: 0,
      };
      byWorkflow.set(task.workflow_id, summary);
    }
    summary.total_tasks += 1;
    if (task.status === "pending" || task.status === "queued" || task.status === "blocked") {
      summary.pending += 1;
    } else if (task.status === "running" || task.status === "leased") {
      summary.running += 1;
    } else if (task.status === "completed") {
      summary.completed += 1;
    } else if (task.status === "failed") {
      summary.failed += 1;
    } else if (task.status === "cancelled") {
      summary.cancelled += 1;
    }
  }
  return Array.from(byWorkflow.values());
}

export function registerWorkflowCommands(program: Command, deps: CliDeps): void {
  const workflow = program
    .command("workflow")
    .description("Create, update, and inspect workflows and task breakdowns across the mesh");

  workflow
    .command("create")
    .description("Create a first-class workflow record")
    .requiredOption("--repository-id <id>", "repository id")
    .requiredOption("--name <name>", "workflow name")
    .option("--workflow-id <id>", "custom workflow id")
    .option("--version <ver>", "workflow version", "1.0.0")
    .option("--correlation-id <id>", "optional correlation id")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        repositoryId: string;
        name: string;
        workflowId?: string;
        version: string;
        correlationId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const result = (await client.createWorkflow({
          ...(options.workflowId ? { workflow_id: options.workflowId } : {}),
          repository_id: options.repositoryId,
          name: options.name,
          version: options.version,
          ...(options.correlationId ? { correlation_id: options.correlationId } : {}),
        })) as { workflow: { workflow_id: string; name: string } };
        if (options.json) {
          printJson(deps.sink, result);
        } else {
          deps.sink.log(`Created workflow ${result.workflow.workflow_id} (${result.workflow.name}).`);
        }
      },
    );

  workflow
    .command("instantiate")
    .description("Atomically instantiate a declarative multi-step DAG workflow blueprint (POST /v1/workflows/instantiate)")
    .requiredOption("--repository-id <id>", "repository id")
    .option("--name <name>", "workflow name (overrides blueprint.name if both set)")
    .option("--workflow-id <id>", "optional custom workflow id")
    .option("--version <ver>", "workflow version")
    .requiredOption("--from <json|@file|->", "JSON blueprint object or steps array (literal JSON, @path, or - for stdin)")
    .option("--idempotency-key <key>", "idempotency key for safe retries")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        repositoryId: string;
        name?: string;
        workflowId?: string;
        version?: string;
        from: string;
        idempotencyKey?: string;
        json: boolean;
      }) => {
        const rawText = await resolveBody(options.from, deps);
        let parsedJson: unknown;
        try {
          parsedJson = JSON.parse(rawText);
        } catch (err) {
          throw new CliError(
            `--from must be valid JSON: ${err instanceof Error ? err.message : String(err)}`,
          );
        }

        let steps: unknown[];
        let blueprintMeta: Record<string, unknown> = {};
        if (Array.isArray(parsedJson)) {
          steps = parsedJson;
        } else if (parsedJson && typeof parsedJson === "object") {
          blueprintMeta = parsedJson as Record<string, unknown>;
          if (!Array.isArray(blueprintMeta.steps)) {
            throw new CliError(`--from JSON object must contain a "steps" array.`);
          }
          steps = blueprintMeta.steps as unknown[];
        } else {
          throw new CliError(`--from must be a JSON blueprint object or steps array.`);
        }

        const wfName =
          options.name ??
          (typeof blueprintMeta.name === "string" ? blueprintMeta.name : undefined);
        if (!wfName) {
          throw new CliError(`Provide --name or include "name" in the blueprint JSON.`);
        }

        const { client } = await createClient(deps);
        const result = (await client.instantiateWorkflow(
          {
            repository_id: options.repositoryId,
            name: wfName,
            ...(options.workflowId
              ? { workflow_id: options.workflowId }
              : typeof blueprintMeta.workflow_id === "string"
                ? { workflow_id: blueprintMeta.workflow_id }
                : {}),
            ...(options.version
              ? { version: options.version }
              : typeof blueprintMeta.version === "string"
                ? { version: blueprintMeta.version }
                : {}),
            ...(typeof blueprintMeta.correlation_id === "string"
              ? { correlation_id: blueprintMeta.correlation_id }
              : {}),
            steps,
          },
          options.idempotencyKey,
        )) as {
          workflow: { workflow_id: string; name: string };
          tasks: TaskRecord[];
          topological_order: string[];
          replayed: boolean;
        };

        if (options.json) {
          printJson(deps.sink, result);
          return;
        }

        deps.sink.log(
          `Instantiated workflow ${result.workflow.workflow_id} (${result.workflow.name}) with ${result.tasks.length} DAG step(s)${result.replayed ? " (replayed)" : ""}: ${result.topological_order.join(" -> ")}`,
        );
      },
    );

  workflow
    .command("list")
    .description("List active and historical workflows aggregated from tasks")
    .option("--repository-id <id>", "filter by repository id")
    .option("--json", "machine-readable output", false)
    .action(async (options: { repositoryId?: string; json: boolean }) => {
      const { client } = await createClient(deps);
      const result = (await client.listTasks({
        repositoryId: options.repositoryId,
      })) as { tasks?: TaskRecord[] };
      const workflows = summarizeWorkflows(result.tasks ?? []);
      if (options.json) {
        printJson(deps.sink, workflows);
      } else {
        printTable(
          deps.sink,
          [
            "workflow_id",
            "repository_id",
            "total_tasks",
            "pending",
            "running",
            "completed",
            "failed",
            "cancelled",
          ],
          workflows as unknown as Array<Record<string, unknown>>,
        );
      }
    });

  workflow
    .command("show <workflowId>")
    .alias("get")
    .description("Show a single workflow summary and its tasks")
    .option("--repository-id <id>", "filter by repository id")
    .option("--json", "machine-readable output", false)
    .action(
      async (workflowId: string, options: { repositoryId?: string; json: boolean }) => {
        const { client } = await createClient(deps);
        const result = (await client.listTasks({
          repositoryId: options.repositoryId,
        })) as { tasks?: TaskRecord[] };
        const tasks = (result.tasks ?? []).filter((t) => t.workflow_id === workflowId);
        if (tasks.length === 0) {
          throw new CliError(`no tasks found for workflow "${workflowId}"`);
        }
        const summary = summarizeWorkflows(tasks)[0]!;
        if (options.json) {
          printJson(deps.sink, { workflow: summary, tasks });
          return;
        }
        const log = (line: string) => deps.sink.log(line);
        log(`workflow_id:  ${summary.workflow_id}`);
        log(`repository:   ${summary.repository_id}`);
        log(
          `tasks:        ${summary.total_tasks} total (${summary.completed} completed, ${summary.running} running, ${summary.pending} pending, ${summary.failed} failed, ${summary.cancelled} cancelled)`,
        );
        log("");
        log("== tasks ==");
        printTable(
          deps.sink,
          ["task_id", "title", "status", "ready", "owner", "heartbeat", "priority", "branch"],
          taskRows(tasks),
        );
      },
    );

  workflow
    .command("dag <workflowId>")
    .description("Analyze workflow DAG levels, remaining critical path, bottlenecks, and completion % (GET /v1/workflows/:id/dag)")
    .option("--json", "machine-readable output", false)
    .action(async (workflowId: string, options: { json: boolean }) => {
      const { client } = await createClient(deps);
      const analysis = (await client.getWorkflowDag(workflowId)) as {
        workflow: { workflow_id: string; name: string };
        completion_percent: number;
        max_depth: number;
        remaining_critical_path: string[];
        bottleneck_tasks: Array<Record<string, unknown>>;
        nodes: Array<Record<string, unknown>>;
      };
      if (options.json) {
        printJson(deps.sink, analysis);
        return;
      }
      deps.sink.log(
        `Workflow DAG ${analysis.workflow.workflow_id} (${analysis.workflow.name}): completion=${analysis.completion_percent}%, max_depth=${analysis.max_depth}, critical_path=${analysis.remaining_critical_path.join(" -> ") || "(settled)"}`,
      );
      if (analysis.nodes.length > 0) {
        printTable(
          deps.sink,
          ["depth", "task_id", "title", "status", "ready", "join_policy", "owner_agent_id"],
          analysis.nodes,
        );
      }
    });

  workflow
    .command("clone <workflowId>")
    .description("Clone an existing workflow DAG, optionally omitting completed tasks for fast partial replay (POST /v1/workflows/:id/clone)")
    .option("--workflow-id <newId>", "optional custom workflow id for the clone")
    .option("--name <name>", "optional name for the cloned workflow")
    .option("--version <ver>", "optional version override")
    .option("--repository-id <id>", "optional target repository id override")
    .option("--correlation-id <id>", "optional correlation id override")
    .option("--skip-completed", "omit already-completed tasks and prune their upstream edges", false)
    .option("--idempotency-key <key>", "idempotency key for safe retries")
    .option("--json", "machine-readable output", false)
    .action(
      async (
        workflowId: string,
        options: {
          workflowId?: string;
          name?: string;
          version?: string;
          repositoryId?: string;
          correlationId?: string;
          skipCompleted: boolean;
          idempotencyKey?: string;
          json: boolean;
        },
      ) => {
        const { client } = await createClient(deps);
        const result = (await client.cloneWorkflow(
          workflowId,
          {
            ...(options.workflowId ? { workflow_id: options.workflowId } : {}),
            ...(options.name ? { name: options.name } : {}),
            ...(options.version ? { version: options.version } : {}),
            ...(options.repositoryId ? { repository_id: options.repositoryId } : {}),
            ...(options.correlationId ? { correlation_id: options.correlationId } : {}),
            ...(options.skipCompleted ? { skip_completed: true } : {}),
          },
          options.idempotencyKey,
        )) as {
          source_workflow_id: string;
          workflow: { workflow_id: string; name: string; status: string };
          tasks: TaskRecord[];
          skipped_task_ids: string[];
          replayed: boolean;
        };

        if (options.json) {
          printJson(deps.sink, result);
          return;
        }
        deps.sink.log(
          `Cloned workflow ${result.source_workflow_id} -> ${result.workflow.workflow_id} (${result.workflow.name}, status=${result.workflow.status}): ${result.tasks.length} task(s) cloned, ${result.skipped_task_ids.length} completed task(s) skipped${result.replayed ? " (replayed)" : ""}.`,
        );
      },
    );

  workflow
    .command("export <workflowId>")
    .description("Reverse-export a workflow DAG into a portable WorkflowBlueprint JSON (GET /v1/workflows/:id/blueprint)")
    .option("--omit-completed", "omit already-completed tasks from the exported blueprint", false)
    .option("--output <path>", "optional file path to write the blueprint JSON")
    .option("--json", "machine-readable full export envelope", false)
    .action(
      async (
        workflowId: string,
        options: { omitCompleted: boolean; output?: string; json: boolean },
      ) => {
        const { client } = await createClient(deps);
        const result = (await client.exportWorkflowBlueprint(workflowId, {
          omitCompleted: options.omitCompleted ? true : undefined,
        })) as {
          source_workflow_id: string;
          name: string;
          version: string;
          correlation_id: string | null;
          steps: unknown[];
          omitted_task_ids: string[];
        };

        const portableDoc = {
          name: result.name,
          version: result.version,
          ...(result.correlation_id ? { correlation_id: result.correlation_id } : {}),
          steps: result.steps,
        };

        if (options.output) {
          writeFileSync(options.output, `${JSON.stringify(portableDoc, null, 2)}\n`, "utf8");
          if (options.json) {
            printJson(deps.sink, result);
            return;
          }
          deps.sink.log(
            `Exported workflow ${result.source_workflow_id} (${result.steps.length} step(s), ${result.omitted_task_ids.length} omitted) -> ${options.output}`,
          );
          return;
        }

        if (options.json) {
          printJson(deps.sink, result);
          return;
        }
        printJson(deps.sink, portableDoc);
      },
    );

  workflow
    .command("reconcile [workflowId]")
    .description("Reconcile one or all workflows' status & completed_at against task settlement states (POST /v1/workflows[/<id>]/reconcile)")
    .option("--repository-id <id>", "filter by repository id when reconciling all workflows")
    .option("--dry-run", "preview status transitions without persisting", false)
    .option("--json", "machine-readable output", false)
    .action(
      async (
        workflowId: string | undefined,
        options: { repositoryId?: string; dryRun: boolean; json: boolean },
      ) => {
        const { client } = await createClient(deps);
        if (workflowId) {
          const single = (await client.reconcileWorkflow(workflowId, {
            dry_run: options.dryRun,
          })) as {
            dry_run: boolean;
            changed: boolean;
            previous_status: string | null;
            workflow: { workflow_id: string; status: string };
          };
          if (options.json) {
            printJson(deps.sink, single);
            return;
          }
          deps.sink.log(
            `Workflow ${single.workflow.workflow_id}${single.dry_run ? " (DRY RUN)" : ""}: ${single.previous_status ?? "(implicit)"} -> ${single.workflow.status} (changed=${single.changed})`,
          );
          return;
        }

        const bulk = (await client.reconcileWorkflows({
          ...(options.repositoryId ? { repository_id: options.repositoryId } : {}),
          dry_run: options.dryRun,
        })) as {
          dry_run: boolean;
          evaluated_count: number;
          changed_count: number;
          workflows: Array<{
            changed: boolean;
            previous_status: string | null;
            workflow: { workflow_id: string; repository_id: string; status: string };
          }>;
        };
        if (options.json) {
          printJson(deps.sink, bulk);
          return;
        }
        deps.sink.log(
          `Reconciled ${bulk.evaluated_count} workflow(s)${bulk.dry_run ? " (DRY RUN)" : ""}: ${bulk.changed_count} updated.`,
        );
        if (bulk.workflows.length > 0) {
          printTable(
            deps.sink,
            ["workflow_id", "repository_id", "previous_status", "status", "changed"],
            bulk.workflows.map((w) => ({
              workflow_id: w.workflow.workflow_id,
              repository_id: w.workflow.repository_id,
              previous_status: w.previous_status ?? "(implicit)",
              status: w.workflow.status,
              changed: w.changed,
            })),
          );
        }
      },
    );

  workflow
    .command("bottlenecks <workflowId>")
    .description("Compute Critical Path Method (CPM) slack times, critical path tasks, and ranked bottlenecks for a workflow DAG (GET /v1/workflows/:id/bottlenecks)")
    .option("--json", "machine-readable output", false)
    .action(async (workflowId: string, options: { json: boolean }) => {
      const { client } = await createClient(deps);
      const analysis = (await client.getWorkflowBottlenecks(workflowId)) as {
        workflow: { workflow_id: string; name: string };
        project_remaining_span: number;
        parallelism_width: number;
        critical_path_task_ids: string[];
        ready_critical_task_ids: string[];
        top_bottlenecks: Array<{
          task_id: string;
          title: string;
          status: string;
          ready: boolean;
          earliest_start: number;
          latest_start: number;
          total_slack: number;
          free_slack: number;
          is_on_critical_path: boolean;
          transitive_unsettled_dependents: number;
          bottleneck_score: number;
        }>;
      };
      if (options.json) {
        printJson(deps.sink, analysis);
        return;
      }
      deps.sink.log(
        `Workflow Bottlenecks ${analysis.workflow.workflow_id} (${analysis.workflow.name}): remaining_span=${analysis.project_remaining_span}, parallelism_width=${analysis.parallelism_width}, critical_path=${analysis.critical_path_task_ids.join(" -> ") || "(settled)"}, ready_critical=${analysis.ready_critical_task_ids.join(",") || "none"}`,
      );
      if (analysis.top_bottlenecks.length > 0) {
        printTable(
          deps.sink,
          ["task_id", "title", "status", "ready", "critical", "es", "ls", "slack", "fan_out", "score"],
          analysis.top_bottlenecks.map((b) => ({
            task_id: b.task_id,
            title: b.title,
            status: b.status,
            ready: String(b.ready),
            critical: String(b.is_on_critical_path),
            es: String(b.earliest_start),
            ls: String(b.latest_start),
            slack: String(b.total_slack),
            fan_out: String(b.transitive_unsettled_dependents),
            score: String(b.bottleneck_score),
          })),
        );
      }
    });
}
