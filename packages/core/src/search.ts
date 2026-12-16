import type { StorageAdapter } from "./storage-adapter.js";

export const ALL_SEARCH_ENTITY_TYPES = [
  "tasks",
  "notes",
  "messages",
  "traces",
  "relay_memories",
  "relay_sessions",
] as const;

export type SearchEntityType = (typeof ALL_SEARCH_ENTITY_TYPES)[number];

export interface SearchHit {
  entity_type: SearchEntityType;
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
}

export interface SearchMeshOptions {
  query: string;
  types?: SearchEntityType[];
  repositoryId?: string;
  namespaceId?: string;
  allowedNamespaces?: string[];
  limit?: number;
}

export interface SearchMeshResult {
  searched_at: string;
  query: string;
  total_matches: number;
  counts_by_type: Record<SearchEntityType, number>;
  hits: SearchHit[];
}

function buildSnippet(text: string, firstTerm: string, maxLen = 160): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxLen) return normalized;
  const idx = normalized.toLowerCase().indexOf(firstTerm);
  if (idx === -1) return `${normalized.slice(0, maxLen - 1)}…`;
  const half = Math.floor((maxLen - firstTerm.length) / 2);
  const start = Math.max(0, idx - half);
  const end = Math.min(normalized.length, start + maxLen);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < normalized.length ? "…" : "";
  return `${prefix}${normalized.slice(start, end)}${suffix}`;
}

function scoreCandidate(
  idField: string,
  primaryField: string,
  secondaryField: string,
  rawQueryLower: string,
  terms: string[],
): number {
  const idLower = idField.toLowerCase();
  const primaryLower = primaryField.toLowerCase();
  const secondaryLower = secondaryField.toLowerCase();
  const combined = `${idLower} ${primaryLower} ${secondaryLower}`;

  for (const term of terms) {
    if (!combined.includes(term)) {
      return 0;
    }
  }

  let score = 0;
  if (idLower === rawQueryLower) score += 6;
  else if (idLower.startsWith(rawQueryLower)) score += 4;

  if (primaryLower.includes(rawQueryLower)) score += 3;
  if (secondaryLower.includes(rawQueryLower)) score += 2;

  for (const term of terms) {
    if (primaryLower.includes(term)) score += 1.5;
    if (secondaryLower.includes(term)) score += 1.0;
  }

  return Math.round(score * 100) / 100;
}

/**
 * Unified cross-entity search across Gitamesh Tasks, TaskNotes, Messages, and
 * Catalyst AgentTraces with ranked phrase/token scoring, snippet extraction,
 * redacted-message protection, and strict multi-tenant namespace filtering.
 */
