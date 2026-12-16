import { Command } from "commander";

import { createClient } from "../context.js";
import type { CliDeps } from "../context.js";
import { CliError, printJson } from "../output.js";

interface AgentRecord {
  agent_id: string;
  display_name: string;
  runtime: string;
  status: string;
  access_mode?: string;
}

export function registerSteerCommand(program: Command, deps: CliDeps): void {
  program
    .command("steer <target> <prompt...>")
    .description(
      "Steer a live agent (by agent_id, display_name, runtime, or 'all') and execute the instruction on its underlying CLI",
    )
    .option("--mode <accessMode>", "set access_mode before executing (default | auto_edit | plan | full_access)")
    .option("--cwd <dir>", "working directory for the agent execution")
    .option("--repository-id <id>", "repository context (injects active peer path-lock warnings)")
    .option("--task-id <id>", "task context for execution tracing")
    .option("--reply-to <agentId>", "agent id or 'all' to automatically send execution output to")
    .option("--async", "dispatch in the background without waiting for output", false)
    .option("--json", "machine-readable output", false)
    .action(
      async (
        target: string,
        promptParts: string[],
        options: {
          mode?: string;
          cwd?: string;
          repositoryId?: string;
          taskId?: string;
          replyTo?: string;
          async: boolean;
          json: boolean;
        },
      ) => {
        const { client } = await createClient(deps);
        const prompt = promptParts.join(" ").trim();
        if (!prompt) {
          throw new CliError("Prompt cannot be empty.");
        }

        const agentsRes = (await client.listAgents()) as { agents?: AgentRecord[] };
        const agents = agentsRes.agents ?? [];

        const matchedAgents =
          target === "all"
            ? agents.filter((a) => a.status === "online" || a.status === "registered")
            : agents.filter(
                (a) =>
                  a.agent_id === target ||
                  a.display_name.toLowerCase() === target.toLowerCase() ||
                  a.runtime.toLowerCase() === target.toLowerCase(),
              );

        if (matchedAgents.length === 0) {
          throw new CliError(
            `No registered agent matched "${target}". Run 'gitamesh agent list' to see available agents.`,
          );
        }

        const results: unknown[] = [];
        for (const agent of matchedAgents) {
          if (options.mode) {
            await client.updateAgent(agent.agent_id, { access_mode: options.mode });
          }
          const execRes = (await client.executeAgent(agent.agent_id, {
            prompt,
            cwd: options.cwd,
            ...(options.repositoryId ? { repository_id: options.repositoryId } : {}),
            ...(options.taskId ? { task_id: options.taskId } : {}),
            ...(options.replyTo ? { reply_to: options.replyTo } : {}),
            wait: !options.async,
          })) as {
            execution?: {
              execution_id: string;
              agent_id: string;
              status: string;
              command: string;
              output?: string;
            };
          };
          results.push(execRes);
          if (!options.json) {
            if (execRes.execution?.output) {
              deps.sink.log(`=== [${agent.display_name} (${agent.runtime})] ===`);
              deps.sink.log(execRes.execution.output);
            } else {
              deps.sink.log(
                `Dispatched to ${agent.display_name} (${agent.agent_id}): ${execRes.execution?.command ?? ""}`,
              );
            }
          }
        }

        if (options.json) {
          printJson(deps.sink, results.length === 1 ? results[0] : { executions: results });
        }
      },
    );
}
