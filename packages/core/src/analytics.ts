import {
  MESSAGE_BROADCAST,
  type GraphCheckpoint,
  type GraphEdge,
  type GraphFreshness,
  type GraphNode,
  type Message,
  type Task,
} from "@gitamesh/protocol";
import type { StorageAdapter } from "./storage-adapter.js";

export const GRAPH_PROJECTOR_ID = "coordination_graph_v1";
export const GRAPH_PROJECTION_VERSION = 1;
export const ANALYTICS_METRIC_VERSION = "1.0.0";

export interface SyncProjectionOptions {
  /** Test hook: invoked after graph upserts but before advancing the checkpoint cursor. */
  beforeCheckpoint?: () => void;
}

export interface SyncProjectionResult {
  projector_id: string;
  projection_version: number;
  previous_cursor: number;
  last_applied_cursor: number;
  nodes_upserted: number;
  edges_upserted: number;
  freshness: GraphFreshness;
}

export interface IngestMessageInput {
  source_ref: string;
  from: string;
  to: string;
  body: string;
  created_at?: string;
  repository_id?: string | null;
  task_id?: string | null;
  conversation_id?: string | null;
  reply_to_id?: string | null;
  source_kind?: "native" | "imported";
}

export interface IngestMessagesResult {
  ingested_count: number;
  skipped_duplicate_count: number;
  messages: Message[];
}

export interface AnalyticsWindowFilter {
  namespaceId?: string;
  repositoryId?: string;
  authorizedRepositoryIds?: string[];
  since?: string;
  until?: string;
  autoSync?: boolean;
}

export interface QueryGraphOptions extends AnalyticsWindowFilter {
  rootNodeId?: string;
  maxDepth?: number;
  limit?: number;
  autoSync?: boolean;
}

