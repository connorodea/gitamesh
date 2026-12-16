import { z } from "zod";
import {
  MessageSchema,
  PathLockSchema,
  TaskNoteSchema,
  TaskRevisionSchema,
} from "@gitamesh/protocol";
import type { DaemonClient } from "../internal-client.js";
import {
  ToolErrorSchema,
  ToolWarningsSchema,
  fromDaemonResult,
  invalidInputError,
  warningsOf,
  type ToolError,
  type ToolWarnings,
} from "../tool-result.js";
import { TaskViewSchema, type TaskView } from "./list-tasks.js";

/**
 * Agent-collaboration tools: messages, task update/notes/history, and path
 * locks. Inputs are camelCase like every other tool here; each handler
 * maps them onto the daemon's snake_case bodies (`apps/daemon/src/routes/
 * messages.ts`, `locks.ts`, `tasks.ts`). `apps/daemon/test/collab-mcp.test.ts`
 * runs these handlers against a real in-memory daemon so the two cannot
 * drift apart silently.
 */

const id = z.string().min(1);
const LockViewSchema = PathLockSchema.extend({ holder_display_name: z.string() });
type Message = z.infer<typeof MessageSchema>;
type LockView = z.infer<typeof LockViewSchema>;

function output<T extends z.ZodRawShape>(shape: T) {
  return z.union([z.object({ ok: z.literal(true), ...shape }), ToolErrorSchema]);
}

// --- messages ----------------------------------------------------------------

export const SendMessageInputSchema = z.object({
  from: id.describe("Your agent id."),
  to: id.describe('The receiving agent id, or "all" for every agent.'),
  body: z.string().min(1).max(65_536),
  repositoryId: id.optional(),
  taskId: id.optional(),
  execute: z
    .boolean()
    .optional()
    .describe("When true, dispatches the message body to recipient CLI runtime(s) via AgentRunner."),
  cwd: z.string().min(1).optional().describe("Optional working directory when execute=true."),
});
export const SendMessageOutputSchema = output({ message: MessageSchema, warnings: ToolWarningsSchema });

export async function handleSendMessage(
  input: z.infer<typeof SendMessageInputSchema>,
  client: DaemonClient,
): Promise<{ ok: true; message: Message; warnings?: ToolWarnings } | ToolError> {
  const result = await client.sendMessage({
    from: input.from,
    to: input.to,
    body: input.body,
    repository_id: input.repositoryId ?? null,
    task_id: input.taskId ?? null,
    ...(input.execute ? { execute: true } : {}),
    ...(input.cwd ? { cwd: input.cwd } : {}),
  });
  return fromDaemonResult(result, (data) => ({
    ok: true as const,
    message: data.message as Message,
    ...warningsOf(data),
  }));
}

export const ListMessagesInputSchema = z.object({
  to: id.optional().describe('Messages for this agent, including those sent to "all".'),
  from: id.optional(),
  unread: z.boolean().optional().describe("Only messages `to` has not acked. Needs `to`."),
  since: z.string().datetime().optional(),
  repositoryId: id.optional(),
  taskId: id.optional(),
});
export const ListMessagesOutputSchema = output({ messages: z.array(MessageSchema) });

export async function handleListMessages(
  input: z.infer<typeof ListMessagesInputSchema>,
  client: DaemonClient,
): Promise<{ ok: true; messages: Message[] } | ToolError> {
  if (input.unread && !input.to) {
    return invalidInputError("unread needs `to`: unread is per agent.");
  }
  const result = await client.listMessages({
    to: input.to,
    from: input.from,
    unread: input.unread ? "true" : undefined,
    since: input.since,
    repositoryId: input.repositoryId,
    taskId: input.taskId,
  });
  return fromDaemonResult(result, (data) => ({ ok: true as const, messages: data.messages as Message[] }));
}

export const AckMessageInputSchema = z.object({ messageId: id, agentId: id });
export const AckMessageOutputSchema = output({ message: MessageSchema, alreadyAcked: z.boolean() });

export async function handleAckMessage(
  input: z.infer<typeof AckMessageInputSchema>,
  client: DaemonClient,
): Promise<{ ok: true; message: Message; alreadyAcked: boolean } | ToolError> {
  const result = await client.ackMessage(input.messageId, { agent_id: input.agentId });
  return fromDaemonResult(result, (data) => ({
    ok: true as const,
    message: data.message as Message,
    alreadyAcked: data.already_acked,
  }));
}

export const AckAllMessagesInputSchema = z.object({
  agentId: id.describe("Agent ID whose unread messages should be acknowledged."),
  repositoryId: id.optional().describe("Optional repository filter."),
  taskId: id.optional().describe("Optional task filter."),
});

export async function handleAckAllMessages(
  input: z.infer<typeof AckAllMessagesInputSchema>,
  client: DaemonClient,
): Promise<{ ok: true; acked_count: number; message_ids: string[] } | ToolError> {
  const result = await client.ackAllMessages({
    agent_id: input.agentId,
    ...(input.repositoryId ? { repository_id: input.repositoryId } : {}),
    ...(input.taskId ? { task_id: input.taskId } : {}),
  });
  return fromDaemonResult(result, (data) => ({
    ok: true as const,
    acked_count: data.acked_count,
    message_ids: data.message_ids,
  }));
}

// --- tasks: show, update, note --------------------------------------------------

export const GetTaskInputSchema = z.object({ taskId: id });
export const GetTaskOutputSchema = output({
  task: TaskViewSchema,
  notes: z.array(TaskNoteSchema),
  revisions: z.array(TaskRevisionSchema),
});

export async function handleGetTask(
  input: z.infer<typeof GetTaskInputSchema>,
  client: DaemonClient,
): Promise<
  | {
      ok: true;
      task: TaskView;
      notes: z.infer<typeof TaskNoteSchema>[];
      revisions: z.infer<typeof TaskRevisionSchema>[];
    }
  | ToolError
> {
  const result = await client.getTask(input.taskId);
  return fromDaemonResult(result, (data) => ({
    ok: true as const,
    task: data.task as TaskView,
    notes: (data.notes ?? []) as z.infer<typeof TaskNoteSchema>[],
    revisions: (data.revisions ?? []) as z.infer<typeof TaskRevisionSchema>[],
  }));
}

