import { Command } from "commander";

import { createClient } from "../context.js";
import type { CliDeps } from "../context.js";
import { printJson, printTable } from "../output.js";

export interface IntegrationRecord {
  integration_id: string;
  repository_id: string;
  task_id: string;
  source_branch: string;
  target_branch: string;
  status: string;
  claimed_by_agent_id: string | null;
  notes: string;
  changed_paths: string[];
  conflict_reason: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

export function registerIntegrationCommands(program: Command, deps: CliDeps): void {
  const integration = program
    .command("integration")
    .description("Verified integration candidate queue: enqueue, list, claim, verify, resolve");

  integration
    .command("enqueue")
    .description("Enqueue a task's branch into the verified integration queue")
    .requiredOption("--repository-id <id>", "repository id")
    .requiredOption("--task-id <id>", "task id")
    .option("--source-branch <branch>", "source branch (defaults to task.branch)")
    .option("--target-branch <branch>", "target branch (defaults to repository default branch)")
    .option("--notes <text>", "optional integration notes", "")
    .option("--idempotency-key <key>", "optional idempotency key")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        repositoryId: string;
        taskId: string;
        sourceBranch?: string;
        targetBranch?: string;
        notes: string;
        idempotencyKey?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const result = (await client.enqueueIntegration(
          {
            repository_id: options.repositoryId,
            task_id: options.taskId,
            ...(options.sourceBranch ? { source_branch: options.sourceBranch } : {}),
            ...(options.targetBranch ? { target_branch: options.targetBranch } : {}),
            notes: options.notes,
          },
          { idempotencyKey: options.idempotencyKey },
        )) as { candidate: IntegrationRecord; replayed: boolean };
        if (options.json) {
          printJson(deps.sink, result);
        } else {
          deps.sink.log(
            `Enqueued integration ${result.candidate.integration_id} (${result.candidate.source_branch} -> ${result.candidate.target_branch}, status=${result.candidate.status}).`,
          );
        }
      },
    );

  integration
    .command("list")
    .description("List integration candidates")
    .option("--repository-id <id>", "filter by repository id")
    .option("--status <status>", "filter by integration status")
    .option("--task-id <id>", "filter by task id")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        repositoryId?: string;
        status?: string;
        taskId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const result = (await client.listIntegrations({
          repositoryId: options.repositoryId,
          status: options.status,
          taskId: options.taskId,
        })) as { candidates?: IntegrationRecord[] };
        const candidates = result.candidates ?? [];
        if (options.json) {
          printJson(deps.sink, candidates);
        } else {
          printTable(
            deps.sink,
            [
              "integration_id",
              "repository_id",
              "task_id",
              "source_branch",
              "target_branch",
              "status",
              "claimed_by",
            ],
            candidates.map((c) => ({
              integration_id: c.integration_id,
              repository_id: c.repository_id,
              task_id: c.task_id,
              source_branch: c.source_branch,
              target_branch: c.target_branch,
              status: c.status,
              claimed_by: c.claimed_by_agent_id ?? "-",
            })),
          );
        }
      },
    );

  integration
    .command("show <integrationId>")
    .alias("get")
    .description("Show details for a single integration candidate")
    .option("--json", "machine-readable output", false)
    .action(async (integrationId: string, options: { json: boolean }) => {
      const { client } = await createClient(deps);
      const result = (await client.getIntegration(integrationId)) as {
        candidate: IntegrationRecord;
      };
      if (options.json) {
        printJson(deps.sink, result);
      } else {
        const c = result.candidate;
        deps.sink.log(`integration_id:  ${c.integration_id}`);
        deps.sink.log(`repository_id:   ${c.repository_id}`);
        deps.sink.log(`task_id:         ${c.task_id}`);
        deps.sink.log(`branches:        ${c.source_branch} -> ${c.target_branch}`);
        deps.sink.log(`status:          ${c.status}`);
        deps.sink.log(`claimed_by:      ${c.claimed_by_agent_id ?? "-"}`);
        deps.sink.log(`changed_paths:   ${c.changed_paths.join(", ") || "-"}`);
        if (c.conflict_reason) deps.sink.log(`conflict_reason: ${c.conflict_reason}`);
      }
    });

  integration
    .command("claim <integrationId>")
    .description("Claim an integration candidate for verification on its target branch")
    .requiredOption("--agent-id <id>", "claiming agent id")
    .option("--json", "machine-readable output", false)
    .action(async (integrationId: string, options: { agentId: string; json: boolean }) => {
      const { client } = await createClient(deps);
      const result = (await client.claimIntegration(integrationId, {
        agent_id: options.agentId,
      })) as { candidate: IntegrationRecord };
      if (options.json) {
        printJson(deps.sink, result);
      } else {
        deps.sink.log(
          `Claimed integration ${result.candidate.integration_id} (${result.candidate.status}).`,
        );
      }
    });

  integration
    .command("verify <integrationId>")
    .description("Verify an integration candidate (runs read-only git merge-tree when --outcome omitted)")
    .option("--outcome <ready|conflicted|stale|failed>", "explicit outcome override")
    .option("--conflict-reason <reason>", "optional conflict/failure explanation")
    .option("--json", "machine-readable output", false)
    .action(
      async (
        integrationId: string,
        options: { outcome?: string; conflictReason?: string; json: boolean },
      ) => {
        const { client } = await createClient(deps);
        const result = (await client.verifyIntegration(integrationId, {
          ...(options.outcome ? { outcome: options.outcome } : {}),
          ...(options.conflictReason ? { conflict_reason: options.conflictReason } : {}),
        })) as { candidate: IntegrationRecord };
        if (options.json) {
          printJson(deps.sink, result);
        } else {
          deps.sink.log(
            `Verified integration ${result.candidate.integration_id}: status=${result.candidate.status} (${result.candidate.changed_paths.length} changed path(s)).`,
          );
        }
      },
    );

  integration
    .command("resolve <integrationId>")
    .description("Resolve an integration candidate as integrated, rejected, or re-queued")
    .requiredOption("--resolution <integrated|rejected|queued>", "target resolution state")
    .option("--reason <text>", "optional resolution reason")
    .option("--json", "machine-readable output", false)
    .action(
      async (
        integrationId: string,
        options: { resolution: string; reason?: string; json: boolean },
      ) => {
        const { client } = await createClient(deps);
        const result = (await client.resolveIntegration(integrationId, {
          resolution: options.resolution,
          ...(options.reason ? { reason: options.reason } : {}),
        })) as { candidate: IntegrationRecord; invalidated_ids: string[] };
        if (options.json) {
          printJson(deps.sink, result);
        } else {
          deps.sink.log(
            `Resolved integration ${result.candidate.integration_id} -> ${result.candidate.status}${
              result.invalidated_ids.length > 0
                ? ` (invalidated sibling candidates: ${result.invalidated_ids.join(", ")})`
                : ""
            }.`,
          );
        }
      },
    );

  integration
    .command("plan")
    .description("Compute path-overlap conflict matrix and parallel merge waves for integration candidates")
    .option("--repository-id <id>", "filter by repository id")
    .option("--target-branch <branch>", "filter by target branch")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: { repositoryId?: string; targetBranch?: string; json: boolean }) => {
        const { client } = await createClient(deps);
        const result = (await client.planIntegrationMergeOrder({
          repositoryId: options.repositoryId,
          targetBranch: options.targetBranch,
        })) as {
          total_candidates: number;
          conflict_edge_count: number;
          wave_count: number;
          waves: Array<{
            wave_index: number;
            parallelizable: boolean;
            candidate_ids: string[];
            candidates: Array<{
              integration_id: string;
              source_branch: string;
              target_branch: string;
              status: string;
            }>;
          }>;
        };
        if (options.json) {
          printJson(deps.sink, result);
          return;
        }
        deps.sink.log(
          `Integration merge plan: candidates=${result.total_candidates}, conflicts=${result.conflict_edge_count}, waves=${result.wave_count}`,
        );
        for (const w of result.waves) {
          deps.sink.log(
            `  Wave ${w.wave_index + 1} (${w.parallelizable ? "parallel" : "single"}): ${w.candidates.map((c) => `${c.integration_id}[${c.source_branch}]`).join(", ")}`,
          );
        }
      },
    );
}
