/**
 * A small, injectable HTTP client for talking to the Gitamesh daemon.
 *
 * Request bodies/queries must match the zod schemas in
 * `apps/daemon/src/routes/*.ts` (table in `apps/daemon/README.md`). Note the
 * daemon is NOT uniform: create routes take snake_case, while
 * claim/heartbeat/complete/fail and the list filters take camelCase.
 * `apps/daemon/test/cli-contract.test.ts` runs this CLI against a real
 * in-memory daemon to keep the two in step.
 *
 * `fetchImpl` is injectable so unit tests can supply a fake `fetch`
 * instead of hitting a real network / real daemon.
 */
import { resolveDefaultTokenFromDisk, trySqliteFallbackFetch } from "./sqlite-fallback.js";

export type FetchLike = typeof fetch;

export interface GitameshClientOptions {
  baseUrl: string;
  token?: string | null;
  fetchImpl?: FetchLike;
  /** Disable direct SQLite fallback (used by `doctor` to verify live HTTP reachability). */
  allowSqliteFallback?: boolean;
}

export interface ProblemDetails {
  type?: string;
  title?: string;
  status?: number;
  detail?: string;
  [key: string]: unknown;
}

export class GitameshClientError extends Error {
  readonly baseUrl: string;
  readonly status?: number;
  readonly problem?: ProblemDetails;
  /** True when the request never reached the server (network-level failure). */
  readonly unreachable: boolean;

  constructor(params: {
    message: string;
    baseUrl: string;
    status?: number;
    problem?: ProblemDetails;
    unreachable: boolean;
  }) {
    super(params.message);
    this.name = "GitameshClientError";
    this.baseUrl = params.baseUrl;
    this.status = params.status;
    this.problem = params.problem;
    this.unreachable = params.unreachable;
  }
}

export interface ListQuery {
  [key: string]: string | number | boolean | undefined;
}

export class GitameshClient {
  private readonly baseUrl: string;
  private readonly token: string | null;
  private readonly fetchImpl: FetchLike;
  private readonly hasCustomFetch: boolean;
  private readonly allowSqliteFallback: boolean;

  constructor(options: GitameshClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.token = options.token ?? null;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.hasCustomFetch = options.fetchImpl !== undefined;
    this.allowSqliteFallback = options.allowSqliteFallback ?? true;
  }

