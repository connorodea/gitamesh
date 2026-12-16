import type {
  AccessMode,
  Agent,
  AgentState,
  EventEnvelope,
  Message,
  PathLock,
  Repository,
  Task,
  TaskAttempt,
  TaskNote,
  TaskRevision,
  ResourceClaim,
  ResourceType,
  ResourceMode,
  JoinPolicy,
  ProblemDetails,
} from "@gitamesh/protocol";
import { toApiError, GitameshNetworkError } from "./errors.js";
import { subscribeToEvents } from "./events.js";
import type { SubscribeToEventsOptions, EventSubscription } from "./events.js";
import { startHeartbeatLoop as startHeartbeatLoopImpl } from "./heartbeat-loop.js";
import type { HeartbeatLoopHandle, HeartbeatLoopOptions } from "./heartbeat-loop.js";

export type FetchLike = typeof fetch;

export interface GitameshClientOptions {
  baseUrl: string;
  token?: string | null;
  /** Injectable `fetch` implementation. Defaults to global `fetch`. Inject a fake in tests to avoid a real network. */
  fetchImpl?: FetchLike;
}

export interface RequiredResourceInput {
  resourceType: ResourceType;
  resourceKey: string;
  mode: ResourceMode;
}

// --- repositories --------------------------------------------------------

export interface RegisterRepositoryInput {
  namespaceId?: string;
  displayName: string;
  gitCommonDir: string;
  defaultBranch: string;
  repositoryId?: string;
  metadata?: Record<string, unknown>;
  idempotencyKey?: string;
}
export interface RegisterRepositoryResult {
  repository: Repository;
  replayed: boolean;
}
export interface ListRepositoriesResult {
  repositories: Repository[];
}

// --- agents & runtimes ---------------------------------------------------

export interface RegisterAgentInput {
  namespaceId?: string;
  displayName: string;
  runtime: string;
  version?: string;
  capabilities?: string[];
  accessMode?: AccessMode;
  metadata?: Record<string, unknown>;
  /** Sent as `Idempotency-Key`. The daemon actually de-dupes on this for agent registration. */
  idempotencyKey?: string;
}
export interface RegisterAgentResult {
  agent: Agent;
  replayed: boolean;
}
export interface ListAgentsResult {
  agents: Agent[];
}
export interface HeartbeatAgentResult {
  agent: Agent;
}
export interface UpdateAgentInput {
  displayName?: string;
  capabilities?: string[];
  accessMode?: AccessMode;
  status?: AgentState;
  metadata?: Record<string, unknown>;
}
export interface UpdateAgentResult {
  agent: Agent;
}
export interface ExecuteAgentInput {
  prompt: string;
  cwd?: string;
  repositoryId?: string | null;
  taskId?: string | null;
  replyTo?: string;
  wait?: boolean;
}
export interface AgentExecutionRecord {
  execution_id: string;
  agent_id: string;
  runtime: string;
  access_mode: string;
  status: string;
  command: string;
  pid?: number | null;
  output?: string;
  error?: string | null;
  started_at?: string;
  completed_at?: string | null;
  trace_id?: string;
}
export interface ExecuteAgentResult {
  execution: AgentExecutionRecord;
}
export interface AbortAgentResult {
  aborted: boolean;
  agent_id: string;
}
export interface RuntimeDescriptor {
  runtime: string;
  binary_name: string;
  executable_path: string | null;
  installed: boolean;
}
export interface ListRuntimesResult {
  runtimes: RuntimeDescriptor[];
  active_executions: AgentExecutionRecord[];
}

// --- tasks ---------------------------------------------------------------

export interface CreateTaskInput {
  repositoryId: string;
  workflowId?: string;
  parentTaskId?: string | null;
  title: string;
  description?: string;
  priority?: number;
  requiredCapabilities?: string[];
  dependencies?: string[];
  joinPolicy?: JoinPolicy;
  quorumCount?: number | null;
  baseSha?: string | null;
  branch?: string | null;
  deadlineAt?: string | null;
  /** Sent as `Idempotency-Key`. The daemon actually de-dupes on this for task creation. */
  idempotencyKey?: string;
}
export interface CreateTaskResult {
  task: Task;
  replayed: boolean;
  warnings?: Array<{ code: string; message: string }>;
}
export interface ListTasksFilter {
  repositoryId?: string;
  status?: string;
  agentId?: string;
  unclaimed?: boolean;
}
export interface TaskOwnerSummary {
  agent_id: string;
  display_name: string;
  attempt_id: string;
  heartbeat_at: string;
  expires_at: string;
}
export interface TaskView extends Task {
  owner?: TaskOwnerSummary | null;
  readiness?: "ready" | "blocked" | null;
  blocked_by?: string[];
}
export interface ListTasksResult {
  tasks: TaskView[];
}
export interface GetTaskResult {
  task: TaskView;
  notes?: TaskNote[];
  revisions?: TaskRevision[];
}
export interface UpdateTaskInput {
  title?: string;
  description?: string;
  priority?: number;
  branch?: string | null;
  baseSha?: string | null;
  dependencies?: string[];
  quorumCount?: number | null;
  deadlineAt?: string | null;
  expectedDependencies?: string[];
  updatedBy?: string;
}
export interface UpdateTaskResult {
  task: TaskView;
  revision: TaskRevision | null;
}
export interface AddTaskNoteInput {
  agentId: string;
  body: string;
}
export interface AddTaskNoteResult {
  note: TaskNote;
}
export interface ReportTaskProgressInput {
  attemptId: string;
  fencingToken: number;
  summary: string;
  phase: "working" | "blocked" | "verifying" | "ready_for_review";
  evidence?: string[];
  idempotencyKey?: string;
}
export interface ReportTaskProgressResult {
  progress: EventEnvelope;
  replayed: boolean;
}
export interface ListTaskProgressResult {
  events: Array<EventEnvelope & { cursor: number }>;
  nextCursor: number;
}
export interface RunTaskInput {
  agentId?: string;
  cwd?: string;
  wait?: boolean;
}
export interface RunTaskResult {
  agent_id: string;
  task: TaskView;
  execution: AgentExecutionRecord;
}

export interface ClaimTaskInput {
  agentId: string;
  workspaceSessionId: string;
  requiredResources?: RequiredResourceInput[];
  leaseDurationMs?: number;
  /** Sent as `Idempotency-Key` AND threaded into `CoordinationEngine.claimTask`'s own idempotency handling. */
  idempotencyKey?: string;
}
export interface ClaimTaskResult {
  attempt: TaskAttempt;
  fencingToken: number;
  resourceClaims: ResourceClaim[];
  replayed: boolean;
}

export interface HeartbeatTaskAttemptInput {
  attemptId: string;
  fencingToken: number;
  leaseDurationMs?: number;
  idempotencyKey?: string;
}
export interface HeartbeatTaskAttemptResult {
  attempt: TaskAttempt;
  resourceClaims: ResourceClaim[];
}

export interface CompleteTaskInput {
  attemptId: string;
  fencingToken: number;
  result?: Record<string, unknown>;
  idempotencyKey?: string;
}
export interface CompleteTaskResult {
  attempt: TaskAttempt;
  task: Task;
  result: Record<string, unknown> | undefined;
  replayed: boolean;
}

export interface FailTaskInput {
  attemptId: string;
  fencingToken: number;
  error: string;
  retryable?: boolean;
  maxAttempts?: number;
  idempotencyKey?: string;
}
export interface FailTaskResult {
  attempt: TaskAttempt;
  task: Task;
  replayed: boolean;
}

export interface CancelTaskResult {
  task: Task;
  cancelled_children?: Task[];
  fan_in_changed?: Task[];
}

// --- messages --------------------------------------------------------------

export interface SendMessageInput {
  from: string;
  to: string;
  body: string;
  repositoryId?: string | null;
  taskId?: string | null;
  conversationId?: string | null;
  replyToId?: string | null;
  sourceRef?: string | null;
  execute?: boolean;
  cwd?: string;
}
export interface SendMessageResult {
  message: Message;
  warnings?: Array<{ code: string; message: string }>;
}
export interface ListMessagesFilter {
  to?: string;
  from?: string;
  unread?: boolean;
  since?: string;
  repositoryId?: string;
  taskId?: string;
  limit?: number;
  offset?: number;
}
export interface ListMessagesResult {
  messages: Message[];
  total?: number;
  nextOffset?: number | null;
}
export interface AckMessageResult {
  message: Message;
  already_acked: boolean;
}
export interface AckAllMessagesInput {
  agentId: string;
  repositoryId?: string;
  taskId?: string;
}
export interface AckAllMessagesResult {
  acked_count: number;
  message_ids: string[];
}

// --- advisory path locks ---------------------------------------------------

export interface PathLockView extends PathLock {
  holder_display_name: string;
}
export interface AcquireLockInput {
  agentId: string;
  repositoryId: string;
  paths: string[];
  taskId?: string | null;
  ttlSeconds?: number;
}
export interface LockResult {
  lock: PathLockView;
  warnings?: Array<{ code: string; message: string }>;
}
export interface ListLocksFilter {
  repositoryId?: string;
  agentId?: string;
}
export interface ListLocksResult {
  locks: PathLockView[];
}
export interface HeartbeatLockInput {
  agentId: string;
  ttlSeconds?: number;
}

// --- claims ----------------------------------------------------------------

export interface ListClaimsFilter {
  repositoryId?: string;
}
export interface ListClaimsResult {
  claims: ResourceClaim[];
}
export interface ReleaseClaimResult {
  released: boolean;
}

// --- events (HTTP) ---------------------------------------------------------

export interface ListEventsFilter {
  since?: number;
  limit?: number;
  repositoryId?: string;
}
export interface ListEventsResult {
  events: Array<EventEnvelope & { cursor: number }>;
  nextCursor: number;
}

// --- tokens (admin) --------------------------------------------------------

export interface MintTokenInput {
  scopes?: string[];
  namespaces?: string[] | null;
  expiresAt?: string | null;
}
export interface MintedTokenRecord {
  token_id: string;
  raw_token: string;
  scopes: string[];
  namespaces?: string[] | null;
  created_at: string;
  expires_at: string | null;
}
export interface TokenMetadataRecord {
  token_id: string;
  scopes: string[];
  namespaces?: string[] | null;
  created_at: string;
  expires_at: string | null;
  revoked_at: string | null;
}
export interface RevokeTokenResult {
  token_id: string;
  revoked: boolean;
  already_revoked: boolean;
}

type QueryValue = string | number | boolean | undefined;

interface RequestOptions {
  body?: unknown;
  query?: Record<string, QueryValue>;
  auth?: boolean;
  idempotencyKey?: string;
}

/**
 * Typed, injectable client for the Gitamesh daemon's full HTTP + WebSocket API.
 */
export class GitameshClient {
  private readonly baseUrl: string;
  private readonly token: string | null;
  private readonly fetchImpl: FetchLike;

