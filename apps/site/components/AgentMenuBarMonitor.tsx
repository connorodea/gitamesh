"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AccessModeToast, type SiteAccessMode } from "./AccessModeToast";
import { Mark } from "./Mark";

export interface MonitorAgent {
  agent_id: string;
  display_name: string;
  runtime: string;
  version: string;
  capabilities: string[];
  status: "registered" | "online" | "busy" | "draining" | "offline" | "stale" | "revoked";
  access_mode?: SiteAccessMode;
  last_heartbeat_at: string | null;
  metadata?: {
    active_execution?: {
      execution_id: string;
      pid: number | null;
      command: string;
      started_at: string;
    };
    [key: string]: unknown;
  };
}

export interface MonitorMessageAck {
  agent_id: string;
  acked_at: string;
}

export interface MonitorMessage {
  message_id: string;
  from: string;
  to: string;
  repository_id: string | null;
  task_id: string | null;
  body: string;
  created_at: string;
  acked_by: MonitorMessageAck[];
}

export interface MonitorTaskOwner {
  agent_id: string;
  display_name: string;
  attempt_id: string;
  heartbeat_at?: string;
  expires_at?: string;
}

export interface MonitorTask {
  task_id: string;
  workflow_id?: string;
  repository_id?: string;
  title: string;
  status: string;
  priority: number;
  branch: string | null;
  owner?: MonitorTaskOwner | null;
  owner_agent_id?: string;
  fencing_token?: number;
}

export interface MonitorLock {
  lock_id: string;
  repository_id?: string;
  agent_id: string;
  task_id: string | null;
  paths: string[];
  expires_at: string;
}

export interface MonitorEvent {
  cursor: number;
  event_id: string;
  event_type: string;
  entity_type?: string;
  entity_id?: string;
  repository_id?: string | null;
  occurred_at: string;
  agent_id?: string | null;
  task_id?: string | null;
  payload?: Record<string, unknown>;
}

export interface DiscoveredRuntimeInfo {
  runtime: string;
  binary?: string | null;
  binary_name?: string;
  executable_path?: string | null;
  available?: boolean;
  installed?: boolean;
}

export interface MonitorTrace {
  trace_id: string;
  name: string;
  status: string;
  agent_id: string | null;
  runtime: string | null;
  duration_ms: number | null;
  total_tokens?: number;
  total_cost_usd?: number;
  scores?: Record<string, number>;
  started_at: string;
}

export interface MonitorExperiment {
  experiment_id: string;
  name: string;
  status: string;
  summary?: {
    total_items: number;
    passed_items: number;
    pass_rate: number;
  };
  created_at: string;
}

export interface MonitorAnalyticsSummary {
  coverage?: {
    total_messages_evaluated: number;
  };
  ack_latency?: {
    median_ms: number | null;
    p95_ms: number | null;
  };
  task_outcomes?: {
    total_tasks: number;
    completed_tasks: number;
    completion_rate: number;
    retry_attempts: number;
  };
}

export interface MonitorAnalyticsPatterns {
  bottlenecks?: {
    agents: Array<{
      agent_id: string;
      betweenness_centrality: number;
      median_ack_delay_ms: number | null;
      is_empirical_bottleneck: boolean;
    }>;
  };
  temporal_handoff_loops?: {
    loops: Array<{
      task_id: string;
      agent_a: string;
      agent_b: string;
      turnaround_ms: number;
    }>;
  };
}

export interface MonitorSchemaStatus {
  current_version: number;
  applied_version: number;
  up_to_date: boolean;
}

export interface ActiveExecutionInfo {
  execution_id: string;
  agent_id: string;
  pid: number | null;
  command: string;
  cwd: string;
  access_mode: string;
  prompt: string;
  started_at: string;
}

export interface MonitorRepo {
  repository_id: string;
  display_name: string;
  git_common_dir: string;
  default_branch: string;
}

const MODE_ORDER: readonly SiteAccessMode[] = [
  "default",
  "auto_edit",
  "plan",
  "full_access",
];

function formatRelativeTime(iso: string | null): string {
  if (!iso) return "never";
  const diffSec = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 5) return "just now";
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  return `${Math.floor(diffMin / 60)}h ago`;
}

