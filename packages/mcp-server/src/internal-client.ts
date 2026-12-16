/**
 * TEMPORARY — replace with `@gitamesh/sdk-typescript` once it is merged.
 *
 * `packages/mcp-server` is specified to depend on `@gitamesh/sdk-typescript`
 * for talking to the daemon. As of this package's initial implementation,
 * `packages/sdk-typescript` does not exist in this working tree (another
 * agent is building it concurrently, uncommitted, in this same repo). Per
 * this task's own instruction, rather than block on that package landing,
 * this file is a small, internal, private HTTP client written directly
 * against `apps/daemon`'s documented API (`apps/daemon/README.md` + the
 * route source under `apps/daemon/src/routes/*.ts`). It is intentionally
 * NOT a full SDK: no retries, no pagination helpers beyond what the daemon
 * itself returns, no schema-generation tooling — just enough surface for
 * this package's MCP tools to call the daemon and be tested.
 *
 * When `@gitamesh/sdk-typescript` lands with a stable exported client, swap
 * this whole file out for a `workspace:*` dependency on it and delete this
 * one. Every call site in `src/tools/*.ts` only touches the small interface
 * below, so that swap should be localized to this file plus the tool
 * modules' imports.
 */

import { resolveDefaultTokenFromDisk, trySqliteFallbackFetch } from "./sqlite-fallback.js";

export type FetchLike = typeof fetch;

export interface DaemonClientOptions {
  baseUrl: string;
  token?: string | null;
  fetchImpl?: FetchLike;
}

export interface ProblemDetails {
  type?: string;
  title?: string;
  status?: number;
  detail?: string;
  [key: string]: unknown;
}

/**
 * Thrown only for genuinely unexpected situations (the caller passed a
 * malformed URL, JSON parsing of a *successful* response blew up, etc).
 * Every *expected* daemon-level failure (404, 409, 400, network
 * unreachable) is surfaced as a normal return value via `DaemonResult`, not
 * a throw — see the module doc on `packages/mcp-server/src/tools/*.ts` for
 * why: MCP tool responses must be structured, and a calling AI agent can't
 * react sensibly to an opaque thrown exception.
 */
export class InternalClientError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InternalClientError";
  }
}

export type DaemonResult<T> =
  | { ok: true; status: number; data: T }
  | { ok: false; unreachable: true; detail: string }
  | { ok: false; unreachable: false; status: number; problem: ProblemDetails };

export interface ListQuery {
  [key: string]: string | number | boolean | undefined;
}

/**
 * Minimal daemon HTTP client. Every method returns a `DaemonResult` instead
 * of throwing on non-2xx responses, so callers (the MCP tool handlers) can
 * turn a 409 (claim conflict, stale token, etc.) into a structured tool
 * result rather than propagating a thrown error to the MCP transport.
 */
export class DaemonClient {
  private readonly baseUrl: string;
  private readonly token: string | null;
  private readonly fetchImpl: FetchLike;
  private readonly hasCustomFetch: boolean;

  constructor(options: DaemonClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.token = options.token ?? null;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.hasCustomFetch = options.fetchImpl !== undefined;
  }

  healthz(): Promise<DaemonResult<{ status: string }>> {
    return this.request("GET", "/healthz", { auth: false });
  }