export const UpdateTaskInputSchema = z.object({
  taskId: id,
  title: z.string().min(1).optional(),
  description: z.string().optional(),
  priority: z.number().optional(),
  branch: z.string().nullable().optional(),
  baseSha: z.string().nullable().optional(),
  dependencies: z
    .array(id)
    .optional()
    .describe("Replaces the whole dependency list; [] clears it."),
  expectedDependencies: z
    .array(id)
    .optional()
    .describe(
      "Compare-and-set: the dependency list you last read ([] for none). If it is no longer current the update fails with 409 dependencies-changed. Only valid together with dependencies.",
    ),
  agentId: id.optional().describe("Recorded in the revision history as who made the change."),
});
export const UpdateTaskOutputSchema = output({
  task: TaskViewSchema,
  revision: TaskRevisionSchema.nullable(),
});

export async function handleUpdateTask(
  input: z.infer<typeof UpdateTaskInputSchema>,
  client: DaemonClient,
): Promise<
  { ok: true; task: TaskView; revision: z.infer<typeof TaskRevisionSchema> | null } | ToolError
> {
  const body: Record<string, unknown> = {};
  if (input.title !== undefined) body.title = input.title;
  if (input.description !== undefined) body.description = input.description;
  if (input.priority !== undefined) body.priority = input.priority;
  if (input.branch !== undefined) body.branch = input.branch;
  if (input.baseSha !== undefined) body.base_sha = input.baseSha;
  if (input.dependencies !== undefined) body.dependencies = input.dependencies;
  if (input.expectedDependencies !== undefined) {
    if (input.dependencies === undefined) {
      return invalidInputError("expectedDependencies is only valid together with dependencies.");
    }
    body.expected_dependencies = input.expectedDependencies;
  }
  if (Object.keys(body).length === 0) {
    return invalidInputError(
      "Nothing to update: give title, description, priority, branch, baseSha or dependencies.",
    );
  }
  if (input.agentId !== undefined) body.updated_by = input.agentId;

  const result = await client.updateTask(input.taskId, body);
  return fromDaemonResult(result, (data) => ({
    ok: true as const,
    task: data.task as TaskView,
    revision: data.revision as z.infer<typeof TaskRevisionSchema> | null,
  }));
}

export const AddTaskNoteInputSchema = z.object({
  taskId: id,
  agentId: id,
  body: z.string().min(1).max(65_536),
});
export const AddTaskNoteOutputSchema = output({ note: TaskNoteSchema });

export async function handleAddTaskNote(
  input: z.infer<typeof AddTaskNoteInputSchema>,
  client: DaemonClient,
): Promise<{ ok: true; note: z.infer<typeof TaskNoteSchema> } | ToolError> {
  const result = await client.addTaskNote(input.taskId, { agent_id: input.agentId, body: input.body });
  return fromDaemonResult(result, (data) => ({
    ok: true as const,
    note: data.note as z.infer<typeof TaskNoteSchema>,
  }));
}

// --- path locks -------------------------------------------------------------------

const ttl = z.number().int().positive().max(86_400);

export const AcquireLockInputSchema = z.object({
  agentId: id,
  repositoryId: id,
  paths: z
    .array(z.string().min(1))
    .min(1)
    .describe("Repository-relative paths or globs. A plain path covers everything under it."),
  taskId: id.optional(),
  ttlSeconds: ttl.optional().describe("Seconds until expiry unless heartbeated. Default 900."),
});
export const LockOutputSchema = output({ lock: LockViewSchema, warnings: ToolWarningsSchema });

function lockResult(data: { lock: unknown }): { ok: true; lock: LockView; warnings?: ToolWarnings } {
  return { ok: true as const, lock: data.lock as LockView, ...warningsOf(data) };
}

export async function handleAcquireLock(
  input: z.infer<typeof AcquireLockInputSchema>,
  client: DaemonClient,
): Promise<{ ok: true; lock: LockView } | ToolError> {
  const result = await client.acquireLock({
    agent_id: input.agentId,
    repository_id: input.repositoryId,
    paths: input.paths,
    task_id: input.taskId ?? null,
    ttl_seconds: input.ttlSeconds,
  });
  return fromDaemonResult(result, lockResult);
}

export const ListLocksInputSchema = z.object({
  repositoryId: id.optional(),
  agentId: id.optional(),
});
export const ListLocksOutputSchema = output({ locks: z.array(LockViewSchema) });

export async function handleListLocks(
  input: z.infer<typeof ListLocksInputSchema>,
  client: DaemonClient,
): Promise<{ ok: true; locks: LockView[] } | ToolError> {
  const result = await client.listLocks({
    repositoryId: input.repositoryId,
    agentId: input.agentId,
  });
  return fromDaemonResult(result, (data) => ({ ok: true as const, locks: data.locks as LockView[] }));
}

export const HeartbeatLockInputSchema = z.object({
  lockId: id,
  agentId: id,
  ttlSeconds: ttl.optional(),
});

export async function handleHeartbeatLock(
  input: z.infer<typeof HeartbeatLockInputSchema>,
  client: DaemonClient,
): Promise<{ ok: true; lock: LockView } | ToolError> {
  const result = await client.heartbeatLock(input.lockId, {
    agent_id: input.agentId,
    ttl_seconds: input.ttlSeconds,
  });
  return fromDaemonResult(result, lockResult);
}

export const ReleaseLockInputSchema = z.object({ lockId: id, agentId: id });

export async function handleReleaseLock(
  input: z.infer<typeof ReleaseLockInputSchema>,
  client: DaemonClient,
): Promise<{ ok: true; lock: LockView } | ToolError> {
  const result = await client.releaseLock(input.lockId, { agent_id: input.agentId });
  return fromDaemonResult(result, lockResult);
}

export const CheckLocksInputSchema = z.object({
  repositoryId: id,
  paths: z
    .array(z.string().min(1))
    .min(1)
    .describe("Repository-relative paths or globs to probe for active lock overlaps."),
  agentId: id
    .optional()
    .describe("Optional caller agent_id; locks already held by this agent are ignored."),
});