export function AgentMenuBarMonitor({
  compact = false,
}: {
  compact?: boolean;
}) {
  const [daemonUrl, setDaemonUrl] = useState("http://127.0.0.1:8787");
  const [token, setToken] = useState("");
  const [daemonReachable, setDaemonReachable] = useState<boolean>(false);
  const [lastSyncError, setLastSyncError] = useState<string | null>(null);
  const [steeringNotice, setSteeringNotice] = useState<string | null>(null);

  const [popoverOpen, setPopoverOpen] = useState(true);
  const [activeTab, setActiveTab] = useState<"messages" | "agents" | "tasks" | "events" | "traces">("messages");
  const [selectedAgentFilter, setSelectedAgentFilter] = useState<string>("all");
  const [selectedWorkflowFilter, setSelectedWorkflowFilter] = useState<string>("all");

  const [agents, setAgents] = useState<MonitorAgent[]>([]);
  const [messages, setMessages] = useState<MonitorMessage[]>([]);
  const [tasks, setTasks] = useState<MonitorTask[]>([]);
  const [locks, setLocks] = useState<MonitorLock[]>([]);
  const [events, setEvents] = useState<MonitorEvent[]>([]);
  const [traces, setTraces] = useState<MonitorTrace[]>([]);
  const [experiments, setExperiments] = useState<MonitorExperiment[]>([]);
  const [analyticsSummary, setAnalyticsSummary] = useState<MonitorAnalyticsSummary | null>(null);
  const [analyticsPatterns, setAnalyticsPatterns] = useState<MonitorAnalyticsPatterns | null>(null);
  const [schemaStatus, setSchemaStatus] = useState<MonitorSchemaStatus | null>(null);
  const [repositories, setRepositories] = useState<MonitorRepo[]>([]);
  const [runtimes, setRuntimes] = useState<DiscoveredRuntimeInfo[]>([]);
  const [activeExecutions, setActiveExecutions] = useState<ActiveExecutionInfo[]>([]);

  const [composeFrom, setComposeFrom] = useState<string>("operator");
  const [composeTo, setComposeTo] = useState<string>("all");
  const [composeBody, setComposeBody] = useState<string>("");

  const [newAgentName, setNewAgentName] = useState<string>("");
  const [newAgentRuntime, setNewAgentRuntime] = useState<string>("claude-code");
  const [newTaskTitle, setNewTaskTitle] = useState<string>("");
  const [auditTypePrefix, setAuditTypePrefix] = useState<string>("");
  const [auditTrailEvents, setAuditTrailEvents] = useState<MonitorEvent[] | null>(null);

  const wsRef = useRef<WebSocket | null>(null);

  // Hydrate token & daemon URL from query parameters or localStorage
  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const urlToken = params.get("token")?.trim();
      const urlDaemon = params.get("daemon")?.trim();
      const savedToken = window.localStorage.getItem("gitamesh_daemon_token")?.trim();
      const savedDaemon = window.localStorage.getItem("gitamesh_daemon_url")?.trim();

      if (urlDaemon) {
        setDaemonUrl(urlDaemon);
        window.localStorage.setItem("gitamesh_daemon_url", urlDaemon);
      } else if (savedDaemon) {
        setDaemonUrl(savedDaemon);
      }

      if (urlToken) {
        setToken(urlToken);
        window.localStorage.setItem("gitamesh_daemon_token", urlToken);
      } else if (savedToken) {
        setToken(savedToken);
      }
    } catch {
      // Ignore storage access errors
    }
  }, []);

  const authHeaders = useCallback((): Record<string, string> => {
    const headers: Record<string, string> = {
      Accept: "application/json",
      "Content-Type": "application/json",
    };
    if (token.trim()) {
      headers.Authorization = `Bearer ${token.trim()}`;
    }
    return headers;
  }, [token]);

  // Poll / stream from real daemon
  const fetchLiveState = useCallback(async () => {
    const base = daemonUrl.replace(/\/+$/, "");
    const headers: Record<string, string> = {
      Accept: "application/json",
    };
    if (token.trim()) {
      headers.Authorization = `Bearer ${token.trim()}`;
    }

    try {
      const healthRes = await fetch(`${base}/healthz`, { cache: "no-store" });
      if (!healthRes.ok) {
        setDaemonReachable(false);
        setLastSyncError(`Health check returned HTTP ${healthRes.status}`);
        return;
      }
      setDaemonReachable(true);

      const [
        agentsRes,
        messagesRes,
        tasksRes,
        locksRes,
        eventsRes,
        reposRes,
        runtimesRes,
        tracesRes,
        experimentsRes,
        analyticsSummaryRes,
        analyticsPatternsRes,
        schemaRes,
      ] = await Promise.all([
        fetch(`${base}/v1/agents`, { headers, cache: "no-store" }),
        fetch(`${base}/v1/messages`, { headers, cache: "no-store" }),
        fetch(`${base}/v1/tasks`, { headers, cache: "no-store" }),
        fetch(`${base}/v1/locks`, { headers, cache: "no-store" }),
        fetch(`${base}/v1/events?limit=60`, { headers, cache: "no-store" }),
        fetch(`${base}/v1/repositories`, { headers, cache: "no-store" }),
        fetch(`${base}/v1/runtimes`, { headers, cache: "no-store" }),
        fetch(`${base}/v1/traces?limit=30`, { headers, cache: "no-store" }),
        fetch(`${base}/v1/evals/experiments`, { headers, cache: "no-store" }),
        fetch(`${base}/v1/analytics/summary`, { headers, cache: "no-store" }).catch(() => null),
        fetch(`${base}/v1/analytics/patterns`, { headers, cache: "no-store" }).catch(() => null),
        fetch(`${base}/v1/schema`, { headers, cache: "no-store" }).catch(() => null),
      ]);

      if (agentsRes.status === 401 || messagesRes.status === 401) {
        setLastSyncError(
          "Daemon reachable (HTTP 401 Unauthorized — paste your ~/.gitamesh/daemon.token or open from the macOS HUD)",
        );
        return;
      }

      setLastSyncError(null);

      if (agentsRes.ok) {
        const data = (await agentsRes.json()) as { agents?: MonitorAgent[] };
        if (data.agents) setAgents(data.agents);
      }
      if (messagesRes.ok) {
        const data = (await messagesRes.json()) as { messages?: MonitorMessage[] };
        if (data.messages) setMessages(data.messages);
      }
      if (tasksRes.ok) {
        const data = (await tasksRes.json()) as { tasks?: MonitorTask[] };
        if (data.tasks) setTasks(data.tasks);
      }
      if (locksRes.ok) {
        const data = (await locksRes.json()) as { locks?: MonitorLock[] };
        if (data.locks) setLocks(data.locks);
      }
      if (eventsRes.ok) {
        const data = (await eventsRes.json()) as { events?: MonitorEvent[] };
        if (data.events) setEvents(data.events);
      }
      if (reposRes.ok) {
        const data = (await reposRes.json()) as { repositories?: MonitorRepo[] };
        if (data.repositories) setRepositories(data.repositories);
      }
      if (runtimesRes.ok) {
        const data = (await runtimesRes.json()) as {
          runtimes?: DiscoveredRuntimeInfo[];
          active_executions?: ActiveExecutionInfo[];
        };
        if (data.runtimes) setRuntimes(data.runtimes);
        if (data.active_executions) setActiveExecutions(data.active_executions);
      }
      if (tracesRes.ok) {
        const data = (await tracesRes.json()) as { traces?: MonitorTrace[] };
        if (data.traces) setTraces(data.traces);
      }
      if (experimentsRes.ok) {
        const data = (await experimentsRes.json()) as { experiments?: MonitorExperiment[] };
        if (data.experiments) setExperiments(data.experiments);
      }
      if (analyticsSummaryRes?.ok) {
        const data = (await analyticsSummaryRes.json()) as MonitorAnalyticsSummary;
        setAnalyticsSummary(data);
      }
      if (analyticsPatternsRes?.ok) {
        const data = (await analyticsPatternsRes.json()) as MonitorAnalyticsPatterns;
        setAnalyticsPatterns(data);
      }
      if (schemaRes?.ok) {
        const data = (await schemaRes.json()) as MonitorSchemaStatus;
        setSchemaStatus(data);
      }
    } catch {
      setDaemonReachable(false);
      setLastSyncError(`Cannot reach gitamesh-daemon at ${base}. Start it via 'gitamesh daemon' or the macOS HUD.`);
    }
  }, [daemonUrl, token]);

  useEffect(() => {
    void fetchLiveState();
    const pollId = window.setInterval(() => {
      void fetchLiveState();
    }, 2500);

    try {
      const wsBase = daemonUrl.replace(/^http/, "ws").replace(/\/+$/, "");
      const wsUrl = token.trim()
        ? `${wsBase}/v1/events/stream?token=${encodeURIComponent(token.trim())}`
        : `${wsBase}/v1/events/stream`;
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;
      ws.onmessage = () => {
        void fetchLiveState();
      };
    } catch {
      // Fallback to HTTP polling
    }

    return () => {
      window.clearInterval(pollId);
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [daemonUrl, token, fetchLiveState]);

  const filteredMessages = useMemo(() => {
    return messages
      .filter((m) => {
        if (selectedAgentFilter === "all") return true;
        return (
          m.from === selectedAgentFilter ||
          m.to === selectedAgentFilter ||
          m.to === "all"
        );
      })
      .slice()
      .reverse();
  }, [messages, selectedAgentFilter]);

  const workflows = useMemo(() => {
    const counts = new Map<string, { total: number; completed: number }>();
    for (const task of tasks) {
      const wfId = task.workflow_id || "wf_default";
      const cur = counts.get(wfId) ?? { total: 0, completed: 0 };
      cur.total += 1;
      if (task.status === "completed") cur.completed += 1;
      counts.set(wfId, cur);
    }
    return Array.from(counts.entries()).map(([workflow_id, stats]) => ({
      workflow_id,
      ...stats,
    }));
  }, [tasks]);

  const filteredTasks = useMemo(() => {
    if (selectedWorkflowFilter === "all") return tasks;
    return tasks.filter((t) => (t.workflow_id || "wf_default") === selectedWorkflowFilter);
  }, [tasks, selectedWorkflowFilter]);

  const agentDisplayName = useCallback(
    (agentId: string) => {
      if (agentId === "all") return "@all";
      if (agentId === "operator") return "operator";
      return agents.find((a) => a.agent_id === agentId)?.display_name ?? agentId;
    },
    [agents],
  );

  // Real steering actions against live daemon
  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = composeBody.trim();
    if (!trimmed) return;

    const base = daemonUrl.replace(/\/+$/, "");
    const senderId =
      composeFrom && composeFrom !== "operator"
        ? composeFrom
        : (agents[0]?.agent_id ?? "");
    if (!senderId) {
      setLastSyncError("Register at least one agent before sending messages.");
      return;
    }
    try {
      const res = await fetch(`${base}/v1/messages`, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          from: senderId,
          to: composeTo || "all",
          repository_id: repositories[0]?.repository_id ?? null,
          task_id: null,
          body: trimmed,
          execute: true,
        }),
      });
      if (res.ok) {
        setComposeBody("");
        setSteeringNotice(`Dispatched live steering directive to ${agentDisplayName(composeTo)}`);
        await fetchLiveState();
      } else {
        setLastSyncError(`Failed to send message (HTTP ${res.status})`);
      }
    } catch {
      setLastSyncError(`Failed to reach daemon at ${base}`);
    }
  };

  const handleAckMessage = async (messageId: string, agentId: string) => {
    const base = daemonUrl.replace(/\/+$/, "");
    try {
      const acker = agentId === "operator" ? (agents[0]?.agent_id ?? "operator") : agentId;
      const res = await fetch(`${base}/v1/messages/${encodeURIComponent(messageId)}/ack`, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ agent_id: acker }),
      });
      if (res.ok) {
        await fetchLiveState();
      }
    } catch {
      setLastSyncError(`Failed to ack message ${messageId}`);
    }
  };

  const handleCycleAgentAccessMode = async (agent: MonitorAgent) => {
    const current = agent.access_mode ?? "default";
    const idx = MODE_ORDER.indexOf(current);
    const nextMode = MODE_ORDER[(idx + 1) % MODE_ORDER.length]!;
    const base = daemonUrl.replace(/\/+$/, "");
    try {
      const res = await fetch(`${base}/v1/agents/${encodeURIComponent(agent.agent_id)}`, {
        method: "PATCH",
        headers: authHeaders(),
        body: JSON.stringify({ access_mode: nextMode }),
      });
      if (res.ok) {
        setSteeringNotice(`Steered ${agent.display_name} → ${nextMode}`);
        await fetchLiveState();
      }
    } catch {
      setLastSyncError(`Failed to steer ${agent.display_name}`);
    }
  };

  const handleGlobalAccessModeChange = useCallback(
    async (nextMode: SiteAccessMode) => {
      if (!daemonReachable || agents.length === 0) return;
      const base = daemonUrl.replace(/\/+$/, "");
      try {
        await Promise.all(
          agents.map((a) =>
            fetch(`${base}/v1/agents/${encodeURIComponent(a.agent_id)}`, {
              method: "PATCH",
              headers: authHeaders(),
              body: JSON.stringify({ access_mode: nextMode }),
            }),
          ),
        );
        setSteeringNotice(`Steered all ${agents.length} agents → ${nextMode}`);
        await fetchLiveState();
      } catch {
        // Ignore transient error
      }
    },
    [daemonReachable, agents, daemonUrl, authHeaders, fetchLiveState],
  );

  const handleToggleAgentDrain = async (agent: MonitorAgent) => {
    const base = daemonUrl.replace(/\/+$/, "");
    try {
      if (agent.status === "draining") {
        await fetch(`${base}/v1/agents/${encodeURIComponent(agent.agent_id)}`, {
          method: "PATCH",
          headers: authHeaders(),
          body: JSON.stringify({ status: "online" }),
        });
        setSteeringNotice(`Resumed ${agent.display_name} → online`);
      } else {
        await fetch(`${base}/v1/agents/${encodeURIComponent(agent.agent_id)}`, {
          method: "PATCH",
          headers: authHeaders(),
          body: JSON.stringify({ status: "draining" }),
        });
        setSteeringNotice(`Draining ${agent.display_name}`);
      }
      await fetchLiveState();
    } catch {
      setLastSyncError(`Failed to toggle status for ${agent.display_name}`);
    }
  };

  const handleRegisterAgent = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newAgentName.trim();
    if (!name) return;
    const base = daemonUrl.replace(/\/+$/, "");
    try {
      const res = await fetch(`${base}/v1/agents`, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          display_name: name,
          runtime: newAgentRuntime.trim() || "claude-code",
          version: "1.0.0",
          capabilities: ["code", "steer", "review"],
          access_mode: "full_access",
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as { agent?: MonitorAgent };
        if (data.agent?.agent_id) {
          await fetch(
            `${base}/v1/agents/${encodeURIComponent(data.agent.agent_id)}/heartbeat`,
            {
              method: "POST",
              headers: authHeaders(),
              body: JSON.stringify({ status: "online", access_mode: "full_access" }),
            },
          );
        }
        setNewAgentName("");
        setSteeringNotice(`Registered live agent ${name}`);
        await fetchLiveState();
      } else {
        setLastSyncError(`Failed to register agent (HTTP ${res.status})`);
      }
    } catch {
      setLastSyncError("Failed to register agent");
    }
  };

  const handleCreateTask = async (e: React.FormEvent) => {
    e.preventDefault();
    const title = newTaskTitle.trim();
    if (!title) return;
    const repoId = repositories[0]?.repository_id;
    if (!repoId) {
      setLastSyncError("Register a repository first (`gitamesh repo register`) before creating tasks.");
      return;
    }
    const base = daemonUrl.replace(/\/+$/, "");
    try {
      const res = await fetch(`${base}/v1/tasks`, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          repository_id: repoId,
          title,
          description: "Created from Gitamesh HUD Control Plane",
          priority: 50,
        }),
      });
      if (res.ok) {
        setNewTaskTitle("");
        setSteeringNotice(`Created task "${title}"`);
        await fetchLiveState();
      }
    } catch {
      setLastSyncError("Failed to create task");
    }
  };

  const handleClaimTask = async (task: MonitorTask) => {
    const targetAgent =
      (selectedAgentFilter !== "all"
        ? agents.find((a) => a.agent_id === selectedAgentFilter)
        : undefined) ??
      agents.find((a) => a.status === "online") ??
      agents[0];
    if (!targetAgent) {
      setLastSyncError("Register an online agent first to claim tasks.");
      return;
    }
    const base = daemonUrl.replace(/\/+$/, "");
    try {
      const res = await fetch(`${base}/v1/tasks/${encodeURIComponent(task.task_id)}/claim`, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          agentId: targetAgent.agent_id,
          workspaceSessionId: `ws_${Date.now()}`,
          requiredResources: [],
        }),
      });
      if (res.ok) {
        setSteeringNotice(`Assigned "${task.title}" → ${targetAgent.display_name}`);
        await fetchLiveState();
      }
    } catch {
      setLastSyncError(`Failed to claim task ${task.task_id}`);
    }
  };

  const handleCancelTask = async (task: MonitorTask) => {
    const base = daemonUrl.replace(/\/+$/, "");
    try {
      const res = await fetch(`${base}/v1/tasks/${encodeURIComponent(task.task_id)}/cancel`, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ reason: "Cancelled by operator from HUD" }),
      });
      if (res.ok) {
        setSteeringNotice(`Cancelled task ${task.task_id}`);
        await fetchLiveState();
      }
    } catch {
      setLastSyncError(`Failed to cancel task ${task.task_id}`);
    }
  };

  const handleApproveTask = async (task: MonitorTask) => {
    const base = daemonUrl.replace(/\/+$/, "");
    try {
      const res = await fetch(`${base}/v1/tasks/${encodeURIComponent(task.task_id)}/approve`, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          approved_by: "operator",
          mode: "complete",
          note: "Approved by operator from HUD",
        }),
      });
      if (res.ok) {
        setSteeringNotice(`Approved and completed task ${task.task_id}`);
        await fetchLiveState();
      }
    } catch {
      setLastSyncError(`Failed to approve task ${task.task_id}`);
    }
  };

  const handleRejectTaskApproval = async (task: MonitorTask) => {
    const base = daemonUrl.replace(/\/+$/, "");
    try {
      const res = await fetch(`${base}/v1/tasks/${encodeURIComponent(task.task_id)}/reject`, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          rejected_by: "operator",
          reason: "Returned for rework by operator from HUD",
          disposition: "rework",
        }),
      });
      if (res.ok) {
        setSteeringNotice(`Returned task ${task.task_id} for rework`);
        await fetchLiveState();
      }
    } catch {
      setLastSyncError(`Failed to reject approval for task ${task.task_id}`);
    }
  };

  const [meshSearchQuery, setMeshSearchQuery] = useState("");
  const [meshSearchHits, setMeshSearchHits] = useState<
    Array<{
      entity_type: string;
      entity_id: string;
      title: string;
      snippet: string;
      score: number;
    }>
  >([]);

  const handleMeshSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = meshSearchQuery.trim();
    if (!q) {
      setMeshSearchHits([]);
      return;
    }
    const base = daemonUrl.replace(/\/+$/, "");
    try {
      const res = await fetch(`${base}/v1/search?q=${encodeURIComponent(q)}&limit=10`, {
        headers: authHeaders(),
        cache: "no-store",
      });
      if (res.ok) {
        const data = (await res.json()) as {
          total_matches?: number;
          hits?: Array<{
            entity_type: string;
            entity_id: string;
            title: string;
            snippet: string;
            score: number;
          }>;
        };
        setMeshSearchHits(data.hits ?? []);
        setSteeringNotice(`Found ${data.total_matches ?? 0} match(es) across mesh`);
      }
    } catch {
      setLastSyncError("Cross-mesh search failed");
    }
  };

  const handleRequeueTask = async (task: MonitorTask) => {
    const base = daemonUrl.replace(/\/+$/, "");
    const forceTerminal = task.status === "cancelled" || task.status === "dead_letter";
    try {
      const res = await fetch(`${base}/v1/tasks/${encodeURIComponent(task.task_id)}/requeue`, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          reason: "Requeued by operator from Web HUD",
          force_terminal: forceTerminal,
        }),
      });
      if (res.ok) {
        setSteeringNotice(`Requeued task ${task.task_id} back to queue`);
        await fetchLiveState();
      }
    } catch {
      setLastSyncError(`Failed to requeue task ${task.task_id}`);
    }
  };

  const handleRetryFailedTasks = async () => {
    const base = daemonUrl.replace(/\/+$/, "");
    try {
      const res = await fetch(`${base}/v1/tasks/retry-failed`, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          ...(selectedWorkflowFilter !== "all" ? { workflow_id: selectedWorkflowFilter } : {}),
          reason: "Bulk retry-failed from Web HUD",
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as { requeued_count?: number };
        setSteeringNotice(`Requeued ${data.requeued_count ?? 0} failed task(s)`);
        await fetchLiveState();
      }
    } catch {
      setLastSyncError("Failed to bulk retry failed tasks");
    }
  };

  const handleAutoAssignTasks = async () => {
    const base = daemonUrl.replace(/\/+$/, "");
    try {
      const res = await fetch(`${base}/v1/tasks/plan-assignments`, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          ...(selectedWorkflowFilter !== "all" ? { workflow_id: selectedWorkflowFilter } : {}),
          dry_run: false,
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as { assignments?: unknown[] };
        setSteeringNotice(
          `Auto-assigned ${data.assignments?.length ?? 0} ready task(s) across online fleet`,
        );
        await fetchLiveState();
      }
    } catch {
      setLastSyncError("Failed to auto-assign tasks");
    }
  };

  const handleRunTask = async (task: MonitorTask) => {
    const base = daemonUrl.replace(/\/+$/, "");
    const preferredAgent =
      selectedAgentFilter !== "all"
        ? selectedAgentFilter
        : (task.owner?.agent_id ?? task.owner_agent_id);
    try {
      const res = await fetch(`${base}/v1/tasks/${encodeURIComponent(task.task_id)}/run`, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          ...(preferredAgent ? { agent_id: preferredAgent } : {}),
          wait: false,
        }),
      });
      if (res.ok) {
        setSteeringNotice(`Executing "${task.title}" on live agent runtime...`);
        await fetchLiveState();
      } else {
        setLastSyncError(`Failed to run task ${task.task_id} (HTTP ${res.status})`);
      }
    } catch {
      setLastSyncError(`Failed to run task ${task.task_id}`);
    }
  };

  const handleAbortAgent = async (agent: MonitorAgent) => {
    const base = daemonUrl.replace(/\/+$/, "");
    try {
      await fetch(`${base}/v1/agents/${encodeURIComponent(agent.agent_id)}/abort`, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ reason: "Aborted from Web Control Plane" }),
      });
      setSteeringNotice(`Aborted execution on ${agent.display_name}`);
      await fetchLiveState();
    } catch {
      setLastSyncError(`Failed to abort ${agent.display_name}`);
    }
  };

  const handleReleaseLock = async (lock: MonitorLock) => {
    const base = daemonUrl.replace(/\/+$/, "");
    try {
      const res = await fetch(`${base}/v1/locks/${encodeURIComponent(lock.lock_id)}/release`, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ agent_id: lock.agent_id }),
      });
      if (res.ok) {
        setSteeringNotice(`Released advisory lock ${lock.lock_id}`);
        await fetchLiveState();
      }
    } catch {
      setLastSyncError(`Failed to release lock ${lock.lock_id}`);
    }
  };

  const handleSweepStaleAgents = async () => {
    const base = daemonUrl.replace(/\/+$/, "");
    try {
      const res = await fetch(`${base}/v1/agents/sweep-stale`, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          stale_threshold_ms: 300_000,
          target_status: "offline",
          release_locks: true,
          expire_leases: true,
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          swept_agent_count?: number;
          released_lock_count?: number;
          expired_attempt_count?: number;
        };
        setSteeringNotice(
          `Swept ${data.swept_agent_count ?? 0} stale agent(s), released ${data.released_lock_count ?? 0} lock(s), expired ${data.expired_attempt_count ?? 0} lease(s)`,
        );
        await fetchLiveState();
      }
    } catch {
      setLastSyncError("Failed to sweep stale agents");
    }
  };

  const handleReconcileWorkflows = async () => {
    const base = daemonUrl.replace(/\/+$/, "");
    try {
      const res = await fetch(`${base}/v1/workflows/reconcile`, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({}),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          evaluated_count?: number;
          changed_count?: number;
        };
        setSteeringNotice(
          `Reconciled ${data.changed_count ?? 0}/${data.evaluated_count ?? 0} workflow(s) against task settlement states`,
        );
        await fetchLiveState();
      }
    } catch {
      setLastSyncError("Failed to reconcile workflows");
    }
  };

  const handleAuditTaskDependencies = async () => {
    const base = daemonUrl.replace(/\/+$/, "");
    try {
      const res = await fetch(`${base}/v1/tasks/audit-dependencies`, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          ...(selectedWorkflowFilter !== "all" ? { workflow_id: selectedWorkflowFilter } : {}),
          auto_repair: true,
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          healthy?: boolean;
          issue_count?: number;
          repaired_count?: number;
        };
        setSteeringNotice(
          data.healthy
            ? "Dependency Audit: HEALTHY (0 cycles, 0 stranded tasks)"
            : `Dependency Audit: ${data.issue_count ?? 0} issue(s) found (${data.repaired_count ?? 0} auto-repaired)`,
        );
        await fetchLiveState();
      }
    } catch {
      setLastSyncError("Failed to audit task dependencies");
    }
  };

  const handleRedriveAllWebhooks = async () => {
    const base = daemonUrl.replace(/\/+$/, "");
    try {
      const res = await fetch(`${base}/v1/webhooks/redrive-all`, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ flush_now: true }),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          total_redriven_deliveries?: number;
          redriven_webhook_count?: number;
        };
        setSteeringNotice(
          `Webhook Redrive: replayed ${data.total_redriven_deliveries ?? 0} delivery(ies) across ${data.redriven_webhook_count ?? 0} webhook(s)`,
        );
        await fetchLiveState();
      }
    } catch {
      setLastSyncError("Failed to redrive webhooks");
    }
  };

  const handleInspectPushgateState = async () => {
    const base = daemonUrl.replace(/\/+$/, "");
    try {
      const res = await fetch(`${base}/v1/pushgate/state`, {
        headers: authHeaders(),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          config?: { mode?: string; topic?: string };
          pending?: unknown[];
          idle_seconds?: number;
          user_away?: boolean;
        };
        const mode = data.config?.mode ?? "smart";
        const pendingCount = Array.isArray(data.pending) ? data.pending.length : 0;
        setSteeringNotice(
          `Pushgate [${mode.toUpperCase()}] · ${pendingCount} pending gate(s) · idle ${data.idle_seconds ?? 0}s (${data.user_away ? "away" : "at-desk"})`,
        );
      }
    } catch {
      setLastSyncError("Failed to inspect Pushgate state");
    }
  };

  const handleInspectRelayMesh = async () => {
    const base = daemonUrl.replace(/\/+$/, "");
    try {
      const res = await fetch(`${base}/v1/relay/state`, {
        headers: authHeaders(),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          config?: { node_id?: string; role?: string };
          counts?: {
            peers_total?: number;
            federated_agents_total?: number;
            federated_tools_total?: number;
            queued_frames?: number;
            federated_memories_total?: number;
            federated_traces_total?: number;
            virtual_ssh_sessions_total?: number;
          };
          ssh_spec?: { ssh_reverse_tunnel_cmd?: string };
        };
        const nodeId = data.config?.node_id ?? "local";
        const role = (data.config?.role ?? "hybrid").toUpperCase();
        const peers = data.counts?.peers_total ?? 0;
        const fedAgents = data.counts?.federated_agents_total ?? 0;
        const fedTools = data.counts?.federated_tools_total ?? 0;
        const fedMemories = data.counts?.federated_memories_total ?? 0;
        const fedTraces = data.counts?.federated_traces_total ?? 0;
        const sshSessions = data.counts?.virtual_ssh_sessions_total ?? 0;
        const queuedFrames = data.counts?.queued_frames ?? 0;
        const sshCmd = data.ssh_spec?.ssh_reverse_tunnel_cmd ?? "";
        setSteeringNotice(
          `Relay [${role}] ${nodeId} · ${peers} peer(s) · ${fedAgents} mesh agent(s) · ${fedTools} tool(s) · ${sshSessions} SSH session(s) · ${fedMemories} mem · ${fedTraces} trace(s) · ${queuedFrames} queued${sshCmd ? ` · ${sshCmd}` : ""}`,
        );
      }
    } catch {
      setLastSyncError("Failed to inspect Cloud Relay mesh state");
    }
  };

  const handleMulticastRuntimeCohort = async (runtime: string) => {
    const base = daemonUrl.replace(/\/+$/, "");
    const senderId =
      composeFrom && composeFrom !== "operator"
        ? composeFrom
        : (agents[0]?.agent_id ?? "");
    if (!senderId) {
      setLastSyncError("Register at least one agent before multicasting.");
      return;
    }
    const text =
      composeBody.trim() || `[HUD Sync] Checking in with online ${runtime} cohort.`;
    try {
      const res = await fetch(`${base}/v1/messages/multicast`, {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          from: senderId,
          runtime,
          repository_id: repositories[0]?.repository_id ?? null,
          body: text,
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          matched_count?: number;
          conversation_id?: string;
        };
        setSteeringNotice(
          `Multicasted to ${data.matched_count ?? 0} online ${runtime} peer(s) (${data.conversation_id ?? "thread"})`,
        );
        if (composeBody.trim()) setComposeBody("");
        await fetchLiveState();
      }
    } catch {
      setLastSyncError(`Failed to multicast to ${runtime} cohort`);
    }
  };

  const handleFetchAuditTrail = async (prefix: string) => {
    setAuditTypePrefix(prefix);
    if (!prefix && selectedWorkflowFilter === "all" && selectedAgentFilter === "all") {
      setAuditTrailEvents(null);
      return;
    }
    const base = daemonUrl.replace(/\/+$/, "");
    const qs = new URLSearchParams({ limit: "60" });
    if (prefix) qs.set("eventTypePrefix", prefix);
    if (selectedWorkflowFilter !== "all") qs.set("workflowId", selectedWorkflowFilter);
    if (selectedAgentFilter !== "all") qs.set("agentId", selectedAgentFilter);
    try {
      const res = await fetch(`${base}/v1/events/audit-trail?${qs.toString()}`, {
        headers: authHeaders(),
      });
      if (res.ok) {
        const data = (await res.json()) as { events?: MonitorEvent[]; total_matched?: number };
        setAuditTrailEvents(data.events ?? []);
        setSteeringNotice(
          `Audit trail matched ${data.total_matched ?? 0} event(s)${prefix ? ` (${prefix}*)` : ""}`,
        );
      }
    } catch {
      setLastSyncError("Failed to query event audit trail");
    }
  };

  const onlineAgentCount = agents.filter(
    (a) => a.status === "online" || a.status === "busy" || a.status === "registered",
  ).length;

  return (
    <div className="w-full">
      {/* Cluely-Style Floating Pill Live Daemon Control Bar */}
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-full border border-white/[0.14] bg-[#10121a]/80 px-4 py-2.5 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.22),0_18px_45px_rgba(0,0,0,0.55)] backdrop-blur-2xl">
        <div className="flex flex-wrap items-center gap-2.5">
          <span
            className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 font-mono text-xs font-semibold ${
              daemonReachable
                ? "border-emerald-400/35 bg-emerald-500/15 text-emerald-200 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.2)]"
                : "border-amber-400/35 bg-amber-500/15 text-amber-200"
            }`}
          >
            <span
              className={`h-2 w-2 rounded-full ${
                daemonReachable ? "bg-emerald-400 animate-pulse" : "bg-amber-400"
              }`}
            />
            {daemonReachable
              ? `DAEMON LIVE · ${onlineAgentCount} online`
              : "DAEMON OFFLINE"}
          </span>

          {steeringNotice && (
            <span className="rounded-full border border-indigo-400/30 bg-indigo-500/15 px-3 py-1 font-mono text-[11px] text-indigo-200">
              ⚡ {steeringNotice}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={daemonUrl}
            onChange={(e) => {
              setDaemonUrl(e.target.value);
              try {
                window.localStorage.setItem("gitamesh_daemon_url", e.target.value);
              } catch {
                // ignore
              }
            }}
            placeholder="http://127.0.0.1:8787"
            aria-label="Daemon URL"
            className="w-44 rounded-full border border-white/[0.14] bg-black/40 px-3 py-1 font-mono text-xs text-slate-100"
          />
          <input
            type="password"
            value={token}
            onChange={(e) => {
              setToken(e.target.value);
              try {
                window.localStorage.setItem("gitamesh_daemon_token", e.target.value);
              } catch {
                // ignore
              }
            }}
            placeholder="Bearer token (gm_...)"
            aria-label="Daemon Bearer Token"
            className="w-44 rounded-full border border-white/[0.14] bg-black/40 px-3 py-1 font-mono text-xs text-slate-100"
          />
          <button
            type="button"
            onClick={() => void fetchLiveState()}
            className="rounded-full border border-white/[0.14] bg-white/[0.06] px-3 py-1 font-mono text-xs text-slate-200 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.18)] transition hover:border-white/25 hover:bg-white/10"
          >
            ↻ Sync
          </button>
        </div>
      </div>

      {lastSyncError && (
        <div className="mb-4 rounded-2xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 font-mono text-xs text-amber-200 backdrop-blur-xl">
          {lastSyncError}
        </div>
      )}

      {/* Cluely-Style Smoked-Glass macOS Desktop Stage */}
      <div className="relative overflow-hidden rounded-[26px] border border-white/[0.14] bg-[#0a0b10]/90 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.22),0_32px_90px_rgba(0,0,0,0.75)] backdrop-blur-2xl">
        {/* Ambient spotlight inside desktop canvas */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-28 left-1/3 h-72 w-96 rounded-full bg-indigo-500/15 blur-[100px]"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-24 right-1/4 h-72 w-96 rounded-full bg-sky-400/10 blur-[100px]"
        />

        {/* macOS Top Translucent Menu Bar */}
        <div className="relative z-10 flex h-9 select-none items-center justify-between border-b border-white/[0.09] bg-white/[0.04] px-4 font-sans text-[13px] text-slate-200 backdrop-blur-2xl">
          <div className="flex items-center gap-4">
            <span className="font-semibold tracking-tight text-white"></span>
            <span className="font-semibold text-white">Gitamesh Control Plane</span>
            <span className="hidden text-slate-400 sm:inline">Agents</span>
            <span className="hidden text-slate-400 sm:inline">Steering</span>
            <span className="hidden text-slate-400 sm:inline">Locks</span>
          </div>

          {/* Right-hand macOS Status Items */}
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setPopoverOpen((o) => !o)}
              aria-expanded={popoverOpen}
              className={`flex items-center gap-2 rounded-full border px-3 py-0.5 font-mono text-xs transition-all ${
                popoverOpen
                  ? "border-white/25 bg-white/[0.14] text-white shadow-[inset_0_1px_0_0_rgba(255,255,255,0.28)]"
                  : "border-white/10 bg-white/[0.05] text-slate-200 hover:bg-white/10"
              }`}
              title="Click to toggle Gitamesh macOS HUD Popover"
            >
              <Mark className="h-3.5 w-3.5 text-sky-300" />
              <span className="flex items-center gap-1.5">
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    daemonReachable ? "bg-emerald-400 animate-pulse" : "bg-amber-400"
                  }`}
                />
                <span>{onlineAgentCount} agents</span>
                <span className="text-slate-500">·</span>
                <span className="text-indigo-300">{messages.length} msgs</span>
              </span>
            </button>
          </div>
        </div>

        {/* Main Workspace + Floating HUD Popover Grid */}
        <div
          className={`relative z-10 grid gap-6 p-6 ${
            compact ? "lg:grid-cols-1" : "lg:grid-cols-12"
          }`}
        >
          {/* Left / Main Column: Real Multi-Agent Mesh & Coordination Steering Cards */}
          {!compact && (
            <div className="flex flex-col gap-5 lg:col-span-7">
              {/* Active Agent Mesh Glass Card */}
              <div className="rounded-2xl border border-white/[0.12] bg-white/[0.035] p-4 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.18)] backdrop-blur-2xl">
                <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="h-2 w-2 rounded-full bg-indigo-400" />
                    <span className="font-mono text-[11px] font-semibold uppercase tracking-wider text-slate-300">
                      Live Agent Mesh · {agents.length}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono text-[11px] text-slate-400">
                      Isolate:
                    </span>
                    <button
                      type="button"
                      onClick={() => setSelectedAgentFilter("all")}
                      className={`rounded-full px-2.5 py-0.5 font-mono text-[11px] transition ${
                        selectedAgentFilter === "all"
                          ? "border border-indigo-400/40 bg-indigo-500/20 text-indigo-200"
                          : "text-slate-400 hover:text-white"
                      }`}
                    >
                      All
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleSweepStaleAgents()}
                      className="rounded-full border border-amber-400/35 bg-amber-500/15 px-2.5 py-0.5 font-mono text-[10.5px] font-semibold text-amber-200 transition hover:bg-amber-500/25"
                      title="Sweep stale agents and reclaim orphaned locks & task leases"
                    >
                      🧹 Sweep Stale
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleReconcileWorkflows()}
                      className="rounded-full border border-emerald-400/35 bg-emerald-500/15 px-2.5 py-0.5 font-mono text-[10.5px] font-semibold text-emerald-200 transition hover:bg-emerald-500/25"
                      title="Reconcile all workflow lifecycle statuses against task settlement states"
                    >
                      🔄 Reconcile
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleMulticastRuntimeCohort("claude-code")}
                      className="rounded-full border border-cyan-400/35 bg-cyan-500/15 px-2.5 py-0.5 font-mono text-[10.5px] font-semibold text-cyan-200 transition hover:bg-cyan-500/25"
                      title="Multicast compose message (or status ping) to all online Claude Code peers"
                    >
                      📣 Ping Claude
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleAuditTaskDependencies()}
                      className="rounded-full border border-violet-400/35 bg-violet-500/15 px-2.5 py-0.5 font-mono text-[10.5px] font-semibold text-violet-200 transition hover:bg-violet-500/25"
                      title="Audit task dependency graphs for cycles and auto-repair stranded blocked tasks"
                    >
                      🩺 Audit Deps
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleRedriveAllWebhooks()}
                      className="rounded-full border border-pink-400/35 bg-pink-500/15 px-2.5 py-0.5 font-mono text-[10.5px] font-semibold text-pink-200 transition hover:bg-pink-500/25"
                      title="Bulk redrive dead-letter deliveries across all outbound webhooks"
                    >
                      🪝 Redrive Hooks
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleInspectPushgateState()}
                      className="rounded-full border border-indigo-400/35 bg-indigo-500/15 px-2.5 py-0.5 font-mono text-[10.5px] font-semibold text-indigo-200 transition hover:bg-indigo-500/25"
                      title="Inspect Pushgate human-in-the-loop lock-screen approval state & smart risk policy"
                    >
                      📲 Pushgate
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleInspectRelayMesh()}
                      className="rounded-full border border-sky-400/35 bg-sky-500/15 px-2.5 py-0.5 font-mono text-[10.5px] font-semibold text-sky-200 transition hover:bg-sky-500/25"
                      title="Inspect Cloud Relay internet agent mesh, federated peers/tools & SSH reverse-tunnel bridge"
                    >
                      🌐 Cloud Relay
                    </button>
                  </div>
                </div>

                {/* Discovered Local CLI Runtimes & Active Executions */}
                {runtimes.length > 0 && (
                  <div className="mb-3 flex flex-wrap items-center gap-1.5 font-mono text-[10.5px]">
                    <span className="text-slate-400">Runtimes:</span>
                    {runtimes.map((rt) => {
                      const isInstalled = rt.installed ?? rt.available ?? false;
                      const execHint =
                        rt.executable_path ?? rt.binary_name ?? rt.binary ?? "Not installed";
                      return (
                        <span
                          key={rt.runtime}
                          title={execHint}
                          className={`rounded-full border px-2 py-0.5 ${
                            isInstalled
                              ? "border-emerald-400/30 bg-emerald-500/10 text-emerald-300"
                              : "border-white/10 bg-white/[0.03] text-slate-500"
                          }`}
                        >
                          {isInstalled ? "✓" : "○"} {rt.runtime}
                        </span>
                      );
                    })}
                  </div>
                )}

                {activeExecutions.length > 0 && (
                  <div className="mb-3 space-y-2">
                    {activeExecutions.map((exec) => (
                      <div
                        key={exec.execution_id}
                        className="flex items-center justify-between gap-2 rounded-xl border border-sky-400/40 bg-indigo-500/15 px-3 py-2 font-mono text-xs"
                      >
                        <div className="min-w-0 truncate">
                          <span className="font-semibold text-sky-300">
                            ⚡ {agentDisplayName(exec.agent_id)} executing (PID {exec.pid ?? "?"})
                          </span>
                          <div className="truncate text-[10.5px] text-slate-300">
                            {exec.command}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            void handleAbortAgent({
                              agent_id: exec.agent_id,
                              display_name: agentDisplayName(exec.agent_id),
                              runtime: "",
                              version: "",
                              capabilities: [],
                              status: "online",
                              last_heartbeat_at: null,
                            })
                          }
                          className="shrink-0 rounded-full border border-rose-400/40 bg-rose-500/20 px-2.5 py-0.5 text-[10px] font-semibold text-rose-200 hover:bg-rose-500/30"
                        >
                          Abort
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                {/* Register New Live Agent Form */}
                <form
                  onSubmit={(e) => void handleRegisterAgent(e)}
                  className="mb-3.5 flex flex-wrap items-center gap-2 rounded-xl border border-white/[0.08] bg-black/30 p-2"
                >
                  <input
                    type="text"
                    value={newAgentName}
                    onChange={(e) => setNewAgentName(e.target.value)}
                    placeholder="Register live agent (e.g. claude-opus)..."
                    className="min-w-[180px] flex-1 bg-transparent px-2 font-mono text-xs text-white placeholder:text-slate-500 focus:outline-none"
                  />
                  <input
                    type="text"
                    value={newAgentRuntime}
                    onChange={(e) => setNewAgentRuntime(e.target.value)}
                    placeholder="runtime"
                    className="w-28 rounded-full border border-white/[0.1] bg-white/[0.04] px-2.5 py-1 font-mono text-[11px] text-slate-200"
                  />
                  <button
                    type="submit"
                    className="rounded-full border border-indigo-400/40 bg-indigo-500/20 px-3 py-1 font-mono text-[11px] font-semibold text-indigo-200 hover:bg-indigo-500/30"
                  >
                    + Register Agent
                  </button>
                </form>

                {agents.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-white/10 bg-black/20 p-6 text-center font-mono text-xs text-slate-400">
                    No agents registered in the live daemon yet. Register one above or run{" "}
                    <code className="text-indigo-300">gitamesh agent register</code>.
                  </div>
                ) : (
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    {agents.map((agent) => {
                      const isSelected = selectedAgentFilter === agent.agent_id;
                      const isBypass = agent.access_mode === "full_access";
                      return (
                        <div
                          key={agent.agent_id}
                          className={`flex flex-col justify-between rounded-xl border p-3.5 text-left transition-all ${
                            isSelected
                              ? "border-indigo-400/60 bg-indigo-500/15 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.22)]"
                              : "border-white/[0.1] bg-white/[0.04] shadow-[inset_0_1px_0_0_rgba(255,255,255,0.12)] hover:border-white/[0.22] hover:bg-white/[0.065]"
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <button
                              type="button"
                              onClick={() =>
                                setSelectedAgentFilter(
                                  isSelected ? "all" : agent.agent_id,
                                )
                              }
                              className="flex items-center gap-2 truncate text-left"
                            >
                              <span
                                className={`h-2 w-2 shrink-0 rounded-full ${
                                  agent.status === "online"
                                    ? "bg-emerald-400"
                                    : agent.status === "draining"
                                      ? "bg-amber-400"
                                      : "bg-zinc-500"
                                }`}
                              />
                              <span className="truncate font-mono text-xs font-semibold text-slate-100">
                                {agent.display_name}
                              </span>
                            </button>
                            <span className="rounded-full border border-white/[0.08] bg-white/[0.05] px-2 py-0.5 font-mono text-[10px] text-slate-300">
                              {agent.runtime}
                            </span>
                          </div>

                          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => void handleCycleAgentAccessMode(agent)}
                                title="Click to steer agent access_mode"
                                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[10px] transition ${
                                  isBypass
                                    ? "border border-[#e07a3c]/40 bg-[#e07a3c]/15 text-[#e07a3c] hover:bg-[#e07a3c]/25"
                                    : "border border-sky-400/30 bg-sky-400/10 text-sky-300 hover:bg-sky-400/20"
                                }`}
                              >
                                {isBypass ? "⚠ Full access" : agent.access_mode ?? "default"} ↻
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleToggleAgentDrain(agent)}
                                className="rounded-full border border-white/10 bg-white/[0.05] px-2 py-0.5 font-mono text-[10px] text-slate-300 hover:border-white/25 hover:text-white"
                              >
                                {agent.status === "draining" ? "Resume" : "Drain"}
                              </button>
                              {agent.metadata?.active_execution && (
                                <button
                                  type="button"
                                  onClick={() => void handleAbortAgent(agent)}
                                  title={agent.metadata.active_execution.command}
                                  className="rounded-full border border-rose-400/40 bg-rose-500/20 px-2 py-0.5 font-mono text-[10px] font-semibold text-rose-200 animate-pulse"
                                >
                                  ⚡ Abort PID {agent.metadata.active_execution.pid ?? ""}
                                </button>
                              )}
                            </div>
                            <span className="font-mono text-[10px] text-slate-400">
                              hb {formatRelativeTime(agent.last_heartbeat_at)}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Active Tasks & Path Locks Steering Card */}
              <div className="rounded-2xl border border-white/[0.12] bg-white/[0.035] p-4 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.18)] backdrop-blur-2xl">
                <div className="mb-3.5 flex items-center justify-between">
                  <span className="font-mono text-[11px] font-semibold uppercase tracking-wider text-slate-300">
                    Task Queue & Advisory Path Locks
                  </span>
                  <span className="rounded-full border border-white/[0.1] bg-white/[0.04] px-2.5 py-0.5 font-mono text-[10.5px] text-sky-300">
                    {locks.length} active locks
                  </span>
                </div>

                {/* Create Real Task Form */}
                <form
                  onSubmit={(e) => void handleCreateTask(e)}
                  className="mb-3.5 flex items-center gap-2 rounded-xl border border-white/[0.08] bg-black/30 p-2"
                >
                  <input
                    type="text"
                    value={newTaskTitle}
                    onChange={(e) => setNewTaskTitle(e.target.value)}
                    placeholder="Dispatch new task to repository queue..."
                    className="flex-1 bg-transparent px-2 font-mono text-xs text-white placeholder:text-slate-500 focus:outline-none"
                  />
                  <button
                    type="submit"
                    className="rounded-full border border-emerald-400/40 bg-emerald-500/20 px-3 py-1 font-mono text-[11px] font-semibold text-emerald-200 hover:bg-emerald-500/30"
                  >
                    + Dispatch Task
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleRetryFailedTasks()}
                    className="rounded-full border border-amber-400/40 bg-amber-500/20 px-3 py-1 font-mono text-[11px] font-semibold text-amber-200 hover:bg-amber-500/30"
                  >
                    ↻ Retry Failed
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleAutoAssignTasks()}
                    className="rounded-full border border-cyan-400/40 bg-cyan-500/20 px-3 py-1 font-mono text-[11px] font-semibold text-cyan-200 hover:bg-cyan-500/30"
                  >
                    ⚡ Auto-Assign
                  </button>
                </form>

                {/* Unified Cross-Mesh Search Bar (/v1/search) */}
                <form
                  onSubmit={(e) => void handleMeshSearch(e)}
                  className="mb-3 flex items-center gap-2 rounded-xl border border-white/[0.07] bg-black/25 px-3 py-1.5"
                >
                  <input
                    type="text"
                    value={meshSearchQuery}
                    onChange={(e) => setMeshSearchQuery(e.target.value)}
                    placeholder="Search across tasks, notes, messages & Catalyst traces..."
                    className="flex-1 bg-transparent font-mono text-[11px] text-white placeholder:text-slate-500 focus:outline-none"
                  />
                  <button
                    type="submit"
                    className="rounded-full border border-sky-400/40 bg-sky-500/20 px-2.5 py-0.5 font-mono text-[10.5px] font-semibold text-sky-200 hover:bg-sky-500/30"
                  >
                    Search
                  </button>
                  {(meshSearchHits.length > 0 || meshSearchQuery) && (
                    <button
                      type="button"
                      onClick={() => {
                        setMeshSearchQuery("");
                        setMeshSearchHits([]);
                      }}
                      className="font-mono text-[10px] text-slate-400 hover:text-slate-200"
                    >
                      Clear
                    </button>
                  )}
                </form>

                {meshSearchHits.length > 0 && (
                  <div className="mb-3 space-y-1.5 rounded-xl border border-sky-400/20 bg-sky-950/20 p-2.5 font-mono text-[11px]">
                    {meshSearchHits.map((hit) => (
                      <div
                        key={`${hit.entity_type}:${hit.entity_id}`}
                        className="flex items-start justify-between gap-2 border-b border-white/[0.05] pb-1 last:border-b-0 last:pb-0"
                      >
                        <div className="min-w-0 flex-1">
                          <span className="mr-2 rounded bg-sky-500/20 px-1.5 py-0.5 text-[9.5px] uppercase text-sky-300">
                            {hit.entity_type}
                          </span>
                          <span className="font-semibold text-slate-100">{hit.title}</span>
                          <div className="truncate text-[10px] text-slate-400">{hit.snippet}</div>
                        </div>
                        <span className="text-[10px] text-slate-400">{hit.score.toFixed(1)}</span>
                      </div>
                    ))}
                  </div>
                )}

                {workflows.length > 0 && (
                  <div className="mb-3 flex flex-wrap items-center gap-1.5 rounded-xl border border-white/[0.07] bg-black/20 px-3 py-2 font-mono text-[11px]">
                    <span className="text-slate-400">Workflows:</span>
                    <button
                      type="button"
                      onClick={() => setSelectedWorkflowFilter("all")}
                      className={`rounded-full border px-2 py-0.5 text-[10px] transition ${
                        selectedWorkflowFilter === "all"
                          ? "border-indigo-400/50 bg-indigo-500/20 text-indigo-200"
                          : "border-white/10 bg-white/[0.04] text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      All ({tasks.length})
                    </button>
                    {workflows.map((wf) => (
                      <button
                        key={wf.workflow_id}
                        type="button"
                        onClick={() =>
                          setSelectedWorkflowFilter(
                            selectedWorkflowFilter === wf.workflow_id ? "all" : wf.workflow_id,
                          )
                        }
                        className={`rounded-full border px-2 py-0.5 text-[10px] transition ${
                          selectedWorkflowFilter === wf.workflow_id
                            ? "border-indigo-400/50 bg-indigo-500/20 text-indigo-200"
                            : "border-white/10 bg-white/[0.04] text-slate-400 hover:text-slate-200"
                        }`}
                      >
                        {wf.workflow_id} ({wf.completed}/{wf.total})
                      </button>
                    ))}
                  </div>
                )}

                {filteredTasks.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-white/10 bg-black/20 p-5 text-center font-mono text-xs text-slate-400">
                    No tasks in queue. Dispatch a task above to coordinate agents.
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {filteredTasks.map((task) => (
                      <div
                        key={task.task_id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/[0.09] bg-white/[0.04] px-3.5 py-2.5 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.12)]"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span
                              className={`rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold uppercase ${
                                task.status === "running" || task.status === "claimed"
                                  ? "bg-sky-500/20 text-sky-300"
                                  : task.status === "completed"
                                    ? "bg-emerald-500/20 text-emerald-300"
                                    : "bg-zinc-500/20 text-zinc-300"
                              }`}
                            >
                              {task.status}
                            </span>
                            <span className="truncate text-xs font-medium text-slate-100">
                              {task.title}
                            </span>
                          </div>
                          <div className="mt-1.5 flex flex-wrap items-center gap-3 font-mono text-[11px] text-slate-400">
                            <span>id: {task.task_id}</span>
                            <span>p{task.priority}</span>
                            {(task.owner?.display_name || task.owner_agent_id) && (
                              <span>
                                holder: {task.owner?.display_name ?? agentDisplayName(task.owner_agent_id!)}
                              </span>
                            )}
                            {task.fencing_token !== undefined && (
                              <span className="rounded-full bg-indigo-500/15 px-2 py-0.5 text-[10px] text-indigo-300">
                                fencing #{task.fencing_token}
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 font-mono text-[10px]">
                          {task.status === "awaiting_approval" ? (
                            <>
                              <button
                                type="button"
                                onClick={() => void handleApproveTask(task)}
                                className="rounded-full border border-emerald-400/40 bg-emerald-500/20 px-2.5 py-1 font-semibold text-emerald-200 hover:bg-emerald-500/30"
                              >
                                ✓ Approve
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleRejectTaskApproval(task)}
                                className="rounded-full border border-amber-400/40 bg-amber-500/20 px-2.5 py-1 text-amber-200 hover:bg-amber-500/30"
                              >
                                ↩ Rework
                              </button>
                            </>
                          ) : (
                            <>
                              {task.status !== "completed" &&
                                task.status !== "cancelled" &&
                                task.status !== "failed" && (
                                  <button
                                    type="button"
                                    onClick={() => void handleRunTask(task)}
                                    className="rounded-full border border-emerald-400/40 bg-emerald-500/20 px-2.5 py-1 font-semibold text-emerald-200 hover:bg-emerald-500/30"
                                  >
                                    ▶ Run
                                  </button>
                                )}
                              {(task.status === "pending" ||
                                task.status === "queued" ||
                                task.status === "blocked") && (
                                <button
                                  type="button"
                                  onClick={() => void handleClaimTask(task)}
                                  className="rounded-full border border-indigo-400/40 bg-indigo-500/20 px-2.5 py-1 text-indigo-200 hover:bg-indigo-500/30"
                                >
                                  Claim
                                </button>
                              )}
                            </>
                          )}
                          {(task.status === "failed" ||
                            task.status === "cancelled" ||
                            task.status === "dead_letter") && (
                            <button
                              type="button"
                              onClick={() => void handleRequeueTask(task)}
                              className="rounded-full border border-amber-400/40 bg-amber-500/20 px-2.5 py-1 font-semibold text-amber-200 hover:bg-amber-500/30"
                            >
                              ↻ Requeue
                            </button>
                          )}
                          {task.status !== "completed" &&
                            task.status !== "cancelled" &&
                            task.status !== "failed" && (
                              <button
                                type="button"
                                onClick={() => void handleCancelTask(task)}
                                className="rounded-full border border-rose-400/30 bg-rose-500/15 px-2.5 py-1 text-rose-200 hover:bg-rose-500/25"
                              >
                                Cancel
                              </button>
                            )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Right Column: Cluely-Style Floating Translucent HUD Popover */}
          <div
            className={`${
              compact ? "mx-auto max-w-md w-full" : "lg:col-span-5"
            }`}
          >
            {popoverOpen ? (
              <div className="relative flex flex-col overflow-hidden rounded-[22px] border border-white/[0.18] bg-[#10121a]/85 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.26),0_28px_70px_rgba(0,0,0,0.8)] backdrop-blur-2xl">
                {/* Floating Pill HUD Header inside Popover */}
                <div className="p-3 pb-2">
                  <div className="flex items-center justify-between rounded-full border border-white/[0.14] bg-white/[0.06] px-3.5 py-2 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.2)]">
                    <div className="flex items-center gap-2.5">
                      <span className="flex h-6 w-6 items-center justify-center rounded-full border border-indigo-400/40 bg-gradient-to-br from-indigo-500/35 to-sky-400/20">
                        <Mark className="h-3.5 w-3.5 text-sky-200" />
                      </span>
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-semibold tracking-tight text-white">
                          Gitamesh HUD
                        </span>
                        <span
                          className={`rounded-full border px-2 py-0.5 font-mono text-[9.5px] font-semibold ${
                            daemonReachable
                              ? "border-emerald-400/30 bg-emerald-500/15 text-emerald-300"
                              : "border-amber-400/30 bg-amber-500/15 text-amber-300"
                          }`}
                        >
                          ● {daemonReachable ? `${onlineAgentCount} LIVE` : "OFFLINE"}
                        </span>
                      </div>
                    </div>
                    <kbd className="rounded-md border border-white/15 bg-white/[0.06] px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                      ⌘⇧G
                    </kbd>
                  </div>
                </div>

                {/* Floating Pill Segmented Tabs */}
                <div className="px-3 pb-2">
                  <div className="grid grid-cols-5 gap-1 rounded-full border border-white/[0.1] bg-black/30 p-1 font-mono text-[10.5px]">
                    {(
                      [
                        ["messages", `Stream (${messages.length})`],
                        ["agents", `Mesh (${agents.length})`],
                        ["tasks", `Tasks (${tasks.length})`],
                        ["events", `Events (${events.length})`],
                        ["traces", `Traces (${traces.length})`],
                      ] as const
                    ).map(([tabKey, label]) => (
                      <button
                        key={tabKey}
                        type="button"
                        onClick={() => setActiveTab(tabKey)}
                        className={`rounded-full py-1.5 text-center transition-all ${
                          activeTab === tabKey
                            ? "bg-white/[0.14] font-semibold text-white shadow-[inset_0_1px_0_0_rgba(255,255,255,0.25)]"
                            : "text-slate-400 hover:text-slate-200"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Tab Body */}
                <div className="h-[340px] overflow-y-auto px-3.5 py-2">
                  {activeTab === "messages" && (
                    <div className="space-y-2.5">
                      {filteredMessages.length === 0 ? (
                        <div className="rounded-2xl border border-dashed border-white/10 bg-black/20 p-6 text-center font-mono text-xs text-slate-400">
                          No steering messages recorded yet. Send a live directive below.
                        </div>
                      ) : (
                        filteredMessages.map((msg) => {
                          const isBroadcast = msg.to === "all";
                          return (
                            <div
                              key={msg.message_id}
                              className="rounded-2xl border border-white/[0.12] bg-white/[0.045] p-3 text-xs shadow-[inset_0_1px_0_0_rgba(255,255,255,0.16)] transition hover:border-white/[0.22] hover:bg-white/[0.065]"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
                                  <span className="font-semibold text-indigo-300">
                                    {agentDisplayName(msg.from)}
                                  </span>
                                  <span className="text-slate-500">→</span>
                                  <span
                                    className={`rounded-full border px-2 py-0.5 text-[10px] ${
                                      isBroadcast
                                        ? "border-[#e07a3c]/35 bg-[#e07a3c]/15 text-[#e07a3c]"
                                        : "border-white/10 bg-white/[0.07] text-slate-200"
                                    }`}
                                  >
                                    {agentDisplayName(msg.to)}
                                  </span>
                                </div>
                                <span className="font-mono text-[10px] text-slate-400">
                                  {formatRelativeTime(msg.created_at)}
                                </span>
                              </div>

                              <p className="mt-2 leading-relaxed text-slate-100">
                                {msg.body}
                              </p>

                              <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-white/[0.06] pt-2 font-mono text-[10px] text-slate-400">
                                <div className="flex items-center gap-2">
                                  {msg.task_id && (
                                    <span className="rounded-full border border-white/[0.08] bg-white/[0.04] px-2 py-0.5 text-slate-300">
                                      {msg.task_id}
                                    </span>
                                  )}
                                  <span>
                                    ✓ acked · {msg.acked_by.length}
                                  </span>
                                </div>
                                <button
                                  type="button"
                                  onClick={() =>
                                    void handleAckMessage(
                                      msg.message_id,
                                      composeFrom,
                                    )
                                  }
                                  className="rounded-full border border-white/[0.14] bg-white/[0.05] px-2.5 py-0.5 text-[10px] text-slate-200 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.15)] hover:border-emerald-400/50 hover:text-emerald-300"
                                >
                                  Ack
                                </button>
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>
                  )}

                  {activeTab === "agents" && (
                    <div className="space-y-2">
                      {agents.map((agent) => (
                        <div
                          key={agent.agent_id}
                          className="rounded-2xl border border-white/[0.12] bg-white/[0.045] p-3 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.16)]"
                        >
                          <div className="flex items-center justify-between">
                            <span className="font-mono text-xs font-semibold text-white">
                              {agent.display_name}
                            </span>
                            <button
                              type="button"
                              onClick={() => void handleCycleAgentAccessMode(agent)}
                              className={`rounded-full px-2.5 py-0.5 font-mono text-[10px] ${
                                agent.access_mode === "full_access"
                                  ? "border border-[#e07a3c]/35 bg-[#e07a3c]/15 text-[#e07a3c]"
                                  : "border border-sky-400/30 bg-sky-400/10 text-sky-300"
                              }`}
                            >
                              {agent.access_mode ?? "default"} ↻
                            </button>
                          </div>
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            {agent.capabilities.map((cap) => (
                              <span
                                key={cap}
                                className="rounded-full border border-white/[0.08] bg-white/[0.04] px-2 py-0.5 font-mono text-[10px] text-slate-300"
                              >
                                {cap}
                              </span>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {activeTab === "tasks" && (
                    <div className="space-y-2.5">
                      {tasks.length === 0 ? (
                        <div className="rounded-2xl border border-dashed border-white/10 bg-black/20 p-4 text-center font-mono text-xs text-slate-400">
                          No tasks in queue.
                        </div>
                      ) : (
                        tasks.map((task) => (
                          <div
                            key={task.task_id}
                            className="rounded-2xl border border-white/[0.12] bg-white/[0.045] p-3 font-mono text-xs shadow-[inset_0_1px_0_0_rgba(255,255,255,0.16)]"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span
                                className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${
                                  task.status === "running" || task.status === "claimed"
                                    ? "bg-sky-500/20 text-sky-300"
                                    : task.status === "awaiting_approval"
                                      ? "bg-amber-500/20 text-amber-300"
                                      : task.status === "completed"
                                        ? "bg-emerald-500/20 text-emerald-300"
                                        : "bg-zinc-500/20 text-zinc-300"
                                }`}
                              >
                                {task.status}
                              </span>
                              <div className="flex items-center gap-1">
                                {task.status === "awaiting_approval" ? (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => void handleApproveTask(task)}
                                      className="rounded-full border border-emerald-400/40 bg-emerald-500/20 px-2 py-0.5 text-[10px] font-semibold text-emerald-200 hover:bg-emerald-500/30"
                                    >
                                      ✓ Approve
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => void handleRejectTaskApproval(task)}
                                      className="rounded-full border border-amber-400/40 bg-amber-500/20 px-2 py-0.5 text-[10px] text-amber-200 hover:bg-amber-500/30"
                                    >
                                      ↩ Rework
                                    </button>
                                  </>
                                ) : (
                                  <>
                                    {task.status !== "completed" &&
                                      task.status !== "cancelled" &&
                                      task.status !== "failed" && (
                                        <button
                                          type="button"
                                          onClick={() => void handleRunTask(task)}
                                          className="rounded-full border border-emerald-400/40 bg-emerald-500/20 px-2 py-0.5 text-[10px] font-semibold text-emerald-200 hover:bg-emerald-500/30"
                                        >
                                          ▶ Run
                                        </button>
                                      )}
                                    {(task.status === "pending" ||
                                      task.status === "queued" ||
                                      task.status === "blocked") && (
                                      <button
                                        type="button"
                                        onClick={() => void handleClaimTask(task)}
                                        className="rounded-full border border-indigo-400/40 bg-indigo-500/20 px-2 py-0.5 text-[10px] text-indigo-200 hover:bg-indigo-500/30"
                                      >
                                        Claim
                                      </button>
                                    )}
                                  </>
                                )}
                                {task.status !== "completed" &&
                                  task.status !== "cancelled" &&
                                  task.status !== "failed" && (
                                    <button
                                      type="button"
                                      onClick={() => void handleCancelTask(task)}
                                      className="rounded-full border border-rose-400/30 bg-rose-500/15 px-2 py-0.5 text-[10px] text-rose-200 hover:bg-rose-500/25"
                                    >
                                      Cancel
                                    </button>
                                  )}
                              </div>
                            </div>
                            <p className="mt-1.5 font-sans text-xs text-slate-100">
                              {task.title}
                            </p>
                            <div className="mt-1 flex items-center gap-2 text-[10px] text-slate-400">
                              <span>{task.task_id}</span>
                              <span>· p{task.priority}</span>
                            </div>
                          </div>
                        ))
                      )}

                      {locks.length > 0 && (
                        <div className="pt-2">
                          <div className="mb-1.5 font-mono text-[10px] uppercase tracking-wider text-slate-400">
                            Advisory Path Locks ({locks.length})
                          </div>
                          <div className="space-y-2">
                            {locks.map((lock) => (
                              <div
                                key={lock.lock_id}
                                className="rounded-2xl border border-white/[0.12] bg-white/[0.045] p-3 font-mono text-xs shadow-[inset_0_1px_0_0_rgba(255,255,255,0.16)]"
                              >
                                <div className="flex items-center justify-between text-[11px]">
                                  <span className="text-sky-300">
                                    {agentDisplayName(lock.agent_id)}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => void handleReleaseLock(lock)}
                                    className="rounded-full border border-rose-400/30 bg-rose-500/15 px-2 py-0.5 text-[10px] text-rose-200 hover:bg-rose-500/25"
                                  >
                                    Release Lock
                                  </button>
                                </div>
                                <div className="mt-2 space-y-1">
                                  {lock.paths.map((p) => (
                                    <div
                                      key={p}
                                      className="rounded-lg border border-white/[0.06] bg-black/30 px-2.5 py-1 text-[11px] text-sky-200"
                                    >
                                      🔒 {p}
                                    </div>
                                  ))}
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {activeTab === "events" && (
                    <div className="space-y-2 font-mono text-[11px]">
                      <div className="flex flex-wrap items-center gap-1.5 pb-1">
                        {[
                          { label: "All", prefix: "" },
                          { label: "task.*", prefix: "task." },
                          { label: "attempt.*", prefix: "attempt." },
                          { label: "lock.*", prefix: "lock." },
                          { label: "agent.*", prefix: "agent." },
                          { label: "workflow.*", prefix: "workflow." },
                        ].map((opt) => (
                          <button
                            key={opt.label}
                            type="button"
                            onClick={() => void handleFetchAuditTrail(opt.prefix)}
                            className={`rounded-full border px-2 py-0.5 text-[10px] transition ${
                              auditTypePrefix === opt.prefix
                                ? "border-sky-400/45 bg-sky-500/20 text-sky-200"
                                : "border-white/10 bg-white/[0.04] text-slate-400 hover:text-white"
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                      {(auditTrailEvents ?? events)
                        .slice()
                        .reverse()
                        .map((ev) => (
                          <div
                            key={ev.event_id}
                            className="flex items-center justify-between rounded-xl border border-white/[0.08] bg-white/[0.04] px-3 py-1.5"
                          >
                            <div className="truncate">
                              <span className="text-slate-500">
                                #{ev.cursor}{" "}
                              </span>
                              <span className="text-indigo-300">{ev.event_type}</span>
                              {ev.entity_type && ev.entity_id && (
                                <span className="text-slate-300">
                                  {" "}
                                  · {ev.entity_type}:{ev.entity_id}
                                </span>
                              )}
                              {ev.task_id && (
                                <span className="text-slate-300">
                                  {" "}
                                  · {ev.task_id}
                                </span>
                              )}
                              {ev.agent_id && (
                                <span className="text-slate-300">
                                  {" "}
                                  · {agentDisplayName(ev.agent_id)}
                                </span>
                              )}
                            </div>
                            <span className="shrink-0 text-[10px] text-slate-400">
                              {formatRelativeTime(ev.occurred_at)}
                            </span>
                          </div>
                        ))}
                    </div>
                  )}

                  {activeTab === "traces" && (
                    <div className="space-y-2 font-mono text-[11px]">
                      {(analyticsSummary || analyticsPatterns || schemaStatus) && (
                        <div className="rounded-2xl border border-indigo-400/25 bg-indigo-500/10 p-3">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[10px] font-bold uppercase tracking-wider text-indigo-200">
                              Mesh Graph &amp; Bottlenecks
                            </span>
                            {schemaStatus && (
                              <span className="rounded-full border border-sky-400/30 bg-sky-500/15 px-2 py-0.5 text-[9.5px] font-semibold text-sky-200">
                                schema v{schemaStatus.applied_version}/{schemaStatus.current_version}
                              </span>
                            )}
                          </div>
                          <div className="mt-2 grid grid-cols-3 gap-2 text-[10px] text-slate-300">
                            <div className="rounded-xl bg-black/25 px-2 py-1.5">
                              <div className="text-slate-400">Messages</div>
                              <div className="font-semibold text-white">
                                {analyticsSummary?.coverage?.total_messages_evaluated ?? messages.length}
                              </div>
                            </div>
                            <div className="rounded-xl bg-black/25 px-2 py-1.5">
                              <div className="text-slate-400">Ack p50 / p95</div>
                              <div className="font-semibold text-white">
                                {analyticsSummary?.ack_latency?.median_ms != null
                                  ? `${Math.round(analyticsSummary.ack_latency.median_ms)}ms`
                                  : "—"}
                                {" / "}
                                {analyticsSummary?.ack_latency?.p95_ms != null
                                  ? `${Math.round(analyticsSummary.ack_latency.p95_ms)}ms`
                                  : "—"}
                              </div>
                            </div>
                            <div className="rounded-xl bg-black/25 px-2 py-1.5">
                              <div className="text-slate-400">Handoff Loops</div>
                              <div className="font-semibold text-white">
                                {analyticsPatterns?.temporal_handoff_loops?.loops.length ?? 0}
                              </div>
                            </div>
                          </div>
                          {analyticsPatterns?.bottlenecks?.agents &&
                            analyticsPatterns.bottlenecks.agents.length > 0 && (
                              <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[10px]">
                                <span className="text-slate-400">Top hubs:</span>
                                {analyticsPatterns.bottlenecks.agents.slice(0, 3).map((b) => (
                                  <span
                                    key={b.agent_id}
                                    className={`rounded-full px-2 py-0.5 ${
                                      b.is_empirical_bottleneck
                                        ? "bg-amber-500/20 text-amber-200"
                                        : "bg-white/10 text-slate-200"
                                    }`}
                                  >
                                    {agentDisplayName(b.agent_id)} (bc={b.betweenness_centrality.toFixed(2)})
                                  </span>
                                ))}
                              </div>
                            )}
                        </div>
                      )}
                      {experiments.map((exp) => (
                        <div
                          key={exp.experiment_id}
                          className="flex items-center justify-between rounded-xl border border-emerald-400/25 bg-emerald-500/10 px-3 py-2"
                        >
                          <span className="truncate font-semibold text-emerald-200">
                            ⚗ {exp.name}
                          </span>
                          <span className="shrink-0 text-[10px] font-bold text-emerald-300">
                            {exp.summary
                              ? `${Math.round(exp.summary.pass_rate * 100)}% (${exp.summary.passed_items}/${exp.summary.total_items})`
                              : exp.status}
                          </span>
                        </div>
                      ))}
                      {traces.length === 0 ? (
                        <div className="rounded-2xl border border-dashed border-white/10 bg-black/20 p-5 text-center text-xs text-slate-400">
                          No Catalyst traces recorded yet. Execute an agent prompt or task to stream live traces.
                        </div>
                      ) : (
                        traces.map((tr) => (
                          <div
                            key={tr.trace_id}
                            className="rounded-2xl border border-white/[0.12] bg-white/[0.045] p-3"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span
                                className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${
                                  tr.status === "completed"
                                    ? "bg-emerald-500/20 text-emerald-300"
                                    : tr.status === "failed"
                                      ? "bg-rose-500/20 text-rose-300"
                                      : "bg-sky-500/20 text-sky-300"
                                }`}
                              >
                                {tr.status}
                              </span>
                              <span className="text-[10px] text-slate-400">
                                {tr.duration_ms != null ? `${Math.round(tr.duration_ms)}ms · ` : ""}
                                {formatRelativeTime(tr.started_at)}
                              </span>
                            </div>
                            <p className="mt-1.5 truncate font-sans text-xs text-slate-100">
                              {tr.name}
                            </p>
                            <div className="mt-1 flex flex-wrap items-center gap-2 text-[10px] text-slate-400">
                              <span>{tr.trace_id}</span>
                              {tr.runtime && <span className="text-sky-300">· {tr.runtime}</span>}
                              {tr.agent_id && <span>· {agentDisplayName(tr.agent_id)}</span>}
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </div>

                {/* Floating Pill Composer inside HUD Popover */}
                <form
                  onSubmit={(e) => void handleSendMessage(e)}
                  className="border-t border-white/[0.08] bg-white/[0.02] p-3"
                >
                  <div className="mb-2 flex items-center gap-1.5 font-mono text-[11px]">
                    <select
                      value={composeFrom}
                      onChange={(e) => setComposeFrom(e.target.value)}
                      aria-label="Sender agent"
                      className="rounded-full border border-white/[0.12] bg-black/40 px-2.5 py-1 text-slate-200"
                    >
                      <option value="operator">from: operator</option>
                      {agents.map((a) => (
                        <option key={a.agent_id} value={a.agent_id}>
                          from: {a.display_name}
                        </option>
                      ))}
                    </select>
                    <span className="text-slate-500">→</span>
                    <select
                      value={composeTo}
                      onChange={(e) => setComposeTo(e.target.value)}
                      aria-label="Recipient agent"
                      className="rounded-full border border-white/[0.12] bg-black/40 px-2.5 py-1 text-slate-200"
                    >
                      <option value="all">to: @all (broadcast)</option>
                      {agents.map((a) => (
                        <option key={a.agent_id} value={a.agent_id}>
                          to: {a.display_name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="flex items-center gap-2 rounded-full border border-white/[0.14] bg-black/40 py-1 pl-3.5 pr-1.5 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.16)]">
                    <input
                      type="text"
                      value={composeBody}
                      onChange={(e) => setComposeBody(e.target.value)}
                      placeholder="Steer or broadcast to live agent mesh..."
                      className="flex-1 bg-transparent text-xs text-white placeholder:text-slate-500 focus:outline-none"
                    />
                    <button
                      type="submit"
                      className="rounded-full bg-gradient-to-r from-indigo-500 to-violet-500 px-3.5 py-1 font-mono text-xs font-semibold text-white shadow-[inset_0_1px_0_0_rgba(255,255,255,0.3)] transition-opacity hover:opacity-90"
                    >
                      Steer ↵
                    </button>
                  </div>
                </form>

                {/* Full access (Shift+Tab) Mode Toggle Toast inside Popover Footer */}
                <AccessModeToast
                  initialMode="full_access"
                  onModeChange={(nextMode) => void handleGlobalAccessModeChange(nextMode)}
                />
              </div>
            ) : (
              <div className="flex h-full min-h-[260px] flex-col items-center justify-center rounded-2xl border border-dashed border-white/15 bg-white/[0.02] p-6 text-center backdrop-blur-xl">
                <p className="font-mono text-xs text-slate-400">
                  HUD overlay hidden. Click the{" "}
                  <span className="text-sky-300">Gitamesh status pill</span> in
                  the top-right macOS menu bar to reopen.
                </p>
                <button
                  type="button"
                  onClick={() => setPopoverOpen(true)}
                  className="mt-3 rounded-full border border-indigo-400/40 bg-indigo-500/20 px-4 py-1.5 font-mono text-xs text-indigo-200 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.2)]"
                >
                  Open HUD Popover
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