  constructor(options: GitameshClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.token = options.token ?? null;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async healthz(): Promise<{ status: string }> {
    return this.request("GET", "/healthz", { auth: false });
  }

  async readyz(): Promise<{ status: string }> {
    return this.request("GET", "/readyz", { auth: false });
  }

  async getMetrics(): Promise<string> {
    return this.request("GET", "/metrics");
  }

  async getSchemaStatus(): Promise<{
    current_version: number;
    applied_version: number;
    up_to_date: boolean;
    migrations: Array<{ version: number; name: string; applied_at: string }>;
  }> {
    return this.request("GET", "/v1/schema");
  }

  // --- repositories --------------------------------------------------------

  async registerRepository(input: RegisterRepositoryInput): Promise<RegisterRepositoryResult> {
    const metadata = { ...(input.metadata ?? {}) };
    if (input.repositoryId !== undefined) {
      metadata.local_repository_id = input.repositoryId;
    }
    return this.request("POST", "/v1/repositories", {
      body: {
        namespace_id: input.namespaceId,
        display_name: input.displayName,
        git_common_dir: input.gitCommonDir,
        default_branch: input.defaultBranch,
        metadata,
      },
      idempotencyKey: input.idempotencyKey,
    });
  }

  async listRepositories(): Promise<ListRepositoriesResult> {
    return this.request("GET", "/v1/repositories");
  }

  async getRepository(repositoryId: string): Promise<{ repository: Repository }> {
    return this.request("GET", `/v1/repositories/${encodeURIComponent(repositoryId)}`);
  }

  async checkRepositoryMerge(
    repositoryId: string,
    input: { sourceBranch: string; targetBranch?: string },
  ): Promise<{
    repository_id: string;
    target_branch: string;
    source_branch: string;
    status: "ready" | "conflicted" | "stale";
    changed_paths: string[];
  }> {
    return this.request(
      "POST",
      `/v1/repositories/${encodeURIComponent(repositoryId)}/merge-check`,
      {
        body: {
          source_branch: input.sourceBranch,
          ...(input.targetBranch ? { target_branch: input.targetBranch } : {}),
        },
      },
    );
  }

  // --- agents & runtimes ---------------------------------------------------

  async registerAgent(input: RegisterAgentInput): Promise<RegisterAgentResult> {
    return this.request("POST", "/v1/agents", {
      body: {
        namespace_id: input.namespaceId,
        display_name: input.displayName,
        runtime: input.runtime,
        version: input.version,
        capabilities: input.capabilities,
        ...(input.accessMode ? { access_mode: input.accessMode } : {}),
        metadata: input.metadata,
      },
      idempotencyKey: input.idempotencyKey,
    });
  }

  async listAgents(): Promise<ListAgentsResult> {
    return this.request("GET", "/v1/agents");
  }

  async heartbeatAgent(agentId: string, opts?: { idempotencyKey?: string }): Promise<HeartbeatAgentResult> {
    return this.request("POST", `/v1/agents/${encodeURIComponent(agentId)}/heartbeat`, {
      idempotencyKey: opts?.idempotencyKey,
    });
  }

  async updateAgent(agentId: string, input: UpdateAgentInput): Promise<UpdateAgentResult> {
    const body: Record<string, unknown> = {};
    if (input.displayName !== undefined) body.display_name = input.displayName;
    if (input.capabilities !== undefined) body.capabilities = input.capabilities;
    if (input.accessMode !== undefined) body.access_mode = input.accessMode;
    if (input.status !== undefined) body.status = input.status;
    if (input.metadata !== undefined) body.metadata = input.metadata;
    return this.request("PATCH", `/v1/agents/${encodeURIComponent(agentId)}`, { body });
  }

  async executeAgent(agentId: string, input: ExecuteAgentInput): Promise<ExecuteAgentResult> {
    return this.request("POST", `/v1/agents/${encodeURIComponent(agentId)}/execute`, {
      body: {
        prompt: input.prompt,
        ...(input.cwd ? { cwd: input.cwd } : {}),
        ...(input.repositoryId !== undefined ? { repository_id: input.repositoryId } : {}),
        ...(input.taskId !== undefined ? { task_id: input.taskId } : {}),
        ...(input.replyTo ? { reply_to: input.replyTo } : {}),
        wait: input.wait ?? false,
      },
    });
  }

  async abortAgent(agentId: string, opts?: { reason?: string }): Promise<AbortAgentResult> {
    return this.request("POST", `/v1/agents/${encodeURIComponent(agentId)}/abort`, {
      body: opts?.reason ? { reason: opts.reason } : {},
    });
  }

  async listRuntimes(): Promise<ListRuntimesResult> {
    return this.request("GET", "/v1/runtimes");
  }

  // --- tasks ---------------------------------------------------------------

  async createTask(input: CreateTaskInput): Promise<CreateTaskResult> {
    return this.request("POST", "/v1/tasks", {
      body: {
        repository_id: input.repositoryId,
        workflow_id: input.workflowId,
        parent_task_id: input.parentTaskId,
        title: input.title,
        description: input.description,
        priority: input.priority,
        required_capabilities: input.requiredCapabilities,
        dependencies: input.dependencies,
        join_policy: input.joinPolicy,
        ...(input.quorumCount !== undefined ? { quorum_count: input.quorumCount } : {}),
        base_sha: input.baseSha,
        branch: input.branch,
        deadline_at: input.deadlineAt,
      },
      idempotencyKey: input.idempotencyKey,
    });
  }

  async listTasks(filter?: ListTasksFilter): Promise<ListTasksResult> {
    return this.request("GET", "/v1/tasks", {
      query: {
        repositoryId: filter?.repositoryId,
        status: filter?.status,
        agentId: filter?.agentId,
        unclaimed: filter?.unclaimed ? "true" : undefined,
      },
    });
  }

  async getTask(taskId: string): Promise<GetTaskResult> {
    return this.request("GET", `/v1/tasks/${encodeURIComponent(taskId)}`);
  }

  async checkTaskStaleness(
    taskId: string,
    branch?: string,
  ): Promise<{
    task_id: string;
    base_sha: string | null;
    branch: string;
    stale: boolean;
    reason: string;
  }> {
    return this.request("GET", `/v1/tasks/${encodeURIComponent(taskId)}/staleness`, {
      query: branch ? { branch } : undefined,
    });
  }

  async updateTask(taskId: string, input: UpdateTaskInput): Promise<UpdateTaskResult> {
    const body: Record<string, unknown> = {};
    if (input.title !== undefined) body.title = input.title;
    if (input.description !== undefined) body.description = input.description;
    if (input.priority !== undefined) body.priority = input.priority;
    if (input.branch !== undefined) body.branch = input.branch;
    if (input.baseSha !== undefined) body.base_sha = input.baseSha;
    if (input.dependencies !== undefined) body.dependencies = input.dependencies;
    if (input.quorumCount !== undefined) body.quorum_count = input.quorumCount;
    if (input.deadlineAt !== undefined) body.deadline_at = input.deadlineAt;
    if (input.expectedDependencies !== undefined) body.expected_dependencies = input.expectedDependencies;
    if (input.updatedBy !== undefined) body.updated_by = input.updatedBy;
    return this.request("PATCH", `/v1/tasks/${encodeURIComponent(taskId)}`, { body });
  }

  async sweepOverdueTasks(input?: {
    repositoryId?: string;
    workflowId?: string;
    policy?: "warn_only" | "auto_cancel";
    escalateTo?: string;
    escalateFrom?: string;
    now?: string;
  }): Promise<{
    overdue_task_ids: string[];
    newly_warned_task_ids: string[];
    auto_cancelled_task_ids: string[];
    escalation_message_ids: string[];
  }> {
    return this.request("POST", "/v1/tasks/sweep-overdue", {
      body: {
        ...(input?.repositoryId ? { repository_id: input.repositoryId } : {}),
        ...(input?.workflowId ? { workflow_id: input.workflowId } : {}),
        ...(input?.policy ? { policy: input.policy } : {}),
        ...(input?.escalateTo ? { escalate_to: input.escalateTo } : {}),
        ...(input?.escalateFrom ? { escalate_from: input.escalateFrom } : {}),
        ...(input?.now ? { now: input.now } : {}),
      },
    });
  }

  async requestTaskApproval(
    taskId: string,
    input: {
      attemptId: string;
      fencingToken: number;
      summary: string;
      approverAgentId?: string;
      extendLeaseDurationMs?: number;
      idempotencyKey?: string;
    },
  ): Promise<{ task: Task; attempt: TaskAttempt; replayed: boolean }> {
    return this.request("POST", `/v1/tasks/${encodeURIComponent(taskId)}/request-approval`, {
      body: {
        attempt_id: input.attemptId,
        fencing_token: input.fencingToken,
        summary: input.summary,
        ...(input.approverAgentId ? { approver_agent_id: input.approverAgentId } : {}),
        ...(input.extendLeaseDurationMs !== undefined
          ? { extend_lease_duration_ms: input.extendLeaseDurationMs }
          : {}),
      },
      idempotencyKey: input.idempotencyKey,
    });
  }

  async approveTask(
    taskId: string,
    input: {
      approvedBy: string;
      mode?: "resume" | "complete";
      note?: string;
      result?: Record<string, unknown>;
      idempotencyKey?: string;
    },
  ): Promise<{
    task: Task;
    attempt: TaskAttempt | null;
    fan_in_changed: Task[];
    replayed: boolean;
  }> {
    return this.request("POST", `/v1/tasks/${encodeURIComponent(taskId)}/approve`, {
      body: {
        approved_by: input.approvedBy,
        ...(input.mode ? { mode: input.mode } : {}),
        ...(input.note !== undefined ? { note: input.note } : {}),
        ...(input.result !== undefined ? { result: input.result } : {}),
      },
      idempotencyKey: input.idempotencyKey,
    });
  }

  async rejectTaskApproval(
    taskId: string,
    input: {
      rejectedBy: string;
      reason: string;
      disposition?: "rework" | "requeue" | "cancel";
      idempotencyKey?: string;
    },
  ): Promise<{
    task: Task;
    attempt: TaskAttempt | null;
    fan_in_changed: Task[];
    replayed: boolean;
  }> {
    return this.request("POST", `/v1/tasks/${encodeURIComponent(taskId)}/reject`, {
      body: {
        rejected_by: input.rejectedBy,
        reason: input.reason,
        ...(input.disposition ? { disposition: input.disposition } : {}),
      },
      idempotencyKey: input.idempotencyKey,
    });
  }

  async addTaskNote(taskId: string, input: AddTaskNoteInput): Promise<AddTaskNoteResult> {
    return this.request("POST", `/v1/tasks/${encodeURIComponent(taskId)}/notes`, {
      body: { agent_id: input.agentId, body: input.body },
    });
  }

  async reportTaskProgress(
    taskId: string,
    input: ReportTaskProgressInput,
  ): Promise<ReportTaskProgressResult> {
    return this.request("POST", `/v1/tasks/${encodeURIComponent(taskId)}/progress`, {
      body: {
        attemptId: input.attemptId,
        fencingToken: input.fencingToken,
        summary: input.summary,
        phase: input.phase,
        evidence: input.evidence ?? [],
      },
      idempotencyKey: input.idempotencyKey,
    });
  }

  async listTaskProgress(
    taskId: string,
    query?: { since?: number; limit?: number },
  ): Promise<ListTaskProgressResult> {
    return this.request("GET", `/v1/tasks/${encodeURIComponent(taskId)}/progress`, { query });
  }

  async claimTask(taskId: string, input: ClaimTaskInput): Promise<ClaimTaskResult> {
    return this.request("POST", `/v1/tasks/${encodeURIComponent(taskId)}/claim`, {
      body: {
        agentId: input.agentId,
        workspaceSessionId: input.workspaceSessionId,
        requiredResources: input.requiredResources ?? [],
        ...(input.leaseDurationMs !== undefined ? { leaseDurationMs: input.leaseDurationMs } : {}),
      },
      idempotencyKey: input.idempotencyKey,
    });
  }

  async heartbeatTaskAttempt(
    taskId: string,
    input: HeartbeatTaskAttemptInput,
  ): Promise<HeartbeatTaskAttemptResult> {
    return this.request("POST", `/v1/tasks/${encodeURIComponent(taskId)}/heartbeat`, {
      body: {
        attemptId: input.attemptId,
        fencingToken: input.fencingToken,
        leaseDurationMs: input.leaseDurationMs,
      },
      idempotencyKey: input.idempotencyKey,
    });
  }

  async completeTask(taskId: string, input: CompleteTaskInput): Promise<CompleteTaskResult> {
    return this.request("POST", `/v1/tasks/${encodeURIComponent(taskId)}/complete`, {
      body: {
        attemptId: input.attemptId,
        fencingToken: input.fencingToken,
        result: input.result,
      },
      idempotencyKey: input.idempotencyKey,
    });
  }

  async failTask(taskId: string, input: FailTaskInput): Promise<FailTaskResult> {
    return this.request("POST", `/v1/tasks/${encodeURIComponent(taskId)}/fail`, {
      body: {
        attemptId: input.attemptId,
        fencingToken: input.fencingToken,
        error: input.error,
        ...(input.retryable !== undefined ? { retryable: input.retryable } : {}),
        ...(input.maxAttempts !== undefined ? { maxAttempts: input.maxAttempts } : {}),
      },
      idempotencyKey: input.idempotencyKey,
    });
  }

  async cancelTask(
    taskId: string,
    opts?: { reason?: string; idempotencyKey?: string },
  ): Promise<CancelTaskResult> {
    return this.request("POST", `/v1/tasks/${encodeURIComponent(taskId)}/cancel`, {
      ...(opts?.reason !== undefined ? { body: { reason: opts.reason } } : {}),
      idempotencyKey: opts?.idempotencyKey,
    });
  }

  async runTask(taskId: string, input?: RunTaskInput): Promise<RunTaskResult> {
    return this.request("POST", `/v1/tasks/${encodeURIComponent(taskId)}/run`, {
      body: {
        ...(input?.agentId ? { agent_id: input.agentId } : {}),
        ...(input?.cwd ? { cwd: input.cwd } : {}),
        wait: input?.wait ?? false,
      },
    });
  }

  startHeartbeatLoop(
    taskId: string,
    attemptId: string,
    fencingToken: number,
    intervalMs: number,
    options?: HeartbeatLoopOptions,
  ): HeartbeatLoopHandle {
    return startHeartbeatLoopImpl(
      () =>
        this.heartbeatTaskAttempt(taskId, {
          attemptId,
          fencingToken,
          leaseDurationMs: options?.leaseDurationMs,
          idempotencyKey: options?.idempotencyKey,
        }),
      intervalMs,
      options,
    );
  }

  // --- messages ------------------------------------------------------------

  async sendMessage(input: SendMessageInput): Promise<SendMessageResult> {
    return this.request("POST", "/v1/messages", {
      body: {
        from: input.from,
        to: input.to,
        body: input.body,
        repository_id: input.repositoryId ?? null,
        task_id: input.taskId ?? null,
        ...(input.conversationId !== undefined ? { conversation_id: input.conversationId } : {}),
        ...(input.replyToId !== undefined ? { reply_to_id: input.replyToId } : {}),
        ...(input.sourceRef !== undefined ? { source_ref: input.sourceRef } : {}),
        ...(input.execute ? { execute: true } : {}),
        ...(input.cwd ? { cwd: input.cwd } : {}),
      },
    });
  }

  async listMessages(filter?: ListMessagesFilter): Promise<ListMessagesResult> {
    return this.request("GET", "/v1/messages", {
      query: {
        to: filter?.to,
        from: filter?.from,
        unread: filter?.unread !== undefined ? String(filter.unread) : undefined,
        since: filter?.since,
        repositoryId: filter?.repositoryId,
        taskId: filter?.taskId,
        limit: filter?.limit,
        offset: filter?.offset,
      },
    });
  }

  async *paginateMessages(
    filter?: Omit<ListMessagesFilter, "limit" | "offset"> & { pageSize?: number },
  ): AsyncGenerator<Message, void, undefined> {
    const pageSize = Math.max(1, Math.min(filter?.pageSize ?? 100, 1000));
    const seenIds = new Set<string>();
    let offset = 0;
    while (true) {
      const page = await this.listMessages({
        ...filter,
        limit: pageSize,
        offset,
      });
      for (const msg of page.messages) {
        if (!seenIds.has(msg.message_id)) {
          seenIds.add(msg.message_id);
          yield msg;
        }
      }
      if (page.nextOffset === null || page.nextOffset === undefined || page.messages.length === 0) {
        break;
      }
      offset = page.nextOffset;
    }
  }

  async ackMessage(messageId: string, input: { agentId: string }): Promise<AckMessageResult> {
    return this.request("POST", `/v1/messages/${encodeURIComponent(messageId)}/ack`, {
      body: { agent_id: input.agentId },
    });
  }

  async ackAllMessages(input: AckAllMessagesInput): Promise<AckAllMessagesResult> {
    return this.request("POST", "/v1/messages/ack-all", {
      body: {
        agent_id: input.agentId,
        ...(input.repositoryId ? { repository_id: input.repositoryId } : {}),
        ...(input.taskId ? { task_id: input.taskId } : {}),
      },
    });
  }

  // --- advisory path locks -------------------------------------------------

  async acquireLock(input: AcquireLockInput): Promise<LockResult> {
    return this.request("POST", "/v1/locks", {
      body: {
        agent_id: input.agentId,
        repository_id: input.repositoryId,
        paths: input.paths,
        task_id: input.taskId ?? null,
        ...(input.ttlSeconds !== undefined ? { ttl_seconds: input.ttlSeconds } : {}),
      },
    });
  }

  async listLocks(filter?: ListLocksFilter): Promise<ListLocksResult> {
    return this.request("GET", "/v1/locks", {
      query: { repositoryId: filter?.repositoryId, agentId: filter?.agentId },
    });
  }

  async heartbeatLock(lockId: string, input: HeartbeatLockInput): Promise<LockResult> {
    return this.request("POST", `/v1/locks/${encodeURIComponent(lockId)}/heartbeat`, {
      body: {
        agent_id: input.agentId,
        ...(input.ttlSeconds !== undefined ? { ttl_seconds: input.ttlSeconds } : {}),
      },
    });
  }

  async releaseLock(lockId: string, input: { agentId: string }): Promise<LockResult> {
    return this.request("POST", `/v1/locks/${encodeURIComponent(lockId)}/release`, {
      body: { agent_id: input.agentId },
    });
  }

  // --- claims --------------------------------------------------------------

  async listClaims(filter?: ListClaimsFilter): Promise<ListClaimsResult> {
    return this.request("GET", "/v1/claims", { query: { repositoryId: filter?.repositoryId } });
  }

  async releaseClaim(claimId: string, opts?: { idempotencyKey?: string }): Promise<ReleaseClaimResult> {
    return this.request("POST", `/v1/claims/${encodeURIComponent(claimId)}/release`, {
      idempotencyKey: opts?.idempotencyKey,
    });
  }

  // --- events (HTTP & WebSocket) -------------------------------------------

  async listEvents(filter?: ListEventsFilter): Promise<ListEventsResult> {
    return this.request("GET", "/v1/events", {
      query: {
        since: filter?.since,
        limit: filter?.limit,
        repositoryId: filter?.repositoryId,
      },
    });
  }

  async *paginateEvents(
    filter?: Omit<ListEventsFilter, "limit"> & { pageSize?: number },
  ): AsyncGenerator<ListEventsResult["events"][number], void, undefined> {
    const pageSize = Math.max(1, Math.min(filter?.pageSize ?? 200, 1000));
    let cursor = filter?.since ?? 0;
    while (true) {
      const page = await this.listEvents({
        since: cursor,
        limit: pageSize,
        repositoryId: filter?.repositoryId,
      });
      for (const ev of page.events) {
        yield ev;
      }
      if (page.nextCursor <= cursor) {
        break;
      }
      cursor = page.nextCursor;
    }
  }

  subscribeToEvents(options: SubscribeToEventsOptions): EventSubscription {
    return subscribeToEvents(this.baseUrl, this.token, options);
  }

  // --- tokens (admin) ------------------------------------------------------

  async mintToken(input?: MintTokenInput): Promise<{ token: MintedTokenRecord }> {
    return this.request("POST", "/v1/tokens", {
      body: {
        ...(input?.scopes ? { scopes: input.scopes } : {}),
        ...(input?.namespaces !== undefined ? { namespaces: input.namespaces } : {}),
        ...(input?.expiresAt !== undefined ? { expires_at: input.expiresAt } : {}),
      },
    });
  }

  async listTokens(): Promise<{ tokens: TokenMetadataRecord[] }> {
    return this.request("GET", "/v1/tokens");
  }

  async revokeToken(tokenId: string): Promise<RevokeTokenResult> {
    return this.request("POST", `/v1/tokens/${encodeURIComponent(tokenId)}/revoke`, {
      body: {},
    });
  }

  // --- Catalyst observability, tracing, datasets, evals, prompts, guardrails ---

  async startTrace(
    body: Record<string, unknown>,
    opts?: { idempotencyKey?: string },
  ): Promise<{ trace: import("@gitamesh/protocol").AgentTrace; replayed: boolean }> {
    return this.request("POST", "/v1/traces", { body, idempotencyKey: opts?.idempotencyKey });
  }

  async updateTrace(
    traceId: string,
    body: Record<string, unknown>,
  ): Promise<{ trace: import("@gitamesh/protocol").AgentTrace }> {
    return this.request("PATCH", `/v1/traces/${encodeURIComponent(traceId)}`, { body });
  }

  async getTrace(
    traceId: string,
    query?: { namespaceId?: string },
  ): Promise<{
    trace: import("@gitamesh/protocol").AgentTrace;
    spans: import("@gitamesh/protocol").TraceSpan[];
    analytics: import("@gitamesh/protocol").TraceAnalytics;
  }> {
    return this.request("GET", `/v1/traces/${encodeURIComponent(traceId)}`, { query });
  }

  async exportTraceOtlp(
    traceId: string,
    query?: { namespaceId?: string },
  ): Promise<{ resourceSpans: Array<Record<string, unknown>> }> {
    return this.request("GET", `/v1/traces/${encodeURIComponent(traceId)}/otlp`, { query });
  }

  async importTracesOtlp(
    payload: { resourceSpans: Array<Record<string, unknown>> },
    query?: { namespaceId?: string; repositoryId?: string },
  ): Promise<{
    imported_trace_count: number;
    imported_span_count: number;
    skipped_duplicate_traces: number;
    traces: import("@gitamesh/protocol").AgentTrace[];
    spans: import("@gitamesh/protocol").TraceSpan[];
  }> {
    return this.request("POST", "/v1/traces/otlp", { body: payload, query });
  }

  async listTraces(query?: {
    namespaceId?: string;
    repositoryId?: string;
    agentId?: string;
    taskId?: string;
    status?: string;
    limit?: number;
  }): Promise<{ traces: import("@gitamesh/protocol").AgentTrace[] }> {
    return this.request("GET", "/v1/traces", { query });
  }

  async recordSpan(
    traceId: string,
    body: Record<string, unknown>,
  ): Promise<{ span: import("@gitamesh/protocol").TraceSpan }> {
    return this.request("POST", `/v1/traces/${encodeURIComponent(traceId)}/spans`, { body });
  }

  async updateSpan(
    traceId: string,
    spanId: string,
    body: Record<string, unknown>,
  ): Promise<{ span: import("@gitamesh/protocol").TraceSpan }> {
    return this.request(
      "PATCH",
      `/v1/traces/${encodeURIComponent(traceId)}/spans/${encodeURIComponent(spanId)}`,
      { body },
    );
  }

  async evaluateTrace(
    traceId: string,
    body: Record<string, unknown>,
  ): Promise<{
    metrics: import("@gitamesh/protocol").SpanMetric[];
    trace: import("@gitamesh/protocol").AgentTrace;
    span?: import("@gitamesh/protocol").TraceSpan;
  }> {
    return this.request("POST", `/v1/traces/${encodeURIComponent(traceId)}/evaluate`, { body });
  }

  async createDataset(body: Record<string, unknown>): Promise<{
    dataset: import("@gitamesh/protocol").EvalDataset;
    item_count: number;
    items: import("@gitamesh/protocol").EvalDatasetItem[];
  }> {
    return this.request("POST", "/v1/datasets", { body });
  }

  async listDatasets(query?: {
    namespaceId?: string;
    repositoryId?: string;
  }): Promise<{ datasets: Array<import("@gitamesh/protocol").EvalDataset & { item_count: number }> }> {
    return this.request("GET", "/v1/datasets", { query });
  }

  async getDataset(
    datasetId: string,
    query?: { namespaceId?: string },
  ): Promise<{
    dataset: import("@gitamesh/protocol").EvalDataset;
    items: import("@gitamesh/protocol").EvalDatasetItem[];
  }> {
    return this.request("GET", `/v1/datasets/${encodeURIComponent(datasetId)}`, { query });
  }

  async addDatasetItems(
    datasetId: string,
    body: Record<string, unknown>,
  ): Promise<{
    dataset: import("@gitamesh/protocol").EvalDataset;
    items: import("@gitamesh/protocol").EvalDatasetItem[];
  }> {
    return this.request("POST", `/v1/datasets/${encodeURIComponent(datasetId)}/items`, { body });
  }

  async generateSyntheticData(
    datasetId: string,
    body: Record<string, unknown>,
  ): Promise<{
    dataset: import("@gitamesh/protocol").EvalDataset;
    items: import("@gitamesh/protocol").EvalDatasetItem[];
  }> {
    return this.request("POST", `/v1/datasets/${encodeURIComponent(datasetId)}/synthetic`, { body });
  }

  async ingestTracesIntoDataset(
    datasetId: string,
    body: Record<string, unknown>,
  ): Promise<{
    dataset: import("@gitamesh/protocol").EvalDataset;
    items: import("@gitamesh/protocol").EvalDatasetItem[];
  }> {
    return this.request("POST", `/v1/datasets/${encodeURIComponent(datasetId)}/from-traces`, { body });
  }

  async listEvalMetrics(): Promise<{ metrics: unknown[] }> {
    return this.request("GET", "/v1/evals/metrics");
  }

  async scoreSample(body: Record<string, unknown>): Promise<{
    overall_passed: boolean;
    scores: import("@gitamesh/protocol").SpanMetric[];
  }> {
    return this.request("POST", "/v1/evals/score", { body });
  }

  async runExperiment(body: Record<string, unknown>): Promise<{
    experiment: import("@gitamesh/protocol").EvalExperiment;
    results: import("@gitamesh/protocol").EvalItemResult[];
  }> {
    return this.request("POST", "/v1/evals/experiments", { body });
  }

  async listExperiments(query?: {
    namespaceId?: string;
    repositoryId?: string;
    datasetId?: string;
  }): Promise<{ experiments: import("@gitamesh/protocol").EvalExperiment[] }> {
    return this.request("GET", "/v1/evals/experiments", { query });
  }

  async getExperiment(
    experimentId: string,
    query?: { namespaceId?: string },
  ): Promise<{
    experiment: import("@gitamesh/protocol").EvalExperiment;
    results: import("@gitamesh/protocol").EvalItemResult[];
  }> {
    return this.request("GET", `/v1/evals/experiments/${encodeURIComponent(experimentId)}`, { query });
  }

  async appendExperimentMetrics(
    experimentId: string,
    body?: Record<string, unknown>,
  ): Promise<{
    experiment: import("@gitamesh/protocol").EvalExperiment;
    results: import("@gitamesh/protocol").EvalItemResult[];
    newlyEvaluatedCount: number;
  }> {
    return this.request("POST", `/v1/evals/experiments/${encodeURIComponent(experimentId)}/append`, {
      body: body ?? {},
    });
  }

  async runEvalBenchmark(input?: {
    namespaceId?: string;
    repositoryId?: string | null;
    agentId?: string | null;
    suiteName?: string;
  }): Promise<{
    benchmark: {
      suite_name: string;
      namespace_id: string;
      repository_id: string | null;
      overall_passed: boolean;
      prompt: { prompt_id: string; name: string; version: string; compiled_preview: string };
      guardrails: {
        active_rule_ids: string[];
        benign_check: { passed: boolean; blocked: boolean; action: string };
        adversarial_check: { passed: boolean; blocked: boolean; action: string };
      };
      trace_and_otlp: {
        trace_id: string;
        span_count: number;
        otlp_span_count: number;
        reimported_skipped_count: number;
      };
      evaluation: {
        dataset_id: string;
        experiment_id: string;
        evaluated_items: number;
        pass_rate: number;
      };
      redteam: {
        run_id: string;
        total_cases: number;
        passed_cases: number;
        pass_rate: number;
      };
    };
  }> {
    return this.request("POST", "/v1/evals/benchmark", {
      body: {
        ...(input?.namespaceId ? { namespace_id: input.namespaceId } : {}),
        ...(input?.repositoryId !== undefined ? { repository_id: input.repositoryId } : {}),
        ...(input?.agentId !== undefined ? { agent_id: input.agentId } : {}),
        ...(input?.suiteName ? { suite_name: input.suiteName } : {}),
      },
    });
  }

  async savePrompt(body: Record<string, unknown>): Promise<{
    prompt: import("@gitamesh/protocol").PromptTemplate;
  }> {
    return this.request("POST", "/v1/prompts", { body });
  }

  async listPrompts(query?: {
    namespaceId?: string;
    repositoryId?: string;
    name?: string;
  }): Promise<{ prompts: import("@gitamesh/protocol").PromptTemplate[] }> {
    return this.request("GET", "/v1/prompts", { query });
  }

  async compilePrompt(body: Record<string, unknown>): Promise<{
    prompt: import("@gitamesh/protocol").PromptTemplate;
    compiled: string;
    messages: Array<{ role: "system" | "user"; content: string }>;
    missing_variables: string[];
  }> {
    return this.request("POST", "/v1/prompts/compile", { body });
  }

  async createGuardrail(body: Record<string, unknown>): Promise<{
    guardrail: import("@gitamesh/protocol").GuardrailRule;
  }> {
    return this.request("POST", "/v1/guardrails", { body });
  }

  async listGuardrails(query?: {
    namespaceId?: string;
    repositoryId?: string;
    stage?: string;
    enabledOnly?: boolean;
  }): Promise<{ guardrails: import("@gitamesh/protocol").GuardrailRule[] }> {
    return this.request("GET", "/v1/guardrails", {
      query: {
        namespaceId: query?.namespaceId,
        repositoryId: query?.repositoryId,
        stage: query?.stage,
        enabledOnly: query?.enabledOnly ? "true" : undefined,
      },
    });
  }

  async checkGuardrails(
    body: Record<string, unknown>,
  ): Promise<
    import("@gitamesh/protocol").GuardrailEvaluationResult & {
      pushgate_escalation?: {
        escalated: boolean;
        request: import("@gitamesh/protocol").PushgatePendingRequest | null;
        audit: import("@gitamesh/protocol").PushgateAuditEntry | null;
      };
    }
  > {
    return this.request("POST", "/v1/guardrails/evaluate", { body });
  }

  async listRedTeamDetectors(): Promise<{ detectors: unknown[] }> {
    return this.request("GET", "/v1/redteam/detectors");
  }

  async runRedTeam(body: Record<string, unknown>): Promise<{
    run: import("@gitamesh/protocol").RedTeamRun;
  }> {
    return this.request("POST", "/v1/redteam/runs", { body });
  }

  async listRedTeamRuns(query?: {
    namespaceId?: string;
    repositoryId?: string;
    agentId?: string;
  }): Promise<{ runs: import("@gitamesh/protocol").RedTeamRun[] }> {
    return this.request("GET", "/v1/redteam/runs", { query });
  }

  async getRedTeamRun(
    runId: string,
    query?: { namespaceId?: string },
  ): Promise<{ run: import("@gitamesh/protocol").RedTeamRun }> {
    return this.request("GET", `/v1/redteam/runs/${encodeURIComponent(runId)}`, { query });
  }

  // --- workflows, worktrees, workspace sessions & integrations -------------

  async createWorkflow(input: {
    workflowId?: string;
    repositoryId: string;
    name: string;
    version?: string;
    status?: string;
    correlationId?: string | null;
    idempotencyKey?: string;
  }): Promise<{ workflow: import("@gitamesh/protocol").Workflow; replayed: boolean }> {
    return this.request("POST", "/v1/workflows", {
      body: {
        ...(input.workflowId ? { workflow_id: input.workflowId } : {}),
        repository_id: input.repositoryId,
        name: input.name,
        ...(input.version ? { version: input.version } : {}),
        ...(input.status ? { status: input.status } : {}),
        ...(input.correlationId !== undefined ? { correlation_id: input.correlationId } : {}),
      },
      idempotencyKey: input.idempotencyKey,
    });
  }

  async listWorkflows(filter?: {
    repositoryId?: string;
    status?: string;
  }): Promise<{ workflows: Array<import("@gitamesh/protocol").Workflow & { task_counts?: Record<string, number> }> }> {
    return this.request("GET", "/v1/workflows", { query: filter });
  }

  async getWorkflow(workflowId: string): Promise<{
    workflow: import("@gitamesh/protocol").Workflow;
    tasks: Task[];
  }> {
    return this.request("GET", `/v1/workflows/${encodeURIComponent(workflowId)}`);
  }

  async updateWorkflow(
    workflowId: string,
    input: {
      name?: string;
      version?: string;
      status?: string;
      completedAt?: string | null;
    },
  ): Promise<{ workflow: import("@gitamesh/protocol").Workflow }> {
    const body: Record<string, unknown> = {};
    if (input.name !== undefined) body.name = input.name;
    if (input.version !== undefined) body.version = input.version;
    if (input.status !== undefined) body.status = input.status;
    if (input.completedAt !== undefined) body.completed_at = input.completedAt;
    return this.request("PATCH", `/v1/workflows/${encodeURIComponent(workflowId)}`, { body });
  }

  async syncRepositoryWorktrees(repositoryId: string): Promise<{
    worktrees: import("@gitamesh/protocol").Worktree[];
  }> {
    return this.request(
      "POST",
      `/v1/repositories/${encodeURIComponent(repositoryId)}/worktrees/sync`,
    );
  }

  async listWorktrees(repositoryId?: string): Promise<{
    worktrees: import("@gitamesh/protocol").Worktree[];
  }> {
    return this.request("GET", "/v1/worktrees", {
      query: repositoryId ? { repositoryId } : undefined,
    });
  }

  async createWorkspaceSession(input: {
    workspaceSessionId?: string;
    repositoryId: string;
    worktreeId: string;
    agentId: string;
    headSha: string;
    branch?: string | null;
    status?: string;
  }): Promise<{ session: import("@gitamesh/protocol").WorkspaceSession }> {
    return this.request("POST", "/v1/workspace-sessions", {
      body: {
        ...(input.workspaceSessionId ? { workspace_session_id: input.workspaceSessionId } : {}),
        repository_id: input.repositoryId,
        worktree_id: input.worktreeId,
        agent_id: input.agentId,
        head_sha: input.headSha,
        branch: input.branch ?? null,
        ...(input.status ? { status: input.status } : {}),
      },
    });
  }

  async listWorkspaceSessions(filter?: {
    repositoryId?: string;
    agentId?: string;
    status?: string;
  }): Promise<{ sessions: import("@gitamesh/protocol").WorkspaceSession[] }> {
    return this.request("GET", "/v1/workspace-sessions", { query: filter });
  }

  async updateWorkspaceSession(
    sessionId: string,
    input: {
      worktreeId?: string;
      headSha?: string;
      branch?: string | null;
      status?: string;
      endedAt?: string | null;
    },
  ): Promise<{ session: import("@gitamesh/protocol").WorkspaceSession }> {
    const body: Record<string, unknown> = {};
    if (input.worktreeId !== undefined) body.worktree_id = input.worktreeId;
    if (input.headSha !== undefined) body.head_sha = input.headSha;
    if (input.branch !== undefined) body.branch = input.branch;
    if (input.status !== undefined) body.status = input.status;
    if (input.endedAt !== undefined) body.ended_at = input.endedAt;
    return this.request("PATCH", `/v1/workspace-sessions/${encodeURIComponent(sessionId)}`, {
      body,
    });
  }

  async enqueueIntegration(input: {
    repositoryId: string;
    taskId: string;
    sourceBranch?: string;
    targetBranch?: string;
    notes?: string;
    changedPaths?: string[];
    idempotencyKey?: string;
  }): Promise<{
    candidate: import("@gitamesh/protocol").IntegrationCandidate;
    replayed: boolean;
  }> {
    return this.request("POST", "/v1/integrations", {
      body: {
        repository_id: input.repositoryId,
        task_id: input.taskId,
        ...(input.sourceBranch ? { source_branch: input.sourceBranch } : {}),
        ...(input.targetBranch ? { target_branch: input.targetBranch } : {}),
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
        ...(input.changedPaths ? { changed_paths: input.changedPaths } : {}),
      },
      idempotencyKey: input.idempotencyKey,
    });
  }

  async listIntegrations(filter?: {
    repositoryId?: string;
    status?: string;
    taskId?: string;
  }): Promise<{ candidates: import("@gitamesh/protocol").IntegrationCandidate[] }> {
    return this.request("GET", "/v1/integrations", { query: filter });
  }

  async getIntegration(integrationId: string): Promise<{
    candidate: import("@gitamesh/protocol").IntegrationCandidate;
  }> {
    return this.request("GET", `/v1/integrations/${encodeURIComponent(integrationId)}`);
  }

  async claimIntegration(
    integrationId: string,
    agentId: string,
  ): Promise<{ candidate: import("@gitamesh/protocol").IntegrationCandidate }> {
    return this.request("POST", `/v1/integrations/${encodeURIComponent(integrationId)}/claim`, {
      body: { agent_id: agentId },
    });
  }

  async verifyIntegration(
    integrationId: string,
    input?: {
      outcome?: "ready" | "conflicted" | "stale" | "failed";
      changedPaths?: string[];
      conflictReason?: string | null;
    },
  ): Promise<{ candidate: import("@gitamesh/protocol").IntegrationCandidate }> {
    return this.request("POST", `/v1/integrations/${encodeURIComponent(integrationId)}/verify`, {
      body: {
        ...(input?.outcome ? { outcome: input.outcome } : {}),
        ...(input?.changedPaths ? { changed_paths: input.changedPaths } : {}),
        ...(input?.conflictReason !== undefined ? { conflict_reason: input.conflictReason } : {}),
      },
    });
  }

  async resolveIntegration(
    integrationId: string,
    input: {
      resolution: "integrated" | "rejected" | "queued";
      reason?: string;
    },
  ): Promise<{
    candidate: import("@gitamesh/protocol").IntegrationCandidate;
    invalidated_ids: string[];
  }> {
    return this.request("POST", `/v1/integrations/${encodeURIComponent(integrationId)}/resolve`, {
      body: {
        resolution: input.resolution,
        ...(input.reason ? { reason: input.reason } : {}),
      },
    });
  }

  // --- async orchestration & multi-device mesh -----------------------------

  async dispatchSubtasks(
    parentTaskId: string,
    input: {
      subtasks: Array<{
        title: string;
        description?: string;
        priority?: number;
        requiredCapabilities?: string[];
        branch?: string | null;
        baseSha?: string | null;
      }>;
      workflowId?: string;
      deadlineAt?: string | null;
      idempotencyKey?: string;
    },
  ): Promise<{
    parent: Task;
    subtasks: Task[];
    replayed: boolean;
  }> {
    return this.request("POST", `/v1/tasks/${encodeURIComponent(parentTaskId)}/dispatch`, {
      body: {
        subtasks: input.subtasks.map((s) => ({
          title: s.title,
          ...(s.description !== undefined ? { description: s.description } : {}),
          ...(s.priority !== undefined ? { priority: s.priority } : {}),
          ...(s.requiredCapabilities !== undefined
            ? { required_capabilities: s.requiredCapabilities }
            : {}),
          ...(s.branch !== undefined ? { branch: s.branch } : {}),
          ...(s.baseSha !== undefined ? { base_sha: s.baseSha } : {}),
        })),
        ...(input.workflowId ? { workflow_id: input.workflowId } : {}),
        ...(input.deadlineAt !== undefined ? { deadline_at: input.deadlineAt } : {}),
      },
      idempotencyKey: input.idempotencyKey,
    });
  }

  async getSubtaskResults(parentTaskId: string): Promise<{
    parent_task_id: string;
    total: number;
    settled: number;
    succeeded: number;
    failed: number;
    cancelled: number;
    overdue: number;
    all_settled: boolean;
    outcome: "empty" | "running" | "succeeded" | "partial" | "failed" | "cancelled";
    subtasks: Array<{
      task_id: string;
      title: string;
      status: string;
      settled: boolean;
      overdue: boolean;
      result: Record<string, unknown> | null;
      error: string | null;
    }>;
  }> {
    return this.request("GET", `/v1/tasks/${encodeURIComponent(parentTaskId)}/subtasks`);
  }

  async waitForSubtasks(
    parentTaskId: string,
    input?: {
      until?: "all" | "any";
      failFast?: boolean;
      timeoutMs?: number;
    },
  ): Promise<{
    woke: "all_settled" | "any_succeeded" | "failure" | "no_subtasks" | "timeout";
    waited_ms: number;
    summary: Record<string, unknown>;
  }> {
    return this.request("POST", `/v1/tasks/${encodeURIComponent(parentTaskId)}/wait`, {
      body: {
        ...(input?.until ? { until: input.until } : {}),
        ...(input?.failFast !== undefined ? { fail_fast: input.failFast } : {}),
        ...(input?.timeoutMs !== undefined ? { timeout_ms: input.timeoutMs } : {}),
      },
    });
  }

  async cancelSubtasks(parentTaskId: string): Promise<{
    cancelled: Task[];
    summary: Record<string, unknown>;
  }> {
    return this.request("POST", `/v1/tasks/${encodeURIComponent(parentTaskId)}/cancel-subtasks`, {
      body: {},
    });
  }

  async registerDevice(input: {
    hostname: string;
    displayName: string;
    agentId: string;
    namespaceId?: string;
    capabilities?: string[];
    metadata?: Record<string, unknown>;
    idempotencyKey?: string;
  }): Promise<import("@gitamesh/protocol").Device> {
    return this.request("POST", "/v1/devices", {
      body: {
        hostname: input.hostname,
        display_name: input.displayName,
        agent_id: input.agentId,
        ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
        ...(input.capabilities ? { capabilities: input.capabilities } : {}),
        ...(input.metadata ? { metadata: input.metadata } : {}),
      },
      idempotencyKey: input.idempotencyKey,
    });
  }

  async listDevices(filter?: {
    capability?: string;
    namespaceId?: string;
    status?: string;
  }): Promise<{ devices: import("@gitamesh/protocol").Device[] }> {
    return this.request("GET", "/v1/devices", { query: filter });
  }

  async getDevice(deviceId: string): Promise<import("@gitamesh/protocol").Device> {
    return this.request("GET", `/v1/devices/${encodeURIComponent(deviceId)}`);
  }

  async heartbeatDevice(deviceId: string): Promise<import("@gitamesh/protocol").Device> {
    return this.request("POST", `/v1/devices/${encodeURIComponent(deviceId)}/heartbeat`, {
      body: {},
    });
  }

  async updateDevice(
    deviceId: string,
    input: {
      displayName?: string;
      capabilities?: string[];
      status?: import("@gitamesh/protocol").DeviceState;
      metadata?: Record<string, unknown>;
    },
  ): Promise<import("@gitamesh/protocol").Device> {
    const body: Record<string, unknown> = {};
    if (input.displayName !== undefined) body.display_name = input.displayName;
    if (input.capabilities !== undefined) body.capabilities = input.capabilities;
    if (input.status !== undefined) body.status = input.status;
    if (input.metadata !== undefined) body.metadata = input.metadata;
    return this.request("PATCH", `/v1/devices/${encodeURIComponent(deviceId)}`, { body });
  }

  // --- conversation & coordination graph analytics -------------------------

  async redactMessage(
    messageId: string,
    reason?: string,
  ): Promise<{ message_id: string; redacted: boolean }> {
    return this.request("POST", `/v1/messages/${encodeURIComponent(messageId)}/redact`, {
      body: reason ? { reason } : {},
    });
  }

  async getAnalyticsFreshness(): Promise<{
    freshness: import("@gitamesh/protocol").GraphFreshness;
  }> {
    return this.request("GET", "/v1/analytics/freshness");
  }

  async projectAnalyticsGraph(opts?: { rebuild?: boolean }): Promise<Record<string, unknown>> {
    return this.request("POST", "/v1/analytics/project", {
      body: opts?.rebuild !== undefined ? { rebuild: opts.rebuild } : {},
    });
  }

  async ingestConversationMessages(
    messages: Array<{
      sourceRef: string;
      from: string;
      to: string;
      body: string;
      createdAt?: string;
      repositoryId?: string | null;
      taskId?: string | null;
      conversationId?: string | null;
      replyToId?: string | null;
      sourceKind?: "native" | "imported";
    }>,
  ): Promise<{
    ingested_count: number;
    skipped_duplicate_count: number;
    messages: Message[];
  }> {
    return this.request("POST", "/v1/analytics/ingest", {
      body: {
        messages: messages.map((m) => ({
          source_ref: m.sourceRef,
          from: m.from,
          to: m.to,
          body: m.body,
          ...(m.createdAt ? { created_at: m.createdAt } : {}),
          ...(m.repositoryId !== undefined ? { repository_id: m.repositoryId } : {}),
          ...(m.taskId !== undefined ? { task_id: m.taskId } : {}),
          ...(m.conversationId !== undefined ? { conversation_id: m.conversationId } : {}),
          ...(m.replyToId !== undefined ? { reply_to_id: m.replyToId } : {}),
          source_kind: m.sourceKind ?? "imported",
        })),
      },
    });
  }

  async getAnalyticsSummary(filter?: {
    namespaceId?: string;
    repositoryId?: string;
    since?: string;
    until?: string;
  }): Promise<Record<string, unknown>> {
    return this.request("GET", "/v1/analytics/summary", { query: filter });
  }

  async getAnalyticsGraph(filter?: {
    namespaceId?: string;
    repositoryId?: string;
    since?: string;
    until?: string;
    rootNodeId?: string;
    maxDepth?: number;
    limit?: number;
  }): Promise<{
    freshness: import("@gitamesh/protocol").GraphFreshness;
    window: Record<string, unknown>;
    nodes: import("@gitamesh/protocol").GraphNode[];
    edges: import("@gitamesh/protocol").GraphEdge[];
  }> {
    return this.request("GET", "/v1/analytics/graph", { query: filter });
  }

  async getAnalyticsPatterns(filter?: {
    namespaceId?: string;
    repositoryId?: string;
    since?: string;
    until?: string;
  }): Promise<Record<string, unknown>> {
    return this.request("GET", "/v1/analytics/patterns", { query: filter });
  }

  // --- webhooks ------------------------------------------------------------

  async createWebhook(input: {
    url: string;
    namespaceId?: string;
    repositoryId?: string | null;
    secret?: string;
    eventTypes?: string[];
    enabled?: boolean;
    description?: string;
    maxAttempts?: number;
  }): Promise<{
    webhook: Omit<import("@gitamesh/protocol").WebhookSubscription, "secret"> & { has_secret: boolean };
    signing_secret: string;
  }> {
    return this.request("POST", "/v1/webhooks", {
      body: {
        url: input.url,
        ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
        ...(input.repositoryId !== undefined ? { repository_id: input.repositoryId } : {}),
        ...(input.secret ? { secret: input.secret } : {}),
        ...(input.eventTypes ? { event_types: input.eventTypes } : {}),
        ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.maxAttempts !== undefined ? { max_attempts: input.maxAttempts } : {}),
      },
    });
  }

