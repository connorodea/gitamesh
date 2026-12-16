import type {
  Task,
  TaskAttempt,
  ResourceClaim,
  Lease,
  EventEnvelope,
  Agent,
  Device,
  Message,
  MessageAck,
  TaskRevision,
  TaskNote,
  PathLock,
  Repository,
  Worktree,
  WorkspaceSession,
  Workflow,
  IntegrationCandidate,
  AgentTrace,
  TraceSpan,
  EvalDataset,
  EvalDatasetItem,
  EvalExperiment,
  EvalItemResult,
  PromptTemplate,
  GuardrailRule,
  RedTeamRun,
  GraphNode,
  GraphEdge,
  GraphCheckpoint,
  WebhookSubscription,
  WebhookDelivery,
} from "@gitamesh/protocol";
import {
  CURRENT_SCHEMA_VERSION,
  type EventWithCursor,
  type PruneRetentionCounts,
  type PruneRetentionOptions,
  type SchemaMigrationRecord,
  type StorageAdapter,
  type StoredToken,
} from "../../src/storage-adapter.js";

/**
 * Pure in-memory implementation of the complete `StorageAdapter` contract,
 * used by `packages/core`'s unit tests (`CoordinationEngine` + `CatalystEngine`).
 *
 * `transaction()` snapshots all maps/arrays before running `fn` and restores
 * them if `fn` throws, providing atomic rollback semantics identical to SQLite
 * and PostgreSQL transactions.
 */
export class MemoryStorageAdapter implements StorageAdapter {
  private tasks = new Map<string, Task>();
  private attempts = new Map<string, TaskAttempt>();
  private claims = new Map<string, ResourceClaim & { released: boolean }>();
  private leases = new Map<string, Lease>();
  private events: EventWithCursor[] = [];
  private repoSequences = new Map<string, number>();
  private fencingCounters = new Map<string, number>();
  private idempotencyStore = new Map<string, unknown>();
  private idCounters = new Map<string, number>();
  private repositories = new Map<string, Repository>();
  private agents = new Map<string, Agent>();
  private devices = new Map<string, Device>();
  private workflows = new Map<string, Workflow>();
  private worktrees = new Map<string, Worktree>();
  private workspaceSessions = new Map<string, WorkspaceSession>();
  private integrationCandidates = new Map<string, IntegrationCandidate>();
  private messages = new Map<string, Message>();
  private messageAcks = new Map<string, MessageAck[]>();
  private taskRevisions = new Map<string, TaskRevision[]>();
  private taskNotes = new Map<string, TaskNote[]>();
  private pathLocks = new Map<string, PathLock>();
  private traces = new Map<string, AgentTrace>();
  private spans = new Map<string, TraceSpan>();
  private datasets = new Map<string, EvalDataset>();
  private datasetItems = new Map<string, EvalDatasetItem>();
  private experiments = new Map<string, EvalExperiment>();
  private evalResults = new Map<string, EvalItemResult>();
  private promptTemplates = new Map<string, PromptTemplate>();
  private guardrailRules = new Map<string, GuardrailRule>();
  private redTeamRuns = new Map<string, RedTeamRun>();
  private graphNodes = new Map<string, GraphNode>();
  private graphEdges = new Map<string, GraphEdge>();
  private graphCheckpoints = new Map<string, GraphCheckpoint>();
  private webhooks = new Map<string, WebhookSubscription>();
  private webhookDeliveries = new Map<string, WebhookDelivery>();
  private tokens = new Map<string, StoredToken>();
  private clock = 0;
  private eventCursor = 0;