export function searchMeshEntities(
  storage: StorageAdapter,
  options: SearchMeshOptions,
): SearchMeshResult {
  const trimmed = options.query.trim();
  const rawQueryLower = trimmed.toLowerCase();
  const terms = rawQueryLower.split(/\s+/).filter(Boolean);
  const enabledTypes = new Set<SearchEntityType>(
    options.types && options.types.length > 0
      ? options.types
      : ALL_SEARCH_ENTITY_TYPES,
  );
  const allowedNs =
    options.allowedNamespaces && options.allowedNamespaces.length > 0
      ? new Set(options.allowedNamespaces)
      : null;
  const limit = Math.max(1, Math.min(200, options.limit ?? 50));

  const countsByType: Record<SearchEntityType, number> = {
    tasks: 0,
    notes: 0,
    messages: 0,
    traces: 0,
    relay_memories: 0,
    relay_sessions: 0,
  };

  if (terms.length === 0) {
    return {
      searched_at: storage.now(),
      query: trimmed,
      total_matches: 0,
      counts_by_type: countsByType,
      hits: [],
    };
  }

  const firstTerm = terms[0]!;
  const repoNsCache = new Map<string, string>();
  const resolveRepoNs = (repoId: string | null): string => {
    if (!repoId) return "default";
    const cached = repoNsCache.get(repoId);
    if (cached) return cached;
    const ns = storage.getRepository(repoId)?.namespace_id ?? "default";
    repoNsCache.set(repoId, ns);
    return ns;
  };

  const nsPermitted = (ns: string): boolean => {
    if (options.namespaceId && ns !== options.namespaceId) return false;
    if (allowedNs && !allowedNs.has(ns)) return false;
    return true;
  };

  const allHits: SearchHit[] = [];

  if (enabledTypes.has("tasks") || enabledTypes.has("notes")) {
    const tasks = storage.listTasks({ repositoryId: options.repositoryId });
    for (const task of tasks) {
      const ns = resolveRepoNs(task.repository_id);
      if (!nsPermitted(ns)) continue;

      if (enabledTypes.has("tasks")) {
        const secondary = `${task.description ?? ""} ${task.branch ?? ""} ${task.workflow_id}`;
        const score = scoreCandidate(
          task.task_id,
          task.title,
          secondary,
          rawQueryLower,
          terms,
        );
        if (score > 0) {
          countsByType.tasks += 1;
          allHits.push({
            entity_type: "tasks",
            entity_id: task.task_id,
            repository_id: task.repository_id,
            namespace_id: ns,
            task_id: task.task_id,
            agent_id: null,
            title: task.title,
            snippet: buildSnippet(
              task.description ? `${task.title} — ${task.description}` : task.title,
              firstTerm,
            ),
            score,
            occurred_at: task.updated_at,
            metadata: {
              status: task.status,
              priority: task.priority,
              workflow_id: task.workflow_id,
            },
          });
        }
      }

      if (enabledTypes.has("notes")) {
        for (const note of storage.listTaskNotes(task.task_id)) {
          const score = scoreCandidate(
            note.note_id,
            note.body,
            task.title,
            rawQueryLower,
            terms,
          );
          if (score > 0) {
            countsByType.notes += 1;
            allHits.push({
              entity_type: "notes",
              entity_id: note.note_id,
              repository_id: task.repository_id,
              namespace_id: ns,
              task_id: task.task_id,
              agent_id: note.agent_id,
              title: `Note on ${task.task_id}: ${task.title}`,
              snippet: buildSnippet(note.body, firstTerm),
              score,
              occurred_at: note.created_at,
              metadata: {
                task_status: task.status,
              },
            });
          }
        }
      }
    }
  }

  if (enabledTypes.has("messages")) {
    const messages = storage.listMessages({ repositoryId: options.repositoryId });
    for (const msg of messages) {
      if (msg.redacted_at || msg.body === "[REDACTED]") continue;
      const ns = msg.repository_id
        ? resolveRepoNs(msg.repository_id)
        : (storage.getAgent(msg.from)?.namespace_id ?? "default");
      if (!nsPermitted(ns)) continue;

      const secondary = `${msg.from} ${msg.to} ${msg.conversation_id ?? ""}`;
      const score = scoreCandidate(
        msg.message_id,
        msg.body,
        secondary,
        rawQueryLower,
        terms,
      );
      if (score > 0) {
        countsByType.messages += 1;
        allHits.push({
          entity_type: "messages",
          entity_id: msg.message_id,
          repository_id: msg.repository_id,
          namespace_id: ns,
          task_id: msg.task_id,
          agent_id: msg.from,
          title: `${msg.from} -> ${msg.to}`,
          snippet: buildSnippet(msg.body, firstTerm),
          score,
          occurred_at: msg.created_at,
          metadata: {
            to: msg.to,
            conversation_id: msg.conversation_id ?? null,
          },
        });
      }
    }
  }

  if (enabledTypes.has("traces")) {
    const traces = storage.listTraces({
      repositoryId: options.repositoryId,
      namespaceId: options.namespaceId,
      limit: 5000,
    });
    for (const trace of traces) {
      if (!nsPermitted(trace.namespace_id)) continue;
      const secondary = `${trace.input ?? ""} ${trace.output ?? ""} ${trace.error ?? ""}`;
      const score = scoreCandidate(
        trace.trace_id,
        trace.name,
        secondary,
        rawQueryLower,
        terms,
      );
      if (score > 0) {
        countsByType.traces += 1;
        allHits.push({
          entity_type: "traces",
          entity_id: trace.trace_id,
          repository_id: trace.repository_id,
          namespace_id: trace.namespace_id,
          task_id: trace.task_id,
          agent_id: trace.agent_id,
          title: trace.name,
          snippet: buildSnippet(
            `${trace.name} ${trace.input ?? ""} ${trace.output ?? ""} ${trace.error ?? ""}`,
            firstTerm,
          ),
          score,
          occurred_at: trace.started_at,
          metadata: {
            status: trace.status,
            tracer_type: trace.tracer_type,
            total_cost_usd: trace.total_cost_usd,
          },
        });
      }
    }
  }

  if (
    !options.repositoryId &&
    (enabledTypes.has("relay_memories") || enabledTypes.has("relay_sessions"))
  ) {
    const events = storage.listAllEvents();

    if (enabledTypes.has("relay_memories")) {
      const memByKey = new Map<
        string,
        {
          memory_id: string;
          namespace_id: string;
          key: string;
          content: string;
          tags: string[];
          source_node_id: string;
          source_agent: string | null;
          updated_at: string;
        }
      >();
      for (const ev of events) {
        if (ev.event_type !== "relay.memory_synced") continue;
        const ns = ev.namespace_id ?? "default";
        if (!nsPermitted(ns)) continue;
        const p = ev.payload as Record<string, unknown>;
        const key = typeof p.key === "string" ? p.key.trim() : "";
        if (!key) continue;
        memByKey.set(`${ns}:${key}`, {
          memory_id:
            typeof p.memory_id === "string" && p.memory_id
              ? p.memory_id
              : ev.event_id,
          namespace_id: ns,
          key,
          content: typeof p.content === "string" ? p.content : "",
          tags: Array.isArray(p.tags) ? p.tags.map((t) => String(t)) : [],
          source_node_id:
            typeof p.source_node_id === "string" && p.source_node_id
              ? p.source_node_id
              : "local",
          source_agent:
            typeof p.source_agent === "string" ? p.source_agent : null,
          updated_at:
            typeof p.updated_at === "string" && p.updated_at
              ? p.updated_at
              : ev.occurred_at,
        });
      }

      for (const mem of memByKey.values()) {
        const secondary = `${mem.content} ${mem.tags.join(" ")} ${mem.source_node_id}`;
        const score = scoreCandidate(
          mem.memory_id,
          mem.key,
          secondary,
          rawQueryLower,
          terms,
        );
        if (score > 0) {
          countsByType.relay_memories += 1;
          allHits.push({
            entity_type: "relay_memories",
            entity_id: mem.memory_id,
            repository_id: null,
            namespace_id: mem.namespace_id,
            task_id: null,
            agent_id: mem.source_agent,
            title: `LoopMem ${mem.key} (${mem.source_node_id})`,
            snippet: buildSnippet(`${mem.key}: ${mem.content}`, firstTerm),
            score,
            occurred_at: mem.updated_at,
            metadata: {
              key: mem.key,
              tags: mem.tags,
              source_node_id: mem.source_node_id,
            },
          });
        }
      }
    }

    if (enabledTypes.has("relay_sessions")) {
      const sessMap = new Map<
        string,
        {
          session_id: string;
          namespace_id: string;
          target_address: string;
          target_agent: string | null;
          operator: string;
          status: string;
          transcript: string[];
          updated_at: string;
        }
      >();
      for (const ev of events) {
        if (ev.event_type !== "relay.session_command") continue;
        const ns = ev.namespace_id ?? "default";
        if (!nsPermitted(ns)) continue;
        const p = ev.payload as {
          session_id?: string;
          target_address?: string;
          target_agent?: string | null;
          operator?: string;
          status?: string;
          command_entry?: { command?: string; output?: string };
        };
        const sid = p?.session_id;
        if (!sid || !p.command_entry) continue;
        const line = `${p.command_entry.command ?? ""} ${p.command_entry.output ?? ""}`.trim();
        const existing = sessMap.get(`${ns}:${sid}`);
        if (!existing) {
          sessMap.set(`${ns}:${sid}`, {
            session_id: sid,
            namespace_id: ns,
            target_address: p.target_address || "mesh://local",
            target_agent: p.target_agent ?? null,
            operator: p.operator || "operator",
            status: p.status || "active",
            transcript: [line],
            updated_at: ev.occurred_at,
          });
        } else {
          existing.transcript.push(line);
          existing.updated_at = ev.occurred_at;
          if (p.status) existing.status = p.status;
        }
      }

      for (const sess of sessMap.values()) {
        const primary = `${sess.target_address} ${sess.operator}`;
        const secondary = sess.transcript.join(" | ");
        const score = scoreCandidate(
          sess.session_id,
          primary,
          secondary,
          rawQueryLower,
          terms,
        );
        if (score > 0) {
          countsByType.relay_sessions += 1;
          allHits.push({
            entity_type: "relay_sessions",
            entity_id: sess.session_id,
            repository_id: null,
            namespace_id: sess.namespace_id,
            task_id: null,
            agent_id: sess.target_agent,
            title: `Relay SSH ${sess.session_id} -> ${sess.target_address}`,
            snippet: buildSnippet(secondary, firstTerm),
            score,
            occurred_at: sess.updated_at,
            metadata: {
              target_address: sess.target_address,
              operator: sess.operator,
              status: sess.status,
              command_count: sess.transcript.length,
            },
          });
        }
      }
    }
  }

  allHits.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.occurred_at !== a.occurred_at) {
      return b.occurred_at.localeCompare(a.occurred_at);
    }
    return a.entity_id.localeCompare(b.entity_id);
  });

  return {
    searched_at: storage.now(),
    query: trimmed,
    total_matches: allHits.length,
    counts_by_type: countsByType,
    hits: allHits.slice(0, limit),
  };
}
