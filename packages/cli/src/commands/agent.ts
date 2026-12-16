import { Command } from "commander";

import { createClient } from "../context.js";
import type { CliDeps } from "../context.js";
import { CliError, printJson, printTable } from "../output.js";

interface AgentRecord {
  agent_id: string;
  display_name: string;
  runtime: string;
  version?: string;
  capabilities?: string[];
  status: string;
  access_mode?: string;
  last_heartbeat_at: string | null;
  metadata?: Record<string, unknown>;
}

export function registerAgentCommands(program: Command, deps: CliDeps): void {
  const agent = program
    .command("agent")
    .description("Agent registration, heartbeat, runtime discovery, and live steering");

  agent
    .command("register")
    .description("Register a new agent with the daemon")
    .requiredOption("--display-name <name>", "human-readable agent name")
    .requiredOption("--runtime <runtime>", "agent runtime, e.g. claude-code, codex, gemini, antigravity")
    .option("--namespace-id <id>", "namespace id", "default")
    .option("--version <version>", "agent version string", "0.0.0")
    .option("--capability <cap>", "a capability tag (repeatable)", collect, [] as string[])
    .option("--access-mode <mode>", "agent access mode (default | auto_edit | plan | full_access)")
    .option("--metadata <json>", "JSON object of agent metadata (e.g. custom binary_path, args, raw_prompt)")
    .option("--idempotency-key <key>", "idempotency key for safe retries")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        displayName: string;
        runtime: string;
        namespaceId: string;
        version: string;
        capability: string[];
        accessMode?: string;
        metadata?: string;
        idempotencyKey?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const parsedMetadata = options.metadata
          ? parseMetadataJson(options.metadata)
          : undefined;
        const result = await client.registerAgent(
          {
            namespace_id: options.namespaceId,
            display_name: options.displayName,
            runtime: options.runtime,
            version: options.version,
            capabilities: options.capability,
            ...(options.accessMode ? { access_mode: options.accessMode } : {}),
            ...(parsedMetadata ? { metadata: parsedMetadata } : {}),
          },
          { idempotencyKey: options.idempotencyKey },
        );
        if (options.json) {
          printJson(deps.sink, result);
        } else {
          deps.sink.log("Agent registered.");
        }
      },
    );

  agent
    .command("heartbeat <agentId>")
    .description("Send a heartbeat for an agent")
    .option("--json", "machine-readable output", false)
    .action(async (agentId: string, options: { json: boolean }) => {
      const { client } = await createClient(deps);
      const result = await client.heartbeatAgent(agentId);
      if (options.json) {
        printJson(deps.sink, result);
      } else {
        deps.sink.log(`Heartbeat sent for agent ${agentId}.`);
      }
    });

  agent
    .command("list")
    .description("List registered agents")
    .option("--json", "machine-readable output", false)
    .action(async (options: { json: boolean }) => {
      const { client } = await createClient(deps);
      const result = (await client.listAgents()) as { agents?: AgentRecord[] };
      const agents = result.agents ?? [];
      if (options.json) {
        printJson(deps.sink, agents);
      } else {
        printTable(
          deps.sink,
          ["agent_id", "display_name", "runtime", "status", "last_heartbeat_at"],
          agents,
        );
      }
    });

  agent
    .command("show <agentIdOrName>")
    .alias("get")
    .description("Show detailed info for a registered agent (by id or display_name)")
    .option("--json", "machine-readable output", false)
    .action(async (agentIdOrName: string, options: { json: boolean }) => {
      const { client } = await createClient(deps);
      const result = (await client.listAgents()) as { agents?: AgentRecord[] };
      const agents = result.agents ?? [];
      const found =
        agents.find((a) => a.agent_id === agentIdOrName) ??
        agents.find((a) => a.display_name.toLowerCase() === agentIdOrName.toLowerCase());
      if (!found) {
        throw new CliError(`no agent found matching "${agentIdOrName}"`);
      }
      if (options.json) {
        printJson(deps.sink, { agent: found });
        return;
      }
      const log = (line: string) => deps.sink.log(line);
      log(`agent_id:      ${found.agent_id}`);
      log(`display_name:  ${found.display_name}`);
      log(`runtime:       ${found.runtime}`);
      log(`version:       ${found.version ?? "-"}`);
      log(`status:        ${found.status}`);
      log(`access_mode:   ${found.access_mode ?? "default"}`);
      log(`capabilities:  ${(found.capabilities ?? []).join(", ") || "-"}`);
      log(`last_hb:       ${found.last_heartbeat_at ?? "-"}`);
      const activeExec = found.metadata?.active_execution as
        | { execution_id?: string; pid?: number | null; command?: string }
        | undefined;
      if (activeExec) {
        log(
          `active_exec:   ${activeExec.execution_id ?? ""} (PID ${activeExec.pid ?? "-"}) ${activeExec.command ?? ""}`,
        );
      }
    });

  agent
    .command("mode <agentId> <accessMode>")
    .description("Steer an agent's access_mode (default | auto_edit | plan | full_access)")
    .option("--json", "machine-readable output", false)
    .action(async (agentId: string, accessMode: string, options: { json: boolean }) => {
      const { client } = await createClient(deps);
      const result = await client.updateAgent(agentId, { access_mode: accessMode });
      if (options.json) {
        printJson(deps.sink, result);
      } else {
        deps.sink.log(`Updated ${agentId} access_mode -> ${accessMode}.`);
      }
    });

  agent
    .command("drain <agentId>")
    .description("Drain an agent (stops new task claims and aborts active execution)")
    .option("--json", "machine-readable output", false)
    .action(async (agentId: string, options: { json: boolean }) => {
      const { client } = await createClient(deps);
      const result = await client.updateAgent(agentId, { status: "draining" });
      if (options.json) {
        printJson(deps.sink, result);
      } else {
        deps.sink.log(`Draining agent ${agentId}.`);
      }
    });

  agent
    .command("resume <agentId>")
    .description("Resume a draining, stale, or offline agent back to online")
    .option("--json", "machine-readable output", false)
    .action(async (agentId: string, options: { json: boolean }) => {
      const { client } = await createClient(deps);
      const result = await client.updateAgent(agentId, { status: "online" });
      if (options.json) {
        printJson(deps.sink, result);
      } else {
        deps.sink.log(`Resumed agent ${agentId} -> online.`);
      }
    });

  agent
    .command("update <agentId>")
    .description("Update an agent's display_name, capabilities, access_mode, status, or metadata")
    .option("--display-name <name>", "new display name")
    .option("--capability <cap>", "replace capabilities with these tags (repeatable)", collect, [] as string[])
    .option("--clear-capabilities", "clear all capabilities", false)
    .option("--access-mode <mode>", "default | auto_edit | plan | full_access")
    .option("--status <status>", "online | draining | offline | stale | revoked")
    .option("--metadata <json>", "JSON object replacing agent metadata")
    .option("--json", "machine-readable output", false)
    .action(
      async (
        agentId: string,
        options: {
          displayName?: string;
          capability: string[];
          clearCapabilities: boolean;
          accessMode?: string;
          status?: string;
          metadata?: string;
          json: boolean;
        },
      ) => {
        if (options.clearCapabilities && options.capability.length > 0) {
          throw new CliError("--clear-capabilities and --capability cannot be used together");
        }
        const body: {
          display_name?: string;
          capabilities?: string[];
          access_mode?: string;
          status?: string;
          metadata?: Record<string, unknown>;
        } = {};
        if (options.displayName !== undefined) body.display_name = options.displayName;
        if (options.capability.length > 0) body.capabilities = options.capability;
        if (options.clearCapabilities) body.capabilities = [];
        if (options.accessMode !== undefined) body.access_mode = options.accessMode;
        if (options.status !== undefined) body.status = options.status;
        if (options.metadata !== undefined) body.metadata = parseMetadataJson(options.metadata);
        if (Object.keys(body).length === 0) {
          throw new CliError(
            "nothing to update: give --display-name, --capability, --clear-capabilities, --access-mode, --status, or --metadata",
          );
        }
        const { client } = await createClient(deps);
        const result = await client.updateAgent(agentId, body);
        if (options.json) {
          printJson(deps.sink, result);
        } else {
          deps.sink.log(`Updated agent ${agentId}.`);
        }
      },
    );

  agent
    .command("exec <agentId> <prompt...>")
    .description("Execute a live steering prompt on an agent's underlying CLI runtime")
    .option("--cwd <dir>", "working directory for execution")
    .option("--repository-id <id>", "repository context (injects active peer path-lock warnings)")
    .option("--task-id <id>", "task context for execution tracing")
    .option("--reply-to <agentId>", "agent id or 'all' to automatically send execution output to")
    .option("--async", "return immediately instead of waiting for completion", false)
    .option("--json", "machine-readable output", false)
    .action(
      async (
        agentId: string,
        promptParts: string[],
        options: {
          cwd?: string;
          repositoryId?: string;
          taskId?: string;
          replyTo?: string;
          async: boolean;
          json: boolean;
        },
      ) => {
        const { client } = await createClient(deps);
        const prompt = promptParts.join(" ");
        const result = (await client.executeAgent(agentId, {
          prompt,
          cwd: options.cwd,
          ...(options.repositoryId ? { repository_id: options.repositoryId } : {}),
          ...(options.taskId ? { task_id: options.taskId } : {}),
          ...(options.replyTo ? { reply_to: options.replyTo } : {}),
          wait: !options.async,
        })) as {
          execution?: {
            execution_id: string;
            status: string;
            command: string;
            output?: string;
          };
        };
        if (options.json) {
          printJson(deps.sink, result);
        } else if (result.execution?.output) {
          deps.sink.log(result.execution.output);
        } else {
          deps.sink.log(
            `Started execution ${result.execution?.execution_id ?? ""} (${result.execution?.command ?? ""}).`,
          );
        }
      },
    );

  agent
    .command("abort <agentId>")
    .description("Abort an active execution on an agent")
    .option("--reason <reason>", "reason for aborting")
    .option("--json", "machine-readable output", false)
    .action(async (agentId: string, options: { reason?: string; json: boolean }) => {
      const { client } = await createClient(deps);
      const result = await client.abortAgent(agentId, { reason: options.reason });
      if (options.json) {
        printJson(deps.sink, result);
      } else {
        deps.sink.log(`Aborted active execution for agent ${agentId}.`);
      }
    });

  agent
    .command("runtimes")
    .description("List detected local AI agent CLI runtimes (claude, codex, gemini, agy)")
    .option("--json", "machine-readable output", false)
    .action(async (options: { json: boolean }) => {
      const { client } = await createClient(deps);
      const result = (await client.listRuntimes()) as {
        runtimes?: Array<{
          runtime: string;
          binary_name: string;
          executable_path: string | null;
          installed: boolean;
        }>;
      };
      const runtimes = result.runtimes ?? [];
      if (options.json) {
        printJson(deps.sink, result);
      } else {
        printTable(
          deps.sink,
          ["runtime", "binary_name", "installed", "executable_path"],
          runtimes,
        );
      }
    });

  agent
    .command("digest <agentIdOrName>")
    .description("Single-call wakeup digest: unread messages, active/overdue/approval tasks, and held locks")
    .option("--repository-id <id>", "scope digest to a single repository")
    .option("--json", "machine-readable output", false)
    .action(async (agentIdOrName: string, options: { repositoryId?: string; json: boolean }) => {
      const { client } = await createClient(deps);
      const result = (await client.getAgentDigest(agentIdOrName, {
        repositoryId: options.repositoryId,
      })) as {
        generated_at: string;
        agent: AgentRecord;
        counts: {
          unread_messages: number;
          active_tasks: number;
          awaiting_approval_tasks: number;
          held_locks: number;
          overdue_tasks: number;
        };
      };
      if (options.json) {
        printJson(deps.sink, result);
        return;
      }
      deps.sink.log(
        `Digest for ${result.agent.display_name} (${result.agent.agent_id}) [${result.agent.status}] @ ${result.generated_at}:`,
      );
      deps.sink.log(
        `  unread_messages=${result.counts.unread_messages}  active_tasks=${result.counts.active_tasks}  awaiting_approval=${result.counts.awaiting_approval_tasks}  held_locks=${result.counts.held_locks}  overdue_tasks=${result.counts.overdue_tasks}`,
      );
    });

  agent
    .command("sweep-stale")
    .description("Sweep stale online/draining agents to offline/stale and reclaim orphaned path locks and task leases (POST /v1/agents/sweep-stale)")
    .option("--stale-ms <ms>", "idle heartbeat threshold in milliseconds", "300000")
    .option("--target-status <status>", "offline | stale", "offline")
    .option("--no-release-locks", "do not release path locks held by swept agents")
    .option("--no-expire-leases", "do not expire stale task attempt leases")
    .option("--namespace-id <id>", "optional namespace filter")
    .option("--dry-run", "preview which agents/locks/leases would be swept without mutating", false)
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        staleMs: string;
        targetStatus: string;
        releaseLocks: boolean;
        expireLeases: boolean;
        namespaceId?: string;
        dryRun: boolean;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const result = (await client.sweepStaleAgents({
          stale_threshold_ms: Number(options.staleMs),
          target_status: options.targetStatus,
          release_locks: options.releaseLocks,
          expire_leases: options.expireLeases,
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          dry_run: options.dryRun,
        })) as {
          dry_run: boolean;
          target_status: string;
          swept_agent_count: number;
          released_lock_count: number;
          expired_attempt_count: number;
          swept_agents: Array<Record<string, unknown>>;
        };
        if (options.json) {
          printJson(deps.sink, result);
          return;
        }
        deps.sink.log(
          `Agent Sweep${result.dry_run ? " (DRY RUN)" : ""}: swept_agents=${result.swept_agent_count} (-> ${result.target_status}), released_locks=${result.released_lock_count}, expired_attempts=${result.expired_attempt_count}`,
        );
        if (result.swept_agents.length > 0) {
          printTable(
            deps.sink,
            ["agent_id", "display_name", "runtime", "previous_status", "next_status", "idle_ms"],
            result.swept_agents,
          );
        }
      },
    );

  agent
    .command("pulse <agentIdOrName>")
    .description("Single-call periodic tick: heartbeat agent, renew active attempt leases & held path locks, and return unread inbox count (POST /v1/agents/:id/pulse)")
    .option("--lease-duration-ms <ms>", "renewal lease duration in ms for active attempts")
    .option("--lock-ttl-seconds <sec>", "renewal TTL in seconds for held path locks")
    .option("--repository-id <id>", "optional repository scope")
    .option("--json", "machine-readable output", false)
    .action(
      async (
        agentIdOrName: string,
        options: {
          leaseDurationMs?: string;
          lockTtlSeconds?: string;
          repositoryId?: string;
          json: boolean;
        },
      ) => {
        const { client } = await createClient(deps);
        const result = (await client.pulseAgentSession(agentIdOrName, {
          ...(options.leaseDurationMs !== undefined
            ? { lease_duration_ms: Number(options.leaseDurationMs) }
            : {}),
          ...(options.lockTtlSeconds !== undefined
            ? { lock_ttl_seconds: Number(options.lockTtlSeconds) }
            : {}),
          ...(options.repositoryId ? { repository_id: options.repositoryId } : {}),
        })) as {
          pulsed_at: string;
          agent: AgentRecord;
          renewed_attempt_count: number;
          renewed_lock_count: number;
          unread_message_count: number;
        };
        if (options.json) {
          printJson(deps.sink, result);
          return;
        }
        deps.sink.log(
          `Pulsed ${result.agent.display_name} (${result.agent.agent_id}) -> online: renewed_attempts=${result.renewed_attempt_count}, renewed_locks=${result.renewed_lock_count}, unread_messages=${result.unread_message_count}`,
        );
      },
    );

  agent
    .command("batch-heartbeat <agentIdsOrNames...>")
    .description(
      "Atomically mark multiple agents online in a single transaction (POST /v1/agents/batch-heartbeat)",
    )
    .option("--idempotency-key <key>", "Idempotency-Key header")
    .option("--json", "machine-readable output", false)
    .action(
      async (
        agentIdsOrNames: string[],
        options: { idempotencyKey?: string; json: boolean },
      ) => {
        const { client } = await createClient(deps);
        const result = (await client.batchHeartbeatAgents(
          { agent_ids: agentIdsOrNames },
          options.idempotencyKey,
        )) as {
          pulsed_at: string;
          requested_count: number;
          updated_count: number;
          not_found: string[];
          skipped_invalid_transition: Array<{ agent_id: string; status: string }>;
        };
        if (options.json) {
          printJson(deps.sink, result);
          return;
        }
        deps.sink.log(
          `Batch heartbeat updated ${result.updated_count}/${result.requested_count} agent(s) -> online (not_found=${result.not_found.length}, skipped=${result.skipped_invalid_transition.length}).`,
        );
      },
    );

  agent
    .command("readiness")
    .description(
      "Evaluate fleet capability & runtime coverage against waiting tasks, identifying SPOF capabilities and unserviceable tasks (GET /v1/agents/readiness)",
    )
    .option("--namespace-id <id>", "filter by namespace id")
    .option("--repository-id <id>", "filter by repository id")
    .option("--workflow-id <id>", "filter by workflow id")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        namespaceId?: string;
        repositoryId?: string;
        workflowId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const result = (await client.getFleetReadiness({
          ...(options.namespaceId ? { namespaceId: options.namespaceId } : {}),
          ...(options.repositoryId ? { repositoryId: options.repositoryId } : {}),
          ...(options.workflowId ? { workflowId: options.workflowId } : {}),
        })) as {
          fleet_ready: boolean;
          totals: {
            total_agents: number;
            online_agents: number;
            waiting_tasks: number;
            serviceable_waiting_tasks: number;
            unserviceable_waiting_tasks: number;
            single_point_of_failure_capabilities: number;
            unserviced_capabilities: number;
          };
          capability_matrix: Array<Record<string, unknown>>;
        };
        if (options.json) {
          printJson(deps.sink, result);
          return;
        }
        deps.sink.log(
          `Fleet Readiness: ${result.fleet_ready ? "READY" : "GAPS DETECTED"} (online=${result.totals.online_agents}/${result.totals.total_agents}, waiting_tasks=${result.totals.serviceable_waiting_tasks}/${result.totals.waiting_tasks} serviceable, spof_caps=${result.totals.single_point_of_failure_capabilities}, unserviced_caps=${result.totals.unserviced_capabilities})`,
        );
        if (result.capability_matrix.length > 0) {
          printTable(
            deps.sink,
            [
              "capability",
              "status",
              "online_agent_count",
              "offline_or_stale_agent_count",
              "demanded_by_task_count",
            ],
            result.capability_matrix,
          );
        }
      },
    );
}

function collect(value: string, previous: string[]): string[] {
  return [...previous, value];
}

function parseMetadataJson(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new CliError("--metadata must be a JSON object");
    }
    return parsed as Record<string, unknown>;
  } catch (err) {
    if (err instanceof CliError) throw err;
    throw new CliError(`--metadata is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
}