  getConnectionInfo(): { baseUrl: string; token: string | null } {
    const effectiveToken =
      this.token ?? (!this.hasCustomFetch ? resolveDefaultTokenFromDisk() : null);
    return { baseUrl: this.baseUrl, token: effectiveToken };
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

  async getAdminIntegrity(): Promise<unknown> {
    return this.request("GET", "/v1/admin/integrity");
  }

  async compactStorage(body: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/admin/compact", { body });
  }

  async exportAdminSnapshot(query?: { namespaceId?: string }): Promise<unknown> {
    return this.request("GET", "/v1/admin/snapshot", { query });
  }

  // --- tokens (admin) -------------------------------------------------------

  async mintToken(body: {
    scopes?: string[];
    namespaces?: string[] | null;
    expires_at?: string | null;
  }): Promise<unknown> {
    return this.request("POST", "/v1/tokens", { body });
  }

  async listTokens(): Promise<unknown> {
    return this.request("GET", "/v1/tokens");
  }

  async revokeToken(tokenId: string): Promise<unknown> {
    return this.request("POST", `/v1/tokens/${encodeURIComponent(tokenId)}/revoke`, {
      body: {},
    });
  }

  // --- webhooks ------------------------------------------------------------

  async createWebhook(body: {
    namespace_id?: string;
    repository_id?: string | null;
    url: string;
    secret?: string;
    event_types?: string[];
    enabled?: boolean;
    description?: string;
    max_attempts?: number;
  }): Promise<unknown> {
    return this.request("POST", "/v1/webhooks", { body });
  }

  async listWebhooks(query?: {
    namespaceId?: string;
    repositoryId?: string;
    enabledOnly?: string;
  }): Promise<unknown> {
    return this.request("GET", "/v1/webhooks", { query });
  }

  async getWebhook(
    webhookId: string,
    query?: { status?: string; limit?: number },
  ): Promise<unknown> {
    return this.request("GET", `/v1/webhooks/${encodeURIComponent(webhookId)}`, { query });
  }

  async updateWebhook(
    webhookId: string,
    body: {
      url?: string;
      event_types?: string[];
      enabled?: boolean;
      description?: string;
      max_attempts?: number;
      rotate_secret?: boolean;
    },
  ): Promise<unknown> {
    return this.request("PATCH", `/v1/webhooks/${encodeURIComponent(webhookId)}`, { body });
  }

  async deleteWebhook(webhookId: string): Promise<unknown> {
    return this.request("DELETE", `/v1/webhooks/${encodeURIComponent(webhookId)}`);
  }

  async testWebhook(webhookId: string): Promise<unknown> {
    return this.request("POST", `/v1/webhooks/${encodeURIComponent(webhookId)}/test`, {
      body: {},
    });
  }

  async dispatchWebhooks(): Promise<unknown> {
    return this.request("POST", "/v1/webhooks/dispatch", { body: {} });
  }

  // --- repositories -------------------------------------------------------

  async registerRepository(
    body: {
      namespace_id?: string;
      display_name: string;
      git_common_dir: string;
      default_branch: string;
      metadata?: Record<string, unknown>;
    },
    opts?: { idempotencyKey?: string },
  ): Promise<unknown> {
    return this.request("POST", "/v1/repositories", {
      body,
      idempotencyKey: opts?.idempotencyKey,
    });
  }

  async listRepositories(): Promise<unknown> {
    return this.request("GET", "/v1/repositories");
  }

  async getRepository(repositoryId: string): Promise<unknown> {
    return this.request("GET", `/v1/repositories/${encodeURIComponent(repositoryId)}`);
  }

  async checkRepositoryMerge(
    repositoryId: string,
    body: { source_branch: string; target_branch?: string },
  ): Promise<unknown> {
    return this.request(
      "POST",
      `/v1/repositories/${encodeURIComponent(repositoryId)}/merge-check`,
      { body },
    );
  }

  // --- agents --------------------------------------------------------------

  async registerAgent(
    body: {
      namespace_id?: string;
      display_name: string;
      runtime: string;
      version?: string;
      capabilities?: string[];
      access_mode?: string;
      metadata?: Record<string, unknown>;
    },
    opts?: { idempotencyKey?: string },
  ): Promise<unknown> {
    return this.request("POST", "/v1/agents", {
      body,
      idempotencyKey: opts?.idempotencyKey,
    });
  }

  async listAgents(): Promise<unknown> {
    return this.request("GET", "/v1/agents");
  }

  async heartbeatAgent(agentId: string): Promise<unknown> {
    return this.request("POST", `/v1/agents/${encodeURIComponent(agentId)}/heartbeat`);
  }

  async updateAgent(
    agentId: string,
    body: {
      display_name?: string;
      capabilities?: string[];
      access_mode?: string;
      status?: string;
      metadata?: Record<string, unknown>;
    },
  ): Promise<unknown> {
    return this.request("PATCH", `/v1/agents/${encodeURIComponent(agentId)}`, { body });
  }

  async executeAgent(
    agentId: string,
    body: {
      prompt: string;
      cwd?: string;
      repository_id?: string | null;
      task_id?: string | null;
      reply_to?: string;
      wait?: boolean;
    },
  ): Promise<unknown> {
    return this.request("POST", `/v1/agents/${encodeURIComponent(agentId)}/execute`, { body });
  }

  async abortAgent(agentId: string, body?: { reason?: string }): Promise<unknown> {
    return this.request("POST", `/v1/agents/${encodeURIComponent(agentId)}/abort`, {
      body: body ?? {},
    });
  }

  async listRuntimes(): Promise<unknown> {
    return this.request("GET", "/v1/runtimes");
  }

  // --- tasks ----------------------------------------------------------------

  async createTask(
    body: Record<string, unknown>,
    opts?: { idempotencyKey?: string },
  ): Promise<unknown> {
    return this.request("POST", "/v1/tasks", {
      body,
      idempotencyKey: opts?.idempotencyKey,
    });
  }

  async listTasks(query?: ListQuery): Promise<unknown> {
    return this.request("GET", "/v1/tasks", { query });
  }

  async getTask(taskId: string): Promise<unknown> {
    return this.request("GET", `/v1/tasks/${encodeURIComponent(taskId)}`);
  }

  async checkTaskStaleness(taskId: string, branch?: string): Promise<unknown> {
    return this.request("GET", `/v1/tasks/${encodeURIComponent(taskId)}/staleness`, {
      query: branch ? { branch } : undefined,
    });
  }

  async sweepOverdueTasks(body?: {
    repository_id?: string;
    workflow_id?: string;
    policy?: "warn_only" | "auto_cancel";
    escalate_to?: string;
    escalate_from?: string;
    now?: string;
  }): Promise<unknown> {
    return this.request("POST", "/v1/tasks/sweep-overdue", { body: body ?? {} });
  }

  async requestTaskApproval(
    taskId: string,
    body: {
      attempt_id: string;
      fencing_token: number;
      summary: string;
      approver_agent_id?: string;
      extend_lease_duration_ms?: number;
    },
    opts?: { idempotencyKey?: string },
  ): Promise<unknown> {
    return this.request(
      "POST",
      `/v1/tasks/${encodeURIComponent(taskId)}/request-approval`,
      { body, idempotencyKey: opts?.idempotencyKey },
    );
  }

  async approveTask(
    taskId: string,
    body: {
      approved_by: string;
      mode?: "resume" | "complete";
      note?: string;
      result?: Record<string, unknown>;
    },
    opts?: { idempotencyKey?: string },
  ): Promise<unknown> {
    return this.request(
      "POST",
      `/v1/tasks/${encodeURIComponent(taskId)}/approve`,
      { body, idempotencyKey: opts?.idempotencyKey },
    );
  }

  async rejectTaskApproval(
    taskId: string,
    body: {
      rejected_by: string;
      reason: string;
      disposition?: "rework" | "requeue" | "cancel";
    },
    opts?: { idempotencyKey?: string },
  ): Promise<unknown> {
    return this.request(
      "POST",
      `/v1/tasks/${encodeURIComponent(taskId)}/reject`,
      { body, idempotencyKey: opts?.idempotencyKey },
    );
  }

  async claimTask(
    taskId: string,
    body?: Record<string, unknown>,
    opts?: { idempotencyKey?: string },
  ): Promise<unknown> {
    return this.request("POST", `/v1/tasks/${encodeURIComponent(taskId)}/claim`, {
      body,
      idempotencyKey: opts?.idempotencyKey,
    });
  }

  async heartbeatTask(taskId: string, body?: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", `/v1/tasks/${encodeURIComponent(taskId)}/heartbeat`, { body });
  }

  async completeTask(taskId: string, body?: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", `/v1/tasks/${encodeURIComponent(taskId)}/complete`, { body });
  }

  async failTask(taskId: string, body?: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", `/v1/tasks/${encodeURIComponent(taskId)}/fail`, { body });
  }

  async cancelTask(taskId: string, body?: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", `/v1/tasks/${encodeURIComponent(taskId)}/cancel`, { body });
  }

  async runTask(
    taskId: string,
    body?: { agent_id?: string; cwd?: string; wait?: boolean },
  ): Promise<unknown> {
    return this.request("POST", `/v1/tasks/${encodeURIComponent(taskId)}/run`, {
      body: body ?? {},
    });
  }

  async reportTaskProgress(
    taskId: string,
    body: Record<string, unknown>,
    opts?: { idempotencyKey?: string },
  ): Promise<unknown> {
    return this.request("POST", `/v1/tasks/${encodeURIComponent(taskId)}/progress`, {
      body,
      idempotencyKey: opts?.idempotencyKey,
    });
  }

  async listTaskProgress(taskId: string, query?: ListQuery): Promise<unknown> {
    return this.request("GET", `/v1/tasks/${encodeURIComponent(taskId)}/progress`, { query });
  }

  async updateTask(taskId: string, body: Record<string, unknown>): Promise<unknown> {
    return this.request("PATCH", `/v1/tasks/${encodeURIComponent(taskId)}`, { body });
  }

  async addTaskNote(taskId: string, body: { agent_id: string; body: string }): Promise<unknown> {
    return this.request("POST", `/v1/tasks/${encodeURIComponent(taskId)}/notes`, { body });
  }

  async dispatchSubtasks(
    parentTaskId: string,
    body: Record<string, unknown>,
    opts?: { idempotencyKey?: string },
  ): Promise<unknown> {
    return this.request("POST", `/v1/tasks/${encodeURIComponent(parentTaskId)}/dispatch`, {
      body,
      idempotencyKey: opts?.idempotencyKey,
    });
  }

  async getSubtaskResults(parentTaskId: string): Promise<unknown> {
    return this.request("GET", `/v1/tasks/${encodeURIComponent(parentTaskId)}/subtasks`);
  }

  async waitForSubtasks(
    parentTaskId: string,
    body?: Record<string, unknown>,
  ): Promise<unknown> {
    return this.request("POST", `/v1/tasks/${encodeURIComponent(parentTaskId)}/wait`, {
      body: body ?? {},
    });
  }

  async cancelSubtasks(parentTaskId: string): Promise<unknown> {
    return this.request("POST", `/v1/tasks/${encodeURIComponent(parentTaskId)}/cancel-subtasks`, {
      body: {},
    });
  }

  // --- devices --------------------------------------------------------------

  async registerDevice(
    body: Record<string, unknown>,
    opts?: { idempotencyKey?: string },
  ): Promise<unknown> {
    return this.request("POST", "/v1/devices", {
      body,
      idempotencyKey: opts?.idempotencyKey,
    });
  }

  async listDevices(query?: ListQuery): Promise<unknown> {
    return this.request("GET", "/v1/devices", { query });
  }

  async getDevice(deviceId: string): Promise<unknown> {
    return this.request("GET", `/v1/devices/${encodeURIComponent(deviceId)}`);
  }

  async heartbeatDevice(deviceId: string): Promise<unknown> {
    return this.request("POST", `/v1/devices/${encodeURIComponent(deviceId)}/heartbeat`, {
      body: {},
    });
  }

  async updateDevice(deviceId: string, body: Record<string, unknown>): Promise<unknown> {
    return this.request("PATCH", `/v1/devices/${encodeURIComponent(deviceId)}`, { body });
  }

  // --- messages -------------------------------------------------------------

  async sendMessage(body: {
    from: string;
    to: string;
    body: string;
    repository_id?: string | null;
    task_id?: string | null;
    conversation_id?: string | null;
    reply_to_id?: string | null;
    source_ref?: string | null;
    execute?: boolean;
    cwd?: string;
  }): Promise<unknown> {
    return this.request("POST", "/v1/messages", { body });
  }

  async redactMessage(messageId: string, body?: { reason?: string }): Promise<unknown> {
    return this.request("POST", `/v1/messages/${encodeURIComponent(messageId)}/redact`, {
      body: body ?? {},
    });
  }

  async listMessages(query?: ListQuery): Promise<unknown> {
    return this.request("GET", "/v1/messages", { query });
  }

  async ackMessage(messageId: string, body: { agent_id: string }): Promise<unknown> {
    return this.request("POST", `/v1/messages/${encodeURIComponent(messageId)}/ack`, { body });
  }

  async ackAllMessages(body: {
    agent_id: string;
    repository_id?: string;
    task_id?: string;
  }): Promise<unknown> {
    return this.request("POST", "/v1/messages/ack-all", { body });
  }

  // --- path locks -------------------------------------------------------------

  async acquireLock(body: {
    agent_id: string;
    repository_id: string;
    paths: string[];
    task_id?: string | null;
    ttl_seconds?: number;
  }): Promise<unknown> {
    return this.request("POST", "/v1/locks", { body });
  }

  async listLocks(query?: ListQuery): Promise<unknown> {
    return this.request("GET", "/v1/locks", { query });
  }

  async heartbeatLock(
    lockId: string,
    body: { agent_id: string; ttl_seconds?: number },
  ): Promise<unknown> {
    return this.request("POST", `/v1/locks/${encodeURIComponent(lockId)}/heartbeat`, { body });
  }

  async releaseLock(lockId: string, body: { agent_id: string }): Promise<unknown> {
    return this.request("POST", `/v1/locks/${encodeURIComponent(lockId)}/release`, { body });
  }

  // --- resource claims --------------------------------------------------------

  async listClaims(query?: ListQuery): Promise<unknown> {
    return this.request("GET", "/v1/claims", { query });
  }

  async releaseClaim(claimId: string): Promise<unknown> {
    return this.request("POST", `/v1/claims/${encodeURIComponent(claimId)}/release`);
  }

  // --- events ----------------------------------------------------------------

  async listEvents(query?: ListQuery): Promise<unknown> {
    return this.request("GET", "/v1/events", { query });
  }

  // --- Catalyst observability, tracing, datasets, evals, prompts, guardrails --

  async startTrace(body: Record<string, unknown>, idempotencyKey?: string): Promise<unknown> {
    return this.request("POST", "/v1/traces", { body, idempotencyKey });
  }

  async listTraces(query?: ListQuery): Promise<unknown> {
    return this.request("GET", "/v1/traces", { query });
  }

  async getTrace(traceId: string, query?: ListQuery): Promise<unknown> {
    return this.request("GET", `/v1/traces/${encodeURIComponent(traceId)}`, { query });
  }

  async exportTraceOtlp(traceId: string, query?: ListQuery): Promise<unknown> {
    return this.request("GET", `/v1/traces/${encodeURIComponent(traceId)}/otlp`, { query });
  }

  async importTracesOtlp(body: Record<string, unknown>, query?: ListQuery): Promise<unknown> {
    return this.request("POST", "/v1/traces/otlp", { body, query });
  }

  async updateTrace(traceId: string, body: Record<string, unknown>): Promise<unknown> {
    return this.request("PATCH", `/v1/traces/${encodeURIComponent(traceId)}`, { body });
  }

  async recordSpan(traceId: string, body: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", `/v1/traces/${encodeURIComponent(traceId)}/spans`, { body });
  }

  async updateSpan(
    traceId: string,
    spanId: string,
    body: Record<string, unknown>,
  ): Promise<unknown> {
    return this.request(
      "PATCH",
      `/v1/traces/${encodeURIComponent(traceId)}/spans/${encodeURIComponent(spanId)}`,
      { body },
    );
  }

  async evaluateTrace(traceId: string, body: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", `/v1/traces/${encodeURIComponent(traceId)}/evaluate`, { body });
  }

  async createDataset(body: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/datasets", { body });
  }

  async listDatasets(query?: ListQuery): Promise<unknown> {
    return this.request("GET", "/v1/datasets", { query });
  }

  async getDataset(datasetId: string, query?: ListQuery): Promise<unknown> {
    return this.request("GET", `/v1/datasets/${encodeURIComponent(datasetId)}`, { query });
  }

  async addDatasetItems(datasetId: string, body: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", `/v1/datasets/${encodeURIComponent(datasetId)}/items`, { body });
  }

  async ingestTracesToDataset(datasetId: string, body: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", `/v1/datasets/${encodeURIComponent(datasetId)}/from-traces`, { body });
  }

  async synthesizeDataset(datasetId: string, body: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", `/v1/datasets/${encodeURIComponent(datasetId)}/synthetic`, { body });
  }

  async listEvalMetrics(): Promise<unknown> {
    return this.request("GET", "/v1/evals/metrics");
  }

  async scoreSample(body: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/evals/score", { body });
  }

  async runEvalExperiment(body: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/evals/experiments", { body });
  }

  async listEvalExperiments(query?: ListQuery): Promise<unknown> {
    return this.request("GET", "/v1/evals/experiments", { query });
  }

  async getEvalExperiment(experimentId: string, query?: ListQuery): Promise<unknown> {
    return this.request("GET", `/v1/evals/experiments/${encodeURIComponent(experimentId)}`, { query });
  }

  async appendEvalExperiment(experimentId: string, body: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", `/v1/evals/experiments/${encodeURIComponent(experimentId)}/append`, { body });
  }

  async runEvalBenchmark(body?: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/evals/benchmark", { body: body ?? {} });
  }

  async savePrompt(body: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/prompts", { body });
  }

  async listPrompts(query?: ListQuery): Promise<unknown> {
    return this.request("GET", "/v1/prompts", { query });
  }

  async compilePrompt(body: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/prompts/compile", { body });
  }

  async createGuardrail(body: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/guardrails", { body });
  }

  async listGuardrails(query?: ListQuery): Promise<unknown> {
    return this.request("GET", "/v1/guardrails", { query });
  }

  async checkGuardrails(body: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/guardrails/evaluate", { body });
  }

  async listRedTeamDetectors(): Promise<unknown> {
    return this.request("GET", "/v1/redteam/detectors");
  }

  async runRedTeam(body: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/redteam/runs", { body });
  }

  async listRedTeamRuns(query?: ListQuery): Promise<unknown> {
    return this.request("GET", "/v1/redteam/runs", { query });
  }

  async getRedTeamRun(runId: string, query?: ListQuery): Promise<unknown> {
    return this.request("GET", `/v1/redteam/runs/${encodeURIComponent(runId)}`, { query });
  }

  // --- workflows, worktrees, workspace sessions & integrations -------------

  async createWorkflow(
    body: Record<string, unknown>,
    opts?: { idempotencyKey?: string },
  ): Promise<unknown> {
    return this.request("POST", "/v1/workflows", { body, idempotencyKey: opts?.idempotencyKey });
  }

  async listStoredWorkflows(query?: ListQuery): Promise<unknown> {
    return this.request("GET", "/v1/workflows", { query });
  }

  async getStoredWorkflow(workflowId: string): Promise<unknown> {
    return this.request("GET", `/v1/workflows/${encodeURIComponent(workflowId)}`);
  }

  async updateWorkflow(workflowId: string, body: Record<string, unknown>): Promise<unknown> {
    return this.request("PATCH", `/v1/workflows/${encodeURIComponent(workflowId)}`, { body });
  }

  async syncRepositoryWorktrees(repositoryId: string): Promise<unknown> {
    return this.request(
      "POST",
      `/v1/repositories/${encodeURIComponent(repositoryId)}/worktrees/sync`,
    );
  }

  async listStoredWorktrees(query?: ListQuery): Promise<unknown> {
    return this.request("GET", "/v1/worktrees", { query });
  }

  async createWorkspaceSession(body: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/workspace-sessions", { body });
  }

  async listWorkspaceSessions(query?: ListQuery): Promise<unknown> {
    return this.request("GET", "/v1/workspace-sessions", { query });
  }

  async updateWorkspaceSession(sessionId: string, body: Record<string, unknown>): Promise<unknown> {
    return this.request("PATCH", `/v1/workspace-sessions/${encodeURIComponent(sessionId)}`, { body });
  }

  async enqueueIntegration(
    body: Record<string, unknown>,
    opts?: { idempotencyKey?: string },
  ): Promise<unknown> {
    return this.request("POST", "/v1/integrations", { body, idempotencyKey: opts?.idempotencyKey });
  }

  async listIntegrations(query?: ListQuery): Promise<unknown> {
    return this.request("GET", "/v1/integrations", { query });
  }

  async planIntegrationMergeOrder(query?: ListQuery): Promise<unknown> {
    return this.request("GET", "/v1/integrations/plan-merge-order", { query });
  }

  async getIntegration(integrationId: string): Promise<unknown> {
    return this.request("GET", `/v1/integrations/${encodeURIComponent(integrationId)}`);
  }

  async claimIntegration(integrationId: string, body: { agent_id: string }): Promise<unknown> {
    return this.request("POST", `/v1/integrations/${encodeURIComponent(integrationId)}/claim`, {
      body,
    });
  }

  async verifyIntegration(
    integrationId: string,
    body?: Record<string, unknown>,
  ): Promise<unknown> {
    return this.request("POST", `/v1/integrations/${encodeURIComponent(integrationId)}/verify`, {
      body: body ?? {},
    });
  }

  async resolveIntegration(
    integrationId: string,
    body: { resolution: string; reason?: string },
  ): Promise<unknown> {
    return this.request("POST", `/v1/integrations/${encodeURIComponent(integrationId)}/resolve`, {
      body,
    });
  }

  // --- conversation & coordination graph analytics ---------------------------

  async getAnalyticsFreshness(): Promise<unknown> {
    return this.request("GET", "/v1/analytics/freshness");
  }

  async projectAnalyticsGraph(body?: { rebuild?: boolean }): Promise<unknown> {
    return this.request("POST", "/v1/analytics/project", { body: body ?? {} });
  }

  async ingestAnalyticsMessages(body: { messages: unknown[] }): Promise<unknown> {
    return this.request("POST", "/v1/analytics/ingest", { body });
  }

  async getAnalyticsSummary(query?: ListQuery): Promise<unknown> {
    return this.request("GET", "/v1/analytics/summary", { query });
  }

  async getAnalyticsGraph(query?: ListQuery): Promise<unknown> {
    return this.request("GET", "/v1/analytics/graph", { query });
  }

  async getAnalyticsPatterns(query?: ListQuery): Promise<unknown> {
    return this.request("GET", "/v1/analytics/patterns", { query });
  }

  async getOpenApiSpec(): Promise<Record<string, unknown>> {
    return this.request("GET", "/openapi.json", { auth: false });
  }

  async instantiateWorkflow(
    body: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<unknown> {
    return this.request("POST", "/v1/workflows/instantiate", {
      body,
      idempotencyKey,
    });
  }

  async getWorkflowDag(workflowId: string): Promise<unknown> {
    return this.request("GET", `/v1/workflows/${encodeURIComponent(workflowId)}/dag`);
  }

  async restoreAdminSnapshot(body: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/admin/restore", { body });
  }

  async planTaskAssignments(
    body: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<unknown> {
    return this.request("POST", "/v1/tasks/plan-assignments", {
      body,
      idempotencyKey,
    });
  }

  async compareEvalExperiments(query: ListQuery): Promise<unknown> {
    return this.request("GET", "/v1/evals/experiments/compare", { query });
  }

  async getTraceBudget(query?: ListQuery): Promise<unknown> {
    return this.request("GET", "/v1/traces/budget", { query });
  }

  async checkLockConflicts(body: {
    repository_id: string;
    paths: string[];
    agent_id?: string;
  }): Promise<unknown> {
    return this.request("POST", "/v1/locks/check", { body });
  }

  async forceReleaseLock(lockId: string, body?: { reason?: string }): Promise<unknown> {
    return this.request("POST", `/v1/locks/${encodeURIComponent(lockId)}/force-release`, {
      body: body ?? {},
    });
  }

  async getAgentDigest(agentId: string, query?: { repositoryId?: string }): Promise<unknown> {
    return this.request("GET", `/v1/agents/${encodeURIComponent(agentId)}/digest`, {
      query,
    });
  }

  async getConversationThread(
    conversationId: string,
    query?: { repositoryId?: string },
  ): Promise<unknown> {
    return this.request("GET", `/v1/conversations/${encodeURIComponent(conversationId)}`, {
      query,
    });
  }

  async exportDataset(
    datasetId: string,
    query?: { format?: string; namespaceId?: string },
  ): Promise<unknown> {
    return this.request("GET", `/v1/datasets/${encodeURIComponent(datasetId)}/export`, {
      query,
    });
  }

  async diffPrompts(query: {
    name: string;
    fromVersion: string;
    toVersion: string;
    namespaceId?: string;
  }): Promise<unknown> {
    return this.request("GET", "/v1/prompts/diff", { query });
  }

  async searchMesh(query: {
    q: string;
    types?: string;
    repositoryId?: string;
    namespaceId?: string;
    limit?: number;
  }): Promise<unknown> {
    return this.request("GET", "/v1/search", { query });
  }

  async requeueTask(
    taskId: string,
    body?: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<unknown> {
    return this.request("POST", `/v1/tasks/${encodeURIComponent(taskId)}/requeue`, {
      body: body ?? {},
      idempotencyKey,
    });
  }

  async retryFailedTasks(
    body?: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<unknown> {
    return this.request("POST", "/v1/tasks/retry-failed", {
      body: body ?? {},
      idempotencyKey,
    });
  }

  async redriveWebhook(
    webhookId: string,
    body?: Record<string, unknown>,
  ): Promise<unknown> {
    return this.request("POST", `/v1/webhooks/${encodeURIComponent(webhookId)}/redrive`, {
      body: body ?? {},
    });
  }

  async getAnalyticsScorecard(query?: ListQuery): Promise<unknown> {
    return this.request("GET", "/v1/analytics/scorecard", { query });
  }

  async cloneWorkflow(
    workflowId: string,
    body?: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<unknown> {
    return this.request("POST", `/v1/workflows/${encodeURIComponent(workflowId)}/clone`, {
      body: body ?? {},
      idempotencyKey,
    });
  }

  async auditGuardrails(body?: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/guardrails/audit", {
      body: body ?? {},
    });
  }

  async exportWorkflowBlueprint(
    workflowId: string,
    query?: { omitCompleted?: boolean },
  ): Promise<unknown> {
    return this.request("GET", `/v1/workflows/${encodeURIComponent(workflowId)}/blueprint`, {
      query:
        query?.omitCompleted !== undefined
          ? { omitCompleted: String(query.omitCompleted) }
          : undefined,
    });
  }

  async sweepStaleAgents(body?: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/agents/sweep-stale", { body: body ?? {} });
  }

  async getAuditTrail(query?: ListQuery): Promise<unknown> {
    return this.request("GET", "/v1/events/audit-trail", { query });
  }

  async handoffTask(
    taskId: string,
    body: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<unknown> {
    return this.request("POST", `/v1/tasks/${encodeURIComponent(taskId)}/handoff`, {
      body,
      idempotencyKey,
    });
  }

  async compareRedTeamRuns(query: {
    baselineId: string;
    candidateId: string;
    namespaceId?: string;
    tolerance?: number;
  }): Promise<unknown> {
    return this.request("GET", "/v1/redteam/runs/compare", { query });
  }

  async reconcileWorkflow(
    workflowId: string,
    body?: Record<string, unknown>,
  ): Promise<unknown> {
    return this.request("POST", `/v1/workflows/${encodeURIComponent(workflowId)}/reconcile`, {
      body: body ?? {},
    });
  }

  async reconcileWorkflows(body?: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/workflows/reconcile", { body: body ?? {} });
  }

  async pulseAgentSession(
    agentId: string,
    body?: Record<string, unknown>,
  ): Promise<unknown> {
    return this.request("POST", `/v1/agents/${encodeURIComponent(agentId)}/pulse`, {
      body: body ?? {},
    });
  }

  async curateDatasetTraces(
    datasetId: string,
    body?: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<unknown> {
    return this.request(
      "POST",
      `/v1/datasets/${encodeURIComponent(datasetId)}/curate-traces`,
      {
        body: body ?? {},
        idempotencyKey,
      },
    );
  }

  async batchHeartbeatAgents(
    body: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<unknown> {
    return this.request("POST", "/v1/agents/batch-heartbeat", {
      body,
      idempotencyKey,
    });
  }

  async multicastMessage(
    body: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<unknown> {
    return this.request("POST", "/v1/messages/multicast", {
      body,
      idempotencyKey,
    });
  }

  async runPromptSweep(
    body: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<unknown> {
    return this.request("POST", "/v1/evals/prompt-sweep", {
      body,
      idempotencyKey,
    });
  }

  async releaseAllLocks(
    body: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<unknown> {
    return this.request("POST", "/v1/locks/release-all", {
      body,
      idempotencyKey,
    });
  }

  async transferLock(
    lockId: string,
    body: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<unknown> {
    return this.request("POST", `/v1/locks/${encodeURIComponent(lockId)}/transfer`, {
      body,
      idempotencyKey,
    });
  }

  async getTaskImpact(taskId: string): Promise<unknown> {
    return this.request("GET", `/v1/tasks/${encodeURIComponent(taskId)}/impact`);
  }

  async detectTraceAnomalies(query?: ListQuery): Promise<unknown> {
    return this.request("GET", "/v1/traces/anomalies", { query });
  }

  async getWebhookHealth(query?: ListQuery): Promise<unknown> {
    return this.request("GET", "/v1/webhooks/health", { query });
  }

  async redriveAllWebhooks(
    body?: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<unknown> {
    return this.request("POST", "/v1/webhooks/redrive-all", {
      body: body ?? {},
      idempotencyKey,
    });
  }

  async getWorkflowBottlenecks(workflowId: string): Promise<unknown> {
    return this.request("GET", `/v1/workflows/${encodeURIComponent(workflowId)}/bottlenecks`);
  }

  async auditTaskDependencies(
    body?: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<unknown> {
    return this.request("POST", "/v1/tasks/audit-dependencies", {
      body: body ?? {},
      idempotencyKey,
    });
  }

  async splitDataset(
    datasetId: string,
    body?: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<unknown> {
    return this.request(
      "POST",
      `/v1/datasets/${encodeURIComponent(datasetId)}/split`,
      {
        body: body ?? {},
        idempotencyKey,
      },
    );
  }

  async getFleetReadiness(query?: ListQuery): Promise<unknown> {
    return this.request("GET", "/v1/agents/readiness", { query });
  }

  async getPushgateState(query?: ListQuery): Promise<unknown> {
    return this.request("GET", "/v1/pushgate/state", { query });
  }

  async configurePushgate(body: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/pushgate/config", { body });
  }

  async managePushgateRules(body: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/pushgate/rules", { body });
  }

  async evaluatePushgatePolicy(body: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/pushgate/evaluate", { body });
  }

  async sendPushgateNotification(body: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/pushgate/notify", { body });
  }

  async requestPushgateApproval(body: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/pushgate/gate", { body });
  }

  async askPushgateQuestion(body: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/pushgate/ask", { body });
  }

  async resolvePushgateRequest(body: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/pushgate/resolve", { body });
  }

  async listPushgateLogs(query?: ListQuery): Promise<unknown> {
    return this.request("GET", "/v1/pushgate/logs", { query });
  }

  async invokePushgateHook(body: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/pushgate/hook", { body });
  }

  async getPushgateAnalytics(query?: ListQuery): Promise<unknown> {
    return this.request("GET", "/v1/pushgate/analytics", { query });
  }

  async getRelayState(query?: ListQuery): Promise<unknown> {
    return this.request("GET", "/v1/relay/state", { query });
  }

  async configureRelay(body: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/relay/config", { body });
  }

  async manageRelayPeers(body: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/relay/peers", { body });
  }

  async invokeRelayRpc(body: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/relay/rpc", { body });
  }

  async pollRelayTunnel(body: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/relay/poll", { body });
  }

  async respondRelayTunnel(body: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/relay/respond", { body });
  }

  async getRelaySshSpec(body?: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/relay/ssh", { body: body ?? {} });
  }

  async getRelayDeployManifest(query?: ListQuery): Promise<unknown> {
    return this.request("GET", "/v1/relay/deploy-manifest", { query });
  }

  async syncRelayFederation(body?: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/relay/sync", { body: body ?? {} });
  }

  async listRelaySessions(query?: ListQuery): Promise<unknown> {
    return this.request("GET", "/v1/relay/sessions", { query });
  }

  async execRelayCommand(body: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/relay/exec", { body });
  }

  async syncRelayTraces(body?: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/relay/traces-sync", { body: body ?? {} });
  }

  async getRelayRoutingTable(query?: ListQuery): Promise<unknown> {
    return this.request("GET", "/v1/relay/routes", { query });
  }

  async broadcastRelayRpc(body: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/relay/broadcast", { body });
  }

  async compactRelayFrames(body?: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/relay/gc", { body: body ?? {} });
  }

  async getRelayTopology(query?: ListQuery): Promise<unknown> {
    return this.request("GET", "/v1/relay/topology", { query });
  }

  async diagnoseRelayHealth(query?: ListQuery): Promise<unknown> {
    return this.request("GET", "/v1/relay/doctor", { query });
  }

  async delegateRelayTask(body: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/relay/delegate-task", { body });
  }

  async syncRelayEvents(body?: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/relay/events/sync", { body: body ?? {} });
  }

  async queryRelayEvents(query?: ListQuery): Promise<unknown> {
    return this.request("GET", "/v1/relay/events/query", { query });
  }

  async syncRelayLocks(body?: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/relay/locks/sync", { body: body ?? {} });
  }

  async probeRelayLocks(body: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/relay/locks/probe", { body });
  }

  async getRelayDigest(query?: ListQuery): Promise<unknown> {
    return this.request("GET", "/v1/relay/digest", { query });
  }

  async syncRelayApprovals(body?: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/relay/approvals/sync", { body: body ?? {} });
  }

  async resolveRelayApproval(body: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/relay/approvals/resolve", { body });
  }

  async exportRelayBundle(query?: ListQuery): Promise<unknown> {
    return this.request("GET", "/v1/relay/bundle", { query });
  }

  async importRelayBundle(body: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/relay/bundle/import", { body });
  }

  async getRelayReadiness(query?: ListQuery): Promise<unknown> {
    return this.request("GET", "/v1/relay/readiness", { query });
  }

  async handoffRelayTask(body: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/relay/handoff", { body });
  }

  async failoverRelayNode(body?: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/relay/failover", { body: body ?? {} });
  }

  async syncRelayPolicies(body?: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/relay/policies/sync", { body: body ?? {} });
  }

  async syncRelayEvals(body?: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/relay/evals/sync", { body: body ?? {} });
  }

  async syncRelayRedTeam(body?: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/relay/redteam/sync", { body: body ?? {} });
  }

  async syncRelayWebhooks(body?: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/relay/webhooks/sync", { body: body ?? {} });
  }

  async syncRelayBlueprints(body?: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/relay/blueprints/sync", { body: body ?? {} });
  }

  async syncRelayScorecards(body?: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/relay/scorecards/sync", { body: body ?? {} });
  }

  async syncRelayIntegrations(body?: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/relay/integrations/sync", { body: body ?? {} });
  }

  async syncRelayDevices(body?: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/relay/devices/sync", { body: body ?? {} });
  }

  async syncRelayWorkspaceSessions(
    body?: Record<string, unknown>,
  ): Promise<unknown> {
    return this.request("POST", "/v1/relay/workspace-sessions/sync", {
      body: body ?? {},
    });
  }

  async syncRelayResourceClaims(
    body?: Record<string, unknown>,
  ): Promise<unknown> {
    return this.request("POST", "/v1/relay/resource-claims/sync", {
      body: body ?? {},
    });
  }

  async syncRelayAgents(body?: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/relay/agents/sync", {
      body: body ?? {},
    });
  }

  async syncRelayCheckpoints(body?: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/relay/checkpoints/sync", {
      body: body ?? {},
    });
  }

  async syncRelayAnomalies(body?: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/relay/anomalies/sync", {
      body: body ?? {},
    });
  }

  async syncRelayBudgets(body?: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/relay/budgets/sync", {
      body: body ?? {},
    });
  }

  async syncRelayBottlenecks(body?: Record<string, unknown>): Promise<unknown> {
    return this.request("POST", "/v1/relay/bottlenecks/sync", {
      body: body ?? {},
    });
  }

  async syncRelayDependencyAudits(
    body?: Record<string, unknown>,
  ): Promise<unknown> {
    return this.request("POST", "/v1/relay/dependency-audits/sync", {
      body: body ?? {},
    });
  }

  async syncRelayIntegrityAudits(
    body?: Record<string, unknown>,
  ): Promise<unknown> {
    return this.request("POST", "/v1/relay/integrity-audits/sync", {
      body: body ?? {},
    });
  }

  async syncRelayPushgateAnalytics(
    body?: Record<string, unknown>,
  ): Promise<unknown> {
    return this.request("POST", "/v1/relay/pushgate-analytics/sync", {
      body: body ?? {},
    });
  }

  async syncRelayOverdueTasks(
    body?: Record<string, unknown>,
  ): Promise<unknown> {
    return this.request("POST", "/v1/relay/overdue-tasks/sync", {
      body: body ?? {},
    });
  }

  async syncRelaySubtaskTrees(
    body?: Record<string, unknown>,
  ): Promise<unknown> {
    return this.request("POST", "/v1/relay/subtask-trees/sync", {
      body: body ?? {},
    });
  }

  async syncRelayTaskImpacts(
    body?: Record<string, unknown>,
  ): Promise<unknown> {
    return this.request("POST", "/v1/relay/task-impacts/sync", {
      body: body ?? {},
    });
  }

  async syncRelayAgentDigests(
    body?: Record<string, unknown>,
  ): Promise<unknown> {
    return this.request("POST", "/v1/relay/agent-digests/sync", {
      body: body ?? {},
    });
  }

  async syncRelayConversations(
    body?: Record<string, unknown>,
  ): Promise<unknown> {
    return this.request("POST", "/v1/relay/conversations/sync", {
      body: body ?? {},
    });
  }

  async syncRelayPromptSweeps(
    body?: Record<string, unknown>,
  ): Promise<unknown> {
    return this.request("POST", "/v1/relay/prompt-sweeps/sync", {
      body: body ?? {},
    });
  }

  async syncRelayDatasetSplits(
    body?: Record<string, unknown>,
  ): Promise<unknown> {
    return this.request("POST", "/v1/relay/dataset-splits/sync", {
      body: body ?? {},
    });
  }

  async syncRelayTraceCurations(
    body?: Record<string, unknown>,
  ): Promise<unknown> {
    return this.request("POST", "/v1/relay/trace-curations/sync", {
      body: body ?? {},
    });
  }

  async syncRelayGuardrailAudits(
    body?: Record<string, unknown>,
  ): Promise<unknown> {
    return this.request("POST", "/v1/relay/guardrail-audits/sync", {
      body: body ?? {},
    });
  }

  async syncRelaySyntheticJobs(
    body?: Record<string, unknown>,
  ): Promise<unknown> {
    return this.request("POST", "/v1/relay/synthetic-jobs/sync", {
      body: body ?? {},
    });
  }

  async syncRelayOtlpBatches(
    body?: Record<string, unknown>,
  ): Promise<unknown> {
    return this.request("POST", "/v1/relay/otlp-batches/sync", {
      body: body ?? {},
    });
  }

  async syncRelayExperimentDiffs(
    body?: Record<string, unknown>,
  ): Promise<unknown> {
    return this.request("POST", "/v1/relay/experiment-diffs/sync", {
      body: body ?? {},
    });
  }

  async syncRelayRedTeamDiffs(
    body?: Record<string, unknown>,
  ): Promise<unknown> {
    return this.request("POST", "/v1/relay/redteam-diffs/sync", {
      body: body ?? {},
    });
  }

  async syncRelayPromptDiffs(
    body?: Record<string, unknown>,
  ): Promise<unknown> {
    return this.request("POST", "/v1/relay/prompt-diffs/sync", {
      body: body ?? {},
    });
  }

  async syncRelayDatasetExports(
    body?: Record<string, unknown>,
  ): Promise<unknown> {
    return this.request("POST", "/v1/relay/dataset-exports/sync", {
      body: body ?? {},
    });
  }

  async syncRelayTraceEvaluations(
    body?: Record<string, unknown>,
  ): Promise<unknown> {
    return this.request("POST", "/v1/relay/trace-evaluations/sync", {
      body: body ?? {},
    });
  }

  async syncRelaySyntheticAugmentations(
    body?: Record<string, unknown>,
  ): Promise<unknown> {
    return this.request("POST", "/v1/relay/synthetic-augmentations/sync", {
      body: body ?? {},
    });
  }

  async syncRelayExecutionGraphs(
    body?: Record<string, unknown>,
  ): Promise<unknown> {
    return this.request("POST", "/v1/relay/execution-graphs/sync", {
      body: body ?? {},
    });
  }

  async syncRelayTraceTimelines(
    body?: Record<string, unknown>,
  ): Promise<unknown> {
    return this.request("POST", "/v1/relay/trace-timelines/sync", {
      body: body ?? {},
    });
  }

  async syncRelayTraceCosts(
    body?: Record<string, unknown>,
  ): Promise<unknown> {
    return this.request("POST", "/v1/relay/trace-costs/sync", {
      body: body ?? {},
    });
  }

  async syncRelayGuardrailVerdicts(
    body?: Record<string, unknown>,
  ): Promise<unknown> {
    return this.request("POST", "/v1/relay/guardrail-verdicts/sync", {
      body: body ?? {},
    });
  }

  async syncRelayPromptCompilations(
    body?: Record<string, unknown>,
  ): Promise<unknown> {
    return this.request("POST", "/v1/relay/prompt-compilations/sync", {
      body: body ?? {},
    });
  }

  async syncRelayRedTeamMatrices(
    body?: Record<string, unknown>,
  ): Promise<unknown> {
    return this.request("POST", "/v1/relay/redteam-matrices/sync", {
      body: body ?? {},
    });
  }

  async syncRelayBenchmarks(
    body?: Record<string, unknown>,
  ): Promise<unknown> {
    return this.request("POST", "/v1/relay/benchmarks/sync", {
      body: body ?? {},
    });
  }

  async syncRelayStorageCompactions(
    body?: Record<string, unknown>,
  ): Promise<unknown> {
    return this.request("POST", "/v1/relay/storage-compactions/sync", {
      body: body ?? {},
    });
  }

  async syncRelayWorkflowReconciliations(
    body?: Record<string, unknown>,
  ): Promise<unknown> {
    return this.request("POST", "/v1/relay/workflow-reconciliations/sync", {
      body: body ?? {},
    });
  }

  async syncRelayFleetSweeps(
    body?: Record<string, unknown>,
  ): Promise<unknown> {
    return this.request("POST", "/v1/relay/fleet-sweeps/sync", {
      body: body ?? {},
    });
  }

  async syncRelayMulticasts(
    body?: Record<string, unknown>,
  ): Promise<unknown> {
    return this.request("POST", "/v1/relay/multicasts/sync", {
      body: body ?? {},
    });
  }

  async syncRelayLockTransfers(
    body?: Record<string, unknown>,
  ): Promise<unknown> {
    return this.request("POST", "/v1/relay/lock-transfers/sync", {
      body: body ?? {},
    });
  }

  async syncRelayTaskRequeues(
    body?: Record<string, unknown>,
  ): Promise<unknown> {
    return this.request("POST", "/v1/relay/task-requeues/sync", {
      body: body ?? {},
    });
  }

  async syncRelayWebhookRedrives(
    body?: Record<string, unknown>,
  ): Promise<unknown> {
    return this.request("POST", "/v1/relay/webhook-redrives/sync", {
      body: body ?? {},
    });
  }

  // --- internals -------------------------------------------------------------

  private buildUrl(path: string, query?: ListQuery): string {
    const url = new URL(`${this.baseUrl}${path}`);
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        if (value !== undefined) {
          url.searchParams.set(key, String(value));
        }
      }
    }
    return url.toString();
  }

  private async request<T>(
    method: "GET" | "POST" | "PATCH" | "DELETE",
    path: string,
    opts: { body?: unknown; query?: ListQuery; auth?: boolean; idempotencyKey?: string } = {},
  ): Promise<T> {
    const { body, query, auth = true, idempotencyKey } = opts;
    const url = this.buildUrl(path, query);
    const headers: Record<string, string> = { Accept: "application/json" };
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    if (idempotencyKey) {
      headers["Idempotency-Key"] = idempotencyKey;
    }
    const effectiveToken =
      this.token ?? (!this.hasCustomFetch ? resolveDefaultTokenFromDisk() : null);
    if (auth && effectiveToken) {
      headers.Authorization = `Bearer ${effectiveToken}`;
    }

    const serializedBody = body !== undefined ? JSON.stringify(body) : undefined;
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method,
        headers,
        body: serializedBody,
      });
    } catch (error) {
      if (!this.hasCustomFetch && this.allowSqliteFallback) {
        const fallback = await trySqliteFallbackFetch(url, {
          method,
          headers,
          body: serializedBody,
        });
        if (fallback) {
          response = fallback;
        } else {
          throw new GitameshClientError({
            message: `daemon unreachable at ${this.baseUrl} — is it running? (gitamesh doctor)`,
            baseUrl: this.baseUrl,
            unreachable: true,
          });
        }
      } else {
        throw new GitameshClientError({
          message: `daemon unreachable at ${this.baseUrl} — is it running? (gitamesh doctor)`,
          baseUrl: this.baseUrl,
          unreachable: true,
        });
      }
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
      const problem = (isJson ? (payload as ProblemDetails) : undefined) ?? undefined;
      const detail = summarizeProblem(problem) ?? response.statusText;
      throw new GitameshClientError({
        message: `${method} ${path} failed (${response.status}): ${detail}`,
        baseUrl: this.baseUrl,
        status: response.status,
        problem,
        unreachable: false,
      });
    }

    return payload as T;
  }
}

/**
 * Flattens a problem-details body to ONE line, so the failure survives
 * `| tail -1` / log truncation. The daemon's 400s put a pretty-printed zod
 * issue array in `detail`; that is rendered as `field: message; ...`.
 */
function summarizeProblem(problem: ProblemDetails | undefined): string | undefined {
  if (!problem) return undefined;
  const title = problem.title;
  const detail = problem.detail;
  if (detail === undefined) return title;

  let summary = detail.replace(/\s+/g, " ").trim();
  try {
    const issues: unknown = JSON.parse(detail);
    if (Array.isArray(issues) && issues.length > 0) {
      summary = issues
        .map((issue: { path?: unknown[]; message?: string }) => {
          const field = Array.isArray(issue.path) ? issue.path.join(".") : "";
          const message = issue.message ?? "invalid";
          return field ? `${field}: ${message}` : message;
        })
        .join("; ");
    }
  } catch {
    // Not JSON — a plain-text detail, already collapsed to one line above.
  }
  return title && title !== summary ? `${title} — ${summary}` : summary;
}
