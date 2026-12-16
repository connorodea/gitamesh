import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AccessMode, Agent, Message, TaskNote } from "@gitamesh/protocol";
import {
  CatalystEngine,
  canTransitionAgent,
  type CoordinationEngine,
  type StorageAdapter,
} from "@gitamesh/core";
import type { EventBroadcaster } from "./events-bus.js";

export interface RuntimeDescriptor {
  runtime: string;
  binary_name: string;
  executable_path: string | null;
  installed: boolean;
  mode_flags: Record<AccessMode, string[]>;
}

export interface ActiveExecutionInfo {
  execution_id: string;
  agent_id: string;
  pid: number | null;
  command: string;
  args: string[];
  cwd: string;
  access_mode: AccessMode;
  prompt: string;
  task_id: string | null;
  started_at: string;
}

export interface ExecutePromptOptions {
  agentId: string;
  prompt: string;
  cwd?: string;
  repositoryId?: string | null;
  taskId?: string | null;
  attemptId?: string | null;
  fencingToken?: number | null;
  replyTo?: string;
  triggerMessageId?: string | null;
  waitForCompletion?: boolean;
}

export interface ExecutionResult {
  execution_id: string;
  trace_id?: string;
  agent_id: string;
  status: "started" | "completed" | "failed" | "aborted";
  command: string;
  cwd: string;
  access_mode: AccessMode;
  exit_code?: number | null;
  output?: string;
  reply_message_id?: string;
}

interface RunningProcess {
  info: ActiveExecutionInfo;
  child: ChildProcess;
  aborted: boolean;
  leaseRenewTimer?: ReturnType<typeof setInterval>;
}

const RUNTIME_SPECS: Array<{
  runtime: string;
  aliases: string[];
  binaryName: string;
  modeFlags: Record<AccessMode, string[]>;
}> = [
  {
    runtime: "claude-code",
    aliases: ["claude-code", "claude"],
    binaryName: "claude",
    modeFlags: {
      default: ["-p", "--permission-mode", "auto"],
      auto_edit: ["-p", "--permission-mode", "acceptEdits"],
      plan: ["-p", "--permission-mode", "plan"],
      full_access: ["-p", "--dangerously-skip-permissions"],
    },
  },
  {
    runtime: "codex",
    aliases: ["codex", "openai-codex"],
    binaryName: "codex",
    modeFlags: {
      default: ["exec", "--skip-git-repo-check", "-s", "workspace-write"],
      auto_edit: ["exec", "--skip-git-repo-check", "--approve-for-me", "-s", "workspace-write"],
      plan: ["exec", "--skip-git-repo-check", "-s", "read-only"],
      full_access: ["exec", "--skip-git-repo-check", "--dangerously-bypass-approvals-and-sandbox"],
    },
  },
  {
    runtime: "gemini",
    aliases: ["gemini", "gemini-cli"],
    binaryName: "gemini",
    modeFlags: {
      default: ["--approval-mode", "default", "-p"],
      auto_edit: ["--approval-mode", "auto_edit", "-p"],
      plan: ["--approval-mode", "plan", "-p"],
      full_access: ["--approval-mode", "yolo", "-p"],
    },
  },
  {
    runtime: "antigravity",
    aliases: ["antigravity", "agy"],
    binaryName: "agy",
    modeFlags: {
      default: ["--mode", "auto", "-p"],
      auto_edit: ["--mode", "accept-edits", "-p"],
      plan: ["--mode", "plan", "-p"],
      full_access: ["--dangerously-skip-permissions", "-p"],
    },
  },
];

function resolveBinaryPath(binaryName: string): string | null {
  const home = os.homedir();
  const searchDirs = [
    path.join(home, ".local", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
    ...(process.env.PATH ? process.env.PATH.split(path.delimiter) : []),
  ];
  for (const dir of searchDirs) {
    if (!dir) continue;
    const candidate = path.join(dir, binaryName);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // continue searching
    }
  }
  return null;
}

export function discoverRuntimes(): RuntimeDescriptor[] {
  return RUNTIME_SPECS.map((spec) => {
    const execPath = resolveBinaryPath(spec.binaryName);
    return {
      runtime: spec.runtime,
      binary_name: spec.binaryName,
      executable_path: execPath,
      installed: execPath !== null,
      mode_flags: spec.modeFlags,
    };
  });
}

export class AgentRunner {
  private readonly running = new Map<string, RunningProcess>();
  private readonly catalyst: CatalystEngine;