export interface QueryGraphResult {
  freshness: GraphFreshness;
  window: {
    repository_id: string | null;
    authorized_repository_ids: string[] | null;
    since: string | null;
    until: string | null;
    root_node_id: string | null;
    max_depth: number;
    limit: number;
  };
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export interface LatencyQuantiles {
  sample_count: number;
  median_ms: number | null;
  p95_ms: number | null;
}

export interface AnalyticsSummaryReport {
  metric_version: string;
  window: {
    namespace_id: string | null;
    repository_id: string | null;
    since: string | null;
    until: string | null;
  };
  freshness: GraphFreshness;
  coverage: {
    total_messages_evaluated: number;
    native_messages: number;
    imported_messages: number;
    redacted_excluded_count: number;
    invalid_timestamp_excluded_count: number;
    small_sample: boolean;
  };
  volume: {
    by_agent: Record<string, { sent: number; received: number }>;
    by_task: Record<string, number>;
    by_hour: Record<string, number>;
  };
  directed_interactions: Array<{ from: string; to: string; weight: number }>;
  ack_latency: LatencyQuantiles & {
    missing_ack_count: number;
    invalid_ack_timestamp_count: number;
  };
  reply_latency: LatencyQuantiles;
  task_outcomes: {
    note: string;
    total_tasks: number;
    completed_tasks: number;
    failed_tasks: number;
    cancelled_tasks: number;
    completion_rate: number;
    failure_rate: number;
    total_attempts: number;
    retry_attempts: number;
    retry_rate: number;
    tasks_with_messages: number;
    tasks_without_messages: number;
  };
  token_cost_attribution: {
    measured_trace_count: number;
    tasks_missing_measurements: number;
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
    total_cost_usd: number | null;
  };
}

export interface PatternAlgorithmMetadata {
  direction: "directed" | "undirected";
  edge_weighting: string;
  filters: Record<string, unknown>;
  algorithm_version: string;
  parameters: Record<string, unknown>;
}

export interface AnalyticsPatternsReport {
  metric_version: string;
  note: string;
  freshness: GraphFreshness;
  communities: {
    algorithm: PatternAlgorithmMetadata;
    groups: Array<{
      community_id: string;
      members: string[];
      internal_weight: number;
    }>;
  };
  bottlenecks: {
    algorithm: PatternAlgorithmMetadata;
    agents: Array<{
      agent_id: string;
      betweenness_centrality: number;
      sent_messages: number;
      received_messages: number;
      median_ack_delay_ms: number | null;
      p95_ack_delay_ms: number | null;
      missing_ack_count: number;
      mean_task_wait_ms: number | null;
      is_empirical_bottleneck: boolean;
    }>;
  };
  temporal_handoff_loops: {
    algorithm: PatternAlgorithmMetadata;
    rejected_reversed_timestamp_pairs: number;
    loops: Array<{
      task_id: string;
      agent_a: string;
      agent_b: string;
      first_message_id: string;
      return_message_id: string;
      started_at: string;
      returned_at: string;
      turnaround_ms: number;
    }>;
  };
  dependency_chains: {
    algorithm: PatternAlgorithmMetadata;
    chains: Array<{
      task_ids: string[];
      depth: number;
      retry_count: number;
      failed_count: number;
    }>;
  };
  collaboration_patterns: {
    algorithm: PatternAlgorithmMetadata;
    patterns: Array<{
      sequence: string;
      completed_task_count: number;
      failed_task_count: number;
      sample_size: number;
    }>;
  };
}

function parseMs(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function quantileSorted(sorted: number[], q: number): number | null {
  if (sorted.length === 0) return null;
  if (sorted.length === 1) return sorted[0]!;
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  const lower = sorted[base]!;
  const upper = sorted[Math.min(sorted.length - 1, base + 1)]!;
  return Math.round((lower + rest * (upper - lower)) * 100) / 100;
}

function computeQuantiles(values: number[]): LatencyQuantiles {
  if (values.length === 0) {
    return { sample_count: 0, median_ms: null, p95_ms: null };
  }
  const sorted = [...values].sort((a, b) => a - b);
  return {
    sample_count: sorted.length,
    median_ms: quantileSorted(sorted, 0.5),
    p95_ms: quantileSorted(sorted, 0.95),
  };
}

function inWindow(
  iso: string | null | undefined,
  sinceMs: number | null,
  untilMs: number | null,
): boolean {
  if (sinceMs === null && untilMs === null) return true;
  const ms = parseMs(iso);
  if (ms === null) return false;
  if (sinceMs !== null && ms < sinceMs) return false;
  if (untilMs !== null && ms > untilMs) return false;
  return true;
}

export class GraphAnalyticsEngine {
  constructor(private readonly storage: StorageAdapter) {}

  private resolveRepoNamespace(repositoryId: string | null): string {
    if (!repositoryId) return "default";
    return this.storage.getRepository(repositoryId)?.namespace_id ?? "default";
  }

  getFreshness(): GraphFreshness {
    const cp = this.storage.getGraphCheckpoint(GRAPH_PROJECTOR_ID);
    const latest = this.storage.latestEventCursor();
    const lastApplied = cp?.last_applied_cursor ?? 0;
    const lag = Math.max(0, latest - lastApplied);
    return {
      projector_id: GRAPH_PROJECTOR_ID,
      projection_version: cp?.projection_version ?? GRAPH_PROJECTION_VERSION,
      last_applied_cursor: lastApplied,
      latest_source_cursor: latest,
      lag_events: lag,
      is_current: lag === 0 && (cp !== undefined || latest === 0),
      updated_at: cp?.updated_at ?? null,
    };
  }

  /**
   * Projects committed coordination & conversation records into idempotent
   * `GraphNode` and `GraphEdge` records, advancing the checkpoint cursor only
   * after all graph writes succeed.
   */
  syncProjection(options?: SyncProjectionOptions): SyncProjectionResult {
    const cp = this.storage.getGraphCheckpoint(GRAPH_PROJECTOR_ID);
    const previousCursor = cp?.last_applied_cursor ?? 0;
    const latestCursor = this.storage.latestEventCursor();

    let nodesUpserted = 0;
    let edgesUpserted = 0;

    const putNode = (node: GraphNode) => {
      this.storage.upsertGraphNode(node);
      nodesUpserted += 1;
    };
    const putEdge = (edge: GraphEdge) => {
      this.storage.upsertGraphEdge(edge);
      edgesUpserted += 1;
    };

    // 1. Project Agents (shared across repositories within their namespace;
    //    repository_id is null so repository isolation is enforced on edges).
    const agentsById = new Map<string, string>();
    for (const agent of this.storage.listAgents()) {
      agentsById.set(agent.agent_id, agent.namespace_id);
      putNode({
        node_id: `Agent:${agent.namespace_id}:${agent.agent_id}`,
        label: "Agent",
        namespace_id: agent.namespace_id,
        repository_id: null,
        source_id: agent.agent_id,
        occurred_at: agent.last_heartbeat_at,
        redacted_at: null,
        properties: {
          agent_id: agent.agent_id,
          display_name: agent.display_name,
          runtime: agent.runtime,
          status: agent.status,
        },
      });
    }

    const ensureAgentNode = (agentId: string, fallbackNs: string): string => {
      const ns = agentsById.get(agentId) ?? fallbackNs;
      if (!agentsById.has(agentId)) {
        agentsById.set(agentId, ns);
        putNode({
          node_id: `Agent:${ns}:${agentId}`,
          label: "Agent",
          namespace_id: ns,
          repository_id: null,
          source_id: agentId,
          occurred_at: null,
          redacted_at: null,
          properties: { agent_id: agentId, inferred_placeholder: false },
        });
      }
      return `Agent:${ns}:${agentId}`;
    };

    // 2. Project Tasks, Attempts, and DEPENDS_ON / PERFORMED / HAS_ATTEMPT edges
    const tasks = this.storage.listTasks();
    const taskById = new Map<string, Task>();
    for (const task of tasks) {
      taskById.set(task.task_id, task);
      const ns = this.resolveRepoNamespace(task.repository_id);
      const taskNodeId = `Task:${ns}:${task.task_id}`;
      putNode({
        node_id: taskNodeId,
        label: "Task",
        namespace_id: ns,
        repository_id: task.repository_id,
        source_id: task.task_id,
        occurred_at: task.created_at,
        redacted_at: null,
        properties: {
          task_id: task.task_id,
          workflow_id: task.workflow_id,
          title: task.title,
          status: task.status,
          priority: task.priority,
        },
      });
    }

    for (const task of tasks) {
      const ns = this.resolveRepoNamespace(task.repository_id);
      const taskNodeId = `Task:${ns}:${task.task_id}`;
      for (const depId of task.dependencies) {
        const depNs = taskById.has(depId)
          ? this.resolveRepoNamespace(taskById.get(depId)!.repository_id)
          : ns;
        const depNodeId = `Task:${depNs}:${depId}`;
        putEdge({
          edge_id: `DEPENDS_ON:${taskNodeId}->${depNodeId}:task:${task.task_id}`,
          edge_type: "DEPENDS_ON",
          from_node_id: taskNodeId,
          to_node_id: depNodeId,
          namespace_id: ns,
          repository_id: task.repository_id,
          source_ref: `task:${task.task_id}`,
          occurred_at: task.created_at,
          redacted_at: null,
          properties: { join_policy: task.join_policy },
        });
      }

      for (const attempt of this.storage.listAttemptsForTask(task.task_id)) {
        const attemptNodeId = `Attempt:${ns}:${attempt.attempt_id}`;
        const agentNodeId = ensureAgentNode(attempt.agent_id, ns);
        putNode({
          node_id: attemptNodeId,
          label: "Attempt",
          namespace_id: ns,
          repository_id: task.repository_id,
          source_id: attempt.attempt_id,
          occurred_at: attempt.started_at,
          redacted_at: null,
          properties: {
            attempt_id: attempt.attempt_id,
            task_id: attempt.task_id,
            agent_id: attempt.agent_id,
            attempt_number: attempt.attempt_number,
            status: attempt.status,
            completed_at: attempt.completed_at,
            error: attempt.error,
          },
        });
        putEdge({
          edge_id: `HAS_ATTEMPT:${taskNodeId}->${attemptNodeId}:attempt:${attempt.attempt_id}`,
          edge_type: "HAS_ATTEMPT",
          from_node_id: taskNodeId,
          to_node_id: attemptNodeId,
          namespace_id: ns,
          repository_id: task.repository_id,
          source_ref: `attempt:${attempt.attempt_id}`,
          occurred_at: attempt.started_at,
          redacted_at: null,
          properties: { attempt_number: attempt.attempt_number },
        });
        putEdge({
          edge_id: `PERFORMED:${agentNodeId}->${attemptNodeId}:attempt:${attempt.attempt_id}`,
          edge_type: "PERFORMED",
          from_node_id: agentNodeId,
          to_node_id: attemptNodeId,
          namespace_id: ns,
          repository_id: task.repository_id,
          source_ref: `attempt:${attempt.attempt_id}`,
          occurred_at: attempt.started_at,
          redacted_at: null,
          properties: { attempt_number: attempt.attempt_number },
        });
      }
    }

    // 3. Project Messages, Conversations, and explicit relationships
    const allMessages = this.storage.listMessages();
    const msgMap = new Map<string, Message>();
    for (const msg of allMessages) msgMap.set(msg.message_id, msg);

    for (const msg of allMessages) {
      const ns = msg.repository_id
        ? this.resolveRepoNamespace(msg.repository_id)
        : (agentsById.get(msg.from) ?? "default");
      const msgNodeId = `Message:${ns}:${msg.message_id}`;
      const redactedAt = msg.redacted_at ?? null;
      const sourceRef = msg.source_ref ?? `message:${msg.message_id}`;
      const fromAgentNode = ensureAgentNode(msg.from, ns);

      putNode({
        node_id: msgNodeId,
        label: "Message",
        namespace_id: ns,
        repository_id: msg.repository_id,
        source_id: msg.message_id,
        occurred_at: msg.created_at,
        redacted_at: redactedAt,
        properties: {
          message_id: msg.message_id,
          from: msg.from,
          to: msg.to,
          source_kind: msg.source_kind ?? "native",
          source_ref: sourceRef,
          body: redactedAt ? "[REDACTED]" : msg.body,
        },
      });

      putEdge({
        edge_id: `SENT:${fromAgentNode}->${msgNodeId}:${sourceRef}`,
        edge_type: "SENT",
        from_node_id: fromAgentNode,
        to_node_id: msgNodeId,
        namespace_id: ns,
        repository_id: msg.repository_id,
        source_ref: sourceRef,
        occurred_at: msg.created_at,
        redacted_at: redactedAt,
        properties: {},
      });

      if (msg.to !== MESSAGE_BROADCAST) {
        const toAgentNode = ensureAgentNode(msg.to, ns);
        putEdge({
          edge_id: `TO:${msgNodeId}->${toAgentNode}:${sourceRef}`,
          edge_type: "TO",
          from_node_id: msgNodeId,
          to_node_id: toAgentNode,
          namespace_id: ns,
          repository_id: msg.repository_id,
          source_ref: sourceRef,
          occurred_at: msg.created_at,
          redacted_at: redactedAt,
          properties: {},
        });
      }

      // Explicit REPLIES_TO only — never inferred from message adjacency!
      if (msg.reply_to_id) {
        const parentMsg = msgMap.get(msg.reply_to_id);
        const parentNs = parentMsg?.repository_id
          ? this.resolveRepoNamespace(parentMsg.repository_id)
          : ns;
        const parentMsgNodeId = `Message:${parentNs}:${msg.reply_to_id}`;
        putEdge({
          edge_id: `REPLIES_TO:${msgNodeId}->${parentMsgNodeId}:${sourceRef}`,
          edge_type: "REPLIES_TO",
          from_node_id: msgNodeId,
          to_node_id: parentMsgNodeId,
          namespace_id: ns,
          repository_id: msg.repository_id,
          source_ref: sourceRef,
          occurred_at: msg.created_at,
          redacted_at: redactedAt ?? parentMsg?.redacted_at ?? null,
          properties: {},
        });
      }

      if (msg.task_id) {
        const taskNodeId = `Task:${ns}:${msg.task_id}`;
        putEdge({
          edge_id: `ABOUT:${msgNodeId}->${taskNodeId}:${sourceRef}`,
          edge_type: "ABOUT",
          from_node_id: msgNodeId,
          to_node_id: taskNodeId,
          namespace_id: ns,
          repository_id: msg.repository_id,
          source_ref: sourceRef,
          occurred_at: msg.created_at,
          redacted_at: redactedAt,
          properties: {},
        });
      }

      if (msg.conversation_id) {
        const convNodeId = `Conversation:${ns}:${msg.conversation_id}`;
        putNode({
          node_id: convNodeId,
          label: "Conversation",
          namespace_id: ns,
          repository_id: msg.repository_id,
          source_id: msg.conversation_id,
          occurred_at: msg.created_at,
          redacted_at: null,
          properties: { conversation_id: msg.conversation_id },
        });
        putEdge({
          edge_id: `IN:${msgNodeId}->${convNodeId}:${sourceRef}`,
          edge_type: "IN",
          from_node_id: msgNodeId,
          to_node_id: convNodeId,
          namespace_id: ns,
          repository_id: msg.repository_id,
          source_ref: sourceRef,
          occurred_at: msg.created_at,
          redacted_at: redactedAt,
          properties: {},
        });
        putEdge({
          edge_id: `CONTAINS:${convNodeId}->${msgNodeId}:${sourceRef}`,
          edge_type: "CONTAINS",
          from_node_id: convNodeId,
          to_node_id: msgNodeId,
          namespace_id: ns,
          repository_id: msg.repository_id,
          source_ref: sourceRef,
          occurred_at: msg.created_at,
          redacted_at: redactedAt,
          properties: {},
        });
      }
    }

    // 4. Project Outcome nodes from committed events past previousCursor
    let cursor = previousCursor;
    while (cursor < latestCursor) {
      const page = this.storage.listEventsSince(cursor, { limit: 1_000 });
      if (page.events.length === 0) break;
      for (const ev of page.events) {
        if (
          ev.event_type === "attempt.completed" ||
          ev.event_type === "attempt.failed" ||
          ev.event_type === "task.cancelled"
        ) {
          const ns = ev.repository_id
            ? this.resolveRepoNamespace(ev.repository_id)
            : ev.namespace_id;
          const outcomeNodeId = `Outcome:${ns}:${ev.event_id}`;
          putNode({
            node_id: outcomeNodeId,
            label: "Outcome",
            namespace_id: ns,
            repository_id: ev.repository_id,
            source_id: ev.event_id,
            occurred_at: ev.occurred_at,
            redacted_at: null,
            properties: {
              event_id: ev.event_id,
              event_type: ev.event_type,
              task_id: ev.task_id,
              attempt_id: ev.attempt_id,
              payload: ev.payload,
            },
          });
          if (ev.attempt_id) {
            const attemptNodeId = `Attempt:${ns}:${ev.attempt_id}`;
            putEdge({
              edge_id: `HAS_OUTCOME:${attemptNodeId}->${outcomeNodeId}:event:${ev.event_id}`,
              edge_type: "HAS_OUTCOME",
              from_node_id: attemptNodeId,
              to_node_id: outcomeNodeId,
              namespace_id: ns,
              repository_id: ev.repository_id,
              source_ref: `event:${ev.event_id}`,
              occurred_at: ev.occurred_at,
              redacted_at: null,
              properties: { event_type: ev.event_type },
            });
          }
          if (ev.task_id) {
            const taskNodeId = `Task:${ns}:${ev.task_id}`;
            putEdge({
              edge_id: `SUPPORTED_BY:${outcomeNodeId}->${taskNodeId}:event:${ev.event_id}`,
              edge_type: "SUPPORTED_BY",
              from_node_id: outcomeNodeId,
              to_node_id: taskNodeId,
              namespace_id: ns,
              repository_id: ev.repository_id,
              source_ref: `event:${ev.event_id}`,
              occurred_at: ev.occurred_at,
              redacted_at: null,
              properties: { event_id: ev.event_id },
            });
          }
        }
      }
      cursor = page.nextCursor;
    }

    // Optional crash-simulation hook BEFORE saving the checkpoint.
    options?.beforeCheckpoint?.();

    const checkpoint: GraphCheckpoint = {
      projector_id: GRAPH_PROJECTOR_ID,
      projection_version: GRAPH_PROJECTION_VERSION,
      last_applied_cursor: latestCursor,
      updated_at: this.storage.now(),
    };
    this.storage.saveGraphCheckpoint(checkpoint);

    return {
      projector_id: GRAPH_PROJECTOR_ID,
      projection_version: GRAPH_PROJECTION_VERSION,
      previous_cursor: previousCursor,
      last_applied_cursor: latestCursor,
      nodes_upserted: nodesUpserted,
      edges_upserted: edgesUpserted,
      freshness: this.getFreshness(),
    };
  }

  /** Rebuilds the entire property graph from retained source data. */
  rebuildGraph(): SyncProjectionResult {
    return this.storage.transaction(() => {
      this.storage.clearGraphProjection();
      return this.syncProjection();
    });
  }

  /**
   * Idempotently ingests imported runtime transcripts or conversation messages
   * keyed by `source_ref`. Re-importing the same `source_ref` never increases
   * message or metric counts.
   */
  ingestMessages(items: IngestMessageInput[]): IngestMessagesResult {
    return this.storage.transaction(() => {
      const existingByRef = new Map<string, Message>();
      for (const m of this.storage.listMessages()) {
        if (m.source_ref) existingByRef.set(m.source_ref, m);
      }

      let ingestedCount = 0;
      let skippedCount = 0;
      const out: Message[] = [];

      for (const item of items) {
        const dup = existingByRef.get(item.source_ref);
        if (dup) {
          skippedCount += 1;
          out.push(dup);
          continue;
        }
        const createdAt = item.created_at ?? this.storage.now();
        const created: Message = {
          message_id: this.storage.generateId("msg"),
          from: item.from,
          to: item.to,
          repository_id: item.repository_id ?? null,
          task_id: item.task_id ?? null,
          conversation_id: item.conversation_id ?? null,
          reply_to_id: item.reply_to_id ?? null,
          source_kind: item.source_kind ?? "imported",
          source_ref: item.source_ref,
          redacted_at: null,
          body: item.body,
          created_at: createdAt,
          acked_by: [],
        };
        this.storage.appendMessage(created);
        this.storage.appendEvent({
          schema_version: 1,
          event_type: "message.ingested",
          occurred_at: this.storage.now(),
          namespace_id: this.resolveRepoNamespace(created.repository_id),
          repository_id: created.repository_id,
          workflow_id: null,
          task_id: created.task_id,
          attempt_id: null,
          agent_id: created.from,
          workspace_session_id: null,
          correlation_id: created.conversation_id ?? null,
          causation_id: created.reply_to_id ?? null,
          idempotency_key: item.source_ref,
          payload: {
            message_id: created.message_id,
            source_ref: item.source_ref,
            source_kind: created.source_kind,
          },
          metadata: {},
        });
        existingByRef.set(item.source_ref, created);
        ingestedCount += 1;
        out.push(created);
      }

      return {
        ingested_count: ingestedCount,
        skipped_duplicate_count: skippedCount,
        messages: out,
      };
    });
  }

  /**
   * Redacts a message in durable source storage AND updates the graph
   * tombstones so neither live queries nor graph rebuilds resurface it.
   */
  redactMessage(messageId: string, reason?: string): boolean {
    return this.storage.transaction(() => {
      const msg = this.storage.getMessage(messageId);
      if (!msg) return false;
      const now = this.storage.now();
      const updated = this.storage.redactMessage(messageId, now);
      if (!updated) return false;
      this.storage.appendEvent({
        schema_version: 1,
        event_type: "message.redacted",
        occurred_at: now,
        namespace_id: this.resolveRepoNamespace(msg.repository_id),
        repository_id: msg.repository_id,
        workflow_id: null,
        task_id: msg.task_id,
        attempt_id: null,
        agent_id: null,
        workspace_session_id: null,
        correlation_id: null,
        causation_id: null,
        idempotency_key: null,
        payload: { message_id: messageId, reason: reason ?? "redacted" },
        metadata: {},
      });
      this.syncProjection();
      return true;
    });
  }

  /**
   * Bounded property-graph query enforcing strict repository isolation:
   * shared Agent nodes cannot be used to traverse into unauthorized
   * repositories.
   */
  queryGraph(options: QueryGraphOptions = {}): QueryGraphResult {
    if (options.autoSync !== false) {
      this.syncProjection();
    }
    const maxDepth = Math.max(0, Math.min(options.maxDepth ?? 3, 10));
    const limit = Math.max(1, Math.min(options.limit ?? 500, 5_000));
    const sinceMs = parseMs(options.since);
    const untilMs = parseMs(options.until);

    const authorizedSet =
      options.authorizedRepositoryIds !== undefined
        ? new Set(options.authorizedRepositoryIds)
        : options.repositoryId !== undefined
          ? new Set([options.repositoryId])
          : null;

    const allNodes = this.storage.listGraphNodes({
      namespaceId: options.namespaceId,
      includeRedacted: false,
    });
    const nodeById = new Map<string, GraphNode>();
    for (const n of allNodes) {
      if (authorizedSet !== null && n.repository_id !== null && !authorizedSet.has(n.repository_id)) {
        continue;
      }
      nodeById.set(n.node_id, n);
    }

    const candidateEdges = this.storage
      .listGraphEdges({
        namespaceId: options.namespaceId,
        includeRedacted: false,
      })
      .filter((e) => {
        if (authorizedSet !== null) {
          if (e.repository_id === null || !authorizedSet.has(e.repository_id)) return false;
        }
        if (!inWindow(e.occurred_at, sinceMs, untilMs)) return false;
        return nodeById.has(e.from_node_id) && nodeById.has(e.to_node_id);
      });

    let selectedNodes: GraphNode[];
    let selectedEdges: GraphEdge[];

    if (options.rootNodeId) {
      if (!nodeById.has(options.rootNodeId)) {
        selectedNodes = [];
        selectedEdges = [];
      } else {
        const adj = new Map<string, GraphEdge[]>();
        for (const e of candidateEdges) {
          const outList = adj.get(e.from_node_id) ?? [];
          outList.push(e);
          adj.set(e.from_node_id, outList);
          const inList = adj.get(e.to_node_id) ?? [];
          inList.push(e);
          adj.set(e.to_node_id, inList);
        }

        const visitedNodes = new Set<string>([options.rootNodeId]);
        const visitedEdges = new Map<string, GraphEdge>();
        let frontier = [options.rootNodeId];

        for (let depth = 0; depth < maxDepth && frontier.length > 0; depth += 1) {
          const nextFrontier: string[] = [];
          for (const current of frontier) {
            for (const edge of adj.get(current) ?? []) {
              visitedEdges.set(edge.edge_id, edge);
              const neighbor = edge.from_node_id === current ? edge.to_node_id : edge.from_node_id;
              if (!visitedNodes.has(neighbor) && visitedNodes.size < limit) {
                visitedNodes.add(neighbor);
                nextFrontier.push(neighbor);
              }
            }
          }
          frontier = nextFrontier;
        }

        selectedNodes = [...visitedNodes]
          .map((id) => nodeById.get(id)!)
          .filter(Boolean)
          .sort((a, b) => a.node_id.localeCompare(b.node_id))
          .slice(0, limit);
        const keptSet = new Set(selectedNodes.map((n) => n.node_id));
        selectedEdges = [...visitedEdges.values()]
          .filter((e) => keptSet.has(e.from_node_id) && keptSet.has(e.to_node_id))
          .sort((a, b) => a.edge_id.localeCompare(b.edge_id))
          .slice(0, limit);
      }
    } else {
      selectedEdges = candidateEdges.slice(0, limit);
      const endpointIds = new Set<string>();
      for (const e of selectedEdges) {
        endpointIds.add(e.from_node_id);
        endpointIds.add(e.to_node_id);
      }
      selectedNodes = [...nodeById.values()]
        .filter((n) => {
          if (authorizedSet !== null && n.repository_id === null) {
            // Shared Agent node: include ONLY if connected via an authorized edge in this window.
            return endpointIds.has(n.node_id);
          }
          if (sinceMs !== null || untilMs !== null) {
            return endpointIds.has(n.node_id) || inWindow(n.occurred_at, sinceMs, untilMs);
          }
          return true;
        })
        .sort((a, b) => a.node_id.localeCompare(b.node_id))
        .slice(0, limit);
    }

    return {
      freshness: this.getFreshness(),
      window: {
        repository_id: options.repositoryId ?? null,
        authorized_repository_ids: options.authorizedRepositoryIds ?? null,
        since: options.since ?? null,
        until: options.until ?? null,
        root_node_id: options.rootNodeId ?? null,
        max_depth: maxDepth,
        limit,
      },
      nodes: selectedNodes,
      edges: selectedEdges,
    };
  }

  /**
   * Computes reproducible statistical reports over a bounded repository and
   * time window.
   */
  computeSummary(filter: AnalyticsWindowFilter = {}): AnalyticsSummaryReport {
    if (filter.autoSync !== false) {
      this.syncProjection();
    }
    const sinceMs = parseMs(filter.since);
    const untilMs = parseMs(filter.until);
    const authorizedSet =
      filter.authorizedRepositoryIds !== undefined
        ? new Set(filter.authorizedRepositoryIds)
        : filter.repositoryId !== undefined
          ? new Set([filter.repositoryId])
          : null;

    const rawMessages = this.storage.listMessages();
    let redactedExcluded = 0;
    let invalidTimestampExcluded = 0;
    const validMessages: Array<{ msg: Message; createdMs: number }> = [];
    const byId = new Map<string, { msg: Message; createdMs: number }>();

    for (const msg of rawMessages) {
      if (authorizedSet !== null) {
        if (!msg.repository_id || !authorizedSet.has(msg.repository_id)) continue;
      } else if (filter.namespaceId) {
        const ns = this.resolveRepoNamespace(msg.repository_id);
        if (ns !== filter.namespaceId) continue;
      }

      if (msg.redacted_at) {
        redactedExcluded += 1;
        continue;
      }
      const createdMs = parseMs(msg.created_at);
      if (createdMs === null) {
        invalidTimestampExcluded += 1;
        continue;
      }
      if (sinceMs !== null && createdMs < sinceMs) continue;
      if (untilMs !== null && createdMs > untilMs) continue;

      const entry = { msg, createdMs };
      validMessages.push(entry);
      byId.set(msg.message_id, entry);
    }

    let nativeMessages = 0;
    let importedMessages = 0;
    const byAgent: Record<string, { sent: number; received: number }> = {};
    const byTask: Record<string, number> = {};
    const byHour: Record<string, number> = {};
    const interactionWeights = new Map<string, number>();

    const ackLatencies: number[] = [];
    let missingAckCount = 0;
    let invalidAckTimestampCount = 0;
    const replyLatencies: number[] = [];

    for (const { msg, createdMs } of validMessages) {
      if (msg.source_kind === "imported") importedMessages += 1;
      else nativeMessages += 1;

      byAgent[msg.from] ??= { sent: 0, received: 0 };
      byAgent[msg.from]!.sent += 1;

      if (msg.to !== MESSAGE_BROADCAST) {
        byAgent[msg.to] ??= { sent: 0, received: 0 };
        byAgent[msg.to]!.received += 1;
        const pairKey = `${msg.from}\u0000${msg.to}`;
        interactionWeights.set(pairKey, (interactionWeights.get(pairKey) ?? 0) + 1);
      }

      if (msg.task_id) {
        byTask[msg.task_id] = (byTask[msg.task_id] ?? 0) + 1;
      }

      const hourBucket = `${new Date(createdMs).toISOString().slice(0, 13)}:00:00.000Z`;
      byHour[hourBucket] = (byHour[hourBucket] ?? 0) + 1;

      // Ack latency (only for direct non-self messages, or broadcasts with acks)
      if (msg.acked_by.length === 0) {
        if (msg.to !== MESSAGE_BROADCAST && msg.to !== msg.from) {
          missingAckCount += 1;
        }
      } else {
        for (const ack of msg.acked_by) {
          const ackMs = parseMs(ack.acked_at);
          if (ackMs === null || ackMs < createdMs) {
            invalidAckTimestampCount += 1;
          } else {
            ackLatencies.push(ackMs - createdMs);
          }
        }
      }

      // Reply latency — ONLY via explicit reply_to_id!
      if (msg.reply_to_id) {
        const parent = byId.get(msg.reply_to_id);
        if (parent && createdMs >= parent.createdMs) {
          replyLatencies.push(createdMs - parent.createdMs);
        }
      }
    }

    const directedInteractions = [...interactionWeights.entries()]
      .map(([key, weight]) => {
        const [from, to] = key.split("\u0000") as [string, string];
        return { from, to, weight };
      })
      .sort((a, b) => (b.weight !== a.weight ? b.weight - a.weight : a.from.localeCompare(b.from)));

    // Tasks & retries in window
    const tasks = this.storage.listTasks().filter((t) => {
      if (authorizedSet !== null && !authorizedSet.has(t.repository_id)) return false;
      if (filter.namespaceId && this.resolveRepoNamespace(t.repository_id) !== filter.namespaceId) {
        return false;
      }
      return inWindow(t.created_at, sinceMs, untilMs);
    });

    let completedTasks = 0;
    let failedTasks = 0;
    let cancelledTasks = 0;
    let totalAttempts = 0;
    let retryAttempts = 0;
    let tasksWithMessages = 0;

    for (const t of tasks) {
      if (t.status === "completed") completedTasks += 1;
      else if (t.status === "failed" || t.status === "dead_letter") failedTasks += 1;
      else if (t.status === "cancelled") cancelledTasks += 1;

      const attempts = this.storage.listAttemptsForTask(t.task_id);
      totalAttempts += attempts.length;
      if (attempts.length > 1) retryAttempts += attempts.length - 1;
      if ((byTask[t.task_id] ?? 0) > 0) tasksWithMessages += 1;
    }

    // Token & cost attribution from measured Catalyst traces
    const traces = this.storage.listTraces({
      namespaceId: filter.namespaceId,
      repositoryId: filter.repositoryId,
    }).filter((tr) => {
      if (authorizedSet !== null && (!tr.repository_id || !authorizedSet.has(tr.repository_id))) {
        return false;
      }
      return inWindow(tr.started_at, sinceMs, untilMs);
    });

    const measuredTaskIds = new Set<string>();
    let promptTokens = 0;
    let completionTokens = 0;
    let totalTokens = 0;
    let totalCostUsd = 0;
    let measuredTraces = 0;

    for (const tr of traces) {
      if (tr.token_usage.total_tokens > 0 || tr.total_cost_usd > 0) {
        measuredTraces += 1;
        if (tr.task_id) measuredTaskIds.add(tr.task_id);
        promptTokens += tr.token_usage.prompt_tokens;
        completionTokens += tr.token_usage.completion_tokens;
        totalTokens += tr.token_usage.total_tokens;
        totalCostUsd += tr.total_cost_usd;
      }
    }

    const tasksMissingMeasurements = tasks.filter((t) => !measuredTaskIds.has(t.task_id)).length;

    return {
      metric_version: ANALYTICS_METRIC_VERSION,
      window: {
        namespace_id: filter.namespaceId ?? null,
        repository_id: filter.repositoryId ?? null,
        since: filter.since ?? null,
        until: filter.until ?? null,
      },
      freshness: this.getFreshness(),
      coverage: {
        total_messages_evaluated: validMessages.length,
        native_messages: nativeMessages,
        imported_messages: importedMessages,
        redacted_excluded_count: redactedExcluded,
        invalid_timestamp_excluded_count: invalidTimestampExcluded,
        small_sample: validMessages.length < 5,
      },
      volume: {
        by_agent: byAgent,
        by_task: byTask,
        by_hour: byHour,
      },
      directed_interactions: directedInteractions,
      ack_latency: {
        ...computeQuantiles(ackLatencies),
        missing_ack_count: missingAckCount,
        invalid_ack_timestamp_count: invalidAckTimestampCount,
      },
      reply_latency: computeQuantiles(replyLatencies),
      task_outcomes: {
        note: "Associations between conversation activity and task outcomes; not evidence of causation.",
        total_tasks: tasks.length,
        completed_tasks: completedTasks,
        failed_tasks: failedTasks,
        cancelled_tasks: cancelledTasks,
        completion_rate: tasks.length > 0 ? Math.round((completedTasks / tasks.length) * 10_000) / 10_000 : 0,
        failure_rate: tasks.length > 0 ? Math.round((failedTasks / tasks.length) * 10_000) / 10_000 : 0,
        total_attempts: totalAttempts,
        retry_attempts: retryAttempts,
        retry_rate: totalAttempts > 0 ? Math.round((retryAttempts / totalAttempts) * 10_000) / 10_000 : 0,
        tasks_with_messages: tasksWithMessages,
        tasks_without_messages: Math.max(0, tasks.length - tasksWithMessages),
      },
      token_cost_attribution: {
        measured_trace_count: measuredTraces,
        tasks_missing_measurements: tasksMissingMeasurements,
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        total_tokens: totalTokens,
        total_cost_usd: measuredTraces > 0 ? Math.round(totalCostUsd * 1_000_000) / 1_000_000 : null,
      },
    };
  }

  /**
   * Executes graph pattern queries:
   * - Weighted communication communities (deterministic synchronous label propagation)
   * - Coordination bottlenecks (Brandes betweenness centrality + empirical delays)
   * - Strict time-ordered A->B->A temporal handoff loops per task
   * - Task dependency chains with retry/failure counts
   * - Recurring collaboration sequences across completed vs failed tasks
   */
  analyzePatterns(filter: AnalyticsWindowFilter = {}): AnalyticsPatternsReport {
    this.syncProjection();
    const summary = this.computeSummary(filter);
    const sinceMs = parseMs(filter.since);
    const untilMs = parseMs(filter.until);
    const authorizedSet =
      filter.authorizedRepositoryIds !== undefined
        ? new Set(filter.authorizedRepositoryIds)
        : filter.repositoryId !== undefined
          ? new Set([filter.repositoryId])
          : null;

    const filterMeta = {
      namespace_id: filter.namespaceId ?? null,
      repository_id: filter.repositoryId ?? null,
      since: filter.since ?? null,
      until: filter.until ?? null,
    };

    // --- 1. Build agent interaction graph -----------------------------------
    const agentSet = new Set<string>();
    const outAdj = new Map<string, Map<string, number>>();
    const undirAdj = new Map<string, Map<string, number>>();

    for (const edge of summary.directed_interactions) {
      agentSet.add(edge.from);
      agentSet.add(edge.to);
      if (!outAdj.has(edge.from)) outAdj.set(edge.from, new Map());
      outAdj.get(edge.from)!.set(edge.to, edge.weight);

      if (!undirAdj.has(edge.from)) undirAdj.set(edge.from, new Map());
      if (!undirAdj.has(edge.to)) undirAdj.set(edge.to, new Map());
      undirAdj.get(edge.from)!.set(edge.to, (undirAdj.get(edge.from)!.get(edge.to) ?? 0) + edge.weight);
      undirAdj.get(edge.to)!.set(edge.from, (undirAdj.get(edge.to)!.get(edge.from) ?? 0) + edge.weight);
    }

    const agents = [...agentSet].sort();

    // --- 2. Communication Communities (Deterministic Asynchronous Label Propagation) ---
    // Updating labels sequentially in sorted order avoids synchronous bipartite 2-cycle oscillation.
    const labels = new Map<string, string>(agents.map((a) => [a, a]));
    for (let iter = 0; iter < 25; iter += 1) {
      let changed = false;
      for (const u of agents) {
        const neighbors = undirAdj.get(u);
        if (!neighbors || neighbors.size === 0) continue;
        const weightByLabel = new Map<string, number>();
        for (const [v, w] of neighbors.entries()) {
          const lbl = labels.get(v)!;
          weightByLabel.set(lbl, (weightByLabel.get(lbl) ?? 0) + w);
        }
        let bestLabel = labels.get(u)!;
        let bestWeight = -1;
        for (const [lbl, w] of [...weightByLabel.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
          if (w > bestWeight) {
            bestWeight = w;
            bestLabel = lbl;
          }
        }
        if (bestLabel !== labels.get(u)) {
          labels.set(u, bestLabel);
          changed = true;
        }
      }
      if (!changed) break;
    }

    const membersByComm = new Map<string, string[]>();
    for (const a of agents) {
      const c = labels.get(a)!;
      const list = membersByComm.get(c) ?? [];
      list.push(a);
      membersByComm.set(c, list);
    }
    const communityGroups = [...membersByComm.entries()]
      .map(([cid, members]) => {
        const mSet = new Set(members);
        let internalWeight = 0;
        for (const e of summary.directed_interactions) {
          if (mSet.has(e.from) && mSet.has(e.to)) internalWeight += e.weight;
        }
        return {
          community_id: `comm_${cid}`,
          members: members.sort(),
          internal_weight: internalWeight,
        };
      })
      .sort((a, b) => b.internal_weight - a.internal_weight || a.community_id.localeCompare(b.community_id));

    // --- 3. Brandes Directed Betweenness Centrality + Empirical Delays ------
    const centrality = new Map<string, number>(agents.map((a) => [a, 0]));
    for (const s of agents) {
      const stack: string[] = [];
      const pred = new Map<string, string[]>(agents.map((a) => [a, []]));
      const sigma = new Map<string, number>(agents.map((a) => [a, 0]));
      const dist = new Map<string, number>(agents.map((a) => [a, -1]));
      sigma.set(s, 1);
      dist.set(s, 0);
      const queue: string[] = [s];

      while (queue.length > 0) {
        const v = queue.shift()!;
        stack.push(v);
        const neighbors = [...(outAdj.get(v)?.keys() ?? [])].sort();
        for (const w of neighbors) {
          if (dist.get(w)! < 0) {
            queue.push(w);
            dist.set(w, dist.get(v)! + 1);
          }
          if (dist.get(w) === dist.get(v)! + 1) {
            sigma.set(w, sigma.get(w)! + sigma.get(v)!);
            pred.get(w)!.push(v);
          }
        }
      }

      const delta = new Map<string, number>(agents.map((a) => [a, 0]));
      while (stack.length > 0) {
        const w = stack.pop()!;
        for (const v of pred.get(w)!) {
          const coeff = (sigma.get(v)! / sigma.get(w)!) * (1 + delta.get(w)!);
          delta.set(v, delta.get(v)! + coeff);
        }
        if (w !== s) {
          centrality.set(w, centrality.get(w)! + delta.get(w)!);
        }
      }
    }
    const normFactor = agents.length > 2 ? (agents.length - 1) * (agents.length - 2) : 1;

    // Empirical per-agent ack delays & task wait times
    const rawMessages = this.storage.listMessages().filter((m) => {
      if (m.redacted_at) return false;
      if (authorizedSet !== null && (!m.repository_id || !authorizedSet.has(m.repository_id))) return false;
      return inWindow(m.created_at, sinceMs, untilMs);
    });

    const ackDelaysByAgent = new Map<string, number[]>();
    const missingAcksByAgent = new Map<string, number>();
    for (const m of rawMessages) {
      if (m.to === MESSAGE_BROADCAST || m.to === m.from) continue;
      const createdMs = parseMs(m.created_at);
      if (createdMs === null) continue;
      const recipientAck = m.acked_by.find((a) => a.agent_id === m.to);
      if (!recipientAck) {
        missingAcksByAgent.set(m.to, (missingAcksByAgent.get(m.to) ?? 0) + 1);
      } else {
        const ackMs = parseMs(recipientAck.acked_at);
        if (ackMs !== null && ackMs >= createdMs) {
          const list = ackDelaysByAgent.get(m.to) ?? [];
          list.push(ackMs - createdMs);
          ackDelaysByAgent.set(m.to, list);
        }
      }
    }

    const tasks = this.storage.listTasks().filter((t) => {
      if (authorizedSet !== null && !authorizedSet.has(t.repository_id)) return false;
      return inWindow(t.created_at, sinceMs, untilMs);
    });
    const waitMsByAgent = new Map<string, number[]>();
    for (const t of tasks) {
      const taskCreatedMs = parseMs(t.created_at);
      if (taskCreatedMs === null) continue;
      for (const att of this.storage.listAttemptsForTask(t.task_id)) {
        const startedMs = parseMs(att.started_at);
        if (startedMs !== null && startedMs >= taskCreatedMs) {
          const list = waitMsByAgent.get(att.agent_id) ?? [];
          list.push(startedMs - taskCreatedMs);
          waitMsByAgent.set(att.agent_id, list);
        }
      }
    }

    const cohortAckMedian = summary.ack_latency.median_ms ?? 0;
    const bottleneckAgents = agents
      .map((agentId) => {
        const bc = Math.round((centrality.get(agentId)! / normFactor) * 10_000) / 10_000;
        const ackQ = computeQuantiles(ackDelaysByAgent.get(agentId) ?? []);
        const waits = waitMsByAgent.get(agentId) ?? [];
        const meanWait =
          waits.length > 0 ? Math.round(waits.reduce((s, x) => s + x, 0) / waits.length) : null;
        const missing = missingAcksByAgent.get(agentId) ?? 0;
        const vol = summary.volume.by_agent[agentId] ?? { sent: 0, received: 0 };
        const hasElevatedDelay =
          (ackQ.median_ms !== null && ackQ.median_ms > cohortAckMedian) || missing > 0;
        return {
          agent_id: agentId,
          betweenness_centrality: bc,
          sent_messages: vol.sent,
          received_messages: vol.received,
          median_ack_delay_ms: ackQ.median_ms,
          p95_ack_delay_ms: ackQ.p95_ms,
          missing_ack_count: missing,
          mean_task_wait_ms: meanWait,
          is_empirical_bottleneck: bc > 0 && hasElevatedDelay,
        };
      })
      .sort((a, b) => b.betweenness_centrality - a.betweenness_centrality || a.agent_id.localeCompare(b.agent_id));

    // --- 4. Strict Time-Ordered A -> B -> A Temporal Handoff Loops ----------
    let rejectedReversedPairs = 0;
    const loops: AnalyticsPatternsReport["temporal_handoff_loops"]["loops"] = [];
    const msgsByTask = new Map<string, Message[]>();
    for (const m of rawMessages) {
      if (!m.task_id || m.to === MESSAGE_BROADCAST || m.from === m.to) continue;
      const list = msgsByTask.get(m.task_id) ?? [];
      list.push(m);
      msgsByTask.set(m.task_id, list);
    }

    const msgLookup = new Map<string, Message>(rawMessages.map((m) => [m.message_id, m]));
    for (const [taskId, taskMsgs] of msgsByTask.entries()) {
      for (const m2 of taskMsgs) {
        if (!m2.reply_to_id) continue;
        const m1 = msgLookup.get(m2.reply_to_id);
        if (!m1 || m1.task_id !== taskId) continue;
        if (m1.from !== m2.to || m1.to !== m2.from || m1.from === m1.to) continue;
        const t1 = parseMs(m1.created_at);
        const t2 = parseMs(m2.created_at);
        if (t1 === null || t2 === null) continue;
        if (t2 < t1) {
          rejectedReversedPairs += 1;
          continue;
        }
        loops.push({
          task_id: taskId,
          agent_a: m1.from,
          agent_b: m1.to,
          first_message_id: m1.message_id,
          return_message_id: m2.message_id,
          started_at: m1.created_at,
          returned_at: m2.created_at,
          turnaround_ms: t2 - t1,
        });
      }
    }

    // --- 5. Dependency Chains -----------------------------------------------
    const taskMap = new Map<string, Task>(tasks.map((t) => [t.task_id, t]));
    const chains: AnalyticsPatternsReport["dependency_chains"]["chains"] = [];
    const memoChain = new Map<string, string[]>();

    const longestDepPath = (tid: string, visiting: Set<string>): string[] => {
      if (memoChain.has(tid)) return memoChain.get(tid)!;
      const t = taskMap.get(tid);
      if (!t || t.dependencies.length === 0 || visiting.has(tid)) return [tid];
      visiting.add(tid);
      let bestSuffix: string[] = [];
      for (const dep of t.dependencies) {
        if (!taskMap.has(dep)) continue;
        const cand = longestDepPath(dep, visiting);
        if (cand.length > bestSuffix.length) bestSuffix = cand;
      }
      visiting.delete(tid);
      const res = [tid, ...bestSuffix];
      memoChain.set(tid, res);
      return res;
    };

    for (const t of tasks) {
      const path = longestDepPath(t.task_id, new Set());
      if (path.length < 2) continue;
      let retries = 0;
      let failed = 0;
      for (const id of path) {
        const nodeTask = taskMap.get(id)!;
        if (nodeTask.status === "failed" || nodeTask.status === "dead_letter") failed += 1;
        const atts = this.storage.listAttemptsForTask(id);
        if (atts.length > 1) retries += atts.length - 1;
      }
      chains.push({
        task_ids: path,
        depth: path.length,
        retry_count: retries,
        failed_count: failed,
      });
    }
    chains.sort((a, b) => b.depth - a.depth || b.retry_count - a.retry_count);

    // --- 6. Collaboration Sequences across Completed vs Failed Tasks --------
    const seqStats = new Map<string, { completed: number; failed: number }>();
    for (const t of tasks) {
      const isCompleted = t.status === "completed";
      const isFailed = t.status === "failed" || t.status === "dead_letter";
      if (!isCompleted && !isFailed) continue;
      const tMsgs = (msgsByTask.get(t.task_id) ?? [])
        .slice()
        .sort((a, b) => a.created_at.localeCompare(b.created_at));
      if (tMsgs.length === 0) continue;
      const sig = tMsgs
        .slice(0, 3)
        .map((m) => `${m.from}->${m.to}`)
        .join(" | ");
      const cur = seqStats.get(sig) ?? { completed: 0, failed: 0 };
      if (isCompleted) cur.completed += 1;
      if (isFailed) cur.failed += 1;
      seqStats.set(sig, cur);
    }

    const patterns = [...seqStats.entries()]
      .map(([sequence, counts]) => ({
        sequence,
        completed_task_count: counts.completed,
        failed_task_count: counts.failed,
        sample_size: counts.completed + counts.failed,
      }))
      .sort((a, b) => b.sample_size - a.sample_size || a.sequence.localeCompare(b.sequence));

    return {
      metric_version: ANALYTICS_METRIC_VERSION,
      note: "All pattern metrics report observed structural and temporal associations, not causal conclusions.",
      freshness: this.getFreshness(),
      communities: {
        algorithm: {
          direction: "undirected",
          edge_weighting: "sum_directed_messages",
          filters: filterMeta,
          algorithm_version: "sequential_label_propagation_v1",
          parameters: { max_iterations: 25, tie_breaker: "lexicographic_min" },
        },
        groups: communityGroups,
      },
      bottlenecks: {
        algorithm: {
          direction: "directed",
          edge_weighting: "unweighted_shortest_paths_with_empirical_ack_delay",
          filters: filterMeta,
          algorithm_version: "brandes_betweenness_v1",
          parameters: { requires_elevated_delay_or_missing_ack: true },
        },
        agents: bottleneckAgents,
      },
      temporal_handoff_loops: {
        algorithm: {
          direction: "directed",
          edge_weighting: "explicit_reply_to_id_within_task",
          filters: filterMeta,
          algorithm_version: "temporal_aba_v1",
          parameters: { reject_reversed_timestamps: true },
        },
        rejected_reversed_timestamp_pairs: rejectedReversedPairs,
        loops,
      },
      dependency_chains: {
        algorithm: {
          direction: "directed",
          edge_weighting: "task_dependencies_dag",
          filters: filterMeta,
          algorithm_version: "dag_longest_path_v1",
          parameters: {},
        },
        chains: chains.slice(0, 25),
      },
      collaboration_patterns: {
        algorithm: {
          direction: "directed",
          edge_weighting: "task_message_prefix_signature",
          filters: filterMeta,
          algorithm_version: "interaction_prefix_v1",
          parameters: { max_prefix_edges: 3 },
        },
        patterns,
      },
    };
  }
}