  transaction<T>(fn: () => T): T {
    const cloneListMap = <V>(src: Map<string, V[]>): Map<string, V[]> => {
      const copy = new Map<string, V[]>();
      for (const [k, v] of src.entries()) copy.set(k, [...v]);
      return copy;
    };
    const snapshot = {
      tasks: new Map(this.tasks),
      attempts: new Map(this.attempts),
      claims: new Map(
        [...this.claims.entries()].map(([k, v]) => [k, { ...v }]),
      ),
      leases: new Map(this.leases),
      events: [...this.events],
      repoSequences: new Map(this.repoSequences),
      fencingCounters: new Map(this.fencingCounters),
      idempotencyStore: new Map(this.idempotencyStore),
      idCounters: new Map(this.idCounters),
      repositories: new Map(this.repositories),
      agents: new Map(this.agents),
      devices: new Map(this.devices),
      workflows: new Map(this.workflows),
      worktrees: new Map(this.worktrees),
      workspaceSessions: new Map(this.workspaceSessions),
      integrationCandidates: new Map(this.integrationCandidates),
      messages: new Map(this.messages),
      messageAcks: cloneListMap(this.messageAcks),
      taskRevisions: cloneListMap(this.taskRevisions),
      taskNotes: cloneListMap(this.taskNotes),
      pathLocks: new Map(this.pathLocks),
      traces: new Map(this.traces),
      spans: new Map(this.spans),
      datasets: new Map(this.datasets),
      datasetItems: new Map(this.datasetItems),
      experiments: new Map(this.experiments),
      evalResults: new Map(this.evalResults),
      promptTemplates: new Map(this.promptTemplates),
      guardrailRules: new Map(this.guardrailRules),
      redTeamRuns: new Map(this.redTeamRuns),
      graphNodes: new Map(this.graphNodes),
      graphEdges: new Map(this.graphEdges),
      graphCheckpoints: new Map(this.graphCheckpoints),
      webhooks: new Map(this.webhooks),
      webhookDeliveries: new Map(this.webhookDeliveries),
      tokens: new Map(this.tokens),
      eventCursor: this.eventCursor,
    };
    try {
      return fn();
    } catch (err) {
      this.tasks = snapshot.tasks;
      this.attempts = snapshot.attempts;
      this.claims = snapshot.claims;
      this.leases = snapshot.leases;
      this.events = snapshot.events;
      this.repoSequences = snapshot.repoSequences;
      this.fencingCounters = snapshot.fencingCounters;
      this.idempotencyStore = snapshot.idempotencyStore;
      this.idCounters = snapshot.idCounters;
      this.repositories = snapshot.repositories;
      this.agents = snapshot.agents;
      this.devices = snapshot.devices;
      this.workflows = snapshot.workflows;
      this.worktrees = snapshot.worktrees;
      this.workspaceSessions = snapshot.workspaceSessions;
      this.integrationCandidates = snapshot.integrationCandidates;
      this.messages = snapshot.messages;
      this.messageAcks = snapshot.messageAcks;
      this.taskRevisions = snapshot.taskRevisions;
      this.taskNotes = snapshot.taskNotes;
      this.pathLocks = snapshot.pathLocks;
      this.traces = snapshot.traces;
      this.spans = snapshot.spans;
      this.datasets = snapshot.datasets;
      this.datasetItems = snapshot.datasetItems;
      this.experiments = snapshot.experiments;
      this.evalResults = snapshot.evalResults;
      this.promptTemplates = snapshot.promptTemplates;
      this.guardrailRules = snapshot.guardrailRules;
      this.redTeamRuns = snapshot.redTeamRuns;
      this.graphNodes = snapshot.graphNodes;
      this.graphEdges = snapshot.graphEdges;
      this.graphCheckpoints = snapshot.graphCheckpoints;
      this.webhooks = snapshot.webhooks;
      this.webhookDeliveries = snapshot.webhookDeliveries;
      this.tokens = snapshot.tokens;
      this.eventCursor = snapshot.eventCursor;
      throw err;
    }
  }