  constructor(
    private readonly storage: StorageAdapter,
    private readonly engine: CoordinationEngine,
    private readonly broadcaster: EventBroadcaster,
  ) {
    this.catalyst = new CatalystEngine(storage);
  }

  listActiveExecutions(): ActiveExecutionInfo[] {
    return Array.from(this.running.values()).map((r) => r.info);
  }

  getActiveExecution(agentId: string): ActiveExecutionInfo | undefined {
    return this.running.get(agentId)?.info;
  }

  abortExecution(agentId: string, reason = "Aborted by operator"): boolean {
    const entry = this.running.get(agentId);
    if (!entry) return false;
    entry.aborted = true;
    if (entry.leaseRenewTimer) {
      clearInterval(entry.leaseRenewTimer);
      entry.leaseRenewTimer = undefined;
    }
    try {
      entry.child.kill("SIGTERM");
      setTimeout(() => {
        try {
          if (!entry.child.killed) entry.child.kill("SIGKILL");
        } catch {
          // ignore
        }
      }, 2000).unref();
    } catch {
      // ignore
    }

    const agent = this.storage.getAgent(agentId);
    if (agent) {
      const nextMeta = { ...agent.metadata };
      delete nextMeta.active_execution;
      nextMeta.last_execution = {
        execution_id: entry.info.execution_id,
        status: "aborted",
        reason,
        finished_at: this.storage.now(),
      };
      this.storage.saveAgent({ ...agent, metadata: nextMeta });
      this.storage.appendEvent({
        schema_version: 1,
        event_type: "agent.execution.aborted",
        occurred_at: this.storage.now(),
        namespace_id: agent.namespace_id,
        repository_id: null,
        workflow_id: null,
        task_id: entry.info.task_id,
        attempt_id: null,
        agent_id: agent.agent_id,
        workspace_session_id: null,
        correlation_id: null,
        causation_id: null,
        idempotency_key: null,
        payload: {
          execution_id: entry.info.execution_id,
          reason,
        },
        metadata: {},
      });
      this.broadcaster.notifyNew();
    }
    this.running.delete(agentId);
    return true;
  }

  private resolveWorkingDirectory(cwd?: string, repositoryId?: string | null, agent?: Agent): string {
    if (cwd && fs.existsSync(cwd)) return cwd;
    const metaCwd = typeof agent?.metadata?.cwd === "string" ? agent.metadata.cwd.trim() : "";
    if (metaCwd && fs.existsSync(metaCwd)) return metaCwd;
    const repos = this.storage.listRepositories();
    const targetRepo = repositoryId
      ? repos.find((r) => r.repository_id === repositoryId)
      : repos[0];
    if (targetRepo) {
      const gitDir = targetRepo.git_common_dir;
      const worktreeRoot = gitDir.endsWith(`${path.sep}.git`)
        ? path.dirname(gitDir)
        : gitDir;
      if (fs.existsSync(worktreeRoot)) return worktreeRoot;
    }
    return process.cwd();
  }

  private buildContextualPrompt(
    agent: Agent,
    rawPrompt: string,
    cwd: string,
    repositoryId: string | null,
    taskId: string | null,
  ): string {
    const activeLocks = repositoryId
      ? this.storage
          .listUnreleasedPathLocks(repositoryId)
          .filter((l) => l.agent_id !== agent.agent_id && l.expires_at > this.storage.now())
      : [];
    const lockWarning =
      activeLocks.length > 0
        ? `\nActive advisory path locks held by peer agents (DO NOT modify these paths): ${activeLocks
            .map((l) => `${l.paths.join(", ")} (held by ${l.agent_id})`)
            .join("; ")}`
        : "";

    return [
      `[Gitamesh Control Plane Context]`,
      `Agent: ${agent.display_name} (${agent.agent_id}, runtime=${agent.runtime}, access_mode=${agent.access_mode ?? "default"})`,
      `Workspace: ${cwd}${taskId ? ` | Task: ${taskId}` : ""}${lockWarning}`,
      `Instruction: ${rawPrompt}`,
      `Respond concisely with your actions and findings.`,
    ].join("\n");
  }