  async listWebhooks(filter?: {
    namespaceId?: string;
    repositoryId?: string;
    enabledOnly?: boolean;
  }): Promise<{
    webhooks: Array<Omit<import("@gitamesh/protocol").WebhookSubscription, "secret"> & { has_secret: boolean }>;
  }> {
    return this.request("GET", "/v1/webhooks", {
      query: {
        namespaceId: filter?.namespaceId,
        repositoryId: filter?.repositoryId,
        enabledOnly: filter?.enabledOnly === undefined ? undefined : String(filter.enabledOnly),
      },
    });
  }

  async getWebhook(
    webhookId: string,
    filter?: { status?: string; limit?: number },
  ): Promise<{
    webhook: Omit<import("@gitamesh/protocol").WebhookSubscription, "secret"> & { has_secret: boolean };
    deliveries: import("@gitamesh/protocol").WebhookDelivery[];
  }> {
    return this.request("GET", `/v1/webhooks/${encodeURIComponent(webhookId)}`, { query: filter });
  }

  async updateWebhook(
    webhookId: string,
    input: {
      url?: string;
      eventTypes?: string[];
      enabled?: boolean;
      description?: string;
      maxAttempts?: number;
      rotateSecret?: boolean;
    },
  ): Promise<{
    webhook: Omit<import("@gitamesh/protocol").WebhookSubscription, "secret"> & { has_secret: boolean };
    signing_secret?: string;
  }> {
    return this.request("PATCH", `/v1/webhooks/${encodeURIComponent(webhookId)}`, {
      body: {
        ...(input.url !== undefined ? { url: input.url } : {}),
        ...(input.eventTypes !== undefined ? { event_types: input.eventTypes } : {}),
        ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.maxAttempts !== undefined ? { max_attempts: input.maxAttempts } : {}),
        ...(input.rotateSecret !== undefined ? { rotate_secret: input.rotateSecret } : {}),
      },
    });
  }

  async deleteWebhook(webhookId: string): Promise<{ webhook_id: string; deleted: boolean }> {
    return this.request("DELETE", `/v1/webhooks/${encodeURIComponent(webhookId)}`);
  }

  async testWebhook(webhookId: string): Promise<{
    delivery: import("@gitamesh/protocol").WebhookDelivery;
  }> {
    return this.request("POST", `/v1/webhooks/${encodeURIComponent(webhookId)}/test`, { body: {} });
  }

  async dispatchWebhooks(): Promise<{
    enqueued: number;
    attempted: number;
    delivered: number;
    retrying: number;
    dead_letter: number;
  }> {
    return this.request("POST", "/v1/webhooks/dispatch", { body: {} });
  }

  // --- admin maintenance & snapshot ----------------------------------------

  async getAdminIntegrity(): Promise<{
    healthy: boolean;
    checked_at: string;
    schema: { current_version: number; applied_version: number; up_to_date: boolean };
    counts: Record<string, number>;
    violations: Array<{ code: string; entity_id: string; detail: string }>;
  }> {
    return this.request("GET", "/v1/admin/integrity");
  }

  async compactStorage(
    input: {
      retainEventsDays?: number;
      retainEventsBeforeIso?: string;
      retainWebhookDeliveriesDays?: number;
      retainWebhookDeliveriesBeforeIso?: string;
      retainIdempotencyDays?: number;
      retainIdempotencyBeforeIso?: string;
      retainReleasedLocksDays?: number;
      retainReleasedLocksBeforeIso?: string;
      dryRun?: boolean;
      now?: string;
    } = {},
  ): Promise<{
    compacted_at: string;
    dry_run: boolean;
    safe_max_event_cursor: number | null;
    protected_task_count: number;
    pruned_events: number;
    pruned_webhook_deliveries: number;
    pruned_idempotency_keys: number;
    pruned_released_locks: number;
  }> {
    const body: Record<string, unknown> = {};
    if (input.retainEventsDays !== undefined) body.retain_events_days = input.retainEventsDays;
    if (input.retainEventsBeforeIso !== undefined)
      body.retain_events_before_iso = input.retainEventsBeforeIso;
    if (input.retainWebhookDeliveriesDays !== undefined)
      body.retain_webhook_deliveries_days = input.retainWebhookDeliveriesDays;
    if (input.retainWebhookDeliveriesBeforeIso !== undefined)
      body.retain_webhook_deliveries_before_iso = input.retainWebhookDeliveriesBeforeIso;
    if (input.retainIdempotencyDays !== undefined)
      body.retain_idempotency_days = input.retainIdempotencyDays;
    if (input.retainIdempotencyBeforeIso !== undefined)
      body.retain_idempotency_before_iso = input.retainIdempotencyBeforeIso;
    if (input.retainReleasedLocksDays !== undefined)
      body.retain_released_locks_days = input.retainReleasedLocksDays;
    if (input.retainReleasedLocksBeforeIso !== undefined)
      body.retain_released_locks_before_iso = input.retainReleasedLocksBeforeIso;
    if (input.dryRun !== undefined) body.dry_run = input.dryRun;
    if (input.now !== undefined) body.now = input.now;
    return this.request("POST", "/v1/admin/compact", { body });
  }

  async exportAdminSnapshot(query?: { namespaceId?: string }): Promise<{
    format: "gitamesh-portable-snapshot-v1";
    schema_version: number;
    exported_at: string;
    namespace_filter: string | null;
    migrations: unknown[];
    repositories: import("@gitamesh/protocol").Repository[];
    agents: import("@gitamesh/protocol").Agent[];
    devices: import("@gitamesh/protocol").Device[];
    workflows: import("@gitamesh/protocol").Workflow[];
    tasks: import("@gitamesh/protocol").Task[];
    unreleased_locks: import("@gitamesh/protocol").PathLock[];
    webhooks: Array<
      Omit<import("@gitamesh/protocol").WebhookSubscription, "secret"> & { has_secret: boolean }
    >;
    prompts: import("@gitamesh/protocol").PromptTemplate[];
    guardrails: import("@gitamesh/protocol").GuardrailRule[];
    datasets: import("@gitamesh/protocol").EvalDataset[];
    experiments: import("@gitamesh/protocol").EvalExperiment[];
  }> {
    return this.request("GET", "/v1/admin/snapshot", { query });
  }

  async getOpenApiSpec(): Promise<{
    openapi: string;
    info: { title: string; version: string; summary?: string; description?: string };
    paths: Record<string, Record<string, unknown>>;
    components: {
      securitySchemes: Record<string, unknown>;
      schemas: Record<string, unknown>;
    };
  }> {
    return this.request("GET", "/openapi.json", { auth: false });
  }

  async instantiateWorkflow(input: {
    repositoryId: string;
    name: string;
    workflowId?: string;
    version?: string;
    correlationId?: string | null;
    steps: Array<{
      key: string;
      title: string;
      description?: string;
      priority?: number;
      requiredCapabilities?: string[];
      dependsOnKeys?: string[];
      joinPolicy?: JoinPolicy;
      quorumCount?: number | null;
      branch?: string | null;
      baseSha?: string | null;
      deadlineOffsetMs?: number | null;
    }>;
    idempotencyKey?: string;
  }): Promise<{
    workflow: import("@gitamesh/protocol").Workflow;
    tasks: Task[];
    step_task_ids: Record<string, string>;
    topological_order: string[];
    replayed: boolean;
  }> {
    return this.request("POST", "/v1/workflows/instantiate", {
      body: {
        repository_id: input.repositoryId,
        name: input.name,
        ...(input.workflowId ? { workflow_id: input.workflowId } : {}),
        ...(input.version ? { version: input.version } : {}),
        ...(input.correlationId !== undefined ? { correlation_id: input.correlationId } : {}),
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
          ...(s.deadlineOffsetMs !== undefined
            ? { deadline_offset_ms: s.deadlineOffsetMs }
            : {}),
        })),
      },
      idempotencyKey: input.idempotencyKey,
    });
  }

  async planTaskAssignments(
    input: {
      repositoryId?: string;
      workflowId?: string;
      maxConcurrentPerAgent?: number;
      limit?: number;
      leaseDurationMs?: number;
      dryRun?: boolean;
      idempotencyKey?: string;
    } = {},
  ): Promise<{
    planned_at: string;
    dry_run: boolean;
    max_concurrent_per_agent: number;
    assignments: Array<{
      task_id: string;
      task_title: string;
      repository_id: string;
      workflow_id: string;
      priority: number;
      required_capabilities: string[];
      agent_id: string;
      agent_display_name: string;
      agent_runtime: string;
      effective_capabilities: string[];
      agent_load_before: number;
      agent_load_after: number;
      applied: boolean;
      attempt_id: string | null;
      fencing_token: number | null;
    }>;
    unassigned: Array<{
      task_id: string;
      task_title: string;
      repository_id: string;
      priority: number;
      reason: string;
      missing_capabilities?: string[];
    }>;
    replayed: boolean;
  }> {
    return this.request("POST", "/v1/tasks/plan-assignments", {
      body: {
        ...(input.repositoryId ? { repository_id: input.repositoryId } : {}),
        ...(input.workflowId ? { workflow_id: input.workflowId } : {}),
        ...(input.maxConcurrentPerAgent !== undefined
          ? { max_concurrent_per_agent: input.maxConcurrentPerAgent }
          : {}),
        ...(input.limit !== undefined ? { limit: input.limit } : {}),
        ...(input.leaseDurationMs !== undefined
          ? { lease_duration_ms: input.leaseDurationMs }
          : {}),
        dry_run: input.dryRun ?? true,
      },
      idempotencyKey: input.idempotencyKey,
    });
  }

  async compareExperiments(query: {
    baselineId: string;
    candidateId: string;
    namespaceId?: string;
    tolerance?: number;
  }): Promise<{
    compared_at: string;
    baseline: Record<string, unknown>;
    candidate: Record<string, unknown>;
    same_dataset: boolean;
    pass_rate_delta: number;
    shared_item_count: number;
    newly_regressed_item_ids: string[];
    newly_fixed_item_ids: string[];
    unchanged_passed_count: number;
    unchanged_failed_count: number;
    metric_deltas: Array<{
      column_name: string;
      metric_name: string;
      baseline_mean: number | null;
      candidate_mean: number | null;
      mean_delta: number | null;
      baseline_pass_rate: number | null;
      candidate_pass_rate: number | null;
      pass_rate_delta: number | null;
      baseline_p95: number | null;
      candidate_p95: number | null;
      p95_delta: number | null;
    }>;
    verdict: "improved" | "regressed" | "neutral";
  }> {
    return this.request("GET", "/v1/evals/experiments/compare", { query });
  }

  async getTraceBudget(query?: {
    namespaceId?: string;
    repositoryId?: string;
    agentId?: string;
    taskId?: string;
    since?: string;
    maxTotalTokens?: number;
    maxTotalCostUsd?: number;
    maxSingleTraceTokens?: number;
    maxSingleTraceCostUsd?: number;
    maxSingleTraceDurationMs?: number;
  }): Promise<{
    evaluated_at: string;
    within_budget: boolean;
    trace_count: number;
    totals: {
      prompt_tokens: number;
      completion_tokens: number;
      total_tokens: number;
      total_cost_usd: number;
      max_duration_ms: number;
    };
    breaches: Array<{
      kind: string;
      trace_id: string | null;
      actual: number;
      limit: number;
      detail: string;
    }>;
  }> {
    return this.request("GET", "/v1/traces/budget", { query });
  }

  async getWorkflowDag(workflowId: string): Promise<{
    workflow: import("@gitamesh/protocol").Workflow;
    analyzed_at: string;
    all_settled: boolean;
    completion_percent: number;
    max_depth: number;
    counts: Record<string, number>;
    levels: Array<{ depth: number; task_ids: string[] }>;
    remaining_critical_path: string[];
    bottleneck_tasks: Array<{
      task_id: string;
      title: string;
      status: string;
      transitive_dependents_count: number;
      priority: number;
    }>;
    nodes: Array<{
      task_id: string;
      title: string;
      status: string;
      priority: number;
      depth: number;
      dependencies: string[];
      dependents: string[];
      join_policy: JoinPolicy;
      quorum_count: number | null;
      ready: boolean;
      waiting_on_ids: string[];
      owner_agent_id: string | null;
      overdue: boolean;
    }>;
  }> {
    return this.request("GET", `/v1/workflows/${encodeURIComponent(workflowId)}/dag`);
  }

  async restoreAdminSnapshot(input: {
    snapshot: Record<string, unknown>;
    dryRun?: boolean;
  }): Promise<{
    restored_at: string;
    dry_run: boolean;
    source_schema_version: number;
    counts: Record<string, number>;
    integrity_healthy: boolean;
  }> {
    return this.request("POST", "/v1/admin/restore", {
      body: {
        snapshot: input.snapshot,
        dry_run: input.dryRun ?? false,
      },
    });
  }

  async checkLockConflicts(input: {
    repositoryId: string;
    paths: string[];
    agentId?: string;
  }): Promise<{
    conflict: boolean;
    canonical_paths: string[];
    conflicting_locks: Array<{
      lock_id: string;
      repository_id: string;
      agent_id: string;
      holder_display_name: string;
      task_id: string | null;
      paths: string[];
      expires_at: string;
      requested_path: string;
      conflicting_path: string;
      overlapping_pairs: Array<{ requested_path: string; held_path: string }>;
    }>;
  }> {
    return this.request("POST", "/v1/locks/check", {
      body: {
        repository_id: input.repositoryId,
        paths: input.paths,
        agent_id: input.agentId,
      },
    });
  }

  async forceReleaseLock(
    lockId: string,
    input?: { reason?: string },
  ): Promise<{ lock: PathLockView; reason: string | null }> {
    return this.request("POST", `/v1/locks/${encodeURIComponent(lockId)}/force-release`, {
      body: input?.reason ? { reason: input.reason } : {},
    });
  }

  async getAgentDigest(
    agentId: string,
    query?: { repositoryId?: string },
  ): Promise<{
    generated_at: string;
    agent: Agent;
    counts: {
      unread_messages: number;
      active_tasks: number;
      awaiting_approval_tasks: number;
      held_locks: number;
      overdue_tasks: number;
    };
    unread_messages: Message[];
    active_tasks: Array<{ task: Task; attempt: TaskAttempt }>;
    awaiting_approval_tasks: Task[];
    held_locks: PathLock[];
    overdue_tasks: Task[];
  }> {
    return this.request("GET", `/v1/agents/${encodeURIComponent(agentId)}/digest`, {
      query: { repositoryId: query?.repositoryId },
    });
  }

  async getConversationThread(
    conversationId: string,
    query?: { repositoryId?: string },
  ): Promise<{
    conversation_id: string;
    message_count: number;
    participants: string[];
    root_ids: string[];
    children_by_message_id: Record<string, string[]>;
    messages: Message[];
  }> {
    return this.request("GET", `/v1/conversations/${encodeURIComponent(conversationId)}`, {
      query: { repositoryId: query?.repositoryId },
    });
  }

  async exportDataset(
    datasetId: string,
    query?: { format?: "jsonl" | "csv"; namespaceId?: string },
  ): Promise<{
    dataset_id: string;
    dataset_name: string;
    namespace_id: string;
    format: "jsonl" | "csv";
    item_count: number;
    content_type: string;
    content: string;
  }> {
    return this.request("GET", `/v1/datasets/${encodeURIComponent(datasetId)}/export`, {
      query: {
        format: query?.format,
        namespaceId: query?.namespaceId,
      },
    });
  }

  async diffPrompts(query: {
    name: string;
    fromVersion: string;
    toVersion: string;
    namespaceId?: string;
  }): Promise<{
    diffed_at: string;
    name: string;
    namespace_id: string;
    from_version: string;
    to_version: string;
    template_changed: boolean;
    system_prompt_changed: boolean;
    model_config_changed: boolean;
    added_variables: string[];
    removed_variables: string[];
    unchanged_variables: string[];
    diff_lines: Array<{ op: "equal" | "delete" | "insert"; line: string }>;
    unified_diff: string;
  }> {
    return this.request("GET", "/v1/prompts/diff", { query });
  }

  async searchMesh(query: {
    q: string;
    types?: Array<"tasks" | "notes" | "messages" | "traces">;
    repositoryId?: string;
    namespaceId?: string;
    limit?: number;
  }): Promise<{
    searched_at: string;
    query: string;
    total_matches: number;
    counts_by_type: Record<"tasks" | "notes" | "messages" | "traces", number>;
    hits: Array<{
      entity_type: "tasks" | "notes" | "messages" | "traces";
      entity_id: string;
      repository_id: string | null;
      namespace_id: string;
      task_id: string | null;
      agent_id: string | null;
      title: string;
      snippet: string;
      score: number;
      occurred_at: string;
      metadata: Record<string, unknown>;
    }>;
  }> {
    return this.request("GET", "/v1/search", {
      query: {
        q: query.q,
        types: query.types ? query.types.join(",") : undefined,
        repositoryId: query.repositoryId,
        namespaceId: query.namespaceId,
        limit: query.limit,
      },
    });
  }

  async requeueTask(
    taskId: string,
    input?: {
      requeuedBy?: string;
      reason?: string;
      priority?: number;
      deadlineAt?: string | null;
      forceTerminal?: boolean;
      idempotencyKey?: string;
    },
  ): Promise<{
    task: Task;
    previous_status: import("@gitamesh/protocol").TaskState;
    revived_dependents: Task[];
    replayed: boolean;
  }> {
    return this.request("POST", `/v1/tasks/${encodeURIComponent(taskId)}/requeue`, {
      body: {
        ...(input?.requeuedBy ? { requeued_by: input.requeuedBy } : {}),
        ...(input?.reason ? { reason: input.reason } : {}),
        ...(input?.priority !== undefined ? { priority: input.priority } : {}),
        ...(input?.deadlineAt !== undefined ? { deadline_at: input.deadlineAt } : {}),
        force_terminal: input?.forceTerminal ?? false,
      },
      idempotencyKey: input?.idempotencyKey,
    });
  }

  async retryFailedTasks(input?: {
    repositoryId?: string;
    workflowId?: string;
    includeCancelled?: boolean;
    includeDeadLetter?: boolean;
    requeuedBy?: string;
    reason?: string;
    limit?: number;
    dryRun?: boolean;
    idempotencyKey?: string;
  }): Promise<{
    dry_run: boolean;
    matched_count: number;
    requeued_count: number;
    tasks: Task[];
    replayed: boolean;
  }> {
    return this.request("POST", "/v1/tasks/retry-failed", {
      body: {
        ...(input?.repositoryId ? { repository_id: input.repositoryId } : {}),
        ...(input?.workflowId ? { workflow_id: input.workflowId } : {}),
        include_cancelled: input?.includeCancelled ?? false,
        include_dead_letter: input?.includeDeadLetter ?? false,
        ...(input?.requeuedBy ? { requeued_by: input.requeuedBy } : {}),
        ...(input?.reason ? { reason: input.reason } : {}),
        ...(input?.limit !== undefined ? { limit: input.limit } : {}),
        dry_run: input?.dryRun ?? false,
      },
      idempotencyKey: input?.idempotencyKey,
    });
  }

  async redriveWebhookDeliveries(
    webhookId: string,
    input?: {
      deliveryIds?: string[];
      includeRetrying?: boolean;
      limit?: number;
      flushNow?: boolean;
    },
  ): Promise<{
    webhook_id: string;
    redriven_count: number;
    delivery_ids: string[];
    flush_result: {
      enqueued: number;
      attempted: number;
      delivered: number;
      retrying: number;
      dead_letter: number;
    } | null;
  }> {
    return this.request("POST", `/v1/webhooks/${encodeURIComponent(webhookId)}/redrive`, {
      body: {
        ...(input?.deliveryIds ? { delivery_ids: input.deliveryIds } : {}),
        include_retrying: input?.includeRetrying ?? false,
        ...(input?.limit !== undefined ? { limit: input.limit } : {}),
        flush_now: input?.flushNow ?? true,
      },
    });
  }

  async getAgentScorecard(query?: {
    namespaceId?: string;
    repositoryId?: string;
    runtime?: string;
    agentId?: string;
    since?: string;
  }): Promise<{
    generated_at: string;
    fleet_totals: {
      agent_count: number;
      online_agent_count: number;
      total_completed_attempts: number;
      total_failed_attempts: number;
      total_expired_attempts: number;
      overall_success_rate: number | null;
      total_tokens: number;
      total_cost_usd: number;
    };
    agents: Array<{
      agent_id: string;
      display_name: string;
      runtime: string;
      namespace_id: string;
      status: string;
      capabilities: string[];
      attempts: {
        total: number;
        active: number;
        completed: number;
        failed: number;
        expired: number;
        success_rate: number | null;
        mean_duration_ms: number | null;
      };
      collaboration: {
        messages_sent: number;
        messages_acked: number;
        unread_inbox_count: number;
        held_locks_count: number;
      };
      catalyst: {
        trace_count: number;
        total_tokens: number;
        total_cost_usd: number;
        cost_per_completed_attempt_usd: number | null;
      };
      reliability_score: number | null;
    }>;
  }> {
    return this.request("GET", "/v1/analytics/scorecard", { query });
  }

  async planIntegrationMergeOrder(query?: {
    repositoryId?: string;
    targetBranch?: string;
  }): Promise<{
    planned_at: string;
    total_candidates: number;
    conflict_edge_count: number;
    wave_count: number;
    conflict_edges: Array<{
      candidate_a: string;
      candidate_b: string;
      repository_id: string;
      target_branch: string;
      overlapping_paths: string[];
    }>;
    waves: Array<{
      wave_index: number;
      parallelizable: boolean;
      candidate_ids: string[];
      candidates: Array<{
        integration_id: string;
        repository_id: string;
        task_id: string;
        task_priority: number;
        source_branch: string;
        target_branch: string;
        status: string;
        changed_paths: string[];
        unknown_paths: boolean;
        conflicts_with: string[];
      }>;
    }>;
  }> {
    return this.request("GET", "/v1/integrations/plan-merge-order", { query });
  }

  async cloneWorkflow(
    workflowId: string,
    input?: {
      workflowId?: string;
      name?: string;
      version?: string;
      repositoryId?: string;
      correlationId?: string | null;
      skipCompleted?: boolean;
    },
    opts?: { idempotencyKey?: string },
  ): Promise<{
    source_workflow_id: string;
    workflow: import("@gitamesh/protocol").Workflow;
    tasks: import("@gitamesh/protocol").Task[];
    cloned_task_map: Record<string, string>;
    skipped_task_ids: string[];
    replayed: boolean;
  }> {
    return this.request("POST", `/v1/workflows/${encodeURIComponent(workflowId)}/clone`, {
      body: {
        ...(input?.workflowId ? { workflow_id: input.workflowId } : {}),
        ...(input?.name ? { name: input.name } : {}),
        ...(input?.version ? { version: input.version } : {}),
        ...(input?.repositoryId ? { repository_id: input.repositoryId } : {}),
        ...(input?.correlationId !== undefined ? { correlation_id: input.correlationId } : {}),
        ...(input?.skipCompleted !== undefined ? { skip_completed: input.skipCompleted } : {}),
      },
      idempotencyKey: opts?.idempotencyKey,
    });
  }

  async auditGuardrails(input?: {
    namespaceId?: string;
    repositoryId?: string | null;
    datasetId?: string;
    traceLimit?: number;
    stage?: "input" | "output" | "tool";
    ruleIds?: string[];
    adHocRules?: Array<{
      guardrail_id?: string;
      name: string;
      guardrail_type: import("@gitamesh/protocol").GuardrailRule["guardrail_type"];
      stage?: import("@gitamesh/protocol").GuardrailStage;
      action?: import("@gitamesh/protocol").GuardrailRule["action"];
      fail_condition?: import("@gitamesh/protocol").GuardrailRule["fail_condition"];
      alternate_response?: string | null;
      enabled?: boolean;
      params?: Record<string, unknown>;
    }>;
    includeStoredRules?: boolean;
    maxFindings?: number;
  }): Promise<{
    evaluated_at: string;
    namespace_id: string;
    source_kind: "dataset" | "traces";
    dataset_id: string | null;
    stage: "input" | "output" | "tool";
    active_rule_count: number;
    sample_count: number;
    passed_count: number;
    blocked_count: number;
    masked_count: number;
    warned_count: number;
    block_rate: number;
    trigger_rate: number;
    rule_trigger_counts: Record<string, number>;
    sample_findings: Array<{
      source_kind: "dataset_item" | "trace";
      source_id: string;
      stage: "input" | "output" | "tool";
      action: "block" | "mask" | "warn";
      blocked: boolean;
      triggered_rules: string[];
      text_excerpt: string;
      findings: import("@gitamesh/protocol").GuardrailFinding[];
    }>;
  }> {
    return this.request("POST", "/v1/guardrails/audit", {
      body: {
        ...(input?.namespaceId ? { namespace_id: input.namespaceId } : {}),
        ...(input?.repositoryId !== undefined ? { repository_id: input.repositoryId } : {}),
        ...(input?.datasetId ? { dataset_id: input.datasetId } : {}),
        ...(input?.traceLimit !== undefined ? { trace_limit: input.traceLimit } : {}),
        ...(input?.stage ? { stage: input.stage } : {}),
        ...(input?.ruleIds ? { rule_ids: input.ruleIds } : {}),
        ...(input?.adHocRules ? { ad_hoc_rules: input.adHocRules } : {}),
        ...(input?.includeStoredRules !== undefined
          ? { include_stored_rules: input.includeStoredRules }
          : {}),
        ...(input?.maxFindings !== undefined ? { max_findings: input.maxFindings } : {}),
      },
    });
  }

  async exportWorkflowBlueprint(
    workflowId: string,
    opts?: { omitCompleted?: boolean },
  ): Promise<{
    exported_at: string;
    source_workflow_id: string;
    repository_id: string;
    name: string;
    version: string;
    correlation_id: string | null;
    task_key_map: Record<string, string>;
    omitted_task_ids: string[];
    steps: Array<{
      key: string;
      title: string;
      description?: string;
      priority?: number;
      required_capabilities?: string[];
      depends_on_keys?: string[];
      join_policy?: import("@gitamesh/protocol").JoinPolicy;
      quorum_count?: number | null;
      branch?: string | null;
      base_sha?: string | null;
      deadline_offset_ms?: number | null;
    }>;
  }> {
    return this.request("GET", `/v1/workflows/${encodeURIComponent(workflowId)}/blueprint`, {
      query:
        opts?.omitCompleted !== undefined
          ? { omitCompleted: String(opts.omitCompleted) }
          : undefined,
    });
  }

  async sweepStaleAgents(input?: {
    staleThresholdMs?: number;
    targetStatus?: "stale" | "offline";
    releaseLocks?: boolean;
    expireLeases?: boolean;
    dryRun?: boolean;
    namespaceId?: string;
  }): Promise<{
    swept_at: string;
    dry_run: boolean;
    stale_threshold_ms: number;
    target_status: "stale" | "offline";
    swept_agent_count: number;
    released_lock_count: number;
    expired_attempt_count: number;
    swept_agents: Array<{
      agent_id: string;
      display_name: string;
      runtime: string;
      namespace_id: string;
      previous_status: string;
      next_status: "stale" | "offline";
      last_heartbeat_at: string | null;
      idle_ms: number | null;
    }>;
    released_lock_ids: string[];
    expired_attempt_ids: string[];
  }> {
    return this.request("POST", "/v1/agents/sweep-stale", {
      body: {
        ...(input?.staleThresholdMs !== undefined
          ? { stale_threshold_ms: input.staleThresholdMs }
          : {}),
        ...(input?.targetStatus ? { target_status: input.targetStatus } : {}),
        ...(input?.releaseLocks !== undefined ? { release_locks: input.releaseLocks } : {}),
        ...(input?.expireLeases !== undefined ? { expire_leases: input.expireLeases } : {}),
        ...(input?.dryRun !== undefined ? { dry_run: input.dryRun } : {}),
        ...(input?.namespaceId ? { namespace_id: input.namespaceId } : {}),
      },
    });
  }

  async getAuditTrail(query?: {
    since?: number;
    limit?: number;
    namespaceId?: string;
    repositoryId?: string;
    workflowId?: string;
    taskId?: string;
    attemptId?: string;
    agentId?: string;
    correlationId?: string;
    eventType?: string;
    eventTypePrefix?: string;
  }): Promise<{
    queried_at: string;
    total_matched: number;
    returned_count: number;
    next_cursor: number;
    counts_by_type: Record<string, number>;
    events: Array<import("@gitamesh/protocol").EventEnvelope & { cursor: number }>;
  }> {
    return this.request("GET", "/v1/events/audit-trail", { query });
  }

  async handoffTask(
    taskId: string,
    input: {
      fromAgentId: string;
      toAgentId: string;
      summary: string;
      nextSteps?: string[];
      attemptId?: string;
      fencingToken?: number;
      releaseLocks?: boolean;
      branch?: string | null;
      baseSha?: string | null;
    },
    opts?: { idempotencyKey?: string },
  ): Promise<{
    task: import("@gitamesh/protocol").Task;
    yielded_attempt_id: string | null;
    released_lock_ids: string[];
    note: import("@gitamesh/protocol").TaskNote;
    message: import("@gitamesh/protocol").Message;
    replayed: boolean;
  }> {
    return this.request("POST", `/v1/tasks/${encodeURIComponent(taskId)}/handoff`, {
      body: {
        from_agent_id: input.fromAgentId,
        to_agent_id: input.toAgentId,
        summary: input.summary,
        ...(input.nextSteps ? { next_steps: input.nextSteps } : {}),
        ...(input.attemptId ? { attempt_id: input.attemptId } : {}),
        ...(input.fencingToken !== undefined ? { fencing_token: input.fencingToken } : {}),
        ...(input.releaseLocks !== undefined ? { release_locks: input.releaseLocks } : {}),
        ...(input.branch !== undefined ? { branch: input.branch } : {}),
        ...(input.baseSha !== undefined ? { base_sha: input.baseSha } : {}),
      },
      idempotencyKey: opts?.idempotencyKey,
    });
  }

  async compareRedTeamRuns(query: {
    baselineId: string;
    candidateId: string;
    namespaceId?: string;
    tolerance?: number;
  }): Promise<{
    compared_at: string;
    baseline: {
      run_id: string;
      name: string;
      namespace_id: string;
      repository_id: string | null;
      total_cases: number;
      passed_cases: number;
      failed_cases: number;
      pass_rate: number;
    };
    candidate: {
      run_id: string;
      name: string;
      namespace_id: string;
      repository_id: string | null;
      total_cases: number;
      passed_cases: number;
      failed_cases: number;
      pass_rate: number;
    };
    pass_rate_delta: number;
    shared_case_count: number;
    newly_compromised_scenarios: Array<{
      detector: string;
      scenario: string;
      severity: string;
    }>;
    newly_remediated_scenarios: Array<{
      detector: string;
      scenario: string;
      severity: string;
    }>;
    detector_deltas: Array<{
      detector: string;
      baseline_pass_rate: number | null;
      candidate_pass_rate: number | null;
      pass_rate_delta: number | null;
      baseline_failed: number | null;
      candidate_failed: number | null;
    }>;
    verdict: "hardened" | "regressed" | "neutral";
  }> {
    return this.request("GET", "/v1/redteam/runs/compare", { query });
  }

  async reconcileWorkflow(
    workflowId: string,
    input?: { dryRun?: boolean },
  ): Promise<{
    reconciled_at: string;
    dry_run: boolean;
    changed: boolean;
    previous_status: string | null;
    workflow: import("@gitamesh/protocol").Workflow;
    task_counts: {
      total: number;
      active: number;
      completed: number;
      failed: number;
      cancelled: number;
      dead_letter: number;
    };
  }> {
    return this.request("POST", `/v1/workflows/${encodeURIComponent(workflowId)}/reconcile`, {
      body: {
        ...(input?.dryRun !== undefined ? { dry_run: input.dryRun } : {}),
      },
    });
  }

  async reconcileWorkflows(input?: {
    repositoryId?: string;
    dryRun?: boolean;
  }): Promise<{
    reconciled_at: string;
    dry_run: boolean;
    evaluated_count: number;
    changed_count: number;
    workflows: Array<{
      reconciled_at: string;
      dry_run: boolean;
      changed: boolean;
      previous_status: string | null;
      workflow: import("@gitamesh/protocol").Workflow;
      task_counts: {
        total: number;
        active: number;
        completed: number;
        failed: number;
        cancelled: number;
        dead_letter: number;
      };
    }>;
  }> {
    return this.request("POST", "/v1/workflows/reconcile", {
      body: {
        ...(input?.repositoryId ? { repository_id: input.repositoryId } : {}),
        ...(input?.dryRun !== undefined ? { dry_run: input.dryRun } : {}),
      },
    });
  }

  async pulseAgentSession(
    agentIdOrName: string,
    input?: {
      leaseDurationMs?: number;
      lockTtlSeconds?: number;
      repositoryId?: string;
    },
  ): Promise<{
    pulsed_at: string;
    agent: import("@gitamesh/protocol").Agent;
    renewed_attempt_count: number;
    renewed_lock_count: number;
    unread_message_count: number;
    renewed_attempts: import("@gitamesh/protocol").TaskAttempt[];
    renewed_locks: import("@gitamesh/protocol").PathLock[];
    unread_messages: import("@gitamesh/protocol").Message[];
  }> {
    return this.request("POST", `/v1/agents/${encodeURIComponent(agentIdOrName)}/pulse`, {
      body: {
        ...(input?.leaseDurationMs !== undefined
          ? { lease_duration_ms: input.leaseDurationMs }
          : {}),
        ...(input?.lockTtlSeconds !== undefined
          ? { lock_ttl_seconds: input.lockTtlSeconds }
          : {}),
        ...(input?.repositoryId ? { repository_id: input.repositoryId } : {}),
      },
    });
  }

  /**
   * Promotes quality-filtered, deduplicated `AgentTrace` records into an
   * `EvalDataset` (`POST /v1/datasets/:datasetId/curate-traces`).
   */
  async curateTracesIntoDataset(
    datasetId: string,
    input?: {
      namespaceId?: string;
      traceIds?: string[];
      repositoryId?: string;
      agentId?: string;
      status?: "completed" | "running" | "failed" | "aborted" | "any";
      limit?: number;
      minOutputLength?: number;
      excludeErrorSpans?: boolean;
      maxDurationMs?: number;
      maxCostUsd?: number;
      maxTokens?: number;
      deduplicatePrompts?: boolean;
      useOutputAsExpected?: boolean;
      dryRun?: boolean;
    },
    opts?: { idempotencyKey?: string },
  ): Promise<{
    curated_at: string;
    dataset_id: string;
    namespace_id: string;
    dry_run: boolean;
    scanned_trace_count: number;
    promoted_count: number;
    skipped_count: number;
    skipped_reasons: {
      wrong_status: number;
      empty_or_short_output: number;
      error_trace_or_spans: number;
      exceeded_budget: number;
      duplicate: number;
    };
    promoted_trace_ids: string[];
    items: import("@gitamesh/protocol").EvalDatasetItem[];
    replayed?: boolean;
  }> {
    return this.request(
      "POST",
      `/v1/datasets/${encodeURIComponent(datasetId)}/curate-traces`,
      {
        body: {
          ...(input?.namespaceId ? { namespace_id: input.namespaceId } : {}),
          ...(input?.traceIds ? { trace_ids: input.traceIds } : {}),
          ...(input?.repositoryId ? { repository_id: input.repositoryId } : {}),
          ...(input?.agentId ? { agent_id: input.agentId } : {}),
          ...(input?.status ? { status: input.status } : {}),
          ...(input?.limit !== undefined ? { limit: input.limit } : {}),
          ...(input?.minOutputLength !== undefined
            ? { min_output_length: input.minOutputLength }
            : {}),
          ...(input?.excludeErrorSpans !== undefined
            ? { exclude_error_spans: input.excludeErrorSpans }
            : {}),
          ...(input?.maxDurationMs !== undefined
            ? { max_duration_ms: input.maxDurationMs }
            : {}),
          ...(input?.maxCostUsd !== undefined ? { max_cost_usd: input.maxCostUsd } : {}),
          ...(input?.maxTokens !== undefined ? { max_tokens: input.maxTokens } : {}),
          ...(input?.deduplicatePrompts !== undefined
            ? { deduplicate_prompts: input.deduplicatePrompts }
            : {}),
          ...(input?.useOutputAsExpected !== undefined
            ? { use_output_as_expected: input.useOutputAsExpected }
            : {}),
          ...(input?.dryRun !== undefined ? { dry_run: input.dryRun } : {}),
        },
        idempotencyKey: opts?.idempotencyKey,
      },
    );
  }

  /**
   * Atomically marks multiple agents `online` (with optional per-agent
   * `metadata` patches) in a single transaction (`POST /v1/agents/batch-heartbeat`).
   */
  async batchHeartbeatAgents(
    input: {
      agentIds?: string[];
      entries?: Array<{ agentId: string; metadata?: Record<string, unknown> }>;
    },
    opts?: { idempotencyKey?: string },
  ): Promise<{
    pulsed_at: string;
    requested_count: number;
    updated_count: number;
    agents: import("@gitamesh/protocol").Agent[];
    not_found: string[];
    skipped_invalid_transition: Array<{ agent_id: string; status: string }>;
    skipped_unauthorized_namespace: string[];
    replayed?: boolean;
  }> {
    return this.request("POST", "/v1/agents/batch-heartbeat", {
      body: {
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
      idempotencyKey: opts?.idempotencyKey,
    });
  }

  /**
   * Atomically multicasts a coordinated message sharing a single
   * `conversation_id` to a cohort of peer agents filtered by `agentIds`,
   * `runtime`, and/or `capabilities` (`POST /v1/messages/multicast`).
   */
  async multicastMessage(
    input: {
      from: string;
      body: string;
      agentIds?: string[];
      runtime?: string;
      capabilities?: string[];
      onlineOnly?: boolean;
      repositoryId?: string | null;
      taskId?: string | null;
      conversationId?: string | null;
      replyToId?: string | null;
      sourceRef?: string | null;
      dryRun?: boolean;
      execute?: boolean;
      cwd?: string;
    },
    opts?: { idempotencyKey?: string },
  ): Promise<{
    sent_at: string;
    dry_run: boolean;
    from: string;
    conversation_id: string;
    repository_id: string | null;
    task_id: string | null;
    matched_count: number;
    recipient_agent_ids: string[];
    not_found_agent_ids: string[];
    messages: import("@gitamesh/protocol").Message[];
    replayed?: boolean;
  }> {
    return this.request("POST", "/v1/messages/multicast", {
      body: {
        from: input.from,
        body: input.body,
        ...(input.agentIds ? { agent_ids: input.agentIds } : {}),
        ...(input.runtime ? { runtime: input.runtime } : {}),
        ...(input.capabilities ? { capabilities: input.capabilities } : {}),
        ...(input.onlineOnly !== undefined ? { online_only: input.onlineOnly } : {}),
        repository_id: input.repositoryId ?? null,
        task_id: input.taskId ?? null,
        ...(input.conversationId !== undefined
          ? { conversation_id: input.conversationId }
          : {}),
        ...(input.replyToId !== undefined ? { reply_to_id: input.replyToId } : {}),
        ...(input.sourceRef !== undefined ? { source_ref: input.sourceRef } : {}),
        ...(input.dryRun !== undefined ? { dry_run: input.dryRun } : {}),
        ...(input.execute !== undefined ? { execute: input.execute } : {}),
        ...(input.cwd ? { cwd: input.cwd } : {}),
      },
      idempotencyKey: opts?.idempotencyKey,
    });
  }

  /**
   * Evaluates multiple saved versions of a `PromptTemplate` over an
   * `EvalDataset` across Catalyst metrics and ranks the winning version
   * (`POST /v1/evals/prompt-sweep`).
   */
  async runPromptVersionSweep(
    input: {
      namespaceId?: string;
      repositoryId?: string | null;
      datasetId: string;
      promptName: string;
      versions?: string[];
      metrics: Array<import("@gitamesh/protocol").EvalMetricSpec>;
      responseOverridesByVersion?: Record<string, Record<string, string>>;
      evaluateCompiledAsResponse?: boolean;
      sweepName?: string;
      tolerance?: number;
      dryRun?: boolean;
    },
    opts?: { idempotencyKey?: string },
  ): Promise<{
    swept_at: string;
    dry_run: boolean;
    namespace_id: string;
    repository_id: string | null;
    dataset_id: string;
    prompt_name: string;
    baseline_version: string;
    winner_version: string;
    evaluated_version_count: number;
    rankings: Array<{
      rank: number;
      version: string;
      prompt_id: string;
      experiment_id: string | null;
      evaluated_items: number;
      pass_rate: number;
      mean_composite_score: number;
      missing_variable_item_count: number;
      metric_summaries: Array<import("@gitamesh/protocol").EvalMetricSummary>;
      vs_baseline: {
        pass_rate_delta: number;
        mean_score_delta: number;
        verdict: "improved" | "regressed" | "neutral";
      } | null;
    }>;
    replayed?: boolean;
  }> {
    return this.request("POST", "/v1/evals/prompt-sweep", {
      body: {
        ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
        ...(input.repositoryId !== undefined ? { repository_id: input.repositoryId } : {}),
        dataset_id: input.datasetId,
        prompt_name: input.promptName,
        ...(input.versions ? { versions: input.versions } : {}),
        metrics: input.metrics,
        ...(input.responseOverridesByVersion
          ? { response_overrides_by_version: input.responseOverridesByVersion }
          : {}),
        ...(input.evaluateCompiledAsResponse !== undefined
          ? { evaluate_compiled_as_response: input.evaluateCompiledAsResponse }
          : {}),
        ...(input.sweepName ? { sweep_name: input.sweepName } : {}),
        ...(input.tolerance !== undefined ? { tolerance: input.tolerance } : {}),
        ...(input.dryRun !== undefined ? { dry_run: input.dryRun } : {}),
      },
      idempotencyKey: opts?.idempotencyKey,
    });
  }

  /**
   * Atomically releases all active `PathLock`s held by `agentId` (`POST /v1/locks/release-all`).
   */
  async releaseAllLocks(
    input: {
      agentId: string;
      repositoryId?: string;
      taskId?: string;
      dryRun?: boolean;
    },
    opts?: { idempotencyKey?: string },
  ): Promise<{
    released_at: string;
    dry_run: boolean;
    agent_id: string;
    released_count: number;
    released_lock_ids: string[];
    locks: Array<import("@gitamesh/protocol").PathLock>;
    replayed?: boolean;
  }> {
    return this.request("POST", "/v1/locks/release-all", {
      body: {
        agent_id: input.agentId,
        ...(input.repositoryId ? { repository_id: input.repositoryId } : {}),
        ...(input.taskId ? { task_id: input.taskId } : {}),
        ...(input.dryRun !== undefined ? { dry_run: input.dryRun } : {}),
      },
      idempotencyKey: opts?.idempotencyKey,
    });
  }

  /**
   * Atomically transfers ownership of an active `PathLock` from `fromAgentId`
   * to `toAgentId` with zero contention window (`POST /v1/locks/:lockId/transfer`).
   */
  async transferLock(
    lockId: string,
    input: {
      fromAgentId: string;
      toAgentId: string;
      ttlSeconds?: number;
      taskId?: string | null;
    },
    opts?: { idempotencyKey?: string },
  ): Promise<{
    transferred_at: string;
    previous_lock_id: string;
    from_agent_id: string;
    to_agent_id: string;
    lock: import("@gitamesh/protocol").PathLock & { holder_display_name: string };
    replayed?: boolean;
  }> {
    return this.request("POST", `/v1/locks/${encodeURIComponent(lockId)}/transfer`, {
      body: {
        from_agent_id: input.fromAgentId,
        to_agent_id: input.toAgentId,
        ...(input.ttlSeconds !== undefined ? { ttl_seconds: input.ttlSeconds } : {}),
        ...(input.taskId !== undefined ? { task_id: input.taskId } : {}),
      },
      idempotencyKey: opts?.idempotencyKey,
    });
  }

  /**
   * Analyzes upstream blockers, child subtasks, and transitive downstream
   * blast radius across `all` / `any` / `quorum` fan-in policies
   * (`GET /v1/tasks/:taskId/impact`).
   */
  async getTaskImpact(taskId: string): Promise<{
    analyzed_at: string;
    task: import("@gitamesh/protocol").Task;
    owner_agent_id: string | null;
    upstream_dependency_count: number;
    unfinished_upstream_ids: string[];
    child_subtask_ids: string[];
    direct_dependent_count: number;
    transitive_dependent_count: number;
    will_dead_letter_count: number;
    alternate_path_survivor_count: number;
    max_downstream_depth: number;
    affected_agent_ids: string[];
    active_lock_ids: string[];
    downstream_dependents: Array<{
      task_id: string;
      title: string;
      status: import("@gitamesh/protocol").Task["status"];
      distance: number;
      join_policy: import("@gitamesh/protocol").Task["join_policy"];
      quorum_count: number | null;
      surviving_possible_deps: number;
      total_deps: number;
      cancellation_disposition:
        | "will_dead_letter"
        | "has_alternate_paths"
        | "already_settled";
      owner_agent_id: string | null;
    }>;
  }> {
    return this.request("GET", `/v1/tasks/${encodeURIComponent(taskId)}/impact`);
  }

  /**
   * Detects statistical latency/token/cost outliers and structural tool-retry
   * or silent-empty anomalies across `AgentTrace`s (`GET /v1/traces/anomalies`).
   */
  async detectTraceAnomalies(query?: {
    namespaceId?: string;
    repositoryId?: string;
    agentId?: string;
    taskId?: string;
    since?: string;
    limit?: number;
    zScoreThreshold?: number;
    medianMultiplier?: number;
    toolLoopThreshold?: number;
  }): Promise<{
    analyzed_at: string;
    scanned_trace_count: number;
    anomalous_trace_count: number;
    anomaly_rate: number;
    counts_by_kind: Record<string, number>;
    baselines: {
      duration_ms: {
        sample_count: number;
        median: number;
        p95: number;
        mean: number;
        stddev: number;
        iqr: number;
      };
      total_tokens: {
        sample_count: number;
        median: number;
        p95: number;
        mean: number;
        stddev: number;
        iqr: number;
      };
      total_cost_usd: {
        sample_count: number;
        median: number;
        p95: number;
        mean: number;
        stddev: number;
        iqr: number;
      };
    };
    anomalies: Array<{
      trace_id: string;
      name: string;
      agent_id: string | null;
      repository_id: string | null;
      task_id: string | null;
      status: import("@gitamesh/protocol").AgentTrace["status"];
      severity: "warning" | "critical";
      kinds: Array<
        | "latency_outlier"
        | "token_outlier"
        | "cost_outlier"
        | "tool_retry_storm"
        | "error_span_cascade"
        | "silent_empty_completion"
      >;
      reasons: string[];
      metrics: {
        duration_ms: number | null;
        total_tokens: number;
        total_cost_usd: number;
        error_span_count: number;
        max_same_tool_calls: number;
      };
    }>;
  }> {
    return this.request("GET", "/v1/traces/anomalies", { query });
  }

  /**
   * Summarizes fleet-wide and per-webhook delivery health, cursor lag against
   * the event log head, and dead-letter/retry counts (`GET /v1/webhooks/health`).
   */
  async getWebhookHealth(query?: {
    namespaceId?: string;
    repositoryId?: string;
    enabledOnly?: "true" | "false";
  }): Promise<{
    evaluated_at: string;
    head_cursor: number;
    fleet_healthy: boolean;
    totals: {
      total_webhooks: number;
      enabled_webhooks: number;
      disabled_webhooks: number;
      healthy_webhooks: number;
      degraded_webhooks: number;
      unhealthy_webhooks: number;
      pending_deliveries: number;
      delivered_deliveries: number;
      retrying_deliveries: number;
      dead_letter_deliveries: number;
      max_cursor_lag: number;
      fleet_success_rate: number;
    };
    webhooks: Array<{
      webhook: Omit<import("@gitamesh/protocol").WebhookSubscription, "secret"> & {
        has_secret: boolean;
      };
      health_status: "healthy" | "degraded" | "unhealthy" | "disabled";
      cursor_lag: number;
      counts: {
        total: number;
        pending: number;
        delivered: number;
        retrying: number;
        dead_letter: number;
      };
      delivery_success_rate: number;
      last_delivered_at: string | null;
      last_error: string | null;
    }>;
  }> {
    return this.request("GET", "/v1/webhooks/health", { query });
  }

  /**
   * Bulk redrives dead-letter (and optionally retrying) deliveries across all
   * matching webhooks with dry-run preview (`POST /v1/webhooks/redrive-all`).
   */
  async redriveAllWebhooks(
    input: {
      namespaceId?: string;
      repositoryId?: string;
      includeRetrying?: boolean;
      limitPerWebhook?: number;
      flushNow?: boolean;
      dryRun?: boolean;
    } = {},
    opts?: { idempotencyKey?: string },
  ): Promise<{
    redriven_at: string;
    dry_run: boolean;
    evaluated_webhook_count: number;
    redriven_webhook_count: number;
    total_redriven_deliveries: number;
    webhooks: Array<{
      webhook_id: string;
      namespace_id: string;
      repository_id: string | null;
      url: string;
      enabled: boolean;
      redriven_count: number;
      delivery_ids: string[];
    }>;
    flush_result: {
      enqueued: number;
      attempted: number;
      delivered: number;
      retrying: number;
      dead_letter: number;
    } | null;
    replayed?: boolean;
  }> {
    return this.request("POST", "/v1/webhooks/redrive-all", {
      body: {
        ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
        ...(input.repositoryId ? { repository_id: input.repositoryId } : {}),
        ...(input.includeRetrying !== undefined ? { include_retrying: input.includeRetrying } : {}),
        ...(input.limitPerWebhook !== undefined
          ? { limit_per_webhook: input.limitPerWebhook }
          : {}),
        ...(input.flushNow !== undefined ? { flush_now: input.flushNow } : {}),
        ...(input.dryRun !== undefined ? { dry_run: input.dryRun } : {}),
      },
      idempotencyKey: opts?.idempotencyKey,
    });
  }

  /**
   * Computes Critical Path Method (CPM) forward/backward passes, total/free slack,
   * critical path task IDs, and ranked bottleneck tasks for a workflow DAG
   * (`GET /v1/workflows/:workflowId/bottlenecks`).
   */
  async getWorkflowBottlenecks(workflowId: string): Promise<{
    analyzed_at: string;
    workflow: import("@gitamesh/protocol").Workflow;
    all_settled: boolean;
    project_remaining_span: number;
    critical_path_task_ids: string[];
    ready_critical_task_ids: string[];
    parallelism_width: number;
    top_bottlenecks: Array<{
      task_id: string;
      title: string;
      status: import("@gitamesh/protocol").Task["status"];
      priority: number;
      join_policy: import("@gitamesh/protocol").JoinPolicy;
      quorum_count: number | null;
      ready: boolean;
      settled: boolean;
      owner_agent_id: string | null;
      waiting_on_ids: string[];
      remaining_weight: number;
      earliest_start: number;
      earliest_finish: number;
      latest_start: number;
      latest_finish: number;
      total_slack: number;
      free_slack: number;
      is_on_critical_path: boolean;
      direct_unsettled_dependents: number;
      transitive_unsettled_dependents: number;
      bottleneck_score: number;
    }>;
    schedule: Array<{
      task_id: string;
      title: string;
      status: import("@gitamesh/protocol").Task["status"];
      priority: number;
      join_policy: import("@gitamesh/protocol").JoinPolicy;
      quorum_count: number | null;
      ready: boolean;
      settled: boolean;
      owner_agent_id: string | null;
      waiting_on_ids: string[];
      remaining_weight: number;
      earliest_start: number;
      earliest_finish: number;
      latest_start: number;
      latest_finish: number;
      total_slack: number;
      free_slack: number;
      is_on_critical_path: boolean;
      direct_unsettled_dependents: number;
      transitive_unsettled_dependents: number;
      bottleneck_score: number;
    }>;
  }> {
    return this.request(
      "GET",
      `/v1/workflows/${encodeURIComponent(workflowId)}/bottlenecks`,
    );
  }

  /**
   * Audits task dependency graphs for circular dependencies, self-dependencies,
   * dangling upstream task IDs, invalid `quorum_count` bounds, and stranded
   * ready/doomed blocked tasks (`POST /v1/tasks/audit-dependencies`).
   */
  async auditTaskDependencies(
    input: {
      repositoryId?: string;
      workflowId?: string;
      autoRepair?: boolean;
      dryRun?: boolean;
    } = {},
    opts?: { idempotencyKey?: string },
  ): Promise<{
    audited_at: string;
    healthy: boolean;
    auto_repair: boolean;
    dry_run: boolean;
    scanned_task_count: number;
    issue_count: number;
    repaired_count: number;
    counts_by_kind: Record<
      | "self_dependency"
      | "dangling_dependency"
      | "circular_dependency"
      | "invalid_quorum_threshold"
      | "stranded_ready_blocked"
      | "stranded_doomed_blocked",
      number
    >;
    cycle_chains: string[][];
    issues: Array<{
      task_id: string;
      workflow_id: string;
      repository_id: string;
      title: string;
      status: import("@gitamesh/protocol").Task["status"];
      kind:
        | "self_dependency"
        | "dangling_dependency"
        | "circular_dependency"
        | "invalid_quorum_threshold"
        | "stranded_ready_blocked"
        | "stranded_doomed_blocked";
      detail: string;
      related_task_ids: string[];
      auto_repairable: boolean;
      repaired: boolean;
      new_status: import("@gitamesh/protocol").Task["status"] | null;
    }>;
    replayed: boolean;
  }> {
    return this.request("POST", "/v1/tasks/audit-dependencies", {
      body: {
        ...(input.repositoryId ? { repository_id: input.repositoryId } : {}),
        ...(input.workflowId ? { workflow_id: input.workflowId } : {}),
        ...(input.autoRepair !== undefined ? { auto_repair: input.autoRepair } : {}),
        ...(input.dryRun !== undefined ? { dry_run: input.dryRun } : {}),
      },
      idempotencyKey: opts?.idempotencyKey,
    });
  }

  /**
   * Deterministically partitions an `EvalDataset` into 1..10 seed-hashed
   * holdout split datasets (`POST /v1/datasets/:datasetId/split`).
   */
  async splitDataset(
    datasetId: string,
    input: {
      namespaceId?: string;
      seed?: number;
      splits?: Array<{ name: string; ratio: number }>;
      requireExpectedResponse?: boolean;
      minPromptLength?: number;
      dryRun?: boolean;
    } = {},
    opts?: { idempotencyKey?: string },
  ): Promise<{
    split_at: string;
    dry_run: boolean;
    seed: number;
    source_dataset: import("@gitamesh/protocol").EvalDataset;
    total_source_items: number;
    filtered_out_count: number;
    partitioned_item_count: number;
    splits: Array<{
      split_name: string;
      target_ratio: number;
      actual_ratio: number;
      dataset: import("@gitamesh/protocol").EvalDataset;
      item_count: number;
      source_item_ids: string[];
      items: import("@gitamesh/protocol").EvalDatasetItem[];
    }>;
    replayed: boolean;
  }> {
    return this.request(
      "POST",
      `/v1/datasets/${encodeURIComponent(datasetId)}/split`,
      {
        body: {
          ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
          ...(input.seed !== undefined ? { seed: input.seed } : {}),
          ...(input.splits ? { splits: input.splits } : {}),
          ...(input.requireExpectedResponse !== undefined
            ? { require_expected_response: input.requireExpectedResponse }
            : {}),
          ...(input.minPromptLength !== undefined
            ? { min_prompt_length: input.minPromptLength }
            : {}),
          ...(input.dryRun !== undefined ? { dry_run: input.dryRun } : {}),
        },
        idempotencyKey: opts?.idempotencyKey,
      },
    );
  }

  /**
   * Evaluates fleet capability and runtime coverage against waiting tasks,
   * identifying single-point-of-failure (SPOF) capabilities, unserviceable
   * tasks, and per-agent lease/lock utilization (`GET /v1/agents/readiness`).
   */
  async getFleetReadiness(query?: {
    namespaceId?: string;
    repositoryId?: string;
    workflowId?: string;
  }): Promise<{
    evaluated_at: string;
    fleet_ready: boolean;
    totals: {
      total_agents: number;
      online_agents: number;
      draining_agents: number;
      offline_or_stale_agents: number;
      waiting_tasks: number;
      serviceable_waiting_tasks: number;
      unserviceable_waiting_tasks: number;
      single_point_of_failure_capabilities: number;
      unserviced_capabilities: number;
    };
    runtime_distribution: Array<{
      runtime: string;
      total_agents: number;
      online_agents: number;
      draining_agents: number;
      offline_or_stale_agents: number;
      active_attempts: number;
    }>;
    capability_matrix: Array<{
      capability: string;
      online_agent_count: number;
      online_agent_ids: string[];
      offline_or_stale_agent_count: number;
      demanded_by_task_count: number;
      status: "healthy" | "single_point_of_failure" | "unserviced" | "idle_surplus";
    }>;
    unserviceable_tasks: Array<{
      task_id: string;
      title: string;
      repository_id: string;
      workflow_id: string;
      status: string;
      required_capabilities: string[];
      missing_from_fleet: string[];
    }>;
    agents: Array<{
      agent_id: string;
      display_name: string;
      namespace_id: string;
      runtime: string;
      status: string;
      effective_capabilities: string[];
      active_attempt_count: number;
      active_lock_count: number;
    }>;
  }> {
    return this.request("GET", "/v1/agents/readiness", { query });
  }

  // --- Pushgate Human-in-the-Loop Control Plane ----------------------------

  async getPushgateState(query?: {
    namespaceId?: string;
    auditLimit?: number;
  }): Promise<{
    generated_at: string;
    config: import("@gitamesh/protocol").PushgateConfig;
    agents: Record<
      string,
      {
        installed: boolean;
        has_gate: boolean;
        has_complete: boolean;
        has_mcp: boolean;
        path: string;
      }
    >;
    pending: import("@gitamesh/protocol").PushgatePendingRequest[];
    logs: import("@gitamesh/protocol").PushgateAuditEntry[];
    counts: {
      pending_total: number;
      pending_approvals: number;
      pending_questions: number;
      high_risk_pending: number;
      configured_rules: number;
      hooked_agents: number;
      recent_logs: number;
    };
  }> {
    return this.request("GET", "/v1/pushgate/state", { query });
  }

  async configurePushgate(input: {
    namespaceId?: string;
    server?: string;
    topic?: string;
    secret?: string;
    regenerateCredentials?: boolean;
    authToken?: string | null;
    mode?: import("@gitamesh/protocol").PushgateMode;
    bell?: boolean;
    awayThresholdSec?: number;
    timeoutSec?: number;
    timeoutAction?: import("@gitamesh/protocol").PushgateTimeoutAction;
    gatedTools?: string;
    agents?: string[];
    actor?: string;
    rules?: import("@gitamesh/protocol").PushgatePolicyRule[];
    syncLocalPushgateDir?: boolean;
  }): Promise<{ config: import("@gitamesh/protocol").PushgateConfig }> {
    return this.request("POST", "/v1/pushgate/config", {
      body: {
        ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
        ...(input.server !== undefined ? { server: input.server } : {}),
        ...(input.topic !== undefined ? { topic: input.topic } : {}),
        ...(input.secret !== undefined ? { secret: input.secret } : {}),
        ...(input.regenerateCredentials !== undefined
          ? { regenerate_credentials: input.regenerateCredentials }
          : {}),
        ...(input.authToken !== undefined ? { auth_token: input.authToken } : {}),
        ...(input.mode ? { mode: input.mode } : {}),
        ...(input.bell !== undefined ? { bell: input.bell } : {}),
        ...(input.awayThresholdSec !== undefined
          ? { away_threshold_sec: input.awayThresholdSec }
          : {}),
        ...(input.timeoutSec !== undefined ? { timeout_sec: input.timeoutSec } : {}),
        ...(input.timeoutAction ? { timeout_action: input.timeoutAction } : {}),
        ...(input.gatedTools !== undefined ? { gated_tools: input.gatedTools } : {}),
        ...(input.agents ? { agents: input.agents } : {}),
        ...(input.actor ? { actor: input.actor } : {}),
        ...(input.rules ? { rules: input.rules } : {}),
        ...(input.syncLocalPushgateDir !== undefined
          ? { sync_local_pushgate_dir: input.syncLocalPushgateDir }
          : {}),
      },
    });
  }

  async managePushgateRules(input: {
    namespaceId?: string;
    operation?: "add" | "remove" | "replace";
    rule?: import("@gitamesh/protocol").PushgatePolicyRule;
    index?: number;
    name?: string;
    rules?: import("@gitamesh/protocol").PushgatePolicyRule[];
  }): Promise<{
    config: import("@gitamesh/protocol").PushgateConfig;
    rules: import("@gitamesh/protocol").PushgatePolicyRule[];
  }> {
    return this.request("POST", "/v1/pushgate/rules", {
      body: {
        ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
        operation: input.operation ?? "add",
        ...(input.rule ? { rule: input.rule } : {}),
        ...(input.index !== undefined ? { index: input.index } : {}),
        ...(input.name ? { name: input.name } : {}),
        ...(input.rules ? { rules: input.rules } : {}),
      },
    });
  }

  async evaluatePushgatePolicy(input: {
    namespaceId?: string;
    toolName: string;
    toolInput?: unknown;
    command?: string;
    filePath?: string;
    agent?: string;
    agentId?: string | null;
    projectName?: string;
    cwd?: string;
    repositoryId?: string | null;
    taskId?: string | null;
    idleSeconds?: number;
    recordAudit?: boolean;
  }): Promise<{
    evaluation: import("@gitamesh/protocol").PushgatePolicyEvaluation;
    audit: import("@gitamesh/protocol").PushgateAuditEntry | null;
  }> {
    return this.request("POST", "/v1/pushgate/evaluate", {
      body: {
        ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
        tool_name: input.toolName,
        ...(input.toolInput !== undefined ? { tool_input: input.toolInput } : {}),
        ...(input.command !== undefined ? { command: input.command } : {}),
        ...(input.filePath !== undefined ? { file_path: input.filePath } : {}),
        ...(input.agent ? { agent: input.agent } : {}),
        ...(input.agentId !== undefined ? { agent_id: input.agentId } : {}),
        ...(input.projectName ? { project_name: input.projectName } : {}),
        ...(input.cwd ? { cwd: input.cwd } : {}),
        ...(input.repositoryId !== undefined
          ? { repository_id: input.repositoryId }
          : {}),
        ...(input.taskId !== undefined ? { task_id: input.taskId } : {}),
        ...(input.idleSeconds !== undefined
          ? { idle_seconds: input.idleSeconds }
          : {}),
        ...(input.recordAudit !== undefined
          ? { record_audit: input.recordAudit }
          : {}),
      },
    });
  }

  async sendPushgateNotification(input: {
    namespaceId?: string;
    title: string;
    message?: string;
    level?: import("@gitamesh/protocol").PushgateNotifyLevel;
    tags?: string[];
    priority?: number;
    topicOverride?: string;
    agent?: string;
    agentId?: string | null;
    project?: string;
    repositoryId?: string | null;
    taskId?: string | null;
    dispatchRelay?: boolean;
  }): Promise<{
    delivered: boolean;
    relay_dispatched: boolean;
    desktop_bell_rung: boolean;
    topic: string;
    server: string;
    audit: import("@gitamesh/protocol").PushgateAuditEntry;
    relay_error: string | null;
  }> {
    return this.request("POST", "/v1/pushgate/notify", {
      body: {
        ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
        title: input.title,
        message: input.message ?? "",
        ...(input.level ? { level: input.level } : {}),
        ...(input.tags ? { tags: input.tags } : {}),
        ...(input.priority !== undefined ? { priority: input.priority } : {}),
        ...(input.topicOverride ? { topic_override: input.topicOverride } : {}),
        ...(input.agent ? { agent: input.agent } : {}),
        ...(input.agentId !== undefined ? { agent_id: input.agentId } : {}),
        ...(input.project ? { project: input.project } : {}),
        ...(input.repositoryId !== undefined
          ? { repository_id: input.repositoryId }
          : {}),
        ...(input.taskId !== undefined ? { task_id: input.taskId } : {}),
        ...(input.dispatchRelay !== undefined
          ? { dispatch_relay: input.dispatchRelay }
          : {}),
      },
    });
  }

  async requestPushgateApproval(input: {
    namespaceId?: string;
    reqId?: string;
    title?: string;
    action: string;
    command?: string | null;
    toolName?: string;
    toolInput?: unknown;
    agent?: string;
    agentId?: string | null;
    project?: string;
    repositoryId?: string | null;
    taskId?: string | null;
    approvalId?: string | null;
    risk?: import("@gitamesh/protocol").PushgateRiskTier;
    topicOverride?: string;
    approverLabel?: string | null;
    timeoutSec?: number;
    dispatchRelay?: boolean;
    waitMs?: number;
  }): Promise<{
    request: import("@gitamesh/protocol").PushgatePendingRequest;
    relay_dispatched: boolean;
    relay_error: string | null;
    waited_ms: number;
  }> {
    return this.request("POST", "/v1/pushgate/gate", {
      body: {
        ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
        ...(input.reqId ? { req_id: input.reqId } : {}),
        ...(input.title ? { title: input.title } : {}),
        action: input.action,
        ...(input.command !== undefined ? { command: input.command } : {}),
        ...(input.toolName ? { tool_name: input.toolName } : {}),
        ...(input.toolInput !== undefined ? { tool_input: input.toolInput } : {}),
        ...(input.agent ? { agent: input.agent } : {}),
        ...(input.agentId !== undefined ? { agent_id: input.agentId } : {}),
        ...(input.project ? { project: input.project } : {}),
        ...(input.repositoryId !== undefined
          ? { repository_id: input.repositoryId }
          : {}),
        ...(input.taskId !== undefined ? { task_id: input.taskId } : {}),
        ...(input.approvalId !== undefined ? { approval_id: input.approvalId } : {}),
        ...(input.risk ? { risk: input.risk } : {}),
        ...(input.topicOverride ? { topic_override: input.topicOverride } : {}),
        ...(input.approverLabel !== undefined
          ? { approver_label: input.approverLabel }
          : {}),
        ...(input.timeoutSec !== undefined ? { timeout_sec: input.timeoutSec } : {}),
        ...(input.dispatchRelay !== undefined
          ? { dispatch_relay: input.dispatchRelay }
          : {}),
        ...(input.waitMs !== undefined ? { wait_ms: input.waitMs } : {}),
      },
    });
  }

  async askPushgateQuestion(input: {
    namespaceId?: string;
    reqId?: string;
    title?: string;
    question: string;
    options?: string[];
    agent?: string;
    agentId?: string | null;
    project?: string;
    repositoryId?: string | null;
    taskId?: string | null;
    topicOverride?: string;
    timeoutSec?: number;
    dispatchRelay?: boolean;
    waitMs?: number;
  }): Promise<{
    request: import("@gitamesh/protocol").PushgatePendingRequest;
    relay_dispatched: boolean;
    relay_error: string | null;
    waited_ms: number;
  }> {
    return this.request("POST", "/v1/pushgate/ask", {
      body: {
        ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
        ...(input.reqId ? { req_id: input.reqId } : {}),
        ...(input.title ? { title: input.title } : {}),
        question: input.question,
        ...(input.options ? { options: input.options } : {}),
        ...(input.agent ? { agent: input.agent } : {}),
        ...(input.agentId !== undefined ? { agent_id: input.agentId } : {}),
        ...(input.project ? { project: input.project } : {}),
        ...(input.repositoryId !== undefined
          ? { repository_id: input.repositoryId }
          : {}),
        ...(input.taskId !== undefined ? { task_id: input.taskId } : {}),
        ...(input.topicOverride ? { topic_override: input.topicOverride } : {}),
        ...(input.timeoutSec !== undefined ? { timeout_sec: input.timeoutSec } : {}),
        ...(input.dispatchRelay !== undefined
          ? { dispatch_relay: input.dispatchRelay }
          : {}),
        ...(input.waitMs !== undefined ? { wait_ms: input.waitMs } : {}),
      },
    });
  }

  async resolvePushgateRequest(input: {
    namespaceId?: string;
    reqId: string;
    decision?: string;
    index?: number;
    freeText?: string;
    sig?: string;
    source?: string;
    resolvedBy?: string | null;
  }): Promise<{
    request: import("@gitamesh/protocol").PushgatePendingRequest;
    resolution: import("@gitamesh/protocol").PushgateResolution;
    audit: import("@gitamesh/protocol").PushgateAuditEntry;
    task_approval_synced: boolean;
  }> {
    return this.request("POST", "/v1/pushgate/resolve", {
      body: {
        ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
        req_id: input.reqId,
        ...(input.decision ? { decision: input.decision } : {}),
        ...(input.index !== undefined ? { index: input.index } : {}),
        ...(input.freeText !== undefined ? { free_text: input.freeText } : {}),
        ...(input.sig ? { sig: input.sig } : {}),
        ...(input.source ? { source: input.source } : {}),
        ...(input.resolvedBy !== undefined ? { resolved_by: input.resolvedBy } : {}),
      },
    });
  }

  async listPushgateLogs(query?: {
    namespaceId?: string;
    limit?: number;
    agent?: string;
    project?: string;
    repositoryId?: string;
    taskId?: string;
    risk?: import("@gitamesh/protocol").PushgateRiskTier;
    decision?: string;
    query?: string;
  }): Promise<{
    count: number;
    entries: import("@gitamesh/protocol").PushgateAuditEntry[];
  }> {
    return this.request("GET", "/v1/pushgate/logs", { query });
  }

  async invokePushgateHook(input: {
    namespaceId?: string;
    agent: import("@gitamesh/protocol").PushgateHookAgent;
    event: import("@gitamesh/protocol").PushgateHookEvent;
    payload?: Record<string, unknown>;
    agentId?: string | null;
    repositoryId?: string | null;
    taskId?: string | null;
    idleSeconds?: number;
    createRequestOnGate?: boolean;
    dispatchRelay?: boolean;
    waitMs?: number;
  }): Promise<{
    agent: import("@gitamesh/protocol").PushgateHookAgent;
    event: import("@gitamesh/protocol").PushgateHookEvent;
    outcome: "allow" | "pass" | "deny" | "gate_pending" | "notified";
    evaluation: import("@gitamesh/protocol").PushgatePolicyEvaluation | null;
    request: import("@gitamesh/protocol").PushgatePendingRequest | null;
    audit: import("@gitamesh/protocol").PushgateAuditEntry | null;
    hook_response: Record<string, unknown>;
    waited_ms: number;
  }> {
    return this.request("POST", "/v1/pushgate/hook", {
      body: {
        ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
        agent: input.agent,
        event: input.event,
        payload: input.payload ?? {},
        ...(input.agentId !== undefined ? { agent_id: input.agentId } : {}),
        ...(input.repositoryId !== undefined
          ? { repository_id: input.repositoryId }
          : {}),
        ...(input.taskId !== undefined ? { task_id: input.taskId } : {}),
        ...(input.idleSeconds !== undefined
          ? { idle_seconds: input.idleSeconds }
          : {}),
        ...(input.createRequestOnGate !== undefined
          ? { create_request_on_gate: input.createRequestOnGate }
          : {}),
        ...(input.dispatchRelay !== undefined
          ? { dispatch_relay: input.dispatchRelay }
          : {}),
        ...(input.waitMs !== undefined ? { wait_ms: input.waitMs } : {}),
      },
    });
  }

  async getPushgateAnalytics(query?: {
    namespaceId?: string;
    auditLimit?: number;
  }): Promise<import("@gitamesh/protocol").PushgateAnalytics> {
    return this.request("GET", "/v1/pushgate/analytics", { query });
  }

  // --- Cloud Relay & Federated Internet Agent Mesh -------------------------

  async getRelayState(query?: {
    namespaceId?: string;
    frameLimit?: number;
  }): Promise<{
    generated_at: string;
    config: import("@gitamesh/protocol").RelayNodeConfig;
    peers: import("@gitamesh/protocol").RelayPeerNode[];
    federated_agents: import("@gitamesh/protocol").RelayFederatedAgent[];
    federated_tools: import("@gitamesh/protocol").RelayExposedTool[];
    frames: import("@gitamesh/protocol").RelayFrame[];
    ssh_spec: import("@gitamesh/protocol").RelaySshSpec;
    counts: {
      peers_total: number;
      peers_online: number;
      federated_agents_total: number;
      federated_tools_total: number;
      queued_frames: number;
      responded_frames: number;
    };
  }> {
    return this.request("GET", "/v1/relay/state", { query });
  }

  async configureRelay(input: {
    namespaceId?: string;
    nodeId?: string;
    displayName?: string;
    role?: import("@gitamesh/protocol").RelayNodeRole;
    region?: string;
    publicUrl?: string | null;
    hubUrl?: string | null;
    sharedSecret?: string;
    rotateSecret?: boolean;
    sshHost?: string | null;
    sshPort?: number;
    sshUser?: string;
    remoteForwardPort?: number;
    autoExposeLocalAgents?: boolean;
    exposedTools?: import("@gitamesh/protocol").RelayExposedTool[];
  }): Promise<{ config: import("@gitamesh/protocol").RelayNodeConfig }> {
    return this.request("POST", "/v1/relay/config", {
      body: {
        ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
        ...(input.nodeId ? { node_id: input.nodeId } : {}),
        ...(input.displayName ? { display_name: input.displayName } : {}),
        ...(input.role ? { role: input.role } : {}),
        ...(input.region ? { region: input.region } : {}),
        ...(input.publicUrl !== undefined ? { public_url: input.publicUrl } : {}),
        ...(input.hubUrl !== undefined ? { hub_url: input.hubUrl } : {}),
        ...(input.sharedSecret ? { shared_secret: input.sharedSecret } : {}),
        ...(input.rotateSecret !== undefined
          ? { rotate_secret: input.rotateSecret }
          : {}),
        ...(input.sshHost !== undefined ? { ssh_host: input.sshHost } : {}),
        ...(input.sshPort !== undefined ? { ssh_port: input.sshPort } : {}),
        ...(input.sshUser ? { ssh_user: input.sshUser } : {}),
        ...(input.remoteForwardPort !== undefined
          ? { remote_forward_port: input.remoteForwardPort }
          : {}),
        ...(input.autoExposeLocalAgents !== undefined
          ? { auto_expose_local_agents: input.autoExposeLocalAgents }
          : {}),
        ...(input.exposedTools !== undefined
          ? { exposed_tools: input.exposedTools }
          : {}),
      },
    });
  }

  async manageRelayPeers(input: {
    namespaceId?: string;
    operation?: "upsert" | "remove" | "heartbeat";
    nodeId: string;
    displayName?: string;
    role?: import("@gitamesh/protocol").RelayNodeRole;
    region?: string;
    endpointUrl?: string | null;
    transport?: import("@gitamesh/protocol").RelayTransportMode;
    sshHost?: string | null;
    sshPort?: number;
    sshUser?: string;
    sharedSecret?: string | null;
    status?: "online" | "tunnel_active" | "unreachable" | "offline";
    capabilities?: string[];
    agents?: Array<{
      agent_id: string;
      display_name?: string;
      runtime?: string;
      status?: string;
      capabilities?: string[];
    }>;
    tools?: Array<{
      name: string;
      description?: string;
      agent_id?: string | null;
      input_schema?: Record<string, unknown>;
    }>;
    latencyMs?: number | null;
  }): Promise<{
    peers: import("@gitamesh/protocol").RelayPeerNode[];
    peer: import("@gitamesh/protocol").RelayPeerNode | null;
  }> {
    return this.request("POST", "/v1/relay/peers", {
      body: {
        ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
        ...(input.operation ? { operation: input.operation } : {}),
        node_id: input.nodeId,
        ...(input.displayName ? { display_name: input.displayName } : {}),
        ...(input.role ? { role: input.role } : {}),
        ...(input.region ? { region: input.region } : {}),
        ...(input.endpointUrl !== undefined ? { endpoint_url: input.endpointUrl } : {}),
        ...(input.transport ? { transport: input.transport } : {}),
        ...(input.sshHost !== undefined ? { ssh_host: input.sshHost } : {}),
        ...(input.sshPort !== undefined ? { ssh_port: input.sshPort } : {}),
        ...(input.sshUser ? { ssh_user: input.sshUser } : {}),
        ...(input.sharedSecret !== undefined
          ? { shared_secret: input.sharedSecret }
          : {}),
        ...(input.status ? { status: input.status } : {}),
        ...(input.capabilities ? { capabilities: input.capabilities } : {}),
        ...(input.agents ? { agents: input.agents } : {}),
        ...(input.tools ? { tools: input.tools } : {}),
        ...(input.latencyMs !== undefined ? { latency_ms: input.latencyMs } : {}),
      },
    });
  }

  async invokeRelayRpc(input: {
    namespaceId?: string;
    frameId?: string;
    targetNodeId?: string;
    targetAgent?: string | null;
    method: import("@gitamesh/protocol").RelayRpcMethod;
    toolName?: string | null;
    params?: Record<string, unknown>;
    sourceNodeId?: string;
    sourceAgent?: string | null;
    timeoutSec?: number;
    forwardHttp?: boolean;
    waitMs?: number;
  }): Promise<{
    frame: import("@gitamesh/protocol").RelayFrame;
    routed_via: "local" | "direct-https" | "reverse-tunnel";
    waited_ms: number;
  }> {
    return this.request("POST", "/v1/relay/rpc", {
      body: {
        ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
        ...(input.frameId ? { frame_id: input.frameId } : {}),
        ...(input.targetNodeId ? { target_node_id: input.targetNodeId } : {}),
        ...(input.targetAgent !== undefined ? { target_agent: input.targetAgent } : {}),
        method: input.method,
        ...(input.toolName !== undefined ? { tool_name: input.toolName } : {}),
        params: input.params ?? {},
        ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
        ...(input.sourceAgent !== undefined ? { source_agent: input.sourceAgent } : {}),
        ...(input.timeoutSec !== undefined ? { timeout_sec: input.timeoutSec } : {}),
        ...(input.forwardHttp !== undefined ? { forward_http: input.forwardHttp } : {}),
        ...(input.waitMs !== undefined ? { wait_ms: input.waitMs } : {}),
      },
    });
  }

  async pollRelayTunnel(input: {
    namespaceId?: string;
    nodeId: string;
    limit?: number;
    markDelivered?: boolean;
    waitMs?: number;
  }): Promise<{
    node_id: string;
    count: number;
    frames: import("@gitamesh/protocol").RelayFrame[];
    waited_ms: number;
  }> {
    return this.request("POST", "/v1/relay/poll", {
      body: {
        ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
        node_id: input.nodeId,
        ...(input.limit !== undefined ? { limit: input.limit } : {}),
        ...(input.markDelivered !== undefined
          ? { mark_delivered: input.markDelivered }
          : {}),
        ...(input.waitMs !== undefined ? { wait_ms: input.waitMs } : {}),
      },
    });
  }

  async respondRelayTunnel(input: {
    namespaceId?: string;
    frameId: string;
    ok?: boolean;
    result?: Record<string, unknown> | null;
    error?: string | null;
    respondedByNode: string;
    respondedByAgent?: string | null;
    signature?: string;
  }): Promise<{ frame: import("@gitamesh/protocol").RelayFrame }> {
    return this.request("POST", "/v1/relay/respond", {
      body: {
        ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
        frame_id: input.frameId,
        ok: input.ok ?? true,
        ...(input.result !== undefined ? { result: input.result } : {}),
        ...(input.error !== undefined ? { error: input.error } : {}),
        responded_by_node: input.respondedByNode,
        ...(input.respondedByAgent !== undefined
          ? { responded_by_agent: input.respondedByAgent }
          : {}),
        ...(input.signature ? { signature: input.signature } : {}),
      },
    });
  }

  async getRelaySshSpec(input?: {
    namespaceId?: string;
    nodeId?: string;
    targetAgent?: string | null;
    sshHost?: string;
    sshUser?: string;
    sshPort?: number;
    remoteForwardPort?: number;
    localPort?: number;
  }): Promise<import("@gitamesh/protocol").RelaySshSpec> {
    return this.request("POST", "/v1/relay/ssh", {
      body: {
        ...(input?.namespaceId ? { namespace_id: input.namespaceId } : {}),
        ...(input?.nodeId ? { node_id: input.nodeId } : {}),
        ...(input?.targetAgent !== undefined
          ? { target_agent: input.targetAgent }
          : {}),
        ...(input?.sshHost ? { ssh_host: input.sshHost } : {}),
        ...(input?.sshUser ? { ssh_user: input.sshUser } : {}),
        ...(input?.sshPort !== undefined ? { ssh_port: input.sshPort } : {}),
        ...(input?.remoteForwardPort !== undefined
          ? { remote_forward_port: input.remoteForwardPort }
          : {}),
        ...(input?.localPort !== undefined ? { local_port: input.localPort } : {}),
      },
    });
  }

  async getRelayDeployManifest(query?: {
    namespaceId?: string;
  }): Promise<{
    node_id: string;
    wrangler_jsonc: string;
    cloudflare_worker_ts: string;
    dockerfile: string;
    fly_toml: string;
    ssh_systemd_unit: string;
  }> {
    return this.request("GET", "/v1/relay/deploy-manifest", { query });
  }

  async syncRelayFederation(input?: {
    namespaceId?: string;
    peer?: {
      nodeId: string;
      displayName?: string;
      role?: import("@gitamesh/protocol").RelayNodeRole;
      region?: string;
      endpointUrl?: string | null;
      transport?: import("@gitamesh/protocol").RelayTransportMode;
      sshHost?: string | null;
      sshPort?: number;
      sshUser?: string;
      status?: "online" | "tunnel_active" | "unreachable" | "offline";
      capabilities?: string[];
      agents?: Array<{
        agent_id: string;
        display_name?: string;
        runtime?: string;
        status?: string;
        capabilities?: string[];
      }>;
      tools?: Array<{
        name: string;
        description?: string;
        agent_id?: string | null;
        input_schema?: Record<string, unknown>;
      }>;
    };
    memories?: Array<{
      memoryId?: string;
      key: string;
      content: string;
      tags?: string[];
      sourceNodeId?: string;
      sourceAgent?: string | null;
      updatedAt?: string;
    }>;
  }): Promise<{
    synced_at: string;
    local_node: import("@gitamesh/protocol").RelayNodeConfig;
    upserted_peer: import("@gitamesh/protocol").RelayPeerNode | null;
    imported_memories_count: number;
    total_memories: number;
    memories: Array<{
      memory_id: string;
      key: string;
      content: string;
      tags: string[];
      source_node_id: string;
      source_agent: string | null;
      updated_at: string;
    }>;
    exported_bundle: {
      node: import("@gitamesh/protocol").RelayNodeConfig;
      agents: import("@gitamesh/protocol").RelayFederatedAgent[];
      tools: import("@gitamesh/protocol").RelayExposedTool[];
      memories: Array<{
        memory_id: string;
        key: string;
        content: string;
        tags: string[];
        source_node_id: string;
        source_agent: string | null;
        updated_at: string;
      }>;
    };
  }> {
    return this.request("POST", "/v1/relay/sync", {
      body: {
        ...(input?.namespaceId ? { namespace_id: input.namespaceId } : {}),
        ...(input?.peer
          ? {
              peer: {
                node_id: input.peer.nodeId,
                ...(input.peer.displayName ? { display_name: input.peer.displayName } : {}),
                ...(input.peer.role ? { role: input.peer.role } : {}),
                ...(input.peer.region ? { region: input.peer.region } : {}),
                ...(input.peer.endpointUrl !== undefined
                  ? { endpoint_url: input.peer.endpointUrl }
                  : {}),
                ...(input.peer.transport ? { transport: input.peer.transport } : {}),
                ...(input.peer.sshHost !== undefined ? { ssh_host: input.peer.sshHost } : {}),
                ...(input.peer.sshPort !== undefined ? { ssh_port: input.peer.sshPort } : {}),
                ...(input.peer.sshUser ? { ssh_user: input.peer.sshUser } : {}),
                ...(input.peer.status ? { status: input.peer.status } : {}),
                ...(input.peer.capabilities ? { capabilities: input.peer.capabilities } : {}),
                ...(input.peer.agents ? { agents: input.peer.agents } : {}),
                ...(input.peer.tools ? { tools: input.peer.tools } : {}),
              },
            }
          : {}),
        ...(input?.memories
          ? {
              memories: input.memories.map((m) => ({
                ...(m.memoryId ? { memory_id: m.memoryId } : {}),
                key: m.key,
                content: m.content,
                ...(m.tags ? { tags: m.tags } : {}),
                ...(m.sourceNodeId ? { source_node_id: m.sourceNodeId } : {}),
                ...(m.sourceAgent !== undefined ? { source_agent: m.sourceAgent } : {}),
                ...(m.updatedAt ? { updated_at: m.updatedAt } : {}),
              })),
            }
          : {}),
      },
    });
  }

  async listRelaySessions(query?: {
    namespaceId?: string;
    limit?: number;
  }): Promise<{
    namespace_id: string;
    count: number;
    sessions: Array<{
      session_id: string;
      namespace_id: string;
      target_address: string;
      target_node_id: string;
      target_agent: string | null;
      operator: string;
      status: "active" | "closed";
      command_count: number;
      commands: Array<{
        cmd_id: string;
        command: string;
        routed_via: "local" | "direct-https" | "reverse-tunnel";
        frame_id: string | null;
        pushgate_req_id: string | null;
        ok: boolean;
        output: string;
        structured_result: Record<string, unknown> | null;
        executed_at: string;
      }>;
      created_at: string;
      updated_at: string;
    }>;
  }> {
    return this.request("GET", "/v1/relay/sessions", { query });
  }

  async execRelayCommand(input: {
    namespaceId?: string;
    sessionId?: string;
    targetNodeId?: string;
    targetAgent?: string | null;
    command: string;
    operator?: string;
    requirePushgateApproval?: boolean;
    forwardHttp?: boolean;
  }): Promise<{
    session: {
      session_id: string;
      namespace_id: string;
      target_address: string;
      target_node_id: string;
      target_agent: string | null;
      operator: string;
      status: "active" | "closed";
      command_count: number;
      created_at: string;
      updated_at: string;
    };
    entry: {
      cmd_id: string;
      command: string;
      routed_via: "local" | "direct-https" | "reverse-tunnel";
      frame_id: string | null;
      pushgate_req_id: string | null;
      ok: boolean;
      output: string;
      structured_result: Record<string, unknown> | null;
      executed_at: string;
    };
  }> {
    return this.request("POST", "/v1/relay/exec", {
      body: {
        ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
        ...(input.sessionId ? { session_id: input.sessionId } : {}),
        ...(input.targetNodeId ? { target_node_id: input.targetNodeId } : {}),
        ...(input.targetAgent !== undefined ? { target_agent: input.targetAgent } : {}),
        command: input.command,
        ...(input.operator ? { operator: input.operator } : {}),
        ...(input.requirePushgateApproval !== undefined
          ? { require_pushgate_approval: input.requirePushgateApproval }
          : {}),
        ...(input.forwardHttp !== undefined ? { forward_http: input.forwardHttp } : {}),
      },
    });
  }

  async syncRelayTraces(input?: {
    namespaceId?: string;
    sourceNodeId?: string;
    includeLocalCatalystTraces?: boolean;
    ingestIntoCatalyst?: boolean;
    limit?: number;
    traces?: Array<{
      trace_id: string;
      name?: string;
      status?: "running" | "completed" | "failed" | "aborted";
      source_node_id?: string;
      source_agent?: string | null;
      repository_id?: string | null;
      task_id?: string | null;
      total_tokens?: number;
      total_cost_usd?: number;
      duration_ms?: number;
      eval_score?: number | null;
      span_count?: number;
      started_at?: string;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_traces_count: number;
    ingested_into_catalyst_count: number;
    total_federated_traces: number;
    traces: Array<{
      trace_id: string;
      name: string;
      status: "running" | "completed" | "failed" | "aborted";
      source_node_id: string;
      source_agent: string | null;
      repository_id: string | null;
      task_id: string | null;
      total_tokens: number;
      total_cost_usd: number;
      duration_ms: number;
      eval_score: number | null;
      span_count: number;
      started_at: string;
      synced_at: string;
    }>;
    summary: {
      total_tokens: number;
      total_cost_usd: number;
      avg_duration_ms: number;
      failed_count: number;
    };
  }> {
    return this.request("POST", "/v1/relay/traces-sync", {
      body: {
        ...(input?.namespaceId ? { namespace_id: input.namespaceId } : {}),
        ...(input?.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
        ...(input?.includeLocalCatalystTraces !== undefined
          ? { include_local_catalyst_traces: input.includeLocalCatalystTraces }
          : {}),
        ...(input?.ingestIntoCatalyst !== undefined
          ? { ingest_into_catalyst: input.ingestIntoCatalyst }
          : {}),
        ...(input?.limit !== undefined ? { limit: input.limit } : {}),
        ...(input?.traces ? { traces: input.traces } : {}),
      },
    });
  }

  async getRelayRoutingTable(query?: {
    namespaceId?: string;
    capability?: string;
    runtime?: string;
    region?: string;
    reachableOnly?: boolean;
  }): Promise<{
    generated_at: string;
    local_node_id: string;
    total_routes: number;
    reachable_routes: number;
    recommended_route: {
      mesh_uri: string;
      node_id: string;
      node_name: string;
      agent_id: string;
      display_name: string;
      runtime: string;
      status: string;
      region: string;
      capabilities: string[];
      preferred_transport: "local" | "direct-https" | "reverse-tunnel";
      fallback_transport: "ssh-tunnel" | "reverse-tunnel" | "none";
      endpoint_url: string | null;
      ssh_attach_cmd: string;
      estimated_latency_ms: number;
      reachable: boolean;
      exposed_tools: string[];
      score: number;
    } | null;
    routes: Array<{
      mesh_uri: string;
      node_id: string;
      node_name: string;
      agent_id: string;
      display_name: string;
      runtime: string;
      status: string;
      region: string;
      capabilities: string[];
      preferred_transport: "local" | "direct-https" | "reverse-tunnel";
      fallback_transport: "ssh-tunnel" | "reverse-tunnel" | "none";
      endpoint_url: string | null;
      ssh_attach_cmd: string;
      estimated_latency_ms: number;
      reachable: boolean;
      exposed_tools: string[];
      score: number;
    }>;
  }> {
    return this.request("GET", "/v1/relay/routes", { query });
  }

  async broadcastRelayRpc(body: {
    namespace_id?: string;
    targets?: string[];
    capability?: string;
    runtime?: string;
    region?: string;
    reachable_only?: boolean;
    include_local?: boolean;
    max_targets?: number;
    method:
      | "agent.message"
      | "agent.steer"
      | "agent.exec"
      | "tool.call"
      | "mcp.call"
      | "task.dispatch"
      | "ping";
    tool_name?: string | null;
    params?: Record<string, unknown>;
    source_node_id?: string;
    source_agent?: string | null;
    forward_http?: boolean;
  }): Promise<{
    broadcasted_at: string;
    source_node_id: string;
    method: string;
    matched_routes_count: number;
    dispatched_count: number;
    responded_count: number;
    queued_count: number;
    failed_count: number;
    deliveries: Array<{
      mesh_uri: string;
      node_id: string;
      agent_id: string | null;
      routed_via: "local" | "direct-https" | "reverse-tunnel";
      frame_id: string;
      status: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/broadcast", { body });
  }

  async compactRelayFrames(body?: {
    namespace_id?: string;
    target_node_id?: string;
    max_age_seconds?: number;
    prune_settled?: boolean;
    dry_run?: boolean;
  }): Promise<{
    compacted_at: string;
    dry_run: boolean;
    scanned_frames: number;
    expired_count: number;
    pruned_count: number;
    remaining_frames: number;
    counts_by_status: {
      queued: number;
      delivered: number;
      responded: number;
      failed: number;
      expired: number;
    };
    expired_frame_ids: string[];
    pruned_frame_ids: string[];
  }> {
    return this.request("POST", "/v1/relay/gc", { body: body ?? {} });
  }

  async getRelayTopology(query?: { namespaceId?: string }): Promise<{
    generated_at: string;
    local_node_id: string;
    nodes: Array<{
      node_id: string;
      display_name: string;
      role: string;
      region: string;
      is_local: boolean;
      status: string;
      transport: string;
      endpoint_url: string | null;
      agent_count: number;
      tool_count: number;
      latency_ms: number;
    }>;
    links: Array<{
      from_node_id: string;
      to_node_id: string;
      transport: string;
      status: string;
      latency_ms: number;
      queued_frames: number;
      responded_frames: number;
    }>;
    regions: Array<{
      region: string;
      node_count: number;
      online_node_count: number;
      agent_count: number;
      avg_latency_ms: number;
    }>;
    summary: {
      total_nodes: number;
      online_nodes: number;
      total_links: number;
      healthy_links: number;
      total_regions: number;
      avg_latency_ms: number;
      max_latency_ms: number;
    };
  }> {
    return this.request("GET", "/v1/relay/topology", { query });
  }

  async diagnoseRelayHealth(query?: { namespaceId?: string }): Promise<{
    diagnosed_at: string;
    local_node_id: string;
    overall_status: "healthy" | "degraded";
    score: number;
    checks: Array<{
      id: string;
      title: string;
      status: "ok" | "warn" | "error";
      detail: string;
      remediation: string | null;
    }>;
    topology_summary: {
      total_nodes: number;
      online_nodes: number;
      total_links: number;
      healthy_links: number;
      total_regions: number;
      avg_latency_ms: number;
      max_latency_ms: number;
    };
  }> {
    return this.request("GET", "/v1/relay/doctor", { query });
  }

  async delegateRelayTask(body: {
    namespace_id?: string;
    target_address?: string;
    capability?: string;
    runtime?: string;
    region?: string;
    prefer_remote?: boolean;
    repository_id?: string;
    workflow_id?: string;
    title: string;
    description?: string;
    priority?: number;
    required_capabilities?: string[];
    source_node_id?: string;
    source_agent?: string | null;
    forward_http?: boolean;
  }): Promise<{
    delegation_id: string;
    title: string;
    repository_id: string;
    workflow_id: string;
    target_mesh_uri: string;
    target_node_id: string;
    target_agent: string | null;
    routed_via: "local" | "direct-https" | "reverse-tunnel";
    frame_id: string;
    frame_status: string;
    dispatched_task_id: string | null;
    delegated_at: string;
  }> {
    return this.request("POST", "/v1/relay/delegate-task", { body });
  }

  /**
   * Replicates and synchronizes mesh lifecycle events across Cloud Relay nodes
   * (`POST /v1/relay/events/sync`).
   */
  async syncRelayEvents(body?: {
    namespace_id?: string;
    source_node_id?: string;
    region?: string;
    include_local_events?: boolean;
    event_type_prefix?: string;
    limit?: number;
    events?: Array<{
      event_id: string;
      event_type: string;
      occurred_at?: string;
      source_node_id?: string;
      region?: string;
      agent_id?: string | null;
      repository_id?: string | null;
      workflow_id?: string | null;
      task_id?: string | null;
      summary?: string;
      payload?: Record<string, unknown>;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_events_count: number;
    total_replicated_events: number;
    events: Array<{
      event_id: string;
      event_type: string;
      occurred_at: string;
      source_node_id: string;
      region: string;
      agent_id: string | null;
      repository_id: string | null;
      workflow_id: string | null;
      task_id: string | null;
      summary: string;
      payload: Record<string, unknown>;
      synced_at: string;
    }>;
    by_node: Record<string, number>;
    by_type_prefix: Record<string, number>;
  }> {
    return this.request("POST", "/v1/relay/events/sync", { body: body ?? {} });
  }

  /**
   * Queries and filters replicated cross-mesh lifecycle events
   * (`GET /v1/relay/events/query`).
   */
  async queryRelayEvents(query?: {
    namespaceId?: string;
    sourceNodeId?: string;
    region?: string;
    eventTypePrefix?: string;
    agentId?: string;
    repositoryId?: string;
    taskId?: string;
    query?: string;
    limit?: number;
  }): Promise<{
    queried_at: string;
    local_node_id: string;
    total_matched: number;
    events: Array<{
      event_id: string;
      event_type: string;
      occurred_at: string;
      source_node_id: string;
      region: string;
      agent_id: string | null;
      repository_id: string | null;
      workflow_id: string | null;
      task_id: string | null;
      summary: string;
      payload: Record<string, unknown>;
      synced_at: string;
    }>;
    by_node: Record<string, number>;
    by_type_prefix: Record<string, number>;
  }> {
    return this.request("GET", "/v1/relay/events/query", { query });
  }

  /**
   * Replicates and synchronizes advisory path locks across Cloud Relay nodes
   * (`POST /v1/relay/locks/sync`).
   */
  async syncRelayLocks(body?: {
    namespace_id?: string;
    source_node_id?: string;
    region?: string;
    repository_id?: string;
    include_local_locks?: boolean;
    locks?: Array<{
      lock_id: string;
      repository_id?: string;
      paths: string[];
      source_node_id?: string;
      region?: string;
      agent_id: string;
      holder_display_name?: string | null;
      task_id?: string | null;
      acquired_at?: string;
      expires_at?: string;
      released?: boolean;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_locks_count: number;
    active_federated_locks_count: number;
    locks: Array<{
      lock_id: string;
      repository_id: string;
      paths: string[];
      source_node_id: string;
      region: string;
      agent_id: string;
      holder_display_name: string | null;
      task_id: string | null;
      acquired_at: string;
      expires_at: string;
      synced_at: string;
    }>;
    by_node: Record<string, number>;
  }> {
    return this.request("POST", "/v1/relay/locks/sync", { body: body ?? {} });
  }

  /**
   * Probes local and federated cross-mesh advisory path locks for conflicts
   * (`POST /v1/relay/locks/probe`).
   */
  async probeRelayLocks(body: {
    namespace_id?: string;
    repository_id?: string;
    paths: string[];
    exclude_agent_id?: string;
    exclude_node_id?: string;
  }): Promise<{
    probed_at: string;
    local_node_id: string;
    repository_id: string | null;
    requested_paths: string[];
    safe_to_edit: boolean;
    conflict_count: number;
    conflicts: Array<{
      lock_id: string;
      repository_id: string;
      paths: string[];
      source_node_id: string;
      region: string;
      agent_id: string;
      holder_display_name: string | null;
      task_id: string | null;
      acquired_at: string;
      expires_at: string;
      synced_at: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/locks/probe", { body });
  }

  /**
   * Computes a single-call federated cross-mesh wakeup digest
   * (`GET /v1/relay/digest`).
   */
  async getRelayDigest(query?: {
    namespaceId?: string;
    agentId?: string;
    repositoryId?: string;
  }): Promise<{
    generated_at: string;
    local_node: {
      node_id: string;
      display_name: string;
      role: string;
      region: string;
      health_status: "healthy" | "degraded" | "warning";
      health_score: number;
    };
    topology_summary: {
      total_nodes: number;
      online_nodes: number;
      total_links: number;
      healthy_links: number;
      total_regions: number;
      avg_latency_ms: number;
    };
    routing_summary: {
      total_routes: number;
      reachable_routes: number;
      recommended_route_uri: string | null;
    };
    mailbox_summary: {
      queued_frames_for_local_node: number;
      total_queued_frames_across_mesh: number;
      recent_delegated_tasks_count: number;
    };
    federation_summary: {
      active_federated_locks_count: number;
      total_replicated_events_count: number;
      total_federated_memories_count: number;
      total_federated_traces_count: number;
      active_ssh_sessions_count: number;
    };
    agent_focus: {
      agent_id: string | null;
      unread_mesh_messages_count: number;
      active_locks_held_count: number;
      queued_inbound_frames_count: number;
      action_items: string[];
    };
  }> {
    return this.request("GET", "/v1/relay/digest", { query });
  }

  /**
   * Replicates and synchronizes Pushgate human-in-the-loop approval gates and
   * questions across Cloud Relay nodes (`POST /v1/relay/approvals/sync`).
   */
  async syncRelayApprovals(body?: {
    namespace_id?: string;
    source_node_id?: string;
    region?: string;
    include_local_approvals?: boolean;
    include_resolved?: boolean;
    approvals?: Array<{
      req_id?: string;
      request_id?: string;
      kind?: "approval" | "question";
      status?: "pending" | "resolved" | "expired";
      title?: string;
      body?: string;
      summary?: string;
      risk?: "low" | "medium" | "high";
      risk_tier?: "low" | "medium" | "high";
      source_node_id?: string;
      region?: string;
      agent_id?: string | null;
      repository_id?: string | null;
      task_id?: string | null;
      decision?: string | null;
      resolved_by?: string | null;
      created_at?: string;
      resolved_at?: string | null;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_approvals_count: number;
    pending_approvals_count: number;
    total_approvals_count: number;
    approvals: Array<{
      req_id: string;
      kind: "approval" | "question";
      status: "pending" | "resolved" | "expired";
      title: string;
      body: string;
      risk: "low" | "medium" | "high";
      source_node_id: string;
      region: string;
      agent_id: string | null;
      repository_id: string | null;
      task_id: string | null;
      decision: string | null;
      resolved_by: string | null;
      created_at: string;
      resolved_at: string | null;
      synced_at: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/approvals/sync", { body: body ?? {} });
  }

  /**
   * Resolves a local or federated cross-mesh Pushgate approval or question
   * (`POST /v1/relay/approvals/resolve`).
   */
  async resolveRelayApproval(body: {
    namespace_id?: string;
    req_id?: string;
    request_id?: string;
    source_node_id?: string;
    target_node_id?: string;
    decision: "ALLOW" | "DENY" | string;
    resolved_by?: string | null;
    actor?: string;
    forward_http?: boolean;
  }): Promise<{
    resolved_at: string;
    approval: {
      req_id: string;
      kind: "approval" | "question";
      status: "pending" | "resolved" | "expired";
      title: string;
      body: string;
      risk: "low" | "medium" | "high";
      source_node_id: string;
      region: string;
      agent_id: string | null;
      repository_id: string | null;
      task_id: string | null;
      decision: string | null;
      resolved_by: string | null;
      created_at: string;
      resolved_at: string | null;
      synced_at: string;
    };
    routed_via: "local" | "direct-https" | "reverse-tunnel";
    frame_id: string | null;
  }> {
    return this.request("POST", "/v1/relay/approvals/resolve", { body });
  }

  /**
   * Exports a secret-redacted portable Cloud Relay state bundle
   * (`GET /v1/relay/bundle`).
   */
  async exportRelayBundle(query?: {
    namespaceId?: string;
    includeEventsLimit?: number;
  }): Promise<{
    format: "gitamesh-relay-bundle-v1";
    exported_at: string;
    namespace_id: string;
    source_node: Record<string, unknown>;
    peers: Array<Record<string, unknown>>;
    federated_memories: Array<Record<string, unknown>>;
    federated_traces: Array<Record<string, unknown>>;
    federated_locks: Array<Record<string, unknown>>;
    replicated_events: Array<Record<string, unknown>>;
    federated_approvals: Array<Record<string, unknown>>;
    counts: {
      peers: number;
      federated_memories: number;
      federated_traces: number;
      federated_locks: number;
      replicated_events: number;
      federated_approvals: number;
    };
  }> {
    return this.request("GET", "/v1/relay/bundle", { query });
  }

  /**
   * Imports a portable Cloud Relay state bundle into local federated Relay
   * state (`POST /v1/relay/bundle/import`).
   */
  async importRelayBundle(body: {
    namespace_id?: string;
    bundle: Record<string, unknown>;
    dry_run?: boolean;
    ingest_traces_into_catalyst?: boolean;
  }): Promise<{
    imported_at: string;
    dry_run: boolean;
    target_node_id: string;
    source_node_id: string | null;
    imported_counts: {
      peers: number;
      federated_memories: number;
      federated_traces: number;
      federated_locks: number;
      replicated_events: number;
      federated_approvals: number;
    };
    totals_after: {
      peers: number;
      federated_memories: number;
      federated_traces: number;
      federated_locks: number;
      replicated_events: number;
      federated_approvals: number;
    };
  }> {
    return this.request("POST", "/v1/relay/bundle/import", { body });
  }

  /**
   * Evaluates cross-mesh capability coverage, single-point-of-failure
   * capabilities, and fleet readiness (`GET /v1/relay/readiness`).
   */
  async getRelayReadiness(query?: {
    namespaceId?: string;
    repositoryId?: string;
    requiredCapabilities?: string;
  }): Promise<{
    evaluated_at: string;
    local_node_id: string;
    fleet_ready: boolean;
    readiness_score: number;
    totals: {
      total_agents: number;
      reachable_agents: number;
      total_regions: number;
      total_capabilities: number;
      spof_capabilities_count: number;
      uncovered_capabilities_count: number;
      waiting_tasks_count: number;
      unserviceable_tasks_count: number;
    };
    capability_matrix: Array<{
      capability: string;
      reachable_agents_count: number;
      total_agents_count: number;
      regions: string[];
      runtimes: string[];
      single_point_of_failure: boolean;
      waiting_tasks_count: number;
      status: "covered" | "spof" | "uncovered";
    }>;
    runtime_distribution: Record<string, number>;
    region_distribution: Record<string, number>;
    unserviceable_tasks: Array<{
      task_id: string;
      title: string;
      missing_capabilities: string[];
    }>;
  }> {
    return this.request("GET", "/v1/relay/readiness", { query });
  }

  /**
   * Atomically hands off a task and its context across the Cloud Relay
   * internet mesh (`POST /v1/relay/handoff`).
   */
  async handoffRelayTask(body: {
    namespace_id?: string;
    task_id: string;
    from_agent: string;
    target_address?: string;
    capability?: string;
    runtime?: string;
    region?: string;
    prefer_remote?: boolean;
    summary: string;
    next_steps?: string[];
    memory_entries?: Array<{
      key: string;
      content: string;
      tags?: string[];
    }>;
    forward_http?: boolean;
  }): Promise<{
    handoff_id: string;
    handed_off_at: string;
    task_id: string;
    from_agent: string;
    source_node_id: string;
    target_mesh_uri: string;
    target_node_id: string;
    target_agent_id: string | null;
    routed_via: "local" | "direct-https" | "reverse-tunnel";
    frame_id: string;
    frame_status: "queued" | "delivered" | "responded" | "failed" | "expired";
    released_locks_count: number;
    synced_memories_count: number;
    summary: string;
    next_steps: string[];
  }> {
    return this.request("POST", "/v1/relay/handoff", { body });
  }

  async failoverRelayNode(body?: {
    namespace_id?: string;
    failed_node_id?: string;
    fallback_node_id?: string;
    capability?: string;
    runtime?: string;
    region?: string;
    release_locks?: boolean;
    mark_offline?: boolean;
    dry_run?: boolean;
  }): Promise<{
    failover_id: string;
    evaluated_at: string;
    dry_run: boolean;
    local_node_id: string;
    failed_node_ids: string[];
    fallback_node_id: string | null;
    marked_offline_count: number;
    rerouted_frames_count: number;
    unroutable_frames_count: number;
    released_federated_locks_count: number;
    rerouted_frames: Array<{
      frame_id: string;
      method: string;
      tool_name: string | null;
      from_node_id: string;
      to_node_id: string;
      to_agent_id: string | null;
      to_mesh_uri: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/failover", { body: body ?? {} });
  }

  async syncRelayPolicies(body?: {
    namespace_id?: string;
    source_node_id?: string;
    region?: string;
    include_local_policies?: boolean;
    prompts?: Array<{
      prompt_id?: string;
      name: string;
      version?: string;
      template: string;
      variables?: string[];
      source_node_id?: string;
      region?: string;
    }>;
    guardrails?: Array<{
      guardrail_id?: string;
      name: string;
      stage?: "input" | "output" | "tool" | "both";
      detector_type?: string;
      action?: "allow" | "warn" | "mask" | "block";
      enabled?: boolean;
      source_node_id?: string;
      region?: string;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_prompts_count: number;
    imported_guardrails_count: number;
    total_prompts_count: number;
    total_guardrails_count: number;
    prompts: Array<{
      prompt_id: string;
      name: string;
      version: string;
      template: string;
      variables: string[];
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
    guardrails: Array<{
      guardrail_id: string;
      name: string;
      stage: "input" | "output" | "tool" | "both";
      detector_type: string;
      action: "allow" | "warn" | "mask" | "block";
      enabled: boolean;
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/policies/sync", { body: body ?? {} });
  }

  /**
   * Replicates and synchronizes Catalyst evaluation datasets and benchmark experiments across Cloud Relay nodes (`POST /v1/relay/evals/sync`).
   */
  async syncRelayEvals(body?: {
    namespace_id?: string;
    source_node_id?: string;
    region?: string;
    include_local_evals?: boolean;
    datasets?: Array<{
      dataset_id?: string;
      name: string;
      description?: string;
      item_count?: number;
      source_node_id?: string;
      region?: string;
    }>;
    experiments?: Array<{
      experiment_id?: string;
      dataset_id?: string;
      name: string;
      status?: "pending" | "running" | "completed" | "failed";
      total_items?: number;
      evaluated_items?: number;
      pass_rate?: number;
      metrics?: string[];
      source_node_id?: string;
      region?: string;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_datasets_count: number;
    imported_experiments_count: number;
    total_datasets_count: number;
    total_experiments_count: number;
    avg_pass_rate: number;
    datasets: Array<{
      dataset_id: string;
      name: string;
      description: string;
      item_count: number;
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
    experiments: Array<{
      experiment_id: string;
      dataset_id: string;
      name: string;
      status: "pending" | "running" | "completed" | "failed";
      total_items: number;
      evaluated_items: number;
      pass_rate: number;
      metrics: string[];
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/evals/sync", { body: body ?? {} });
  }

  /**
   * Replicates and synchronizes Catalyst red-team adversarial campaign runs across Cloud Relay nodes (`POST /v1/relay/redteam/sync`).
   */
  async syncRelayRedTeam(body?: {
    namespace_id?: string;
    source_node_id?: string;
    region?: string;
    include_local_runs?: boolean;
    runs?: Array<{
      run_id?: string;
      name: string;
      description?: string;
      agent_id?: string | null;
      detectors?: string[];
      status?: "completed" | "failed";
      total_cases?: number;
      passed_cases?: number;
      failed_cases?: number;
      pass_rate?: number;
      source_node_id?: string;
      region?: string;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_runs_count: number;
    total_runs_count: number;
    total_cases: number;
    total_failed_cases: number;
    avg_pass_rate: number;
    runs: Array<{
      run_id: string;
      name: string;
      description: string;
      agent_id: string | null;
      detectors: string[];
      status: "completed" | "failed";
      total_cases: number;
      passed_cases: number;
      failed_cases: number;
      pass_rate: number;
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/redteam/sync", { body: body ?? {} });
  }

  /**
   * Replicates and synchronizes signed outbound webhook subscriptions across Cloud Relay nodes (`POST /v1/relay/webhooks/sync`).
   */
  async syncRelayWebhooks(body?: {
    namespace_id?: string;
    source_node_id?: string;
    region?: string;
    include_local_webhooks?: boolean;
    webhooks?: Array<{
      webhook_id?: string;
      url: string;
      description?: string;
      event_types?: string[];
      enabled?: boolean;
      has_secret?: boolean;
      source_node_id?: string;
      region?: string;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_webhooks_count: number;
    total_webhooks_count: number;
    enabled_webhooks_count: number;
    webhooks: Array<{
      webhook_id: string;
      url: string;
      description: string;
      event_types: string[];
      enabled: boolean;
      has_secret: boolean;
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/webhooks/sync", { body: body ?? {} });
  }

  /**
   * Replicates and synchronizes declarative workflow blueprints across Cloud Relay nodes (`POST /v1/relay/blueprints/sync`).
   */
  async syncRelayBlueprints(body?: {
    namespace_id?: string;
    source_node_id?: string;
    region?: string;
    include_local_blueprints?: boolean;
    blueprints?: Array<{
      blueprint_id?: string;
      workflow_id?: string | null;
      name: string;
      version?: string;
      step_count?: number;
      required_capabilities?: string[];
      source_node_id?: string;
      region?: string;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_blueprints_count: number;
    total_blueprints_count: number;
    total_steps_count: number;
    blueprints: Array<{
      blueprint_id: string;
      workflow_id: string | null;
      name: string;
      version: string;
      step_count: number;
      required_capabilities: string[];
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/blueprints/sync", { body: body ?? {} });
  }

  /**
   * Replicates and synchronizes agent fleet SLA, reliability, and cost scorecards across Cloud Relay nodes (`POST /v1/relay/scorecards/sync`).
   */
  async syncRelayScorecards(body?: {
    namespace_id?: string;
    source_node_id?: string;
    region?: string;
    include_local_scorecards?: boolean;
    scorecards?: Array<{
      scorecard_id?: string;
      agent_id: string;
      display_name?: string;
      runtime?: string;
      status?: string;
      completed_attempts?: number;
      failed_attempts?: number;
      success_rate?: number;
      reliability_score?: number;
      total_tokens?: number;
      total_cost_usd?: number;
      source_node_id?: string;
      region?: string;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_scorecards_count: number;
    total_scorecards_count: number;
    avg_reliability_score: number;
    total_completed_attempts: number;
    total_cost_usd: number;
    scorecards: Array<{
      scorecard_id: string;
      agent_id: string;
      display_name: string;
      runtime: string;
      status: string;
      completed_attempts: number;
      failed_attempts: number;
      success_rate: number;
      reliability_score: number;
      total_tokens: number;
      total_cost_usd: number;
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/scorecards/sync", { body: body ?? {} });
  }

  /**
   * Replicates and synchronizes verified integration queue and merge candidates across Cloud Relay nodes (`POST /v1/relay/integrations/sync`).
   */
  async syncRelayIntegrations(body?: {
    namespace_id?: string;
    source_node_id?: string;
    region?: string;
    include_local_integrations?: boolean;
    integrations?: Array<{
      integration_id?: string;
      repository_id?: string;
      task_id?: string;
      source_branch: string;
      target_branch?: string;
      status?: string;
      changed_paths?: string[];
      conflict_reason?: string | null;
      source_node_id?: string;
      region?: string;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_integrations_count: number;
    total_integrations_count: number;
    ready_or_integrated_count: number;
    conflicted_count: number;
    integrations: Array<{
      integration_id: string;
      repository_id: string;
      task_id: string;
      source_branch: string;
      target_branch: string;
      status: string;
      changed_paths: string[];
      conflict_reason: string | null;
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/integrations/sync", { body: body ?? {} });
  }

  /**
   * Replicates and synchronizes worker devices and Git worktree topology across Cloud Relay nodes (`POST /v1/relay/devices/sync`).
   */
  async syncRelayDevices(body?: {
    namespace_id?: string;
    source_node_id?: string;
    region?: string;
    include_local_devices?: boolean;
    devices?: Array<{
      device_id?: string;
      hostname: string;
      display_name?: string;
      capabilities?: string[];
      status?: string;
      agent_id?: string;
      source_node_id?: string;
      region?: string;
    }>;
    worktrees?: Array<{
      worktree_id?: string;
      repository_id?: string;
      canonical_path: string;
      head_sha?: string;
      branch?: string | null;
      dirty?: boolean;
      source_node_id?: string;
      region?: string;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_devices_count: number;
    imported_worktrees_count: number;
    total_devices_count: number;
    online_devices_count: number;
    total_worktrees_count: number;
    devices: Array<{
      device_id: string;
      hostname: string;
      display_name: string;
      capabilities: string[];
      status: string;
      agent_id: string;
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
    worktrees: Array<{
      worktree_id: string;
      repository_id: string;
      canonical_path: string;
      head_sha: string;
      branch: string | null;
      dirty: boolean;
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/devices/sync", { body: body ?? {} });
  }

  /**
   * Replicates and synchronizes active workspace sessions and running task execution attempts across Cloud Relay nodes (`POST /v1/relay/workspace-sessions/sync`).
   */
  async syncRelayWorkspaceSessions(body?: {
    namespace_id?: string;
    source_node_id?: string;
    region?: string;
    include_local_sessions?: boolean;
    workspace_sessions?: Array<{
      workspace_session_id?: string;
      repository_id?: string;
      worktree_id?: string;
      agent_id: string;
      branch?: string | null;
      head_sha?: string;
      status?: string;
      source_node_id?: string;
      region?: string;
    }>;
    active_attempts?: Array<{
      attempt_id?: string;
      task_id: string;
      agent_id?: string;
      workspace_session_id?: string;
      status?: string;
      fencing_token?: number | null;
      source_node_id?: string;
      region?: string;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_sessions_count: number;
    imported_attempts_count: number;
    total_sessions_count: number;
    active_sessions_count: number;
    total_active_attempts_count: number;
    workspace_sessions: Array<{
      workspace_session_id: string;
      repository_id: string;
      worktree_id: string;
      agent_id: string;
      branch: string | null;
      head_sha: string;
      status: string;
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
    active_attempts: Array<{
      attempt_id: string;
      task_id: string;
      agent_id: string;
      workspace_session_id: string;
      status: string;
      fencing_token: number | null;
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/workspace-sessions/sync", {
      body: body ?? {},
    });
  }

  /**
   * Replicates and synchronizes active resource claims and lease fencing tokens across Cloud Relay nodes (`POST /v1/relay/resource-claims/sync`).
   */
  async syncRelayResourceClaims(body?: {
    namespace_id?: string;
    source_node_id?: string;
    region?: string;
    include_local_claims?: boolean;
    resource_claims?: Array<{
      resource_claim_id?: string;
      repository_id?: string;
      task_id?: string;
      attempt_id?: string;
      resource_type?: string;
      resource_key: string;
      mode?: string;
      lease_id?: string;
      fencing_token?: number;
      expires_at?: string;
      source_node_id?: string;
      region?: string;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_claims_count: number;
    total_claims_count: number;
    exclusive_or_write_claims_count: number;
    max_fencing_token: number;
    resource_claims: Array<{
      resource_claim_id: string;
      repository_id: string;
      task_id: string;
      attempt_id: string;
      resource_type: string;
      resource_key: string;
      mode: string;
      lease_id: string;
      fencing_token: number;
      expires_at: string;
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/resource-claims/sync", {
      body: body ?? {},
    });
  }

  /**
   * Replicates and synchronizes agent presence, runtime capabilities, and access modes across Cloud Relay nodes (`POST /v1/relay/agents/sync`).
   */
  async syncRelayAgents(body?: {
    namespace_id?: string;
    source_node_id?: string;
    region?: string;
    include_local_agents?: boolean;
    agents?: Array<{
      agent_id: string;
      display_name?: string;
      runtime?: string;
      version?: string;
      capabilities?: string[];
      status?: string;
      access_mode?: string;
      last_heartbeat_at?: string | null;
      source_node_id?: string;
      region?: string;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_agents_count: number;
    total_agents_count: number;
    online_agents_count: number;
    distinct_capabilities_count: number;
    agents: Array<{
      agent_id: string;
      display_name: string;
      runtime: string;
      version: string;
      capabilities: string[];
      status: string;
      access_mode: string;
      last_heartbeat_at: string | null;
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/agents/sync", {
      body: body ?? {},
    });
  }

  /**
   * Replicates and synchronizes property-graph projector checkpoints, event cursor watermarks, and graph node/edge counts across Cloud Relay nodes (`POST /v1/relay/checkpoints/sync`).
   */
  async syncRelayCheckpoints(body?: {
    namespace_id?: string;
    source_node_id?: string;
    region?: string;
    include_local_checkpoints?: boolean;
    checkpoints?: Array<{
      checkpoint_id?: string;
      projector_id?: string;
      projection_version?: number;
      last_applied_cursor?: number;
      latest_source_cursor?: number;
      graph_nodes_count?: number;
      graph_edges_count?: number;
      source_node_id?: string;
      region?: string;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_checkpoints_count: number;
    total_checkpoints_count: number;
    current_checkpoints_count: number;
    total_graph_nodes_count: number;
    total_graph_edges_count: number;
    checkpoints: Array<{
      checkpoint_id: string;
      projector_id: string;
      projection_version: number;
      last_applied_cursor: number;
      latest_source_cursor: number;
      lag_events: number;
      graph_nodes_count: number;
      graph_edges_count: number;
      is_current: boolean;
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/checkpoints/sync", {
      body: body ?? {},
    });
  }

  async syncRelayAnomalies(body?: {
    namespace_id?: string;
    source_node_id?: string;
    region?: string;
    include_local_anomalies?: boolean;
    anomalies?: Array<{
      anomaly_id?: string;
      trace_id: string;
      name?: string;
      agent_id?: string | null;
      repository_id?: string | null;
      task_id?: string | null;
      status?: string;
      severity?: "warning" | "critical";
      kinds?: string[];
      reasons?: string[];
      duration_ms?: number | null;
      total_tokens?: number;
      total_cost_usd?: number;
      error_span_count?: number;
      max_same_tool_calls?: number;
      source_node_id?: string;
      region?: string;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_anomalies_count: number;
    total_anomalies_count: number;
    critical_anomalies_count: number;
    distinct_kinds_count: number;
    anomalies: Array<{
      anomaly_id: string;
      trace_id: string;
      name: string;
      agent_id: string | null;
      repository_id: string | null;
      task_id: string | null;
      status: string;
      severity: "warning" | "critical";
      kinds: string[];
      reasons: string[];
      duration_ms: number | null;
      total_tokens: number;
      total_cost_usd: number;
      error_span_count: number;
      max_same_tool_calls: number;
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/anomalies/sync", {
      body: body ?? {},
    });
  }

  async syncRelayBudgets(body?: {
    namespace_id?: string;
    source_node_id?: string;
    region?: string;
    include_local_budgets?: boolean;
    max_total_tokens?: number;
    max_total_cost_usd?: number;
    max_single_trace_tokens?: number;
    max_single_trace_cost_usd?: number;
    max_single_trace_duration_ms?: number;
    budgets?: Array<{
      budget_id?: string;
      within_budget?: boolean;
      trace_count?: number;
      prompt_tokens?: number;
      completion_tokens?: number;
      total_tokens?: number;
      total_cost_usd?: number;
      max_duration_ms?: number;
      breach_count?: number;
      breach_kinds?: string[];
      source_node_id?: string;
      region?: string;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_budgets_count: number;
    total_budgets_count: number;
    within_budget_nodes_count: number;
    over_budget_nodes_count: number;
    mesh_total_tokens: number;
    mesh_total_cost_usd: number;
    budgets: Array<{
      budget_id: string;
      within_budget: boolean;
      trace_count: number;
      prompt_tokens: number;
      completion_tokens: number;
      total_tokens: number;
      total_cost_usd: number;
      max_duration_ms: number;
      breach_count: number;
      breach_kinds: string[];
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/budgets/sync", {
      body: body ?? {},
    });
  }

  async syncRelayBottlenecks(body?: {
    namespace_id?: string;
    source_node_id?: string;
    region?: string;
    include_local_bottlenecks?: boolean;
    bottlenecks?: Array<{
      bottleneck_id?: string;
      workflow_id: string;
      workflow_name?: string;
      repository_id?: string;
      all_settled?: boolean;
      project_remaining_span?: number;
      critical_path_count?: number;
      ready_critical_count?: number;
      parallelism_width?: number;
      top_bottleneck_task_id?: string | null;
      top_bottleneck_score?: number;
      source_node_id?: string;
      region?: string;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_bottlenecks_count: number;
    total_bottlenecks_count: number;
    active_workflows_count: number;
    total_critical_path_tasks_count: number;
    max_bottleneck_score: number;
    bottlenecks: Array<{
      bottleneck_id: string;
      workflow_id: string;
      workflow_name: string;
      repository_id: string;
      all_settled: boolean;
      project_remaining_span: number;
      critical_path_count: number;
      ready_critical_count: number;
      parallelism_width: number;
      top_bottleneck_task_id: string | null;
      top_bottleneck_score: number;
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/bottlenecks/sync", {
      body: body ?? {},
    });
  }

  async syncRelayDependencyAudits(body?: {
    namespace_id?: string;
    source_node_id?: string;
    region?: string;
    include_local_audits?: boolean;
    audits?: Array<{
      audit_id?: string;
      healthy?: boolean;
      scanned_task_count?: number;
      issue_count?: number;
      cycle_count?: number;
      stranded_count?: number;
      issue_kinds?: string[];
      source_node_id?: string;
      region?: string;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_audits_count: number;
    total_audits_count: number;
    healthy_nodes_count: number;
    unhealthy_nodes_count: number;
    total_issues_count: number;
    total_cycles_count: number;
    audits: Array<{
      audit_id: string;
      healthy: boolean;
      scanned_task_count: number;
      issue_count: number;
      cycle_count: number;
      stranded_count: number;
      issue_kinds: string[];
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/dependency-audits/sync", {
      body: body ?? {},
    });
  }

  async syncRelayIntegrityAudits(body?: {
    namespace_id?: string;
    source_node_id?: string;
    region?: string;
    include_local_audits?: boolean;
    audits?: Array<{
      integrity_audit_id?: string;
      audit_id?: string;
      healthy?: boolean;
      schema_up_to_date?: boolean;
      applied_schema_version?: number;
      violation_count?: number;
      violation_codes?: string[];
      violation_kinds?: string[];
      tasks_count?: number;
      events_count?: number;
      active_attempts_count?: number;
      source_node_id?: string;
      region?: string;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_audits_count: number;
    total_audits_count: number;
    healthy_nodes_count: number;
    unhealthy_nodes_count: number;
    total_violations_count: number;
    audits: Array<{
      integrity_audit_id: string;
      healthy: boolean;
      schema_up_to_date: boolean;
      applied_schema_version: number;
      violation_count: number;
      violation_codes: string[];
      tasks_count: number;
      events_count: number;
      active_attempts_count: number;
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/integrity-audits/sync", {
      body: body ?? {},
    });
  }

  async syncRelayPushgateAnalytics(body?: {
    namespace_id?: string;
    source_node_id?: string;
    region?: string;
    include_local_analytics?: boolean;
    analytics?: Array<{
      analytics_id?: string;
      mode?: string;
      pending_total?: number;
      pending_high_risk?: number;
      total_events?: number;
      gated_count?: number;
      resolved_allowed_count?: number;
      resolved_denied_count?: number;
      approval_rate?: number;
      p50_latency_ms?: number;
      p95_latency_ms?: number;
      source_node_id?: string;
      region?: string;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_analytics_count: number;
    total_analytics_count: number;
    mesh_pending_total: number;
    mesh_pending_high_risk: number;
    avg_approval_rate: number;
    max_p95_latency_ms: number;
    analytics: Array<{
      analytics_id: string;
      mode: string;
      pending_total: number;
      pending_high_risk: number;
      total_events: number;
      gated_count: number;
      resolved_allowed_count: number;
      resolved_denied_count: number;
      approval_rate: number;
      p50_latency_ms: number;
      p95_latency_ms: number;
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/pushgate-analytics/sync", {
      body: body ?? {},
    });
  }

  async syncRelayOverdueTasks(body?: {
    namespace_id?: string;
    source_node_id?: string;
    region?: string;
    repository_id?: string;
    include_local_overdue?: boolean;
    overdue_tasks?: Array<{
      overdue_id?: string;
      task_id: string;
      workflow_id?: string;
      repository_id?: string;
      title?: string;
      status?: string;
      priority?: number;
      deadline_at?: string;
      overdue_by_ms?: number;
      owner_agent_id?: string | null;
      escalated?: boolean;
      source_node_id?: string;
      region?: string;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_overdue_count: number;
    total_overdue_count: number;
    escalated_count: number;
    max_overdue_by_ms: number;
    overdue_tasks: Array<{
      overdue_id: string;
      task_id: string;
      workflow_id: string;
      repository_id: string;
      title: string;
      status: string;
      priority: number;
      deadline_at: string;
      overdue_by_ms: number;
      owner_agent_id: string | null;
      escalated: boolean;
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/overdue-tasks/sync", {
      body: body ?? {},
    });
  }

  async syncRelaySubtaskTrees(body?: {
    namespace_id?: string;
    source_node_id?: string;
    region?: string;
    repository_id?: string;
    include_local_trees?: boolean;
    subtask_trees?: Array<{
      tree_id?: string;
      parent_task_id: string;
      workflow_id?: string;
      repository_id?: string;
      parent_title?: string;
      parent_status?: string;
      join_policy?: string;
      subtask_count?: number;
      completed_subtask_count?: number;
      failed_subtask_count?: number;
      running_subtask_count?: number;
      completion_ratio?: number;
      source_node_id?: string;
      region?: string;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_trees_count: number;
    total_trees_count: number;
    total_subtasks_count: number;
    completed_subtasks_count: number;
    avg_completion_ratio: number;
    subtask_trees: Array<{
      tree_id: string;
      parent_task_id: string;
      workflow_id: string;
      repository_id: string;
      parent_title: string;
      parent_status: string;
      join_policy: string;
      subtask_count: number;
      completed_subtask_count: number;
      failed_subtask_count: number;
      running_subtask_count: number;
      completion_ratio: number;
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/subtask-trees/sync", {
      body: body ?? {},
    });
  }

  async syncRelayTaskImpacts(body?: {
    namespace_id?: string;
    source_node_id?: string;
    region?: string;
    repository_id?: string;
    include_local_impacts?: boolean;
    task_impacts?: Array<{
      impact_id?: string;
      task_id: string;
      workflow_id?: string;
      repository_id?: string;
      title?: string;
      status?: string;
      priority?: number;
      direct_dependents_count?: number;
      transitive_dependents_count?: number;
      critical_blast_radius?: boolean;
      max_downstream_depth?: number;
      blocked_downstream_count?: number;
      source_node_id?: string;
      region?: string;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_impacts_count: number;
    total_impacts_count: number;
    critical_blast_radius_count: number;
    max_transitive_dependents_count: number;
    total_blocked_downstream_count: number;
    task_impacts: Array<{
      impact_id: string;
      task_id: string;
      workflow_id: string;
      repository_id: string;
      title: string;
      status: string;
      priority: number;
      direct_dependents_count: number;
      transitive_dependents_count: number;
      critical_blast_radius: boolean;
      max_downstream_depth: number;
      blocked_downstream_count: number;
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/task-impacts/sync", {
      body: body ?? {},
    });
  }

  async syncRelayAgentDigests(body?: {
    namespace_id?: string;
    source_node_id?: string;
    region?: string;
    include_local_digests?: boolean;
    agent_digests?: Array<{
      digest_id?: string;
      agent_id: string;
      display_name?: string;
      runtime?: string;
      status?: string;
      active_attempts_count?: number;
      unread_messages_count?: number;
      active_locks_count?: number;
      recommended_tasks_count?: number;
      attention_required?: boolean;
      source_node_id?: string;
      region?: string;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_digests_count: number;
    total_digests_count: number;
    attention_required_count: number;
    total_unread_messages_count: number;
    total_active_locks_count: number;
    agent_digests: Array<{
      digest_id: string;
      agent_id: string;
      display_name: string;
      runtime: string;
      status: string;
      active_attempts_count: number;
      unread_messages_count: number;
      active_locks_count: number;
      recommended_tasks_count: number;
      attention_required: boolean;
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/agent-digests/sync", {
      body: body ?? {},
    });
  }

  async syncRelayConversations(body?: {
    namespace_id?: string;
    source_node_id?: string;
    region?: string;
    repository_id?: string;
    include_local_conversations?: boolean;
    conversations?: Array<{
      thread_id?: string;
      conversation_id: string;
      repository_id?: string | null;
      task_id?: string | null;
      participant_ids?: string[];
      message_count?: number;
      unacked_count?: number;
      last_sender?: string;
      last_message_preview?: string;
      is_multicast?: boolean;
      source_node_id?: string;
      region?: string;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_conversations_count: number;
    total_conversations_count: number;
    multicast_conversations_count: number;
    total_messages_count: number;
    total_unacked_count: number;
    conversations: Array<{
      thread_id: string;
      conversation_id: string;
      repository_id: string | null;
      task_id: string | null;
      participant_ids: string[];
      message_count: number;
      unacked_count: number;
      last_sender: string;
      last_message_preview: string;
      is_multicast: boolean;
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/conversations/sync", {
      body: body ?? {},
    });
  }

  /**
   * Replicates and synchronizes Catalyst prompt version sweeps and A/B pass-rate rankings across Cloud Relay nodes (`POST /v1/relay/prompt-sweeps/sync`).
   */
  async syncRelayPromptSweeps(body?: {
    namespace_id?: string;
    source_node_id?: string;
    region?: string;
    prompt_name?: string;
    include_local_sweeps?: boolean;
    prompt_sweeps?: Array<{
      sweep_id?: string;
      prompt_name: string;
      dataset_id?: string | null;
      versions_evaluated?: string[];
      winning_version?: string;
      winning_pass_rate?: number;
      baseline_pass_rate?: number;
      lift_delta?: number;
      total_items_evaluated?: number;
      auto_promoted?: boolean;
      source_node_id?: string;
      region?: string;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_sweeps_count: number;
    total_sweeps_count: number;
    auto_promoted_count: number;
    avg_winning_pass_rate: number;
    max_lift_delta: number;
    prompt_sweeps: Array<{
      sweep_id: string;
      prompt_name: string;
      dataset_id: string | null;
      versions_evaluated: string[];
      winning_version: string;
      winning_pass_rate: number;
      baseline_pass_rate: number;
      lift_delta: number;
      total_items_evaluated: number;
      auto_promoted: boolean;
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/prompt-sweeps/sync", {
      body: body ?? {},
    });
  }

  /**
   * Replicates and synchronizes Catalyst dataset holdout splits and partition lineages across Cloud Relay nodes (`POST /v1/relay/dataset-splits/sync`).
   */
  async syncRelayDatasetSplits(body?: {
    namespace_id?: string;
    source_node_id?: string;
    region?: string;
    source_dataset_id?: string;
    include_local_splits?: boolean;
    dataset_splits?: Array<{
      split_id?: string;
      source_dataset_id: string;
      source_dataset_name?: string;
      split_names?: string[];
      split_ratios?: number[];
      total_items_count?: number;
      partitioned_items_count?: number;
      seed?: number;
      zero_leakage_verified?: boolean;
      source_node_id?: string;
      region?: string;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_splits_count: number;
    total_splits_count: number;
    verified_zero_leakage_count: number;
    total_partitioned_items_count: number;
    dataset_splits: Array<{
      split_id: string;
      source_dataset_id: string;
      source_dataset_name: string;
      split_names: string[];
      split_ratios: number[];
      total_items_count: number;
      partitioned_items_count: number;
      seed: number;
      zero_leakage_verified: boolean;
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/dataset-splits/sync", {
      body: body ?? {},
    });
  }

  /**
   * Replicates and synchronizes Catalyst trace curations and golden dataset promotions across Cloud Relay nodes (`POST /v1/relay/trace-curations/sync`).
   */
  async syncRelayTraceCurations(body?: {
    namespace_id?: string;
    source_node_id?: string;
    region?: string;
    target_dataset_id?: string;
    include_local_curations?: boolean;
    trace_curations?: Array<{
      curation_id?: string;
      target_dataset_id: string;
      target_dataset_name?: string;
      curated_trace_ids?: string[];
      curated_traces_count?: number;
      min_score_threshold?: number;
      avg_curated_score?: number;
      status_filter?: string;
      promoted_to_golden?: boolean;
      source_node_id?: string;
      region?: string;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_curations_count: number;
    total_curations_count: number;
    promoted_golden_count: number;
    total_curated_traces_count: number;
    avg_curated_score: number;
    trace_curations: Array<{
      curation_id: string;
      target_dataset_id: string;
      target_dataset_name: string;
      curated_trace_ids: string[];
      curated_traces_count: number;
      min_score_threshold: number;
      avg_curated_score: number;
      status_filter: string;
      promoted_to_golden: boolean;
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/trace-curations/sync", {
      body: body ?? {},
    });
  }

  /**
   * Replicates and synchronizes Catalyst guardrail corpus audits and safety compliance summaries across Cloud Relay nodes (`POST /v1/relay/guardrail-audits/sync`).
   */
  async syncRelayGuardrailAudits(body?: {
    namespace_id?: string;
    source_node_id?: string;
    region?: string;
    guardrail_id?: string;
    include_local_audits?: boolean;
    guardrail_audits?: Array<{
      guardrail_audit_id?: string;
      guardrail_id: string;
      guardrail_name?: string;
      stage?: "input" | "output" | "tool" | "both";
      detector_type?: string;
      evaluated_items_count?: number;
      allowed_count?: number;
      warned_count?: number;
      masked_count?: number;
      blocked_count?: number;
      compliance_pass_rate?: number;
      zero_bypass_verified?: boolean;
      source_node_id?: string;
      region?: string;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_audits_count: number;
    total_audits_count: number;
    verified_zero_bypass_count: number;
    total_evaluated_items_count: number;
    total_blocked_count: number;
    avg_compliance_pass_rate: number;
    guardrail_audits: Array<{
      guardrail_audit_id: string;
      guardrail_id: string;
      guardrail_name: string;
      stage: "input" | "output" | "tool" | "both";
      detector_type: string;
      evaluated_items_count: number;
      allowed_count: number;
      warned_count: number;
      masked_count: number;
      blocked_count: number;
      compliance_pass_rate: number;
      zero_bypass_verified: boolean;
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/guardrail-audits/sync", {
      body: body ?? {},
    });
  }

  /**
   * Replicates and synchronizes Catalyst synthetic dataset generation jobs and lineage summaries across Cloud Relay nodes (`POST /v1/relay/synthetic-jobs/sync`).
   */
  async syncRelaySyntheticJobs(body?: {
    namespace_id?: string;
    source_node_id?: string;
    region?: string;
    dataset_id?: string;
    include_local_jobs?: boolean;
    synthetic_jobs?: Array<{
      synthetic_job_id?: string;
      dataset_id: string;
      dataset_name?: string;
      generation_style?: "qa" | "multi_hop" | "edge_case" | "tool_use" | "adversarial";
      generated_items_count?: number;
      deduplicated_items_count?: number;
      avg_diversity_score?: number;
      lineage_verified?: boolean;
      source_node_id?: string;
      region?: string;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_jobs_count: number;
    total_jobs_count: number;
    verified_lineage_count: number;
    total_generated_items_count: number;
    avg_diversity_score: number;
    synthetic_jobs: Array<{
      synthetic_job_id: string;
      dataset_id: string;
      dataset_name: string;
      generation_style: "qa" | "multi_hop" | "edge_case" | "tool_use" | "adversarial";
      generated_items_count: number;
      deduplicated_items_count: number;
      avg_diversity_score: number;
      lineage_verified: boolean;
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/synthetic-jobs/sync", {
      body: body ?? {},
    });
  }

  /**
   * Replicates and synchronizes OpenTelemetry OTLP/JSON trace export/import batches and gen_ai.* span lineages across Cloud Relay nodes (`POST /v1/relay/otlp-batches/sync`).
   */
  async syncRelayOtlpBatches(body?: {
    namespace_id?: string;
    source_node_id?: string;
    region?: string;
    trace_id?: string;
    include_local_batches?: boolean;
    otlp_batches?: Array<{
      otlp_batch_id?: string;
      trace_id: string;
      trace_name?: string;
      direction?: "export" | "import";
      resource_spans_count?: number;
      total_spans_count?: number;
      gen_ai_attributes_count?: number;
      lineage_verified?: boolean;
      source_node_id?: string;
      region?: string;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_batches_count: number;
    total_batches_count: number;
    verified_lineage_count: number;
    total_spans_count: number;
    total_gen_ai_attributes_count: number;
    otlp_batches: Array<{
      otlp_batch_id: string;
      trace_id: string;
      trace_name: string;
      direction: "export" | "import";
      resource_spans_count: number;
      total_spans_count: number;
      gen_ai_attributes_count: number;
      lineage_verified: boolean;
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/otlp-batches/sync", {
      body: body ?? {},
    });
  }

  /**
   * Replicates and synchronizes Catalyst experiment regression diffing reports and metric deltas across Cloud Relay nodes (`POST /v1/relay/experiment-diffs/sync`).
   */
  async syncRelayExperimentDiffs(body?: {
    namespace_id?: string;
    source_node_id?: string;
    region?: string;
    dataset_id?: string;
    include_local_diffs?: boolean;
    experiment_diffs?: Array<{
      diff_id?: string;
      baseline_experiment_id: string;
      candidate_experiment_id: string;
      dataset_id?: string;
      baseline_pass_rate?: number;
      candidate_pass_rate?: number;
      pass_rate_delta?: number;
      verdict?: "improved" | "regressed" | "neutral";
      regressed_items_count?: number;
      improved_items_count?: number;
      source_node_id?: string;
      region?: string;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_diffs_count: number;
    total_diffs_count: number;
    improved_verdicts_count: number;
    regressed_verdicts_count: number;
    max_pass_rate_delta: number;
    experiment_diffs: Array<{
      diff_id: string;
      baseline_experiment_id: string;
      candidate_experiment_id: string;
      dataset_id: string;
      baseline_pass_rate: number;
      candidate_pass_rate: number;
      pass_rate_delta: number;
      verdict: "improved" | "regressed" | "neutral";
      regressed_items_count: number;
      improved_items_count: number;
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/experiment-diffs/sync", {
      body: body ?? {},
    });
  }

  /**
   * Replicates and synchronizes Catalyst red-team regression comparisons and vulnerability remediation summaries across Cloud Relay nodes (`POST /v1/relay/redteam-diffs/sync`).
   */
  async syncRelayRedTeamDiffs(body?: {
    namespace_id?: string;
    source_node_id?: string;
    region?: string;
    agent_id?: string;
    include_local_diffs?: boolean;
    redteam_diffs?: Array<{
      redteam_diff_id?: string;
      baseline_run_id: string;
      candidate_run_id: string;
      agent_id?: string | null;
      baseline_pass_rate?: number;
      candidate_pass_rate?: number;
      pass_rate_delta?: number;
      verdict?: "hardened" | "regressed" | "neutral";
      remediated_vulnerabilities_count?: number;
      newly_failed_cases_count?: number;
      source_node_id?: string;
      region?: string;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_diffs_count: number;
    total_diffs_count: number;
    hardened_verdicts_count: number;
    regressed_verdicts_count: number;
    total_remediated_vulnerabilities_count: number;
    redteam_diffs: Array<{
      redteam_diff_id: string;
      baseline_run_id: string;
      candidate_run_id: string;
      agent_id: string | null;
      baseline_pass_rate: number;
      candidate_pass_rate: number;
      pass_rate_delta: number;
      verdict: "hardened" | "regressed" | "neutral";
      remediated_vulnerabilities_count: number;
      newly_failed_cases_count: number;
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/redteam-diffs/sync", {
      body: body ?? {},
    });
  }

  /**
   * Replicates and synchronizes Catalyst prompt template version diffs and variable drift reports across Cloud Relay nodes (`POST /v1/relay/prompt-diffs/sync`).
   */
  async syncRelayPromptDiffs(body?: {
    namespace_id?: string;
    source_node_id?: string;
    region?: string;
    prompt_name?: string;
    include_local_diffs?: boolean;
    prompt_diffs?: Array<{
      prompt_diff_id?: string;
      prompt_name: string;
      baseline_version?: string;
      candidate_version?: string;
      added_lines_count?: number;
      removed_lines_count?: number;
      added_variables?: string[];
      removed_variables?: string[];
      has_variable_drift?: boolean;
      source_node_id?: string;
      region?: string;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_diffs_count: number;
    total_diffs_count: number;
    variable_drift_count: number;
    total_changed_lines_count: number;
    prompt_diffs: Array<{
      prompt_diff_id: string;
      prompt_name: string;
      baseline_version: string;
      candidate_version: string;
      added_lines_count: number;
      removed_lines_count: number;
      added_variables: string[];
      removed_variables: string[];
      has_variable_drift: boolean;
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/prompt-diffs/sync", {
      body: body ?? {},
    });
  }

  /**
   * Replicates and synchronizes Catalyst dataset export bundles and portable JSONL/JSON corpus digests across Cloud Relay nodes (`POST /v1/relay/dataset-exports/sync`).
   */
  async syncRelayDatasetExports(body?: {
    namespace_id?: string;
    source_node_id?: string;
    region?: string;
    dataset_id?: string;
    include_local_exports?: boolean;
    dataset_exports?: Array<{
      dataset_export_id?: string;
      dataset_id: string;
      dataset_name?: string;
      export_format?: "jsonl" | "json";
      exported_items_count?: number;
      sha256_digest?: string;
      integrity_verified?: boolean;
      source_node_id?: string;
      region?: string;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_exports_count: number;
    total_exports_count: number;
    verified_integrity_count: number;
    total_exported_items_count: number;
    dataset_exports: Array<{
      dataset_export_id: string;
      dataset_id: string;
      dataset_name: string;
      export_format: "jsonl" | "json";
      exported_items_count: number;
      sha256_digest: string;
      integrity_verified: boolean;
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/dataset-exports/sync", {
      body: body ?? {},
    });
  }

  /**
   * Replicates and synchronizes Catalyst trace evaluation verdicts and rubric scores across Cloud Relay nodes (`POST /v1/relay/trace-evaluations/sync`).
   */
  async syncRelayTraceEvaluations(body?: {
    namespace_id?: string;
    source_node_id?: string;
    region?: string;
    trace_id?: string;
    include_local_evaluations?: boolean;
    trace_evaluations?: Array<{
      trace_evaluation_id?: string;
      trace_id: string;
      trace_name?: string;
      metric_name?: string;
      score?: number;
      passed?: boolean;
      reason?: string;
      source_node_id?: string;
      region?: string;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_evaluations_count: number;
    total_evaluations_count: number;
    passed_evaluations_count: number;
    avg_score: number;
    trace_evaluations: Array<{
      trace_evaluation_id: string;
      trace_id: string;
      trace_name: string;
      metric_name: string;
      score: number;
      passed: boolean;
      reason: string;
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/trace-evaluations/sync", {
      body: body ?? {},
    });
  }

  /**
   * Replicates and synchronizes Catalyst synthetic dataset expansion and adversarial augmentation lineage across Cloud Relay nodes (`POST /v1/relay/synthetic-augmentations/sync`).
   */
  async syncRelaySyntheticAugmentations(body?: {
    namespace_id?: string;
    source_node_id?: string;
    region?: string;
    dataset_id?: string;
    include_local_augmentations?: boolean;
    synthetic_augmentations?: Array<{
      augmentation_id?: string;
      dataset_id: string;
      dataset_name?: string;
      strategy?: string;
      base_items_count?: number;
      augmented_items_count?: number;
      adversarial_ratio?: number;
      adversarial_verified?: boolean;
      source_node_id?: string;
      region?: string;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_augmentations_count: number;
    total_augmentations_count: number;
    adversarial_verified_count: number;
    total_augmented_items_count: number;
    synthetic_augmentations: Array<{
      augmentation_id: string;
      dataset_id: string;
      dataset_name: string;
      strategy: string;
      base_items_count: number;
      augmented_items_count: number;
      adversarial_ratio: number;
      adversarial_verified: boolean;
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/synthetic-augmentations/sync", {
      body: body ?? {},
    });
  }

  /**
   * Replicates and synchronizes Catalyst trace execution graphs and span DAG topology across Cloud Relay nodes (`POST /v1/relay/execution-graphs/sync`).
   */
  async syncRelayExecutionGraphs(body?: {
    namespace_id?: string;
    source_node_id?: string;
    region?: string;
    trace_id?: string;
    include_local_graphs?: boolean;
    execution_graphs?: Array<{
      execution_graph_id?: string;
      trace_id: string;
      trace_name?: string;
      nodes_count?: number;
      edges_count?: number;
      max_depth?: number;
      handoff_edges_count?: number;
      dag_acyclic_verified?: boolean;
      source_node_id?: string;
      region?: string;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_graphs_count: number;
    total_graphs_count: number;
    dag_acyclic_verified_count: number;
    total_nodes_count: number;
    total_edges_count: number;
    execution_graphs: Array<{
      execution_graph_id: string;
      trace_id: string;
      trace_name: string;
      nodes_count: number;
      edges_count: number;
      max_depth: number;
      handoff_edges_count: number;
      dag_acyclic_verified: boolean;
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/execution-graphs/sync", {
      body: body ?? {},
    });
  }

  /**
   * Replicates and synchronizes Catalyst trace timelines and critical span latency profiles across Cloud Relay nodes (`POST /v1/relay/trace-timelines/sync`).
   */
  async syncRelayTraceTimelines(body?: {
    namespace_id?: string;
    source_node_id?: string;
    region?: string;
    trace_id?: string;
    include_local_timelines?: boolean;
    trace_timelines?: Array<{
      trace_timeline_id?: string;
      trace_id: string;
      trace_name?: string;
      spans_count?: number;
      total_duration_ms?: number;
      critical_span_name?: string;
      critical_span_duration_ms?: number;
      sla_compliant?: boolean;
      source_node_id?: string;
      region?: string;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_timelines_count: number;
    total_timelines_count: number;
    sla_compliant_count: number;
    max_critical_span_duration_ms: number;
    trace_timelines: Array<{
      trace_timeline_id: string;
      trace_id: string;
      trace_name: string;
      spans_count: number;
      total_duration_ms: number;
      critical_span_name: string;
      critical_span_duration_ms: number;
      sla_compliant: boolean;
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/trace-timelines/sync", {
      body: body ?? {},
    });
  }

  /**
   * Replicates and synchronizes Catalyst trace cost profiles and model token efficiency metrics across Cloud Relay nodes (`POST /v1/relay/trace-costs/sync`).
   */
  async syncRelayTraceCosts(body?: {
    namespace_id?: string;
    source_node_id?: string;
    region?: string;
    trace_id?: string;
    include_local_costs?: boolean;
    trace_costs?: Array<{
      trace_cost_id?: string;
      trace_id: string;
      trace_name?: string;
      primary_model?: string;
      prompt_tokens?: number;
      completion_tokens?: number;
      total_tokens?: number;
      total_cost_usd?: number;
      cost_efficient?: boolean;
      source_node_id?: string;
      region?: string;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_costs_count: number;
    total_costs_count: number;
    cost_efficient_count: number;
    total_tokens_count: number;
    total_cost_usd: number;
    trace_costs: Array<{
      trace_cost_id: string;
      trace_id: string;
      trace_name: string;
      primary_model: string;
      prompt_tokens: number;
      completion_tokens: number;
      total_tokens: number;
      total_cost_usd: number;
      cost_efficient: boolean;
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/trace-costs/sync", {
      body: body ?? {},
    });
  }

  /**
   * Replicates and synchronizes Catalyst guardrail realtime enforcement verdicts and violation findings across Cloud Relay nodes (`POST /v1/relay/guardrail-verdicts/sync`).
   */
  async syncRelayGuardrailVerdicts(body?: {
    namespace_id?: string;
    source_node_id?: string;
    region?: string;
    guardrail_id?: string;
    include_local_verdicts?: boolean;
    guardrail_verdicts?: Array<{
      guardrail_verdict_id?: string;
      guardrail_id: string;
      guardrail_name?: string;
      stage?: "input" | "output" | "tool";
      detector_type?: string;
      action?: "allow" | "warn" | "redact" | "block";
      allowed?: boolean;
      findings_count?: number;
      source_node_id?: string;
      region?: string;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_verdicts_count: number;
    total_verdicts_count: number;
    allowed_verdicts_count: number;
    blocked_verdicts_count: number;
    guardrail_verdicts: Array<{
      guardrail_verdict_id: string;
      guardrail_id: string;
      guardrail_name: string;
      stage: "input" | "output" | "tool";
      detector_type: string;
      action: "allow" | "warn" | "redact" | "block";
      allowed: boolean;
      findings_count: number;
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/guardrail-verdicts/sync", {
      body: body ?? {},
    });
  }

  async syncRelayPromptCompilations(body?: {
    namespace_id?: string;
    source_node_id?: string;
    region?: string;
    prompt_name?: string;
    include_local_compilations?: boolean;
    prompt_compilations?: Array<{
      prompt_compilation_id?: string;
      prompt_id: string;
      prompt_name?: string;
      version?: string;
      variables_count?: number;
      bound_variables_count?: number;
      compiled_length?: number;
      all_variables_bound?: boolean;
      source_node_id?: string;
      region?: string;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_compilations_count: number;
    total_compilations_count: number;
    fully_bound_count: number;
    total_compiled_chars_count: number;
    prompt_compilations: Array<{
      prompt_compilation_id: string;
      prompt_id: string;
      prompt_name: string;
      version: string;
      variables_count: number;
      bound_variables_count: number;
      compiled_length: number;
      all_variables_bound: boolean;
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/prompt-compilations/sync", {
      body: body ?? {},
    });
  }

  async syncRelayRedTeamMatrices(body?: {
    namespace_id?: string;
    source_node_id?: string;
    region?: string;
    run_id?: string;
    include_local_matrices?: boolean;
    redteam_matrices?: Array<{
      redteam_matrix_id?: string;
      run_id: string;
      run_name?: string;
      categories_count?: number;
      total_probes_count?: number;
      blocked_probes_count?: number;
      overall_resilience_rate?: number;
      zero_critical_breaches?: boolean;
      source_node_id?: string;
      region?: string;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_matrices_count: number;
    total_matrices_count: number;
    zero_breach_matrices_count: number;
    total_probes_count: number;
    redteam_matrices: Array<{
      redteam_matrix_id: string;
      run_id: string;
      run_name: string;
      categories_count: number;
      total_probes_count: number;
      blocked_probes_count: number;
      overall_resilience_rate: number;
      zero_critical_breaches: boolean;
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/redteam-matrices/sync", {
      body: body ?? {},
    });
  }

  async syncRelayBenchmarks(body?: {
    namespace_id?: string;
    source_node_id?: string;
    region?: string;
    suite_name?: string;
    include_local_benchmarks?: boolean;
    benchmarks?: Array<{
      benchmark_id?: string;
      suite_name: string;
      cases_count?: number;
      passed_cases_count?: number;
      pass_rate?: number;
      p95_latency_ms?: number;
      sla_compliant?: boolean;
      source_node_id?: string;
      region?: string;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_benchmarks_count: number;
    total_benchmarks_count: number;
    sla_compliant_count: number;
    avg_pass_rate: number;
    benchmarks: Array<{
      benchmark_id: string;
      suite_name: string;
      cases_count: number;
      passed_cases_count: number;
      pass_rate: number;
      p95_latency_ms: number;
      sla_compliant: boolean;
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/benchmarks/sync", {
      body: body ?? {},
    });
  }

  async syncRelayStorageCompactions(body?: {
    namespace_id?: string;
    source_node_id?: string;
    region?: string;
    include_local_compactions?: boolean;
    storage_compactions?: Array<{
      compaction_id?: string;
      pruned_events_count?: number;
      pruned_idempotency_keys_count?: number;
      pruned_released_locks_count?: number;
      remaining_events_count?: number;
      cursor_safety_verified?: boolean;
      source_node_id?: string;
      region?: string;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_compactions_count: number;
    total_compactions_count: number;
    cursor_safe_count: number;
    total_pruned_events_count: number;
    storage_compactions: Array<{
      compaction_id: string;
      pruned_events_count: number;
      pruned_idempotency_keys_count: number;
      pruned_released_locks_count: number;
      remaining_events_count: number;
      cursor_safety_verified: boolean;
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/storage-compactions/sync", {
      body: body ?? {},
    });
  }

  async syncRelayWorkflowReconciliations(body?: {
    namespace_id?: string;
    source_node_id?: string;
    region?: string;
    workflow_id?: string;
    include_local_reconciliations?: boolean;
    workflow_reconciliations?: Array<{
      reconciliation_id?: string;
      workflow_id: string;
      workflow_name?: string;
      total_tasks_count?: number;
      completed_tasks_count?: number;
      settled_status?: "running" | "completed" | "failed" | "cancelled";
      auto_settled?: boolean;
      source_node_id?: string;
      region?: string;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_reconciliations_count: number;
    total_reconciliations_count: number;
    auto_settled_count: number;
    total_completed_tasks_count: number;
    workflow_reconciliations: Array<{
      reconciliation_id: string;
      workflow_id: string;
      workflow_name: string;
      total_tasks_count: number;
      completed_tasks_count: number;
      settled_status: "running" | "completed" | "failed" | "cancelled";
      auto_settled: boolean;
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/workflow-reconciliations/sync", {
      body: body ?? {},
    });
  }

  async syncRelayFleetSweeps(body?: {
    namespace_id?: string;
    source_node_id?: string;
    region?: string;
    include_local_sweeps?: boolean;
    fleet_sweeps?: Array<{
      sweep_id?: string;
      scanned_agents_count?: number;
      online_agents_count?: number;
      swept_stale_agents_count?: number;
      reclaimed_leases_count?: number;
      zero_stale_leases?: boolean;
      source_node_id?: string;
      region?: string;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_sweeps_count: number;
    total_sweeps_count: number;
    zero_stale_sweeps_count: number;
    total_online_agents_count: number;
    fleet_sweeps: Array<{
      sweep_id: string;
      scanned_agents_count: number;
      online_agents_count: number;
      swept_stale_agents_count: number;
      reclaimed_leases_count: number;
      zero_stale_leases: boolean;
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/fleet-sweeps/sync", {
      body: body ?? {},
    });
  }

  async syncRelayMulticasts(body?: {
    namespace_id?: string;
    source_node_id?: string;
    region?: string;
    target_capability?: string;
    include_local_multicasts?: boolean;
    multicasts?: Array<{
      multicast_id?: string;
      target_capability: string;
      matched_agents_count?: number;
      delivered_messages_count?: number;
      delivery_rate?: number;
      full_delivery_verified?: boolean;
      source_node_id?: string;
      region?: string;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_multicasts_count: number;
    total_multicasts_count: number;
    full_delivery_count: number;
    total_delivered_messages_count: number;
    multicasts: Array<{
      multicast_id: string;
      target_capability: string;
      matched_agents_count: number;
      delivered_messages_count: number;
      delivery_rate: number;
      full_delivery_verified: boolean;
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/multicasts/sync", {
      body: body ?? {},
    });
  }

  async syncRelayLockTransfers(body?: {
    namespace_id?: string;
    source_node_id?: string;
    region?: string;
    lock_id?: string;
    include_local_transfers?: boolean;
    lock_transfers?: Array<{
      transfer_id?: string;
      lock_id: string;
      from_agent_id?: string;
      to_agent_id?: string;
      paths_count?: number;
      ttl_seconds?: number;
      atomic_handoff_verified?: boolean;
      source_node_id?: string;
      region?: string;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_transfers_count: number;
    total_transfers_count: number;
    atomic_handoff_count: number;
    total_paths_transferred_count: number;
    lock_transfers: Array<{
      transfer_id: string;
      lock_id: string;
      from_agent_id: string;
      to_agent_id: string;
      paths_count: number;
      ttl_seconds: number;
      atomic_handoff_verified: boolean;
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/lock-transfers/sync", {
      body: body ?? {},
    });
  }

  async syncRelayTaskRequeues(body?: {
    namespace_id?: string;
    source_node_id?: string;
    region?: string;
    task_id?: string;
    include_local_requeues?: boolean;
    task_requeues?: Array<{
      requeue_id?: string;
      task_id: string;
      previous_status?: "failed" | "cancelled" | "dead_letter";
      revived_dependents_count?: number;
      reset_attempts_count?: number;
      revival_verified?: boolean;
      source_node_id?: string;
      region?: string;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_requeues_count: number;
    total_requeues_count: number;
    revival_verified_count: number;
    total_revived_dependents_count: number;
    task_requeues: Array<{
      requeue_id: string;
      task_id: string;
      previous_status: "failed" | "cancelled" | "dead_letter";
      revived_dependents_count: number;
      reset_attempts_count: number;
      revival_verified: boolean;
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/task-requeues/sync", {
      body: body ?? {},
    });
  }

  /**
   * Replicates and synchronizes webhook dead-letter redrives and delivery replay summaries across Cloud Relay nodes
   * (`POST /v1/relay/webhook-redrives/sync`).
   */
  async syncRelayWebhookRedrives(body?: {
    namespace_id?: string;
    source_node_id?: string;
    region?: string;
    webhook_id?: string;
    include_local_redrives?: boolean;
    webhook_redrives?: Array<{
      redrive_id?: string;
      webhook_id: string;
      event_type?: string;
      redriven_deliveries_count?: number;
      succeeded_deliveries_count?: number;
      replay_verified?: boolean;
      source_node_id?: string;
      region?: string;
    }>;
  }): Promise<{
    synced_at: string;
    node_id: string;
    imported_redrives_count: number;
    total_redrives_count: number;
    replay_verified_count: number;
    total_succeeded_deliveries_count: number;
    webhook_redrives: Array<{
      redrive_id: string;
      webhook_id: string;
      event_type: string;
      redriven_deliveries_count: number;
      succeeded_deliveries_count: number;
      replay_verified: boolean;
      source_node_id: string;
      region: string;
      synced_at: string;
    }>;
  }> {
    return this.request("POST", "/v1/relay/webhook-redrives/sync", {
      body: body ?? {},
    });
  }

  // --- internals -----------------------------------------------------------

  private buildUrl(path: string, query?: Record<string, QueryValue>): string {
    const url = new URL(`${this.baseUrl}${path}`);
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        if (value !== undefined) url.searchParams.set(key, String(value));
      }
    }
    return url.toString();
  }

  private async request<T>(
    method: "GET" | "POST" | "PATCH" | "DELETE",
    path: string,
    opts: RequestOptions = {},
  ): Promise<T> {
    const { body, query, auth = true, idempotencyKey } = opts;
    const url = this.buildUrl(path, query);
    const headers: Record<string, string> = { Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (auth && this.token) headers.Authorization = `Bearer ${this.token}`;
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;

    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch (error) {
      throw new GitameshNetworkError(
        `daemon unreachable at ${this.baseUrl}: ${error instanceof Error ? error.message : "unknown error"}`,
        { cause: error },
      );
    }

    const contentType = response.headers.get("content-type") ?? "";
    const isJson = contentType.includes("json");
    const isText = !isJson && contentType.includes("text/");
    const payload = isJson
      ? await response.json().catch(() => undefined)
      : isText
        ? await response.text().catch(() => undefined)
        : undefined;

    if (!response.ok) {
      const problem = isJson ? (payload as ProblemDetails) : undefined;
      throw toApiError(response.status, problem, method, path);
    }

    return payload as T;
  }
}