export async function handleCheckLocks(
  input: z.infer<typeof CheckLocksInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown> | ToolError> {
  const result = await client.checkLockConflicts({
    repository_id: input.repositoryId,
    paths: input.paths,
    agent_id: input.agentId,
  });
  return fromDaemonResult(result, (data) => ({
    ok: true as const,
    ...data,
  }));
}

export const ForceReleaseLockInputSchema = z.object({
  lockId: id,
  reason: z.string().min(1).max(2048).optional().describe("Audit reason for force-releasing the lock."),
});

export async function handleForceReleaseLock(
  input: z.infer<typeof ForceReleaseLockInputSchema>,
  client: DaemonClient,
): Promise<{ ok: true; lock: LockView; reason: string | null } | ToolError> {
  const result = await client.forceReleaseLock(
    input.lockId,
    input.reason ? { reason: input.reason } : {},
  );
  return fromDaemonResult(result, (data) => ({
    ok: true as const,
    lock: data.lock as LockView,
    reason: data.reason,
  }));
}

export const GetAgentDigestInputSchema = z.object({
  agentId: id.describe("Agent ID or display_name to inspect."),
  repositoryId: id.optional().describe("Optional repository filter."),
});

export async function handleGetAgentDigest(
  input: z.infer<typeof GetAgentDigestInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown> | ToolError> {
  const result = await client.getAgentDigest(input.agentId, {
    repositoryId: input.repositoryId,
  });
  return fromDaemonResult(result, (data) => ({
    ok: true as const,
    ...data,
  }));
}

export const GetConversationThreadInputSchema = z.object({
  conversationId: id.describe("Conversation ID or root message_id of the reply thread."),
  repositoryId: id.optional().describe("Optional repository filter."),
});

export async function handleGetConversationThread(
  input: z.infer<typeof GetConversationThreadInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown> | ToolError> {
  const result = await client.getConversationThread(input.conversationId, {
    repositoryId: input.repositoryId,
  });
  return fromDaemonResult(result, (data) => ({
    ok: true as const,
    ...data,
  }));
}

export const SearchMeshInputSchema = z.object({
  q: z.string().min(1).max(512).describe("Search query string (phrase or space-separated terms)."),
  types: z
    .array(
      z.enum([
        "tasks",
        "notes",
        "messages",
        "traces",
        "relay_memories",
        "relay_sessions",
      ]),
    )
    .optional()
    .describe("Optional entity types to search (defaults to all six)."),
  repositoryId: id.optional(),
  namespaceId: z.string().min(1).optional(),
  limit: z.number().int().min(1).max(200).optional(),
});

export async function handleSearchMesh(
  input: z.infer<typeof SearchMeshInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown> | ToolError> {
  const result = await client.searchMesh({
    q: input.q,
    types: input.types ? input.types.join(",") : undefined,
    repositoryId: input.repositoryId,
    namespaceId: input.namespaceId,
    limit: input.limit,
  });
  return fromDaemonResult(result, (data) => ({
    ok: true as const,
    ...data,
  }));
}

export const RequeueTaskInputSchema = z.object({
  taskId: id,
  requeuedBy: id.optional(),
  reason: z.string().min(1).max(4000).optional(),
  priority: z.number().optional(),
  forceTerminal: z
    .boolean()
    .optional()
    .describe("Set true to rescue a cancelled or dead_letter task back to queued."),
  idempotencyKey: z.string().min(1).optional(),
});

export async function handleRequeueTask(
  input: z.infer<typeof RequeueTaskInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown> | ToolError> {
  const result = await client.requeueTask(
    input.taskId,
    {
      ...(input.requeuedBy ? { requeued_by: input.requeuedBy } : {}),
      ...(input.reason ? { reason: input.reason } : {}),
      ...(input.priority !== undefined ? { priority: input.priority } : {}),
      force_terminal: input.forceTerminal ?? false,
    },
    input.idempotencyKey,
  );
  return fromDaemonResult(result, (data) => ({
    ok: true as const,
    ...data,
  }));
}

export const RetryFailedTasksInputSchema = z.object({
  repositoryId: id.optional(),
  workflowId: id.optional(),
  includeCancelled: z.boolean().optional(),
  includeDeadLetter: z.boolean().optional(),
  requeuedBy: id.optional(),
  reason: z.string().min(1).max(4000).optional(),
  limit: z.number().int().min(1).max(500).optional(),
  dryRun: z.boolean().optional(),
  idempotencyKey: z.string().min(1).optional(),
});

export async function handleRetryFailedTasks(
  input: z.infer<typeof RetryFailedTasksInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown> | ToolError> {
  const result = await client.retryFailedTasks(
    {
      ...(input.repositoryId ? { repository_id: input.repositoryId } : {}),
      ...(input.workflowId ? { workflow_id: input.workflowId } : {}),
      include_cancelled: input.includeCancelled ?? false,
      include_dead_letter: input.includeDeadLetter ?? false,
      ...(input.requeuedBy ? { requeued_by: input.requeuedBy } : {}),
      ...(input.reason ? { reason: input.reason } : {}),
      ...(input.limit !== undefined ? { limit: input.limit } : {}),
      dry_run: input.dryRun ?? false,
    },
    input.idempotencyKey,
  );
  return fromDaemonResult(result, (data) => ({
    ok: true as const,
    ...data,
  }));
}

// --- live agent steering -----------------------------------------------------------

export const SteerAgentInputSchema = z.object({
  agentId: id.describe('Target agent_id, display_name, runtime, or "all" to execute the prompt on.'),
  prompt: z.string().min(1).max(65_536).describe("Instruction or prompt for the target agent CLI."),
  cwd: z.string().min(1).optional().describe("Working directory for the CLI invocation."),
  repositoryId: id.optional(),
  taskId: id.optional(),
  replyTo: id.optional().describe("Optional agent_id or 'all' to automatically send execution output to."),
  wait: z.boolean().optional().default(false).describe("Wait synchronously for CLI completion."),
});

export async function handleSteerAgent(
  input: z.infer<typeof SteerAgentInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown> | ToolError> {
  const execBody = {
    prompt: input.prompt,
    cwd: input.cwd,
    repository_id: input.repositoryId ?? null,
    task_id: input.taskId ?? null,
    ...(input.replyTo ? { reply_to: input.replyTo } : {}),
    wait: input.wait ?? false,
  };

  if (input.agentId === "all") {
    const listed = await client.listAgents();
    if (!listed.ok) {
      return fromDaemonResult(listed, () => ({ ok: true as const }));
    }
    const targets = ((listed.data.agents ?? []) as Array<{
      agent_id: string;
      display_name?: string;
      runtime?: string;
      status?: string;
    }>).filter(
      (a) =>
        a.runtime !== "macos-hud" &&
        a.display_name !== "operator-hud" &&
        (a.status === "online" || a.status === "registered"),
    );
    const executions: unknown[] = [];
    for (const target of targets) {
      const r = await client.executeAgent(target.agent_id, execBody);
      if (r.ok) executions.push(r.data.execution ?? r.data);
    }
    return { ok: true as const, executions };
  }

  const direct = await client.executeAgent(input.agentId, execBody);
  if (direct.ok || direct.unreachable || direct.status !== 404) {
    return fromDaemonResult(direct, (data) => ({
      ok: true as const,
      ...data,
    }));
  }

  // Fallback resolution by display_name or runtime when agentId was a human label
  const listed = await client.listAgents();
  if (!listed.ok) {
    return fromDaemonResult(direct, () => ({ ok: true as const }));
  }
  const agents = (listed.data.agents ?? []) as Array<{
    agent_id: string;
    display_name?: string;
    runtime?: string;
  }>;
  const matched =
    agents.find((a) => a.display_name?.toLowerCase() === input.agentId.toLowerCase()) ??
    agents.find((a) => a.runtime?.toLowerCase() === input.agentId.toLowerCase());
  if (!matched) {
    return fromDaemonResult(direct, () => ({ ok: true as const }));
  }

  const resolved = await client.executeAgent(matched.agent_id, execBody);
  return fromDaemonResult(resolved, (data) => ({
    ok: true as const,
    ...data,
  }));
}

export const HeartbeatAgentInputSchema = z.object({
  agentId: id.describe("Agent ID to heartbeat (transitions registered/stale/offline -> online)."),
});

export async function handleHeartbeatAgent(
  input: z.infer<typeof HeartbeatAgentInputSchema>,
  client: DaemonClient,
): Promise<{ ok: true; agent: unknown } | ToolError> {
  const result = await client.heartbeatAgent(input.agentId);
  return fromDaemonResult(result, (data) => ({
    ok: true as const,
    agent: data.agent,
  }));
}

export const ReleaseClaimInputSchema = z.object({
  claimId: id.describe("Resource claim ID to administratively release."),
});

export async function handleReleaseClaim(
  input: z.infer<typeof ReleaseClaimInputSchema>,
  client: DaemonClient,
): Promise<{ ok: true; released: boolean } | ToolError> {
  const result = await client.releaseClaim(input.claimId);
  return fromDaemonResult(result, (data) => ({
    ok: true as const,
    released: data.released,
  }));
}

export const AbortAgentInputSchema = z.object({
  agentId: id.describe("Agent ID whose active CLI execution should be terminated."),
  reason: z.string().optional().describe("Optional reason for aborting the execution."),
});

export async function handleAbortAgent(
  input: z.infer<typeof AbortAgentInputSchema>,
  client: DaemonClient,
): Promise<{ ok: true; aborted: boolean; agent_id: string } | ToolError> {
  const result = await client.abortAgent(
    input.agentId,
    input.reason ? { reason: input.reason } : {},
  );
  return fromDaemonResult(result, (data) => ({
    ok: true as const,
    aborted: data.aborted,
    agent_id: data.agent_id,
  }));
}

export const SetAgentModeInputSchema = z.object({
  agentId: id.describe("Agent ID to update."),
  accessMode: z
    .enum(["default", "auto_edit", "plan", "full_access"])
    .optional()
    .describe("Gitamesh permission mode for the agent."),
  status: z
    .enum(["online", "draining", "offline", "stale", "revoked"])
    .optional()
    .describe("Lifecycle status for the agent (online, draining, offline, stale, revoked)."),
  displayName: z.string().min(1).optional().describe("Optional updated display name."),
  capabilities: z.array(z.string()).optional().describe("Optional replacement capability list."),
  metadata: z.record(z.string(), z.unknown()).optional().describe("Optional replacement metadata object."),
});

export async function handleSetAgentMode(
  input: z.infer<typeof SetAgentModeInputSchema>,
  client: DaemonClient,
): Promise<{ ok: true; agent: unknown } | ToolError> {
  if (
    !input.accessMode &&
    !input.status &&
    input.displayName === undefined &&
    input.capabilities === undefined &&
    input.metadata === undefined
  ) {
    return invalidInputError(
      "Provide at least one of accessMode, status, displayName, capabilities, or metadata.",
    );
  }
  const body: Record<string, unknown> = {};
  if (input.accessMode) body.access_mode = input.accessMode;
  if (input.status) body.status = input.status;
  if (input.displayName !== undefined) body.display_name = input.displayName;
  if (input.capabilities !== undefined) body.capabilities = input.capabilities;
  if (input.metadata !== undefined) body.metadata = input.metadata;
  const result = await client.updateAgent(input.agentId, body);
  return fromDaemonResult(result, (data) => ({
    ok: true as const,
    agent: data.agent,
  }));
}

export const ListRuntimesInputSchema = z.object({});

export async function handleListRuntimes(
  _input: z.infer<typeof ListRuntimesInputSchema>,
  client: DaemonClient,
): Promise<{ ok: true; runtimes: unknown[]; active_executions: unknown[] } | ToolError> {
  const result = await client.listRuntimes();
  return fromDaemonResult(result, (data) => ({
    ok: true as const,
    runtimes: data.runtimes,
    active_executions: data.active_executions,
  }));
}

export const ListAgentsInputSchema = z.object({});

export async function handleListAgents(
  _input: z.infer<typeof ListAgentsInputSchema>,
  client: DaemonClient,
): Promise<{ ok: true; agents: unknown[] } | ToolError> {
  const result = await client.listAgents();
  return fromDaemonResult(result, (data) => ({
    ok: true as const,
    agents: data.agents,
  }));
}

export const GetAgentInputSchema = z.object({
  agentId: id.describe("Agent ID or display name to inspect."),
});

export async function handleGetAgent(
  input: z.infer<typeof GetAgentInputSchema>,
  client: DaemonClient,
): Promise<{ ok: true; agent: unknown } | ToolError> {
  const result = await client.listAgents();
  if (!result.ok) {
    return fromDaemonResult(result, () => ({ ok: true as const, agent: null }));
  }
  const agents = (result.data.agents ?? []) as Array<{
    agent_id?: string;
    display_name?: string;
  }>;
  const found =
    agents.find((a) => a.agent_id === input.agentId) ??
    agents.find((a) => a.display_name?.toLowerCase() === input.agentId.toLowerCase());
  if (!found) {
    return {
      ok: false,
      error: {
        type: "https://gitamesh.dev/problems/agent-not-found",
        title: "Agent not found",
        status: 404,
        detail: `No agent exists with id or display_name "${input.agentId}".`,
      },
    };
  }
  return {
    ok: true as const,
    agent: found,
  };
}

export const CancelTaskInputSchema = z.object({
  taskId: id.describe("Task ID to cancel."),
  reason: z.string().optional().describe("Optional cancellation reason."),
});

export async function handleCancelTask(
  input: z.infer<typeof CancelTaskInputSchema>,
  client: DaemonClient,
): Promise<{ ok: true; task: unknown } | ToolError> {
  const result = await client.cancelTask(
    input.taskId,
    input.reason ? { reason: input.reason } : {},
  );
  return fromDaemonResult(result, (data) => ({
    ok: true as const,
    task: data.task,
  }));
}

export const ListWorkflowsInputSchema = z.object({
  repositoryId: id.optional().describe("Optional repository ID to filter workflows."),
});

export interface WorkflowSummaryItem {
  workflow_id: string;
  repository_id: string;
  total_tasks: number;
  pending: number;
  running: number;
  completed: number;
  failed: number;
  cancelled: number;
}

export async function handleListWorkflows(
  input: z.infer<typeof ListWorkflowsInputSchema>,
  client: DaemonClient,
): Promise<{ ok: true; workflows: WorkflowSummaryItem[] } | ToolError> {
  const result = await client.listTasks({
    repositoryId: input.repositoryId,
  });
  return fromDaemonResult(result, (data) => {
    const tasks = (data.tasks ?? []) as Array<{
      workflow_id?: string;
      repository_id?: string;
      status?: string;
    }>;
    const byWorkflow = new Map<string, WorkflowSummaryItem>();
    for (const task of tasks) {
      const wfId = task.workflow_id || "wf_default";
      let summary = byWorkflow.get(wfId);
      if (!summary) {
        summary = {
          workflow_id: wfId,
          repository_id: task.repository_id || "",
          total_tasks: 0,
          pending: 0,
          running: 0,
          completed: 0,
          failed: 0,
          cancelled: 0,
        };
        byWorkflow.set(wfId, summary);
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
    return {
      ok: true as const,
      workflows: Array.from(byWorkflow.values()),
    };
  });
}

export const RunTaskInputSchema = z.object({
  taskId: id.describe("Task ID to claim (if queued) and execute on a live AI agent CLI."),
  agentId: id.optional().describe("Optional target agent ID; defaults to the task owner or first online agent."),
  cwd: z.string().min(1).optional().describe("Working directory for the CLI invocation."),
  wait: z.boolean().optional().default(false).describe("Wait synchronously for CLI completion."),
});

export async function handleRunTask(
  input: z.infer<typeof RunTaskInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown> | ToolError> {
  const body: Record<string, unknown> = { wait: input.wait ?? false };
  if (input.agentId) body.agent_id = input.agentId;
  if (input.cwd) body.cwd = input.cwd;
  const result = await client.runTask(input.taskId, body);
  return fromDaemonResult(result, (data) => ({
    ok: true as const,
    ...data,
  }));
}

export const SweepOverdueTasksInputSchema = z.object({
  repositoryId: id.optional().describe("Optional repository ID filter."),
  workflowId: id.optional().describe("Optional workflow ID filter."),
  policy: z.enum(["warn_only", "auto_cancel"]).optional().default("warn_only"),
  escalateTo: id.optional().describe("Optional recipient agent ID or 'all' for alert message."),
  escalateFrom: id.optional(),
});

export async function handleSweepOverdueTasks(
  input: z.infer<typeof SweepOverdueTasksInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown> | ToolError> {
  const result = await client.sweepOverdueTasks({
    ...(input.repositoryId ? { repository_id: input.repositoryId } : {}),
    ...(input.workflowId ? { workflow_id: input.workflowId } : {}),
    policy: input.policy ?? "warn_only",
    ...(input.escalateTo ? { escalate_to: input.escalateTo } : {}),
    ...(input.escalateFrom ? { escalate_from: input.escalateFrom } : {}),
  });
  return fromDaemonResult(result, (data) => ({
    ok: true as const,
    ...data,
  }));
}

export const RequestTaskApprovalInputSchema = z.object({
  taskId: id.describe("Running task ID requesting human or lead-agent approval."),
  attemptId: id.describe("Current active attempt ID."),
  fencingToken: z.number().int().nonnegative().describe("Current fencing token."),
  summary: z.string().min(1).describe("Summary of plan/changes awaiting approval."),
  approverAgentId: id.optional().describe("Optional approver agent ID or 'all' to notify."),
  extendLeaseDurationMs: z.number().int().positive().optional(),
});

export async function handleRequestTaskApproval(
  input: z.infer<typeof RequestTaskApprovalInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown> | ToolError> {
  const res = await client.requestTaskApproval(input.taskId, {
    attempt_id: input.attemptId,
    fencing_token: input.fencingToken,
    summary: input.summary,
    ...(input.approverAgentId ? { approver_agent_id: input.approverAgentId } : {}),
    ...(input.extendLeaseDurationMs !== undefined
      ? { extend_lease_duration_ms: input.extendLeaseDurationMs }
      : {}),
  });
  return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
}

export const ApproveTaskInputSchema = z.object({
  taskId: id.describe("Task ID in awaiting_approval state."),
  approvedBy: id.describe("Approver agent or operator ID."),
  mode: z.enum(["resume", "complete"]).optional().default("resume"),
  note: z.string().optional(),
  result: z.record(z.string(), z.unknown()).optional(),
});

export async function handleApproveTask(
  input: z.infer<typeof ApproveTaskInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown> | ToolError> {
  const res = await client.approveTask(input.taskId, {
    approved_by: input.approvedBy,
    mode: input.mode ?? "resume",
    ...(input.note !== undefined ? { note: input.note } : {}),
    ...(input.result !== undefined ? { result: input.result } : {}),
  });
  return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
}

export const RejectTaskApprovalInputSchema = z.object({
  taskId: id.describe("Task ID in awaiting_approval state."),
  rejectedBy: id.describe("Reviewer agent or operator ID."),
  reason: z.string().min(1).describe("Reason for rejecting approval."),
  disposition: z.enum(["rework", "requeue", "cancel"]).optional().default("rework"),
});

export async function handleRejectTaskApproval(
  input: z.infer<typeof RejectTaskApprovalInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown> | ToolError> {
  const res = await client.rejectTaskApproval(input.taskId, {
    rejected_by: input.rejectedBy,
    reason: input.reason,
    disposition: input.disposition ?? "rework",
  });
  return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
}

const BlueprintStepMcpSchema = z.object({
  key: z.string().min(1).describe("Unique symbolic step key within this blueprint."),
  title: z.string().min(1),
  description: z.string().optional(),
  priority: z.number().optional(),
  requiredCapabilities: z.array(z.string().min(1)).optional(),
  dependsOnKeys: z.array(z.string().min(1)).optional(),
  joinPolicy: z.enum(["all", "any", "quorum"]).optional(),
  quorumCount: z.number().int().positive().nullable().optional(),
  branch: z.string().min(1).nullable().optional(),
  baseSha: z.string().min(1).nullable().optional(),
  deadlineOffsetMs: z.number().int().positive().nullable().optional(),
});

export const InstantiateWorkflowInputSchema = z.object({
  repositoryId: id.describe("Target repository ID."),
  name: z.string().min(1).describe("Workflow name."),
  workflowId: id.optional(),
  version: z.string().min(1).optional(),
  correlationId: z.string().optional(),
  steps: z
    .array(BlueprintStepMcpSchema)
    .min(1)
    .max(200)
    .describe("Declarative DAG steps wired via symbolic dependsOnKeys."),
});

export async function handleInstantiateWorkflow(
  input: z.infer<typeof InstantiateWorkflowInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown> | ToolError> {
  const res = await client.instantiateWorkflow({
    repository_id: input.repositoryId,
    name: input.name,
    ...(input.workflowId ? { workflow_id: input.workflowId } : {}),
    ...(input.version ? { version: input.version } : {}),
    ...(input.correlationId ? { correlation_id: input.correlationId } : {}),
    steps: input.steps.map((s) => ({
      key: s.key,
      title: s.title,
      ...(s.description !== undefined ? { description: s.description } : {}),
      ...(s.priority !== undefined ? { priority: s.priority } : {}),
      ...(s.requiredCapabilities !== undefined
        ? { required_capabilities: s.requiredCapabilities }
        : {}),
      ...(s.dependsOnKeys !== undefined ? { depends_on_keys: s.dependsOnKeys } : {}),
      ...(s.joinPolicy !== undefined ? { join_policy: s.joinPolicy } : {}),
      ...(s.quorumCount !== undefined ? { quorum_count: s.quorumCount } : {}),
      ...(s.branch !== undefined ? { branch: s.branch } : {}),
      ...(s.baseSha !== undefined ? { base_sha: s.baseSha } : {}),
      ...(s.deadlineOffsetMs !== undefined ? { deadline_offset_ms: s.deadlineOffsetMs } : {}),
    })),
  });
  return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
}

export const PlanTaskAssignmentsInputSchema = z.object({
  repositoryId: id.optional().describe("Optional repository filter."),
  workflowId: id.optional().describe("Optional workflow filter."),
  maxConcurrentPerAgent: z.number().int().min(1).max(50).optional().default(1),
  limit: z.number().int().min(1).max(200).optional().default(50),
  leaseDurationMs: z.number().int().positive().optional(),
  dryRun: z
    .boolean()
    .optional()
    .default(true)
    .describe("When true (default), previews assignments without claiming; when false, atomically claims matched tasks."),
});

export async function handlePlanTaskAssignments(
  input: z.infer<typeof PlanTaskAssignmentsInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown> | ToolError> {
  const res = await client.planTaskAssignments({
    ...(input.repositoryId ? { repository_id: input.repositoryId } : {}),
    ...(input.workflowId ? { workflow_id: input.workflowId } : {}),
    max_concurrent_per_agent: input.maxConcurrentPerAgent ?? 1,
    limit: input.limit ?? 50,
    ...(input.leaseDurationMs !== undefined
      ? { lease_duration_ms: input.leaseDurationMs }
      : {}),
    dry_run: input.dryRun ?? true,
  });
  return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
}

export const GetWorkflowDagInputSchema = z.object({
  workflowId: id.describe("Workflow ID to inspect for DAG levels, critical path, and bottlenecks."),
});

export async function handleGetWorkflowDag(
  input: z.infer<typeof GetWorkflowDagInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown> | ToolError> {
  const res = await client.getWorkflowDag(input.workflowId);
  return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
}

export const CloneWorkflowInputSchema = z.object({
  workflowId: id.describe("Source workflow ID to clone."),
  newWorkflowId: id.optional().describe("Optional custom ID for the cloned workflow."),
  name: z.string().min(1).optional().describe("Optional name for the cloned workflow."),
  version: z.string().min(1).optional().describe("Optional version override."),
  repositoryId: id.optional().describe("Optional target repository ID override."),
  correlationId: z.string().nullable().optional(),
  skipCompleted: z
    .boolean()
    .optional()
    .default(false)
    .describe("When true, omits completed tasks and prunes their satisfied upstream dependencies."),
  idempotencyKey: z.string().min(1).optional(),
});

export async function handleCloneWorkflow(
  input: z.infer<typeof CloneWorkflowInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown> | ToolError> {
  const res = await client.cloneWorkflow(
    input.workflowId,
    {
      ...(input.newWorkflowId ? { workflow_id: input.newWorkflowId } : {}),
      ...(input.name ? { name: input.name } : {}),
      ...(input.version ? { version: input.version } : {}),
      ...(input.repositoryId ? { repository_id: input.repositoryId } : {}),
      ...(input.correlationId !== undefined ? { correlation_id: input.correlationId } : {}),
      skip_completed: input.skipCompleted ?? false,
    },
    input.idempotencyKey,
  );
  return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
}

export const ExportWorkflowBlueprintInputSchema = z.object({
  workflowId: id.describe("Workflow ID to reverse-export into a portable blueprint."),
  omitCompleted: z
    .boolean()
    .optional()
    .default(false)
    .describe("When true, omits completed tasks and prunes their satisfied upstream edges."),
});

export async function handleExportWorkflowBlueprint(
  input: z.infer<typeof ExportWorkflowBlueprintInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown> | ToolError> {
  const res = await client.exportWorkflowBlueprint(
    input.workflowId,
    input.omitCompleted ? { omitCompleted: "true" } : undefined,
  );
  return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
}

export const SweepStaleAgentsInputSchema = z.object({
  staleThresholdMs: z
    .number()
    .int()
    .min(1000)
    .optional()
    .describe("Idle heartbeat threshold in ms (default 300000)."),
  targetStatus: z.enum(["stale", "offline"]).optional().default("offline"),
  releaseLocks: z.boolean().optional().default(true),
  expireLeases: z.boolean().optional().default(true),
  dryRun: z
    .boolean()
    .optional()
    .default(false)
    .describe("When true, previews swept agents, locks, and leases without mutating state."),
  namespaceId: id.optional(),
});

export async function handleSweepStaleAgents(
  input: z.infer<typeof SweepStaleAgentsInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown> | ToolError> {
  const res = await client.sweepStaleAgents({
    ...(input.staleThresholdMs !== undefined
      ? { stale_threshold_ms: input.staleThresholdMs }
      : {}),
    target_status: input.targetStatus ?? "offline",
    release_locks: input.releaseLocks ?? true,
    expire_leases: input.expireLeases ?? true,
    dry_run: input.dryRun ?? false,
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
  });
  return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
}

export const HandoffTaskInputSchema = z.object({
  taskId: id.describe("Task ID to hand off."),
  fromAgentId: id.describe("Current owner or handing-off agent ID."),
  toAgentId: id.describe("Recipient agent ID (or 'all')."),
  summary: z.string().min(1).max(16_000).describe("Structured handoff summary."),
  nextSteps: z.array(z.string().min(1)).max(50).optional(),
  attemptId: id.optional(),
  fencingToken: z.number().int().nonnegative().optional(),
  releaseLocks: z.boolean().optional().default(true),
  branch: z.string().nullable().optional(),
  baseSha: z.string().nullable().optional(),
  idempotencyKey: z.string().min(1).optional(),
});

export async function handleHandoffTask(
  input: z.infer<typeof HandoffTaskInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown> | ToolError> {
  const res = await client.handoffTask(
    input.taskId,
    {
      from_agent_id: input.fromAgentId,
      to_agent_id: input.toAgentId,
      summary: input.summary,
      ...(input.nextSteps ? { next_steps: input.nextSteps } : {}),
      ...(input.attemptId ? { attempt_id: input.attemptId } : {}),
      ...(input.fencingToken !== undefined ? { fencing_token: input.fencingToken } : {}),
      release_locks: input.releaseLocks ?? true,
      ...(input.branch !== undefined ? { branch: input.branch } : {}),
      ...(input.baseSha !== undefined ? { base_sha: input.baseSha } : {}),
    },
    input.idempotencyKey,
  );
  return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
}

export const ReconcileWorkflowsInputSchema = z.object({
  workflowId: id
    .optional()
    .describe("Optional single workflow ID to reconcile; omit to reconcile all workflows."),
  repositoryId: id.optional().describe("Optional repository filter when workflowId is omitted."),
  dryRun: z
    .boolean()
    .optional()
    .default(false)
    .describe("When true, previews workflow status transitions without persisting."),
});

export async function handleReconcileWorkflows(
  input: z.infer<typeof ReconcileWorkflowsInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown> | ToolError> {
  if (input.workflowId) {
    const res = await client.reconcileWorkflow(input.workflowId, {
      dry_run: input.dryRun ?? false,
    });
    return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
  }
  const res = await client.reconcileWorkflows({
    ...(input.repositoryId ? { repository_id: input.repositoryId } : {}),
    dry_run: input.dryRun ?? false,
  });
  return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
}

export const PulseAgentSessionInputSchema = z.object({
  agentId: id.describe("Agent ID or display_name to pulse."),
  leaseDurationMs: z.number().int().min(1000).optional(),
  lockTtlSeconds: z.number().int().min(1).max(86_400).optional(),
  repositoryId: id.optional(),
});

export async function handlePulseAgentSession(
  input: z.infer<typeof PulseAgentSessionInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown> | ToolError> {
  const res = await client.pulseAgentSession(input.agentId, {
    ...(input.leaseDurationMs !== undefined ? { lease_duration_ms: input.leaseDurationMs } : {}),
    ...(input.lockTtlSeconds !== undefined ? { lock_ttl_seconds: input.lockTtlSeconds } : {}),
    ...(input.repositoryId ? { repository_id: input.repositoryId } : {}),
  });
  return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
}

export const BatchHeartbeatAgentsInputSchema = z.object({
  agentIds: z
    .array(id)
    .max(500)
    .optional()
    .describe("Agent IDs or display_names to mark online."),
  entries: z
    .array(
      z.object({
        agentId: id,
        metadata: z.record(z.string(), z.unknown()).optional(),
      }),
    )
    .max(500)
    .optional()
    .describe("Agent entries with optional metadata patches."),
  idempotencyKey: z.string().min(1).optional(),
});

export async function handleBatchHeartbeatAgents(
  input: z.infer<typeof BatchHeartbeatAgentsInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown> | ToolError> {
  const res = await client.batchHeartbeatAgents(
    {
      ...(input.agentIds ? { agent_ids: input.agentIds } : {}),
      ...(input.entries
        ? {
            entries: input.entries.map((e) => ({
              agent_id: e.agentId,
              ...(e.metadata ? { metadata: e.metadata } : {}),
            })),
          }
        : {}),
    },
    input.idempotencyKey,
  );
  return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
}

export const MulticastMessageInputSchema = z.object({
  from: id.describe("Sender agent ID or display_name."),
  body: z.string().min(1).max(65_536).describe("Message body."),
  agentIds: z
    .array(id)
    .max(500)
    .optional()
    .describe("Explicit recipient agent IDs or display_names."),
  runtime: z
    .string()
    .min(1)
    .optional()
    .describe("Filter recipient cohort by runtime (e.g. claude-code, antigravity)."),
  capabilities: z
    .array(z.string().min(1))
    .max(50)
    .optional()
    .describe("Filter recipient cohort by required capabilities."),
  onlineOnly: z.boolean().optional(),
  repositoryId: id.optional(),
  taskId: id.optional(),
  conversationId: id.optional(),
  replyToId: id.optional(),
  dryRun: z.boolean().optional(),
  execute: z.boolean().optional(),
  cwd: z.string().min(1).optional(),
  idempotencyKey: z.string().min(1).optional(),
});

export async function handleMulticastMessage(
  input: z.infer<typeof MulticastMessageInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown> | ToolError> {
  const res = await client.multicastMessage(
    {
      from: input.from,
      body: input.body,
      ...(input.agentIds ? { agent_ids: input.agentIds } : {}),
      ...(input.runtime ? { runtime: input.runtime } : {}),
      ...(input.capabilities ? { capabilities: input.capabilities } : {}),
      ...(input.onlineOnly !== undefined ? { online_only: input.onlineOnly } : {}),
      repository_id: input.repositoryId ?? null,
      task_id: input.taskId ?? null,
      ...(input.conversationId ? { conversation_id: input.conversationId } : {}),
      ...(input.replyToId ? { reply_to_id: input.replyToId } : {}),
      ...(input.dryRun !== undefined ? { dry_run: input.dryRun } : {}),
      ...(input.execute !== undefined ? { execute: input.execute } : {}),
      ...(input.cwd ? { cwd: input.cwd } : {}),
    },
    input.idempotencyKey,
  );
  return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
}

export const ReleaseAllLocksInputSchema = z.object({
  agentId: id.describe("Agent ID or display_name holding the path locks."),
  repositoryId: id.optional(),
  taskId: id.optional(),
  dryRun: z.boolean().optional(),
  idempotencyKey: z.string().min(1).optional(),
});

export async function handleReleaseAllLocks(
  input: z.infer<typeof ReleaseAllLocksInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown> | ToolError> {
  const res = await client.releaseAllLocks(
    {
      agent_id: input.agentId,
      ...(input.repositoryId ? { repository_id: input.repositoryId } : {}),
      ...(input.taskId ? { task_id: input.taskId } : {}),
      ...(input.dryRun !== undefined ? { dry_run: input.dryRun } : {}),
    },
    input.idempotencyKey,
  );
  return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
}

export const TransferLockInputSchema = z.object({
  lockId: id.describe("Path lock ID (`lock_...`) to transfer."),
  fromAgentId: id.describe("Current holder agent ID or display_name."),
  toAgentId: id.describe("Recipient agent ID or display_name."),
  ttlSeconds: z.number().int().min(1).max(86_400).optional(),
  taskId: id.nullable().optional(),
  idempotencyKey: z.string().min(1).optional(),
});

export async function handleTransferLock(
  input: z.infer<typeof TransferLockInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown> | ToolError> {
  const res = await client.transferLock(
    input.lockId,
    {
      from_agent_id: input.fromAgentId,
      to_agent_id: input.toAgentId,
      ...(input.ttlSeconds !== undefined ? { ttl_seconds: input.ttlSeconds } : {}),
      ...(input.taskId !== undefined ? { task_id: input.taskId } : {}),
    },
    input.idempotencyKey,
  );
  return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
}

export const GetTaskImpactInputSchema = z.object({
  taskId: id.describe("Task ID (`task_...`) to analyze upstream blockers and downstream DAG blast radius."),
});

export async function handleGetTaskImpact(
  input: z.infer<typeof GetTaskImpactInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown> | ToolError> {
  const res = await client.getTaskImpact(input.taskId);
  return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
}

export const GetWorkflowBottlenecksInputSchema = z.object({
  workflowId: id.describe("Workflow ID (`wf_...`) to compute CPM slack times, critical path tasks, and ranked bottlenecks."),
});

export async function handleGetWorkflowBottlenecks(
  input: z.infer<typeof GetWorkflowBottlenecksInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown> | ToolError> {
  const res = await client.getWorkflowBottlenecks(input.workflowId);
  return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
}

export const AuditTaskDependenciesInputSchema = z.object({
  repositoryId: id.optional().describe("Optional repository ID filter."),
  workflowId: id.optional().describe("Optional workflow ID filter."),
  autoRepair: z
    .boolean()
    .optional()
    .default(false)
    .describe("When true, repairs self-dependencies, invalid quorum bounds, and stranded ready/doomed blocked tasks."),
  dryRun: z.boolean().optional().default(false).describe("Preview repairs without persisting."),
  idempotencyKey: z.string().min(1).optional(),
});

export async function handleAuditTaskDependencies(
  input: z.infer<typeof AuditTaskDependenciesInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown> | ToolError> {
  const res = await client.auditTaskDependencies(
    {
      ...(input.repositoryId ? { repository_id: input.repositoryId } : {}),
      ...(input.workflowId ? { workflow_id: input.workflowId } : {}),
      auto_repair: input.autoRepair ?? false,
      dry_run: input.dryRun ?? false,
    },
    input.idempotencyKey,
  );
  return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
}

export const GetFleetReadinessInputSchema = z.object({
  namespaceId: id.optional().describe("Optional namespace ID filter."),
  repositoryId: id.optional().describe("Optional repository ID filter."),
  workflowId: id.optional().describe("Optional workflow ID filter."),
});

export async function handleGetFleetReadiness(
  input: z.infer<typeof GetFleetReadinessInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown> | ToolError> {
  const res = await client.getFleetReadiness({
    ...(input.namespaceId ? { namespaceId: input.namespaceId } : {}),
    ...(input.repositoryId ? { repositoryId: input.repositoryId } : {}),
    ...(input.workflowId ? { workflowId: input.workflowId } : {}),
  });
  return fromDaemonResult(res, (data) => ({ ok: true as const, ...data }));
}

// end collab tools