  async executePrompt(options: ExecutePromptOptions): Promise<ExecutionResult> {
    const agent = this.storage.getAgent(options.agentId);
    if (!agent) {
      throw new Error(`No agent exists with id ${options.agentId}.`);
    }

    if (agent.status === "draining" || agent.status === "offline" || agent.status === "revoked") {
      throw new Error(
        `Agent ${agent.display_name} (${agent.agent_id}) is currently "${agent.status}" and cannot execute commands. Resume it to "online" first.`,
      );
    }

    if (agent.status === "registered" && canTransitionAgent(agent.status, "online")) {
      this.storage.saveAgent({
        ...agent,
        status: "online",
        last_heartbeat_at: this.storage.now(),
      });
    }

    // Acknowledge triggering message immediately if present
    if (options.triggerMessageId) {
      const msg = this.storage.getMessage(options.triggerMessageId);
      if (msg && !msg.acked_by.some((a) => a.agent_id === agent.agent_id)) {
        const ackedAt = this.storage.now();
        this.storage.ackMessage(msg.message_id, agent.agent_id, ackedAt);
        this.storage.appendEvent({
          schema_version: 1,
          event_type: "message.acked",
          occurred_at: ackedAt,
          namespace_id: msg.repository_id ?? agent.namespace_id,
          repository_id: msg.repository_id,
          workflow_id: null,
          task_id: msg.task_id,
          attempt_id: null,
          agent_id: agent.agent_id,
          workspace_session_id: null,
          correlation_id: null,
          causation_id: null,
          idempotency_key: null,
          payload: { message_id: msg.message_id },
          metadata: {},
        });
        this.broadcaster.notifyNew();
      }
    }

    const spec =
      RUNTIME_SPECS.find((s) => s.aliases.includes(agent.runtime.toLowerCase())) ??
      RUNTIME_SPECS[0]!;
    const customBinary =
      typeof agent.metadata?.binary_path === "string" && agent.metadata.binary_path.trim().length > 0
        ? agent.metadata.binary_path.trim()
        : typeof agent.metadata?.command === "string" && agent.metadata.command.trim().length > 0
          ? agent.metadata.command.trim()
          : null;
    const binaryName = customBinary ? path.basename(customBinary) : spec.binaryName;
    const execPath = customBinary
      ? (fs.existsSync(customBinary) ? customBinary : resolveBinaryPath(customBinary))
      : resolveBinaryPath(spec.binaryName);
    if (!execPath) {
      throw new Error(
        `Runtime CLI "${binaryName}" for agent ${agent.display_name} (${agent.runtime}) is not installed on PATH.`,
      );
    }

    // If the agent already has a running execution, abort the previous one before starting the new steering directive
    if (this.running.has(agent.agent_id)) {
      this.abortExecution(agent.agent_id, "Superseded by new steering directive");
    }

    const accessMode: AccessMode = agent.access_mode ?? "default";
    const customArgs = Array.isArray(agent.metadata?.args)
      ? agent.metadata.args.filter((item): item is string => typeof item === "string")
      : null;
    const modeArgs = customArgs ?? spec.modeFlags[accessMode] ?? spec.modeFlags.default;
    const cwd = this.resolveWorkingDirectory(options.cwd, options.repositoryId, agent);
    const inputGuard = this.catalyst.checkGuardrails({
      namespaceId: agent.namespace_id,
      repositoryId: options.repositoryId ?? null,
      stage: "input",
      text: options.prompt,
    });
    if (inputGuard.blocked) {
      throw new Error(`Execution blocked by input guardrail: ${inputGuard.output_text}`);
    }
    const sanitizedPrompt = inputGuard.output_text;

    const fullPrompt =
      agent.metadata?.raw_prompt === true
        ? sanitizedPrompt
        : this.buildContextualPrompt(
            agent,
            sanitizedPrompt,
            cwd,
            options.repositoryId ?? null,
            options.taskId ?? null,
          );
    const cliArgs = [...modeArgs, fullPrompt];
    const displayCommand = `${binaryName} ${modeArgs.join(" ")} "${sanitizedPrompt.slice(0, 80)}${sanitizedPrompt.length > 80 ? "..." : ""}"`;

    const executionId = this.storage.generateId("exec");
    const startedAt = this.storage.now();
    const trace = this.catalyst.startTrace({
      namespaceId: agent.namespace_id,
      repositoryId: options.repositoryId ?? null,
      taskId: options.taskId ?? null,
      attemptId: options.attemptId ?? null,
      agentId: agent.agent_id,
      runtime: agent.runtime,
      name: `${agent.display_name}: ${sanitizedPrompt.slice(0, 64)}`,
      tracerType: `agentic/${agent.runtime}`,
      input: sanitizedPrompt,
      metadata: {
        execution_id: executionId,
        cwd,
        access_mode: accessMode,
        command: binaryName,
      },
    });
    const rootSpan = this.catalyst.recordSpan(trace.trace_id, {
      namespaceId: agent.namespace_id,
      agentId: agent.agent_id,
      spanKind: "agent",
      name: `${agent.display_name} (${binaryName})`,
      status: "running",
      startedAt,
      provider: agent.runtime,
      input: sanitizedPrompt,
      attributes: { execution_id: executionId, cwd, access_mode: accessMode },
    });

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: `${path.join(os.homedir(), ".local", "bin")}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:${process.env.PATH ?? ""}`,
      GITAMESH_AGENT_ID: agent.agent_id,
      GITAMESH_ACCESS_MODE: accessMode,
    };
    // Prevent nested Claude Code session lockouts and strip daemon-internal secrets from child env
    delete env.CLAUDECODE;
    delete env.GITAMESH_POSTGRES_URL;
    delete env.DATABASE_URL;
    delete env.GITAMESH_REDIS_URL;
    delete env.REDIS_URL;
    delete env.GITAMESH_TOKEN_FILE;