  // --- Tasks ---------------------------------------------------------------
  getTask(taskId: string): Task | undefined {
    return this.tasks.get(taskId);
  }
  saveTask(task: Task): void {
    this.tasks.set(task.task_id, task);
  }
  listTasks(filter?: { repositoryId?: string; status?: string }): Task[] {
    return [...this.tasks.values()].filter(
      (t) =>
        (filter?.repositoryId === undefined ||
          t.repository_id === filter.repositoryId) &&
        (filter?.status === undefined || t.status === filter.status),
    );
  }
  countTasksByStatus(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const t of this.tasks.values()) {
      out[t.status] = (out[t.status] ?? 0) + 1;
    }
    return out;
  }

  // --- Attempts ------------------------------------------------------------
  getAttempt(attemptId: string): TaskAttempt | undefined {
    return this.attempts.get(attemptId);
  }
  saveAttempt(attempt: TaskAttempt): void {
    this.attempts.set(attempt.attempt_id, attempt);
  }
  getActiveAttemptsForTask(taskId: string): TaskAttempt[] {
    return [...this.attempts.values()].filter(
      (a) =>
        a.task_id === taskId &&
        (a.status === "created" ||
          a.status === "leased" ||
          a.status === "running"),
    );
  }
  listAttemptsForTask(taskId: string): TaskAttempt[] {
    return [...this.attempts.values()]
      .filter((a) => a.task_id === taskId)
      .sort((a, b) => a.attempt_number - b.attempt_number);
  }
  countAttemptsForTask(taskId: string): number {
    return [...this.attempts.values()].filter((a) => a.task_id === taskId)
      .length;
  }
  listExpiredAttempts(nowIso: string): TaskAttempt[] {
    return [...this.attempts.values()].filter(
      (a) =>
        (a.status === "leased" || a.status === "running") &&
        a.expires_at <= nowIso,
    );
  }
  listActiveAttempts(): TaskAttempt[] {
    return [...this.attempts.values()].filter(
      (a) =>
        a.status === "created" ||
        a.status === "leased" ||
        a.status === "running",
    );
  }

  // --- Resource claims -----------------------------------------------------
  getActiveResourceClaims(repositoryId: string): ResourceClaim[] {
    return [...this.claims.values()].filter(
      (c) => c.repository_id === repositoryId && !c.released,
    );
  }
  saveResourceClaim(claim: ResourceClaim): void {
    this.claims.set(claim.resource_claim_id, { ...claim, released: false });
  }
  getResourceClaimsForAttempt(attemptId: string): ResourceClaim[] {
    return [...this.claims.values()].filter((c) => c.attempt_id === attemptId);
  }
  releaseResourceClaimsForAttempt(attemptId: string): void {
    for (const claim of this.claims.values()) {
      if (claim.attempt_id === attemptId) {
        claim.released = true;
      }
    }
  }
  renewResourceClaimsForAttempt(attemptId: string, newExpiresAtIso: string): void {
    for (const claim of this.claims.values()) {
      if (claim.attempt_id === attemptId && !claim.released) {
        claim.expires_at = newExpiresAtIso;
      }
    }
  }
  listActiveResourceClaims(repositoryId?: string): ResourceClaim[] {
    return [...this.claims.values()]
      .filter(
        (c) =>
          !c.released &&
          (repositoryId === undefined || c.repository_id === repositoryId),
      )
      .map(({ released: _r, ...rest }) => rest);
  }
  getResourceClaim(claimId: string): ResourceClaim | undefined {
    const found = this.claims.get(claimId);
    if (!found) return undefined;
    const { released: _r, ...rest } = found;
    return rest;
  }
  releaseResourceClaim(claimId: string): boolean {
    const found = this.claims.get(claimId);
    if (!found || found.released) return false;
    found.released = true;
    return true;
  }

  // --- Leases --------------------------------------------------------------
  getLease(leaseId: string): Lease | undefined {
    return this.leases.get(leaseId);
  }
  getLeaseByAttempt(attemptId: string): Lease | undefined {
    return [...this.leases.values()]
      .filter((l) => l.attempt_id === attemptId)
      .sort((a, b) => (a.acquired_at < b.acquired_at ? 1 : -1))[0];
  }
  saveLease(lease: Lease): void {
    this.leases.set(lease.lease_id, lease);
  }

  // --- Fencing tokens ------------------------------------------------------
  nextFencingToken(repositoryId: string): number {
    const current = this.fencingCounters.get(repositoryId) ?? 0;
    const next = current + 1;
    this.fencingCounters.set(repositoryId, next);
    return next;
  }

  // --- Events --------------------------------------------------------------
  appendEvent(
    event: Omit<EventEnvelope, "event_id" | "repository_sequence"> & {
      event_id?: string;
    },
  ): EventEnvelope {
    const scopeKey = event.repository_id ?? `ns:${event.namespace_id}`;
    const current = this.repoSequences.get(scopeKey) ?? 0;
    const next = current + 1;
    this.repoSequences.set(scopeKey, next);
    this.eventCursor += 1;
    const full: EventEnvelope = {
      ...event,
      event_id: event.event_id ?? this.generateId("event"),
      repository_sequence: next,
    };
    this.events.push({ ...full, cursor: this.eventCursor });
    return full;
  }
  listEventsForRepository(repositoryId: string): EventEnvelope[] {
    return this.events
      .filter((e) => e.repository_id === repositoryId)
      .sort((a, b) => a.repository_sequence - b.repository_sequence)
      .map(({ cursor: _c, ...rest }) => rest);
  }
  listAllEvents(): EventEnvelope[] {
    return this.events.map(({ cursor: _c, ...rest }) => rest);
  }
  listEventsSince(
    cursor: number,
    opts?: { repositoryId?: string; limit?: number },
  ): { events: EventWithCursor[]; nextCursor: number } {
    const limit = opts?.limit ?? 100;
    const matched = this.events
      .filter(
        (e) =>
          e.cursor > cursor &&
          (opts?.repositoryId === undefined ||
            e.repository_id === opts.repositoryId),
      )
      .slice(0, limit);
    const nextCursor =
      matched.length > 0 ? matched[matched.length - 1]!.cursor : cursor;
    return { events: matched, nextCursor };
  }
  latestEventCursor(): number {
    return this.eventCursor;
  }

  // --- Repositories --------------------------------------------------------
  getRepository(repositoryId: string): Repository | undefined {
    return this.repositories.get(repositoryId);
  }
  saveRepository(repository: Repository): void {
    const prev = this.repositories.get(repository.repository_id);
    if (prev) {
      this.repositories.set(repository.repository_id, {
        ...repository,
        created_at: prev.created_at,
        namespace_id: prev.namespace_id,
      });
    } else {
      this.repositories.set(repository.repository_id, repository);
    }
  }
  listRepositories(): Repository[] {
    return [...this.repositories.values()].sort((a, b) =>
      a.created_at !== b.created_at
        ? a.created_at.localeCompare(b.created_at)
        : a.repository_id.localeCompare(b.repository_id),
    );
  }

  // --- Agents --------------------------------------------------------------
  getAgent(agentId: string): Agent | undefined {
    return this.agents.get(agentId);
  }
  saveAgent(agent: Agent): void {
    this.agents.set(agent.agent_id, agent);
  }
  listAgents(): Agent[] {
    return [...this.agents.values()].sort((a, b) =>
      a.agent_id.localeCompare(b.agent_id),
    );
  }

  saveDevice(device: Device): void {
    this.devices.set(device.device_id, device);
  }
  getDevice(deviceId: string): Device | undefined {
    return this.devices.get(deviceId);
  }
  listDevices(filter?: {
    namespaceId?: string;
    status?: string;
    agentId?: string;
  }): Device[] {
    return [...this.devices.values()]
      .filter(
        (d) =>
          (filter?.namespaceId === undefined || d.namespace_id === filter.namespaceId) &&
          (filter?.status === undefined || d.status === filter.status) &&
          (filter?.agentId === undefined || d.agent_id === filter.agentId),
      )
      .sort((a, b) =>
        a.created_at !== b.created_at
          ? a.created_at.localeCompare(b.created_at)
          : a.device_id.localeCompare(b.device_id),
      );
  }
  listDevicesWithCapability(capability: string): Device[] {
    return this.listDevices().filter((d) => d.capabilities.includes(capability));
  }

  // --- Workflows, Worktrees, WorkspaceSessions, IntegrationCandidates ------
  saveWorkflow(workflow: Workflow): void {
    this.workflows.set(workflow.workflow_id, workflow);
  }
  getWorkflow(workflowId: string): Workflow | undefined {
    return this.workflows.get(workflowId);
  }
  listWorkflows(filter?: { repositoryId?: string; status?: string }): Workflow[] {
    return [...this.workflows.values()]
      .filter(
        (w) =>
          (filter?.repositoryId === undefined || w.repository_id === filter.repositoryId) &&
          (filter?.status === undefined || w.status === filter.status),
      )
      .sort((a, b) => a.created_at.localeCompare(b.created_at));
  }

  saveWorktree(worktree: Worktree): void {
    this.worktrees.set(worktree.worktree_id, worktree);
  }
  getWorktree(worktreeId: string): Worktree | undefined {
    return this.worktrees.get(worktreeId);
  }
  listWorktrees(repositoryId?: string): Worktree[] {
    return [...this.worktrees.values()]
      .filter((w) => repositoryId === undefined || w.repository_id === repositoryId)
      .sort((a, b) => a.worktree_id.localeCompare(b.worktree_id));
  }

  saveWorkspaceSession(session: WorkspaceSession): void {
    this.workspaceSessions.set(session.workspace_session_id, session);
  }
  getWorkspaceSession(sessionId: string): WorkspaceSession | undefined {
    return this.workspaceSessions.get(sessionId);
  }
  listWorkspaceSessions(filter?: {
    repositoryId?: string;
    agentId?: string;
    status?: string;
  }): WorkspaceSession[] {
    return [...this.workspaceSessions.values()]
      .filter(
        (s) =>
          (filter?.repositoryId === undefined || s.repository_id === filter.repositoryId) &&
          (filter?.agentId === undefined || s.agent_id === filter.agentId) &&
          (filter?.status === undefined || s.status === filter.status),
      )
      .sort((a, b) => a.started_at.localeCompare(b.started_at));
  }

  saveIntegrationCandidate(candidate: IntegrationCandidate): void {
    this.integrationCandidates.set(candidate.integration_id, candidate);
  }
  getIntegrationCandidate(integrationId: string): IntegrationCandidate | undefined {
    return this.integrationCandidates.get(integrationId);
  }
  listIntegrationCandidates(filter?: {
    repositoryId?: string;
    status?: string;
    taskId?: string;
  }): IntegrationCandidate[] {
    return [...this.integrationCandidates.values()]
      .filter(
        (c) =>
          (filter?.repositoryId === undefined || c.repository_id === filter.repositoryId) &&
          (filter?.status === undefined || c.status === filter.status) &&
          (filter?.taskId === undefined || c.task_id === filter.taskId),
      )
      .sort((a, b) =>
        a.created_at !== b.created_at
          ? a.created_at.localeCompare(b.created_at)
          : a.integration_id.localeCompare(b.integration_id),
      );
  }

  // --- Messages ------------------------------------------------------------
  appendMessage(message: Message): void {
    this.messages.set(message.message_id, { ...message, acked_by: [] });
    if (!this.messageAcks.has(message.message_id)) {
      this.messageAcks.set(message.message_id, []);
    }
  }
  getMessage(messageId: string): Message | undefined {
    const msg = this.messages.get(messageId);
    if (!msg) return undefined;
    return {
      ...msg,
      acked_by: [...(this.messageAcks.get(messageId) ?? [])],
    };
  }
  listMessages(filter?: { repositoryId?: string; since?: string }): Message[] {
    return [...this.messages.values()]
      .filter(
        (m) =>
          (filter?.repositoryId === undefined ||
            m.repository_id === filter.repositoryId) &&
          (filter?.since === undefined || m.created_at > filter.since),
      )
      .sort((a, b) =>
        a.created_at !== b.created_at
          ? a.created_at.localeCompare(b.created_at)
          : a.message_id.localeCompare(b.message_id),
      )
      .map((m) => ({
        ...m,
        acked_by: [...(this.messageAcks.get(m.message_id) ?? [])],
      }));
  }
  ackMessage(messageId: string, agentId: string, ackedAtIso: string): boolean {
    const acks = this.messageAcks.get(messageId) ?? [];
    if (acks.some((a) => a.agent_id === agentId)) return false;
    acks.push({ agent_id: agentId, acked_at: ackedAtIso });
    this.messageAcks.set(messageId, acks);
    return true;
  }

  // --- Task history --------------------------------------------------------
  appendTaskRevision(revision: TaskRevision): void {
    const list = this.taskRevisions.get(revision.task_id) ?? [];
    list.push(revision);
    this.taskRevisions.set(revision.task_id, list);
  }
  listTaskRevisions(taskId: string): TaskRevision[] {
    return [...(this.taskRevisions.get(taskId) ?? [])];
  }
  appendTaskNote(note: TaskNote): void {
    const list = this.taskNotes.get(note.task_id) ?? [];
    list.push(note);
    this.taskNotes.set(note.task_id, list);
  }
  listTaskNotes(taskId: string): TaskNote[] {
    return [...(this.taskNotes.get(taskId) ?? [])];
  }

  // --- Path locks ----------------------------------------------------------
  savePathLock(lock: PathLock): void {
    this.pathLocks.set(lock.lock_id, lock);
  }
  getPathLock(lockId: string): PathLock | undefined {
    return this.pathLocks.get(lockId);
  }
  listUnreleasedPathLocks(repositoryId?: string): PathLock[] {
    return [...this.pathLocks.values()].filter(
      (l) =>
        l.released_at === null &&
        (repositoryId === undefined || l.repository_id === repositoryId),
    );
  }

  // --- Catalyst Observability ----------------------------------------------
  saveTrace(trace: AgentTrace): void {
    this.traces.set(trace.trace_id, trace);
  }
  getTrace(traceId: string): AgentTrace | undefined {
    return this.traces.get(traceId);
  }
  listTraces(filter?: {
    namespaceId?: string;
    repositoryId?: string;
    agentId?: string;
    taskId?: string;
    status?: string;
    limit?: number;
  }): AgentTrace[] {
    const matched = [...this.traces.values()]
      .filter(
        (t) =>
          (filter?.namespaceId === undefined ||
            t.namespace_id === filter.namespaceId) &&
          (filter?.repositoryId === undefined ||
            t.repository_id === filter.repositoryId) &&
          (filter?.agentId === undefined || t.agent_id === filter.agentId) &&
          (filter?.taskId === undefined || t.task_id === filter.taskId) &&
          (filter?.status === undefined || t.status === filter.status),
      )
      .sort((a, b) =>
        b.started_at !== a.started_at
          ? b.started_at.localeCompare(a.started_at)
          : b.trace_id.localeCompare(a.trace_id),
      );
    return filter?.limit ? matched.slice(0, filter.limit) : matched;
  }
  countTracesByStatus(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const t of this.traces.values()) {
      out[t.status] = (out[t.status] ?? 0) + 1;
    }
    return out;
  }

  saveSpan(span: TraceSpan): void {
    this.spans.set(span.span_id, span);
  }
  getSpan(spanId: string): TraceSpan | undefined {
    return this.spans.get(spanId);
  }
  listSpansForTrace(traceId: string): TraceSpan[] {
    return [...this.spans.values()]
      .filter((s) => s.trace_id === traceId)
      .sort((a, b) =>
        a.started_at !== b.started_at
          ? a.started_at.localeCompare(b.started_at)
          : a.span_id.localeCompare(b.span_id),
      );
  }

  saveDataset(dataset: EvalDataset): void {
    this.datasets.set(dataset.dataset_id, dataset);
  }
  getDataset(datasetId: string): EvalDataset | undefined {
    return this.datasets.get(datasetId);
  }
  listDatasets(filter?: {
    namespaceId?: string;
    repositoryId?: string;
  }): EvalDataset[] {
    return [...this.datasets.values()]
      .filter(
        (d) =>
          (filter?.namespaceId === undefined ||
            d.namespace_id === filter.namespaceId) &&
          (filter?.repositoryId === undefined ||
            d.repository_id === filter.repositoryId),
      )
      .sort((a, b) =>
        a.created_at !== b.created_at
          ? a.created_at.localeCompare(b.created_at)
          : a.dataset_id.localeCompare(b.dataset_id),
      );
  }

  saveDatasetItem(item: EvalDatasetItem): void {
    this.datasetItems.set(item.item_id, item);
  }
  listDatasetItems(datasetId: string): EvalDatasetItem[] {
    return [...this.datasetItems.values()]
      .filter((i) => i.dataset_id === datasetId)
      .sort((a, b) =>
        a.created_at !== b.created_at
          ? a.created_at.localeCompare(b.created_at)
          : a.item_id.localeCompare(b.item_id),
      );
  }

  saveExperiment(experiment: EvalExperiment): void {
    this.experiments.set(experiment.experiment_id, experiment);
  }
  getExperiment(experimentId: string): EvalExperiment | undefined {
    return this.experiments.get(experimentId);
  }
  listExperiments(filter?: {
    namespaceId?: string;
    repositoryId?: string;
    datasetId?: string;
  }): EvalExperiment[] {
    return [...this.experiments.values()]
      .filter(
        (e) =>
          (filter?.namespaceId === undefined ||
            e.namespace_id === filter.namespaceId) &&
          (filter?.repositoryId === undefined ||
            e.repository_id === filter.repositoryId) &&
          (filter?.datasetId === undefined ||
            e.dataset_id === filter.datasetId),
      )
      .sort((a, b) =>
        b.created_at !== a.created_at
          ? b.created_at.localeCompare(a.created_at)
          : b.experiment_id.localeCompare(a.experiment_id),
      );
  }

  saveEvalResult(result: EvalItemResult): void {
    this.evalResults.set(result.result_id, result);
  }
  listEvalResults(experimentId: string): EvalItemResult[] {
    return [...this.evalResults.values()]
      .filter((r) => r.experiment_id === experimentId)
      .sort((a, b) =>
        a.evaluated_at !== b.evaluated_at
          ? a.evaluated_at.localeCompare(b.evaluated_at)
          : a.result_id.localeCompare(b.result_id),
      );
  }

  savePromptTemplate(prompt: PromptTemplate): void {
    this.promptTemplates.set(prompt.prompt_id, prompt);
  }
  listPromptTemplates(filter?: {
    namespaceId?: string;
    repositoryId?: string;
    name?: string;
  }): PromptTemplate[] {
    return [...this.promptTemplates.values()]
      .filter(
        (p) =>
          (filter?.namespaceId === undefined ||
            p.namespace_id === filter.namespaceId) &&
          (filter?.repositoryId === undefined ||
            p.repository_id === filter.repositoryId) &&
          (filter?.name === undefined || p.name === filter.name),
      )
      .sort((a, b) =>
        a.created_at !== b.created_at
          ? a.created_at.localeCompare(b.created_at)
          : a.prompt_id.localeCompare(b.prompt_id),
      );
  }

  saveGuardrailRule(rule: GuardrailRule): void {
    this.guardrailRules.set(rule.guardrail_id, rule);
  }
  getGuardrailRule(guardrailId: string): GuardrailRule | undefined {
    return this.guardrailRules.get(guardrailId);
  }
  listGuardrailRules(filter?: {
    namespaceId?: string;
    repositoryId?: string;
    stage?: string;
    enabledOnly?: boolean;
  }): GuardrailRule[] {
    return [...this.guardrailRules.values()]
      .filter(
        (r) =>
          (filter?.namespaceId === undefined ||
            r.namespace_id === filter.namespaceId) &&
          (filter?.repositoryId === undefined ||
            r.repository_id === filter.repositoryId) &&
          (filter?.stage === undefined || r.stage === filter.stage) &&
          (!filter?.enabledOnly || r.enabled),
      )
      .sort((a, b) =>
        a.created_at !== b.created_at
          ? a.created_at.localeCompare(b.created_at)
          : a.guardrail_id.localeCompare(b.guardrail_id),
      );
  }

  saveRedTeamRun(run: RedTeamRun): void {
    this.redTeamRuns.set(run.run_id, run);
  }
  getRedTeamRun(runId: string): RedTeamRun | undefined {
    return this.redTeamRuns.get(runId);
  }
  listRedTeamRuns(filter?: {
    namespaceId?: string;
    repositoryId?: string;
    agentId?: string;
  }): RedTeamRun[] {
    return [...this.redTeamRuns.values()]
      .filter(
        (r) =>
          (filter?.namespaceId === undefined ||
            r.namespace_id === filter.namespaceId) &&
          (filter?.repositoryId === undefined ||
            r.repository_id === filter.repositoryId) &&
          (filter?.agentId === undefined || r.agent_id === filter.agentId),
      )
      .sort((a, b) =>
        b.created_at !== a.created_at
          ? b.created_at.localeCompare(a.created_at)
          : b.run_id.localeCompare(a.run_id),
      );
  }

  // --- Conversation Redaction & Property-Graph Projection ------------------
  redactMessage(messageId: string, redactedAtIso: string): boolean {
    const existing = this.messages.get(messageId);
    if (!existing) return false;
    this.messages.set(messageId, {
      ...existing,
      body: "[REDACTED]",
      redacted_at: redactedAtIso,
    });
    return true;
  }

  upsertGraphNode(node: GraphNode): void {
    this.graphNodes.set(node.node_id, {
      ...node,
      properties: { ...node.properties },
    });
  }

  upsertGraphEdge(edge: GraphEdge): void {
    this.graphEdges.set(edge.edge_id, {
      ...edge,
      properties: { ...edge.properties },
    });
  }

  listGraphNodes(filter?: {
    namespaceId?: string;
    repositoryId?: string;
    label?: string;
    includeRedacted?: boolean;
  }): GraphNode[] {
    return [...this.graphNodes.values()]
      .filter(
        (n) =>
          (filter?.namespaceId === undefined || n.namespace_id === filter.namespaceId) &&
          (filter?.repositoryId === undefined || n.repository_id === filter.repositoryId) &&
          (filter?.label === undefined || n.label === filter.label) &&
          (filter?.includeRedacted ? true : n.redacted_at === null),
      )
      .sort((a, b) => a.node_id.localeCompare(b.node_id));
  }

  listGraphEdges(filter?: {
    namespaceId?: string;
    repositoryId?: string;
    edgeType?: string;
    includeRedacted?: boolean;
  }): GraphEdge[] {
    return [...this.graphEdges.values()]
      .filter(
        (e) =>
          (filter?.namespaceId === undefined || e.namespace_id === filter.namespaceId) &&
          (filter?.repositoryId === undefined || e.repository_id === filter.repositoryId) &&
          (filter?.edgeType === undefined || e.edge_type === filter.edgeType) &&
          (filter?.includeRedacted ? true : e.redacted_at === null),
      )
      .sort((a, b) => a.edge_id.localeCompare(b.edge_id));
  }

  clearGraphProjection(): void {
    this.graphNodes.clear();
    this.graphEdges.clear();
    this.graphCheckpoints.clear();
  }

  getGraphCheckpoint(projectorId: string): GraphCheckpoint | undefined {
    return this.graphCheckpoints.get(projectorId);
  }

  saveGraphCheckpoint(checkpoint: GraphCheckpoint): void {
    this.graphCheckpoints.set(checkpoint.projector_id, { ...checkpoint });
  }

  // --- Webhooks ------------------------------------------------------------
  saveWebhook(webhook: WebhookSubscription): void {
    this.webhooks.set(webhook.webhook_id, {
      ...webhook,
      event_types: [...webhook.event_types],
    });
  }

  getWebhook(webhookId: string): WebhookSubscription | undefined {
    const found = this.webhooks.get(webhookId);
    return found ? { ...found, event_types: [...found.event_types] } : undefined;
  }

  listWebhooks(filter?: {
    namespaceId?: string;
    repositoryId?: string;
    enabledOnly?: boolean;
  }): WebhookSubscription[] {
    return [...this.webhooks.values()]
      .filter(
        (w) =>
          (filter?.namespaceId === undefined || w.namespace_id === filter.namespaceId) &&
          (filter?.repositoryId === undefined || w.repository_id === filter.repositoryId) &&
          (filter?.enabledOnly ? w.enabled : true),
      )
      .sort((a, b) => a.created_at.localeCompare(b.created_at))
      .map((w) => ({ ...w, event_types: [...w.event_types] }));
  }

  deleteWebhook(webhookId: string): boolean {
    const existed = this.webhooks.delete(webhookId);
    if (existed) {
      for (const [id, d] of this.webhookDeliveries.entries()) {
        if (d.webhook_id === webhookId) this.webhookDeliveries.delete(id);
      }
    }
    return existed;
  }

  saveWebhookDelivery(delivery: WebhookDelivery): void {
    this.webhookDeliveries.set(delivery.delivery_id, { ...delivery });
  }

  getWebhookDelivery(deliveryId: string): WebhookDelivery | undefined {
    const found = this.webhookDeliveries.get(deliveryId);
    return found ? { ...found } : undefined;
  }

  listWebhookDeliveries(filter?: {
    webhookId?: string;
    status?: string;
    limit?: number;
  }): WebhookDelivery[] {
    const matched = [...this.webhookDeliveries.values()]
      .filter(
        (d) =>
          (filter?.webhookId === undefined || d.webhook_id === filter.webhookId) &&
          (filter?.status === undefined || d.status === filter.status),
      )
      .sort((a, b) =>
        b.created_at !== a.created_at
          ? b.created_at.localeCompare(a.created_at)
          : b.delivery_id.localeCompare(a.delivery_id),
      )
      .map((d) => ({ ...d }));
    return filter?.limit ? matched.slice(0, filter.limit) : matched;
  }

  // --- Tokens --------------------------------------------------------------
  saveToken(token: StoredToken): void {
    this.tokens.set(token.token_id, token);
  }
  getTokenByHash(tokenHash: string): StoredToken | undefined {
    return [...this.tokens.values()].find((t) => t.token_hash === tokenHash);
  }
  listTokens(): StoredToken[] {
    return [...this.tokens.values()].sort((a, b) =>
      a.created_at.localeCompare(b.created_at),
    );
  }
  revokeToken(tokenId: string, revokedAtIso: string): boolean {
    const existing = this.tokens.get(tokenId);
    if (!existing || existing.revoked_at !== null) return false;
    this.tokens.set(tokenId, { ...existing, revoked_at: revokedAtIso });
    return true;
  }

  ping(): boolean {
    return true;
  }

  listSchemaMigrations(): SchemaMigrationRecord[] {
    return Array.from({ length: CURRENT_SCHEMA_VERSION }, (_, idx) => ({
      version: idx + 1,
      name: `000${idx + 1}_in_memory`,
      applied_at: "2023-11-14T22:13:20.000Z",
    }));
  }

  pruneRetention(options: PruneRetentionOptions): PruneRetentionCounts {
    const protectedTasks = new Set(options.protectedTaskIds ?? []);
    let prunedEvents = 0;
    let prunedDeliveries = 0;
    let prunedLocks = 0;

    if (options.eventsBeforeIso) {
      const keep: EventWithCursor[] = [];
      for (const ev of this.events) {
        const withinCursor =
          options.maxEventCursorInclusive === undefined ||
          ev.cursor <= options.maxEventCursorInclusive;
        const isProtected = ev.task_id !== null && protectedTasks.has(ev.task_id);
        if (ev.occurred_at < options.eventsBeforeIso && withinCursor && !isProtected) {
          prunedEvents += 1;
        } else {
          keep.push(ev);
        }
      }
      if (!options.dryRun) this.events = keep;
    }

    if (options.webhookDeliveriesBeforeIso) {
      for (const [id, d] of this.webhookDeliveries.entries()) {
        if (
          (d.status === "delivered" || d.status === "dead_letter") &&
          d.created_at < options.webhookDeliveriesBeforeIso
        ) {
          prunedDeliveries += 1;
          if (!options.dryRun) this.webhookDeliveries.delete(id);
        }
      }
    }

    if (options.releasedLocksBeforeIso) {
      for (const [id, l] of this.pathLocks.entries()) {
        if (l.released_at !== null && l.released_at < options.releasedLocksBeforeIso) {
          prunedLocks += 1;
          if (!options.dryRun) this.pathLocks.delete(id);
        }
      }
    }

    return {
      pruned_events: prunedEvents,
      pruned_webhook_deliveries: prunedDeliveries,
      pruned_idempotency_keys: 0,
      pruned_released_locks: prunedLocks,
    };
  }

  // --- Idempotency ---------------------------------------------------------
  lookupIdempotentResult<T>(key: string): T | undefined {
    return this.idempotencyStore.get(key) as T | undefined;
  }
  recordIdempotentResult<T>(key: string, result: T): void {
    this.idempotencyStore.set(key, result);
  }

  // --- Utilities -----------------------------------------------------------
  generateId(prefix: string): string {
    const current = this.idCounters.get(prefix) ?? 0;
    const next = current + 1;
    this.idCounters.set(prefix, next);
    return `${prefix}_${next}`;
  }

  now(): string {
    this.clock += 1;
    // Deterministic, strictly increasing ISO timestamps so ordering-
    // sensitive assertions (expiry, sequence) are reproducible without
    // relying on wall-clock resolution.
    return new Date(1_700_000_000_000 + this.clock).toISOString();
  }

  close(): void {
    // No external resources in-memory.
  }
}