  getSchemaStatus(): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("GET", "/v1/schema");
  }

  getOpenApiSpec(): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("GET", "/openapi.json", { auth: false });
  }

  // --- repositories ---------------------------------------------------------

  registerRepository(
    body: Record<string, unknown>,
  ): Promise<DaemonResult<{ repository: unknown; replayed: boolean }>> {
    return this.request("POST", "/v1/repositories", { body });
  }

  listRepositories(): Promise<DaemonResult<{ repositories: unknown[] }>> {
    return this.request("GET", "/v1/repositories");
  }

  // --- agents ---------------------------------------------------------------

  registerAgent(body: {
    namespace_id?: string;
    display_name: string;
    runtime: string;
    version?: string;
    capabilities?: string[];
    access_mode?: string;
    metadata?: Record<string, unknown>;
  }): Promise<DaemonResult<{ agent: unknown; replayed: boolean }>> {
    return this.request("POST", "/v1/agents", { body });
  }

  listAgents(): Promise<DaemonResult<{ agents: unknown[] }>> {
    return this.request("GET", "/v1/agents");
  }

  heartbeatAgent(agentId: string): Promise<DaemonResult<{ agent: unknown }>> {
    return this.request("POST", `/v1/agents/${encodeURIComponent(agentId)}/heartbeat`);
  }

  executeAgent(
    agentId: string,
    body: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", `/v1/agents/${encodeURIComponent(agentId)}/execute`, { body });
  }

  abortAgent(
    agentId: string,
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<{ aborted: boolean; agent_id: string }>> {
    return this.request("POST", `/v1/agents/${encodeURIComponent(agentId)}/abort`, {
      body: body ?? {},
    });
  }

  updateAgent(
    agentId: string,
    body: Record<string, unknown>,
  ): Promise<DaemonResult<{ agent: unknown }>> {
    return this.request("PATCH", `/v1/agents/${encodeURIComponent(agentId)}`, { body });
  }

  listRuntimes(): Promise<
    DaemonResult<{ runtimes: unknown[]; active_executions: unknown[] }>
  > {
    return this.request("GET", "/v1/runtimes");
  }

  runTask(
    taskId: string,
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", `/v1/tasks/${encodeURIComponent(taskId)}/run`, {
      body: body ?? {},
    });
  }

  // --- tasks ------------------------------------------------------------------

  createTask(body: Record<string, unknown>): Promise<DaemonResult<{ task: unknown; replayed: boolean }>> {
    return this.request("POST", "/v1/tasks", { body });
  }

  listTasks(query?: ListQuery): Promise<DaemonResult<{ tasks: unknown[] }>> {
    return this.request("GET", "/v1/tasks", { query });
  }

  getTask(
    taskId: string,
  ): Promise<DaemonResult<{ task: unknown; notes: unknown[]; revisions: unknown[] }>> {
    return this.request("GET", `/v1/tasks/${encodeURIComponent(taskId)}`);
  }

  claimTask(
    taskId: string,
    body: Record<string, unknown>,
  ): Promise<
    DaemonResult<{ attempt: unknown; fencingToken: number; resourceClaims: unknown[]; replayed: boolean }>
  > {
    return this.request("POST", `/v1/tasks/${encodeURIComponent(taskId)}/claim`, { body });
  }

  heartbeatTask(
    taskId: string,
    body: Record<string, unknown>,
  ): Promise<DaemonResult<{ attempt: unknown; resourceClaims: unknown[] }>> {
    return this.request("POST", `/v1/tasks/${encodeURIComponent(taskId)}/heartbeat`, { body });
  }

  completeTask(
    taskId: string,
    body: Record<string, unknown>,
  ): Promise<DaemonResult<{ attempt: unknown; task: unknown; result: unknown; replayed: boolean }>> {
    return this.request("POST", `/v1/tasks/${encodeURIComponent(taskId)}/complete`, { body });
  }

  failTask(
    taskId: string,
    body: Record<string, unknown>,
  ): Promise<DaemonResult<{ attempt: unknown; task: unknown; replayed: boolean }>> {
    return this.request("POST", `/v1/tasks/${encodeURIComponent(taskId)}/fail`, { body });
  }

  cancelTask(
    taskId: string,
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<{ task: unknown }>> {
    return this.request("POST", `/v1/tasks/${encodeURIComponent(taskId)}/cancel`, {
      body: body ?? {},
    });
  }

  reportProgress(
    taskId: string,
    body: Record<string, unknown>,
  ): Promise<DaemonResult<{ progress: unknown; replayed: boolean }>> {
    return this.request("POST", `/v1/tasks/${encodeURIComponent(taskId)}/progress`, { body });
  }

  listTaskProgress(
    taskId: string,
    query?: Record<string, string | number | undefined>,
  ): Promise<DaemonResult<{ events: unknown[]; nextCursor: number }>> {
    return this.request("GET", `/v1/tasks/${encodeURIComponent(taskId)}/progress`, { query });
  }

  updateTask(
    taskId: string,
    body: Record<string, unknown>,
  ): Promise<DaemonResult<{ task: unknown; revision: unknown }>> {
    return this.request("PATCH", `/v1/tasks/${encodeURIComponent(taskId)}`, { body });
  }

  sweepOverdueTasks(
    body: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/tasks/sweep-overdue", { body });
  }

  requestTaskApproval(
    taskId: string,
    body: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", `/v1/tasks/${encodeURIComponent(taskId)}/request-approval`, { body });
  }

  approveTask(
    taskId: string,
    body: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", `/v1/tasks/${encodeURIComponent(taskId)}/approve`, { body });
  }

  rejectTaskApproval(
    taskId: string,
    body: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", `/v1/tasks/${encodeURIComponent(taskId)}/reject`, { body });
  }

  addTaskNote(
    taskId: string,
    body: { agent_id: string; body: string },
  ): Promise<DaemonResult<{ note: unknown }>> {
    return this.request("POST", `/v1/tasks/${encodeURIComponent(taskId)}/notes`, { body });
  }

  dispatchSubtasks(
    parentTaskId: string,
    body: Record<string, unknown>,
  ): Promise<DaemonResult<{ parent: unknown; subtasks: unknown[]; replayed: boolean }>> {
    return this.request("POST", `/v1/tasks/${encodeURIComponent(parentTaskId)}/dispatch`, { body });
  }

  getSubtaskResults(parentTaskId: string): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("GET", `/v1/tasks/${encodeURIComponent(parentTaskId)}/subtasks`);
  }

  waitForSubtasks(
    parentTaskId: string,
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<{ woke: string; waited_ms: number; summary: Record<string, unknown> }>> {
    return this.request("POST", `/v1/tasks/${encodeURIComponent(parentTaskId)}/wait`, {
      body: body ?? {},
    });
  }

  cancelSubtasks(
    parentTaskId: string,
  ): Promise<DaemonResult<{ cancelled: unknown[]; summary: Record<string, unknown> }>> {
    return this.request("POST", `/v1/tasks/${encodeURIComponent(parentTaskId)}/cancel-subtasks`, {
      body: {},
    });
  }

  // --- devices -----------------------------------------------------------------

  registerDevice(body: Record<string, unknown>): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/devices", { body });
  }

  listDevices(query?: ListQuery): Promise<DaemonResult<{ devices: unknown[] }>> {
    return this.request("GET", "/v1/devices", { query });
  }

  getDevice(deviceId: string): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("GET", `/v1/devices/${encodeURIComponent(deviceId)}`);
  }

  heartbeatDevice(deviceId: string): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", `/v1/devices/${encodeURIComponent(deviceId)}/heartbeat`, {
      body: {},
    });
  }

  // --- messages -----------------------------------------------------------------

  sendMessage(body: Record<string, unknown>): Promise<DaemonResult<{ message: unknown }>> {
    return this.request("POST", "/v1/messages", { body });
  }

  listMessages(query?: ListQuery): Promise<DaemonResult<{ messages: unknown[] }>> {
    return this.request("GET", "/v1/messages", { query });
  }

  ackMessage(
    messageId: string,
    body: { agent_id: string },
  ): Promise<DaemonResult<{ message: unknown; already_acked: boolean }>> {
    return this.request("POST", `/v1/messages/${encodeURIComponent(messageId)}/ack`, { body });
  }

  ackAllMessages(body: {
    agent_id: string;
    repository_id?: string;
    task_id?: string;
  }): Promise<DaemonResult<{ acked_count: number; message_ids: string[] }>> {
    return this.request("POST", "/v1/messages/ack-all", { body });
  }

  // --- path locks -----------------------------------------------------------------

  acquireLock(body: Record<string, unknown>): Promise<DaemonResult<{ lock: unknown }>> {
    return this.request("POST", "/v1/locks", { body });
  }

  listLocks(query?: ListQuery): Promise<DaemonResult<{ locks: unknown[] }>> {
    return this.request("GET", "/v1/locks", { query });
  }

  heartbeatLock(
    lockId: string,
    body: { agent_id: string; ttl_seconds?: number },
  ): Promise<DaemonResult<{ lock: unknown }>> {
    return this.request("POST", `/v1/locks/${encodeURIComponent(lockId)}/heartbeat`, { body });
  }

  releaseLock(lockId: string, body: { agent_id: string }): Promise<DaemonResult<{ lock: unknown }>> {
    return this.request("POST", `/v1/locks/${encodeURIComponent(lockId)}/release`, { body });
  }

  checkLockConflicts(body: Record<string, unknown>): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/locks/check", { body });
  }

  forceReleaseLock(
    lockId: string,
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<{ lock: unknown; reason: string | null }>> {
    return this.request("POST", `/v1/locks/${encodeURIComponent(lockId)}/force-release`, {
      body: body ?? {},
    });
  }

  getAgentDigest(agentId: string, query?: ListQuery): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("GET", `/v1/agents/${encodeURIComponent(agentId)}/digest`, { query });
  }

  getConversationThread(
    conversationId: string,
    query?: ListQuery,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("GET", `/v1/conversations/${encodeURIComponent(conversationId)}`, {
      query,
    });
  }

  searchMesh(query: ListQuery): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("GET", "/v1/search", { query });
  }

  requeueTask(
    taskId: string,
    body?: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", `/v1/tasks/${encodeURIComponent(taskId)}/requeue`, {
      body: body ?? {},
      idempotencyKey,
    });
  }

  retryFailedTasks(
    body?: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/tasks/retry-failed", {
      body: body ?? {},
      idempotencyKey,
    });
  }

  // --- claims -----------------------------------------------------------------

  listClaims(query?: ListQuery): Promise<DaemonResult<{ claims: unknown[] }>> {
    return this.request("GET", "/v1/claims", { query });
  }

  releaseClaim(claimId: string): Promise<DaemonResult<{ released: boolean }>> {
    return this.request("POST", `/v1/claims/${encodeURIComponent(claimId)}/release`);
  }

  // --- events -------------------------------------------------------------------

  /**
   * `GET /v1/events` — a one-shot cursor page, NOT the WebSocket stream.
   * See `src/tools/watch-events.ts` for why an MCP tool call uses this
   * request/response route instead of `/v1/events/stream`.
   */
  listEventsSince(query?: ListQuery): Promise<DaemonResult<{ events: unknown[]; nextCursor: number }>> {
    return this.request("GET", "/v1/events", { query });
  }

  // --- Catalyst observability, tracing, datasets, evals, prompts, guardrails -

  startTrace(body: Record<string, unknown>): Promise<DaemonResult<{ trace: unknown; replayed: boolean }>> {
    return this.request("POST", "/v1/traces", { body });
  }

  updateTrace(traceId: string, body: Record<string, unknown>): Promise<DaemonResult<{ trace: unknown }>> {
    return this.request("PATCH", `/v1/traces/${encodeURIComponent(traceId)}`, { body });
  }

  listTraces(query?: ListQuery): Promise<DaemonResult<{ traces: unknown[] }>> {
    return this.request("GET", "/v1/traces", { query });
  }

  getTrace(traceId: string, query?: ListQuery): Promise<DaemonResult<{ trace: unknown; spans: unknown[]; analytics: unknown }>> {
    return this.request("GET", `/v1/traces/${encodeURIComponent(traceId)}`, { query });
  }

  exportTraceOtlp(traceId: string, query?: ListQuery): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("GET", `/v1/traces/${encodeURIComponent(traceId)}/otlp`, { query });
  }

  importTracesOtlp(
    body: Record<string, unknown>,
    query?: ListQuery,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/traces/otlp", { body, query });
  }

  recordSpan(traceId: string, body: Record<string, unknown>): Promise<DaemonResult<{ span: unknown }>> {
    return this.request("POST", `/v1/traces/${encodeURIComponent(traceId)}/spans`, { body });
  }

  evaluateTrace(traceId: string, body: Record<string, unknown>): Promise<DaemonResult<{ metrics: unknown[]; trace: unknown; span?: unknown }>> {
    return this.request("POST", `/v1/traces/${encodeURIComponent(traceId)}/evaluate`, { body });
  }

  createDataset(body: Record<string, unknown>): Promise<DaemonResult<{ dataset: unknown; item_count: number; items: unknown[] }>> {
    return this.request("POST", "/v1/datasets", { body });
  }

  listDatasets(query?: ListQuery): Promise<DaemonResult<{ datasets: unknown[] }>> {
    return this.request("GET", "/v1/datasets", { query });
  }

  addDatasetItems(datasetId: string, body: Record<string, unknown>): Promise<DaemonResult<{ dataset: unknown; items: unknown[] }>> {
    return this.request("POST", `/v1/datasets/${encodeURIComponent(datasetId)}/items`, { body });
  }

  synthesizeDataset(datasetId: string, body: Record<string, unknown>): Promise<DaemonResult<{ dataset: unknown; items: unknown[] }>> {
    return this.request("POST", `/v1/datasets/${encodeURIComponent(datasetId)}/synthetic`, { body });
  }

  exportDataset(
    datasetId: string,
    query?: ListQuery,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("GET", `/v1/datasets/${encodeURIComponent(datasetId)}/export`, {
      query,
    });
  }

  diffPrompts(query: ListQuery): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("GET", "/v1/prompts/diff", { query });
  }

  listEvalMetrics(): Promise<DaemonResult<{ metrics: unknown[] }>> {
    return this.request("GET", "/v1/evals/metrics");
  }

  scoreSample(body: Record<string, unknown>): Promise<DaemonResult<{ overall_passed: boolean; scores: unknown[] }>> {
    return this.request("POST", "/v1/evals/score", { body });
  }

  runEvalExperiment(body: Record<string, unknown>): Promise<DaemonResult<{ experiment: unknown; results: unknown[] }>> {
    return this.request("POST", "/v1/evals/experiments", { body });
  }

  getEvalExperiment(experimentId: string, query?: ListQuery): Promise<DaemonResult<{ experiment: unknown; results: unknown[] }>> {
    return this.request("GET", `/v1/evals/experiments/${encodeURIComponent(experimentId)}`, { query });
  }

  runEvalBenchmark(body: Record<string, unknown>): Promise<DaemonResult<{ benchmark: unknown }>> {
    return this.request("POST", "/v1/evals/benchmark", { body });
  }

  compareEvalExperiments(query: ListQuery): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("GET", "/v1/evals/experiments/compare", { query });
  }

  getTraceBudget(query?: ListQuery): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("GET", "/v1/traces/budget", { query });
  }

  savePrompt(body: Record<string, unknown>): Promise<DaemonResult<{ prompt: unknown }>> {
    return this.request("POST", "/v1/prompts", { body });
  }

  compilePrompt(body: Record<string, unknown>): Promise<DaemonResult<{ prompt: unknown; compiled: string; messages: unknown[]; missing_variables: string[] }>> {
    return this.request("POST", "/v1/prompts/compile", { body });
  }

  createGuardrail(body: Record<string, unknown>): Promise<DaemonResult<{ guardrail: unknown }>> {
    return this.request("POST", "/v1/guardrails", { body });
  }

  checkGuardrails(body: Record<string, unknown>): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/guardrails/evaluate", { body });
  }

  runRedTeam(body: Record<string, unknown>): Promise<DaemonResult<{ run: unknown }>> {
    return this.request("POST", "/v1/redteam/runs", { body });
  }

  enqueueIntegration(
    body: Record<string, unknown>,
  ): Promise<DaemonResult<{ candidate: unknown; replayed: boolean }>> {
    return this.request("POST", "/v1/integrations", { body });
  }

  listIntegrations(
    query?: ListQuery,
  ): Promise<DaemonResult<{ candidates: unknown[] }>> {
    return this.request("GET", "/v1/integrations", { query });
  }

  planIntegrationMergeOrder(query?: ListQuery): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("GET", "/v1/integrations/plan-merge-order", { query });
  }

  verifyIntegration(
    integrationId: string,
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<{ candidate: unknown }>> {
    return this.request("POST", `/v1/integrations/${encodeURIComponent(integrationId)}/verify`, {
      body: body ?? {},
    });
  }

  resolveIntegration(
    integrationId: string,
    body: Record<string, unknown>,
  ): Promise<DaemonResult<{ candidate: unknown; invalidated_ids: string[] }>> {
    return this.request("POST", `/v1/integrations/${encodeURIComponent(integrationId)}/resolve`, {
      body,
    });
  }

  // --- conversation & coordination graph analytics ---------------------------

  projectAnalyticsGraph(body?: { rebuild?: boolean }): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/analytics/project", { body: body ?? {} });
  }

  ingestAnalyticsMessages(body: { messages: unknown[] }): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/analytics/ingest", { body });
  }

  getAnalyticsSummary(query?: ListQuery): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("GET", "/v1/analytics/summary", { query });
  }

  getAnalyticsGraph(query?: ListQuery): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("GET", "/v1/analytics/graph", { query });
  }

  getAnalyticsPatterns(query?: ListQuery): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("GET", "/v1/analytics/patterns", { query });
  }

  getAnalyticsScorecard(query?: ListQuery): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("GET", "/v1/analytics/scorecard", { query });
  }

  // --- webhooks ---------------------------------------------------------------

  createWebhook(body: Record<string, unknown>): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/webhooks", { body });
  }

  listWebhooks(query?: ListQuery): Promise<DaemonResult<{ webhooks: unknown[] }>> {
    return this.request("GET", "/v1/webhooks", { query });
  }

  getWebhook(webhookId: string, query?: ListQuery): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("GET", `/v1/webhooks/${encodeURIComponent(webhookId)}`, { query });
  }

  deleteWebhook(webhookId: string): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("DELETE", `/v1/webhooks/${encodeURIComponent(webhookId)}`);
  }

  testWebhook(webhookId: string): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", `/v1/webhooks/${encodeURIComponent(webhookId)}/test`, { body: {} });
  }

  redriveWebhook(
    webhookId: string,
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", `/v1/webhooks/${encodeURIComponent(webhookId)}/redrive`, {
      body: body ?? {},
    });
  }

  getWebhookHealth(query?: ListQuery): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("GET", "/v1/webhooks/health", { query });
  }

  redriveAllWebhooks(
    body?: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/webhooks/redrive-all", {
      body: body ?? {},
      idempotencyKey,
    });
  }

  // --- admin maintenance ------------------------------------------------------

  getAdminIntegrity(): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("GET", "/v1/admin/integrity");
  }

  compactStorage(body: Record<string, unknown>): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/admin/compact", { body });
  }

  restoreAdminSnapshot(body: Record<string, unknown>): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/admin/restore", { body });
  }

  instantiateWorkflow(body: Record<string, unknown>): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/workflows/instantiate", { body });
  }

  planTaskAssignments(body: Record<string, unknown>): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/tasks/plan-assignments", { body });
  }

  getWorkflowDag(workflowId: string): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("GET", `/v1/workflows/${encodeURIComponent(workflowId)}/dag`);
  }

  getWorkflowBottlenecks(workflowId: string): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("GET", `/v1/workflows/${encodeURIComponent(workflowId)}/bottlenecks`);
  }

  auditTaskDependencies(
    body?: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/tasks/audit-dependencies", {
      body: body ?? {},
      idempotencyKey,
    });
  }

  splitDataset(
    datasetId: string,
    body?: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request(
      "POST",
      `/v1/datasets/${encodeURIComponent(datasetId)}/split`,
      {
        body: body ?? {},
        idempotencyKey,
      },
    );
  }

  getFleetReadiness(query?: ListQuery): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("GET", "/v1/agents/readiness", { query });
  }

  cloneWorkflow(
    workflowId: string,
    body?: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", `/v1/workflows/${encodeURIComponent(workflowId)}/clone`, {
      body: body ?? {},
      idempotencyKey,
    });
  }

  auditGuardrails(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/guardrails/audit", { body: body ?? {} });
  }

  exportWorkflowBlueprint(
    workflowId: string,
    query?: ListQuery,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("GET", `/v1/workflows/${encodeURIComponent(workflowId)}/blueprint`, {
      query,
    });
  }

  sweepStaleAgents(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/agents/sweep-stale", { body: body ?? {} });
  }

  getAuditTrail(query?: ListQuery): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("GET", "/v1/events/audit-trail", { query });
  }

  handoffTask(
    taskId: string,
    body: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", `/v1/tasks/${encodeURIComponent(taskId)}/handoff`, {
      body,
      idempotencyKey,
    });
  }

  compareRedTeamRuns(query: ListQuery): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("GET", "/v1/redteam/runs/compare", { query });
  }

  reconcileWorkflow(
    workflowId: string,
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", `/v1/workflows/${encodeURIComponent(workflowId)}/reconcile`, {
      body: body ?? {},
    });
  }

  reconcileWorkflows(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/workflows/reconcile", { body: body ?? {} });
  }

  pulseAgentSession(
    agentIdOrName: string,
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", `/v1/agents/${encodeURIComponent(agentIdOrName)}/pulse`, {
      body: body ?? {},
    });
  }

  curateDatasetTraces(
    datasetId: string,
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request(
      "POST",
      `/v1/datasets/${encodeURIComponent(datasetId)}/curate-traces`,
      {
        body: body ?? {},
      },
    );
  }

  batchHeartbeatAgents(
    body: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/agents/batch-heartbeat", {
      body,
      idempotencyKey,
    });
  }

  multicastMessage(
    body: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/messages/multicast", {
      body,
      idempotencyKey,
    });
  }

  runPromptSweep(
    body: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/evals/prompt-sweep", {
      body,
      idempotencyKey,
    });
  }

  releaseAllLocks(
    body: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/locks/release-all", {
      body,
      idempotencyKey,
    });
  }

  transferLock(
    lockId: string,
    body: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", `/v1/locks/${encodeURIComponent(lockId)}/transfer`, {
      body,
      idempotencyKey,
    });
  }

  getTaskImpact(taskId: string): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("GET", `/v1/tasks/${encodeURIComponent(taskId)}/impact`);
  }

  detectTraceAnomalies(query?: ListQuery): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("GET", "/v1/traces/anomalies", { query });
  }

  // --- Pushgate Human-in-the-Loop Control Plane -------------------------------

  getPushgateState(query?: ListQuery): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("GET", "/v1/pushgate/state", { query });
  }

  configurePushgate(
    body: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/pushgate/config", { body });
  }

  managePushgateRules(
    body: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/pushgate/rules", { body });
  }

  evaluatePushgatePolicy(
    body: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/pushgate/evaluate", { body });
  }

  sendPushgateNotification(
    body: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/pushgate/notify", { body });
  }

  requestPushgateApproval(
    body: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/pushgate/gate", { body });
  }

  askPushgateQuestion(
    body: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/pushgate/ask", { body });
  }

  resolvePushgateRequest(
    body: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/pushgate/resolve", { body });
  }

  listPushgateLogs(query?: ListQuery): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("GET", "/v1/pushgate/logs", { query });
  }

  invokePushgateHook(
    body: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/pushgate/hook", { body });
  }

  getPushgateAnalytics(
    query?: ListQuery,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("GET", "/v1/pushgate/analytics", { query });
  }

  getRelayState(
    query?: ListQuery,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("GET", "/v1/relay/state", { query });
  }

  configureRelay(
    body: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/config", { body });
  }

  manageRelayPeers(
    body: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/peers", { body });
  }

  invokeRelayRpc(
    body: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/rpc", { body });
  }

  pollRelayTunnel(
    body: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/poll", { body });
  }

  respondRelayTunnel(
    body: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/respond", { body });
  }

  getRelaySshSpec(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/ssh", { body: body ?? {} });
  }

  getRelayDeployManifest(
    query?: ListQuery,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("GET", "/v1/relay/deploy-manifest", { query });
  }

  syncRelayFederation(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/sync", { body: body ?? {} });
  }

  listRelaySessions(
    query?: ListQuery,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("GET", "/v1/relay/sessions", { query });
  }

  execRelayCommand(
    body: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/exec", { body });
  }

  syncRelayTraces(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/traces-sync", { body: body ?? {} });
  }

  getRelayRoutingTable(
    query?: ListQuery,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("GET", "/v1/relay/routes", { query });
  }

  broadcastRelayRpc(
    body: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/broadcast", { body });
  }

  compactRelayFrames(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/gc", { body: body ?? {} });
  }

  getRelayTopology(
    query?: ListQuery,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("GET", "/v1/relay/topology", { query });
  }

  diagnoseRelayHealth(
    query?: ListQuery,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("GET", "/v1/relay/doctor", { query });
  }

  delegateRelayTask(
    body: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/delegate-task", { body });
  }

  syncRelayEvents(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/events/sync", { body: body ?? {} });
  }

  queryRelayEvents(
    query?: ListQuery,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("GET", "/v1/relay/events/query", { query });
  }

  syncRelayLocks(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/locks/sync", { body: body ?? {} });
  }

  probeRelayLocks(
    body: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/locks/probe", { body });
  }

  getRelayDigest(
    query?: ListQuery,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("GET", "/v1/relay/digest", { query });
  }

  syncRelayApprovals(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/approvals/sync", { body: body ?? {} });
  }

  resolveRelayApproval(
    body: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/approvals/resolve", { body });
  }

  exportRelayBundle(
    query?: ListQuery,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("GET", "/v1/relay/bundle", { query });
  }

  importRelayBundle(
    body: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/bundle/import", { body });
  }

  getRelayReadiness(
    query?: ListQuery,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("GET", "/v1/relay/readiness", { query });
  }

  handoffRelayTask(
    body: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/handoff", { body });
  }

  failoverRelayNode(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/failover", { body: body ?? {} });
  }

  syncRelayPolicies(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/policies/sync", { body: body ?? {} });
  }

  syncRelayEvals(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/evals/sync", { body: body ?? {} });
  }

  syncRelayRedTeam(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/redteam/sync", { body: body ?? {} });
  }

  syncRelayWebhooks(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/webhooks/sync", { body: body ?? {} });
  }

  syncRelayBlueprints(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/blueprints/sync", { body: body ?? {} });
  }

  syncRelayScorecards(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/scorecards/sync", { body: body ?? {} });
  }

  syncRelayIntegrations(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/integrations/sync", { body: body ?? {} });
  }

  syncRelayDevices(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/devices/sync", { body: body ?? {} });
  }

  syncRelayWorkspaceSessions(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/workspace-sessions/sync", {
      body: body ?? {},
    });
  }

  syncRelayResourceClaims(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/resource-claims/sync", {
      body: body ?? {},
    });
  }

  syncRelayAgents(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/agents/sync", {
      body: body ?? {},
    });
  }

  syncRelayCheckpoints(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/checkpoints/sync", {
      body: body ?? {},
    });
  }

  syncRelayAnomalies(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/anomalies/sync", {
      body: body ?? {},
    });
  }

  syncRelayBudgets(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/budgets/sync", {
      body: body ?? {},
    });
  }

  syncRelayBottlenecks(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/bottlenecks/sync", {
      body: body ?? {},
    });
  }

  syncRelayDependencyAudits(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/dependency-audits/sync", {
      body: body ?? {},
    });
  }

  syncRelayIntegrityAudits(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/integrity-audits/sync", {
      body: body ?? {},
    });
  }

  syncRelayPushgateAnalytics(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/pushgate-analytics/sync", {
      body: body ?? {},
    });
  }

  syncRelayOverdueTasks(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/overdue-tasks/sync", {
      body: body ?? {},
    });
  }

  syncRelaySubtaskTrees(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/subtask-trees/sync", {
      body: body ?? {},
    });
  }

  syncRelayTaskImpacts(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/task-impacts/sync", {
      body: body ?? {},
    });
  }

  syncRelayAgentDigests(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/agent-digests/sync", {
      body: body ?? {},
    });
  }

  syncRelayConversations(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/conversations/sync", {
      body: body ?? {},
    });
  }

  syncRelayPromptSweeps(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/prompt-sweeps/sync", {
      body: body ?? {},
    });
  }

  syncRelayDatasetSplits(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/dataset-splits/sync", {
      body: body ?? {},
    });
  }

  syncRelayTraceCurations(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/trace-curations/sync", {
      body: body ?? {},
    });
  }

  syncRelayGuardrailAudits(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/guardrail-audits/sync", {
      body: body ?? {},
    });
  }

  syncRelaySyntheticJobs(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/synthetic-jobs/sync", {
      body: body ?? {},
    });
  }

  syncRelayOtlpBatches(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/otlp-batches/sync", {
      body: body ?? {},
    });
  }

  syncRelayExperimentDiffs(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/experiment-diffs/sync", {
      body: body ?? {},
    });
  }

  syncRelayRedTeamDiffs(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/redteam-diffs/sync", {
      body: body ?? {},
    });
  }

  syncRelayPromptDiffs(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/prompt-diffs/sync", {
      body: body ?? {},
    });
  }

  syncRelayDatasetExports(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/dataset-exports/sync", {
      body: body ?? {},
    });
  }

  syncRelayTraceEvaluations(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/trace-evaluations/sync", {
      body: body ?? {},
    });
  }

  syncRelaySyntheticAugmentations(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/synthetic-augmentations/sync", {
      body: body ?? {},
    });
  }

  syncRelayExecutionGraphs(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/execution-graphs/sync", {
      body: body ?? {},
    });
  }

  syncRelayTraceTimelines(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/trace-timelines/sync", {
      body: body ?? {},
    });
  }

  syncRelayTraceCosts(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/trace-costs/sync", {
      body: body ?? {},
    });
  }

  syncRelayGuardrailVerdicts(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/guardrail-verdicts/sync", {
      body: body ?? {},
    });
  }

  syncRelayPromptCompilations(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/prompt-compilations/sync", {
      body: body ?? {},
    });
  }

  syncRelayRedTeamMatrices(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/redteam-matrices/sync", {
      body: body ?? {},
    });
  }

  syncRelayBenchmarks(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/benchmarks/sync", {
      body: body ?? {},
    });
  }

  syncRelayStorageCompactions(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/storage-compactions/sync", {
      body: body ?? {},
    });
  }

  syncRelayWorkflowReconciliations(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/workflow-reconciliations/sync", {
      body: body ?? {},
    });
  }

  syncRelayFleetSweeps(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/fleet-sweeps/sync", {
      body: body ?? {},
    });
  }

  syncRelayMulticasts(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/multicasts/sync", {
      body: body ?? {},
    });
  }

  syncRelayLockTransfers(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/lock-transfers/sync", {
      body: body ?? {},
    });
  }

  syncRelayTaskRequeues(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/task-requeues/sync", {
      body: body ?? {},
    });
  }

  syncRelayWebhookRedrives(
    body?: Record<string, unknown>,
  ): Promise<DaemonResult<Record<string, unknown>>> {
    return this.request("POST", "/v1/relay/webhook-redrives/sync", {
      body: body ?? {},
    });
  }

  // --- internals ----------------------------------------------------------------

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
  ): Promise<DaemonResult<T>> {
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
    } catch {
      if (!this.hasCustomFetch) {
        const fallback = await trySqliteFallbackFetch(url, {
          method,
          headers,
          body: serializedBody,
        });
        if (fallback) {
          response = fallback;
        } else {
          return {
            ok: false,
            unreachable: true,
            detail: `daemon unreachable at ${this.baseUrl} — is it running?`,
          };
        }
      } else {
        return {
          ok: false,
          unreachable: true,
          detail: `daemon unreachable at ${this.baseUrl} — is it running?`,
        };
      }
    }

    const contentType = response.headers.get("content-type") ?? "";
    const isJson = contentType.includes("json");
    const payload = isJson ? await response.json().catch(() => undefined) : undefined;

    if (!response.ok) {
      const problem: ProblemDetails = (isJson ? (payload as ProblemDetails) : undefined) ?? {
        title: response.statusText,
        status: response.status,
      };
      return { ok: false, unreachable: false, status: response.status, problem };
    }

    return { ok: true, status: response.status, data: payload as T };
  }
}