    const child = spawn(execPath, cliArgs, {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const info: ActiveExecutionInfo = {
      execution_id: executionId,
      agent_id: agent.agent_id,
      pid: child.pid ?? null,
      command: displayCommand,
      args: modeArgs,
      cwd,
      access_mode: accessMode,
      prompt: options.prompt,
      task_id: options.taskId ?? null,
      started_at: startedAt,
    };

    const leaseRenewTimer =
      options.attemptId &&
      options.fencingToken !== undefined &&
      options.fencingToken !== null
        ? setInterval(() => {
            try {
              this.engine.heartbeatAttempt({
                attemptId: options.attemptId!,
                fencingToken: options.fencingToken!,
              });
            } catch {
              // Attempt may have already completed, failed, or expired.
            }
          }, 10_000)
        : undefined;
    leaseRenewTimer?.unref();

    const runningEntry: RunningProcess = {
      info,
      child,
      aborted: false,
      ...(leaseRenewTimer ? { leaseRenewTimer } : {}),
    };
    this.running.set(agent.agent_id, runningEntry);

    const latestAgent = this.storage.getAgent(agent.agent_id) ?? agent;
    this.storage.saveAgent({
      ...latestAgent,
      status: "online",
      last_heartbeat_at: startedAt,
      metadata: {
        ...latestAgent.metadata,
        active_execution: info,
      },
    });

    this.storage.appendEvent({
      schema_version: 1,
      event_type: "agent.execution.started",
      occurred_at: startedAt,
      namespace_id: agent.namespace_id,
      repository_id: options.repositoryId ?? null,
      workflow_id: null,
      task_id: options.taskId ?? null,
      attempt_id: options.attemptId ?? null,
      agent_id: agent.agent_id,
      workspace_session_id: null,
      correlation_id: null,
      causation_id: null,
      idempotency_key: null,
      payload: {
        execution_id: executionId,
        pid: child.pid ?? null,
        runtime: agent.runtime,
        access_mode: accessMode,
        command: displayCommand,
        cwd,
      },
      metadata: {},
    });
    this.broadcaster.notifyNew();

    const completionPromise = new Promise<ExecutionResult>((resolve) => {
      let stdoutBuf = "";
      let stderrBuf = "";

      child.stdout?.on("data", (chunk: Buffer) => {
        stdoutBuf += chunk.toString("utf8");
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        stderrBuf += chunk.toString("utf8");
      });

      let settled = false;
      const finish = (exitCode: number | null, errMessage?: string) => {
        if (settled) return;
        settled = true;
        if (runningEntry.leaseRenewTimer) {
          clearInterval(runningEntry.leaseRenewTimer);
          runningEntry.leaseRenewTimer = undefined;
        }
        if (this.running.get(agent.agent_id)?.info.execution_id === executionId) {
          this.running.delete(agent.agent_id);
        }
        const finishedAt = this.storage.now();
        const rawCombined = (stdoutBuf.trim() || stderrBuf.trim() || errMessage || "(completed with no stdout)")
          .slice(0, 12_000);
        const outputGuard = this.catalyst.checkGuardrails({
          namespaceId: agent.namespace_id,
          repositoryId: options.repositoryId ?? null,
          stage: "output",
          text: rawCombined,
        });
        const combinedOutput = outputGuard.output_text;
        const succeeded = !runningEntry.aborted && !outputGuard.blocked && exitCode === 0;
        const status: ExecutionResult["status"] = runningEntry.aborted
          ? "aborted"
          : succeeded
            ? "completed"
            : "failed";

        const errorText = succeeded
          ? null
          : outputGuard.blocked
            ? "Blocked by output guardrail"
            : errMessage ?? `Process exited with code ${String(exitCode)}`;
        this.catalyst.updateSpan(trace.trace_id, rootSpan.span_id, {
          status: succeeded ? "ok" : "error",
          output: combinedOutput,
          error: errorText,
          attributes: { exit_code: exitCode, guardrail_action: outputGuard.action },
        });
        this.catalyst.updateTrace(trace.trace_id, {
          status,
          output: combinedOutput,
          error: errorText,
        });

        const currentAgent = this.storage.getAgent(agent.agent_id);
        if (currentAgent) {
          const nextMeta = { ...currentAgent.metadata };
          delete nextMeta.active_execution;
          nextMeta.last_execution = {
            execution_id: executionId,
            status,
            exit_code: exitCode,
            command: displayCommand,
            finished_at: finishedAt,
          };
          this.storage.saveAgent({
            ...currentAgent,
            last_heartbeat_at: finishedAt,
            metadata: nextMeta,
          });
        }

        let replyMessageId: string | undefined;
        if (!runningEntry.aborted) {
          const replyMsg: Message = {
            message_id: this.storage.generateId("msg"),
            from: agent.agent_id,
            to: options.replyTo ?? "all",
            repository_id: options.repositoryId ?? null,
            task_id: options.taskId ?? null,
            body: combinedOutput,
            created_at: finishedAt,
            acked_by: [],
          };
          this.storage.appendMessage(replyMsg);
          replyMessageId = replyMsg.message_id;

          this.storage.appendEvent({
            schema_version: 1,
            event_type: "message.sent",
            occurred_at: finishedAt,
            namespace_id: options.repositoryId ?? agent.namespace_id,
            repository_id: options.repositoryId ?? null,
            workflow_id: null,
            task_id: options.taskId ?? null,
            attempt_id: options.attemptId ?? null,
            agent_id: agent.agent_id,
            workspace_session_id: null,
            correlation_id: null,
            causation_id: null,
            idempotency_key: null,
            payload: {
              message_id: replyMsg.message_id,
              to: replyMsg.to,
              execution_id: executionId,
            },
            metadata: {},
          });

          if (options.taskId && this.storage.getTask(options.taskId)) {
            const note: TaskNote = {
              note_id: this.storage.generateId("note"),
              task_id: options.taskId,
              agent_id: agent.agent_id,
              body: `[${agent.runtime} · ${accessMode}] ${combinedOutput}`,
              created_at: finishedAt,
            };
            this.storage.appendTaskNote(note);

            if (
              succeeded &&
              options.attemptId &&
              options.fencingToken !== undefined &&
              options.fencingToken !== null
            ) {
              try {
                this.engine.completeAttempt({
                  attemptId: options.attemptId,
                  fencingToken: options.fencingToken,
                  result: {
                    execution_id: executionId,
                    output_preview: combinedOutput.slice(0, 500),
                  },
                });
              } catch {
                // Ignore if already completed/expired
              }
            }
          }
        }

        this.storage.appendEvent({
          schema_version: 1,
          event_type: succeeded ? "agent.execution.completed" : "agent.execution.failed",
          occurred_at: finishedAt,
          namespace_id: agent.namespace_id,
          repository_id: options.repositoryId ?? null,
          workflow_id: null,
          task_id: options.taskId ?? null,
          attempt_id: options.attemptId ?? null,
          agent_id: agent.agent_id,
          workspace_session_id: null,
          correlation_id: null,
          causation_id: null,
          idempotency_key: null,
          payload: {
            execution_id: executionId,
            exit_code: exitCode,
            status,
            ...(replyMessageId ? { reply_message_id: replyMessageId } : {}),
          },
          metadata: {},
        });
        this.broadcaster.notifyNew();

        resolve({
          execution_id: executionId,
          trace_id: trace.trace_id,
          agent_id: agent.agent_id,
          status,
          command: displayCommand,
          cwd,
          access_mode: accessMode,
          exit_code: exitCode,
          output: combinedOutput,
          ...(replyMessageId ? { reply_message_id: replyMessageId } : {}),
        });
      };

      child.on("error", (err) => {
        finish(1, `Failed to spawn ${spec.binaryName}: ${err.message}`);
      });

      child.on("close", (code) => {
        finish(code);
      });
    });

    if (options.waitForCompletion) {
      return completionPromise;
    }

    return {
      execution_id: executionId,
      trace_id: trace.trace_id,
      agent_id: agent.agent_id,
      status: "started",
      command: displayCommand,
      cwd,
      access_mode: accessMode,
    };
  }
}
