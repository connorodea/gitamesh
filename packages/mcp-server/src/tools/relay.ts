import { z } from "zod";
import type { DaemonClient } from "../internal-client.js";

function failFromDaemon(
  res: Extract<Awaited<ReturnType<DaemonClient["getRelayState"]>>, { ok: false }>,
) {
  if (res.unreachable) {
    return {
      ok: false,
      error: "daemon_unreachable",
      detail: res.detail,
    };
  }
  return {
    ok: false,
    error: "daemon_error",
    status: res.status,
    problem: res.problem,
  };
}

export const RelayStatusInputSchema = z.object({
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
  frameLimit: z
    .number()
    .int()
    .min(1)
    .max(200)
    .optional()
    .describe("Maximum recent relay frames to include (default 50)."),
});

export async function handleRelayStatus(
  input: z.infer<typeof RelayStatusInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.getRelayState({
    ...(input.namespaceId ? { namespaceId: input.namespaceId } : {}),
    ...(input.frameLimit !== undefined ? { frameLimit: input.frameLimit } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayConfigureInputSchema = z.object({
  nodeId: z.string().min(1).optional().describe("Mesh node ID (e.g. node_cloud_us)."),
  displayName: z.string().min(1).optional().describe("Human-friendly relay node display name."),
  role: z.enum(["hub", "edge", "hybrid"]).optional().describe("Relay role: hub, edge, or hybrid."),
  region: z.string().min(1).optional().describe("Cloud region or edge location."),
  publicUrl: z.string().nullable().optional().describe("Public HTTPS URL of this relay hub."),
  hubUrl: z.string().nullable().optional().describe("Upstream Cloud Relay Hub URL for edge nodes."),
  sharedSecret: z.string().min(1).optional().describe("Shared HMAC-SHA256 signing secret."),
  rotateSecret: z.boolean().optional().describe("Rotate shared HMAC-SHA256 secret."),
  sshHost: z.string().nullable().optional().describe("SSH relay bastion hostname."),
  sshPort: z.number().int().min(1).max(65535).optional().describe("SSH relay port."),
  sshUser: z.string().min(1).optional().describe("SSH relay username."),
  remoteForwardPort: z
    .number()
    .int()
    .min(1)
    .max(65535)
    .optional()
    .describe("SSH reverse-tunnel remote forward port (-R)."),
});

export async function handleRelayConfigure(
  input: z.infer<typeof RelayConfigureInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.configureRelay({
    ...(input.nodeId ? { node_id: input.nodeId } : {}),
    ...(input.displayName ? { display_name: input.displayName } : {}),
    ...(input.role ? { role: input.role } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.publicUrl !== undefined ? { public_url: input.publicUrl } : {}),
    ...(input.hubUrl !== undefined ? { hub_url: input.hubUrl } : {}),
    ...(input.sharedSecret ? { shared_secret: input.sharedSecret } : {}),
    ...(input.rotateSecret !== undefined ? { rotate_secret: input.rotateSecret } : {}),
    ...(input.sshHost !== undefined ? { ssh_host: input.sshHost } : {}),
    ...(input.sshPort !== undefined ? { ssh_port: input.sshPort } : {}),
    ...(input.sshUser ? { ssh_user: input.sshUser } : {}),
    ...(input.remoteForwardPort !== undefined
      ? { remote_forward_port: input.remoteForwardPort }
      : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayPeerInputSchema = z.object({
  operation: z
    .enum(["upsert", "remove", "heartbeat"])
    .default("upsert")
    .describe("Operation: upsert, remove, or heartbeat."),
  nodeId: z.string().min(1).describe("Peer mesh node ID."),
  displayName: z.string().min(1).optional().describe("Peer display name."),
  role: z.enum(["hub", "edge", "hybrid"]).optional().describe("Peer role."),
  region: z.string().min(1).optional().describe("Peer region."),
  endpointUrl: z
    .string()
    .nullable()
    .optional()
    .describe("Peer HTTPS endpoint URL (omit for reverse-tunnel NAT edge nodes)."),
  transport: z
    .enum(["direct-https", "reverse-tunnel", "ssh-tunnel", "auto"])
    .optional()
    .describe("Peer transport mode."),
  sshHost: z.string().nullable().optional().describe("Optional SSH hostname for peer."),
  sshPort: z.number().int().min(1).max(65535).optional().describe("Optional SSH port for peer."),
  sshUser: z.string().min(1).optional().describe("Optional SSH user for peer."),
  sharedSecret: z.string().nullable().optional().describe("Shared HMAC-SHA256 secret for peer."),
  agents: z
    .array(
      z.object({
        agent_id: z.string().min(1),
        display_name: z.string().optional(),
        runtime: z.string().optional(),
        status: z.string().optional(),
        capabilities: z.array(z.string()).optional(),
      }),
    )
    .optional()
    .describe("Agents advertised on this peer node."),
  tools: z
    .array(
      z.object({
        name: z.string().min(1),
        description: z.string().optional(),
        agent_id: z.string().nullable().optional(),
        input_schema: z.record(z.string(), z.unknown()).optional(),
      }),
    )
    .optional()
    .describe("MCP/mesh tools advertised on this peer node."),
});

export async function handleRelayPeer(
  input: z.infer<typeof RelayPeerInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.manageRelayPeers({
    operation: input.operation,
    node_id: input.nodeId,
    ...(input.displayName ? { display_name: input.displayName } : {}),
    ...(input.role ? { role: input.role } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.endpointUrl !== undefined ? { endpoint_url: input.endpointUrl } : {}),
    ...(input.transport ? { transport: input.transport } : {}),
    ...(input.sshHost !== undefined ? { ssh_host: input.sshHost } : {}),
    ...(input.sshPort !== undefined ? { ssh_port: input.sshPort } : {}),
    ...(input.sshUser ? { ssh_user: input.sshUser } : {}),
    ...(input.sharedSecret !== undefined ? { shared_secret: input.sharedSecret } : {}),
    ...(input.agents ? { agents: input.agents } : {}),
    ...(input.tools ? { tools: input.tools } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayRpcInputSchema = z.object({
  targetNodeId: z
    .string()
    .optional()
    .describe("Target node ID or mesh://<node>/<agent> URI."),
  targetAgent: z
    .string()
    .optional()
    .describe("Target agent ID or mesh://<node>/<agent> URI."),
  method: z
    .enum([
      "agent.message",
      "agent.steer",
      "agent.exec",
      "tool.call",
      "mcp.call",
      "task.dispatch",
      "ping",
    ])
    .describe("Universal Cross-Mesh RPC method."),
  toolName: z
    .string()
    .optional()
    .describe("Remote tool name when method is tool.call or mcp.call."),
  params: z
    .record(z.string(), z.unknown())
    .optional()
    .describe("Structured RPC / tool parameters."),
  waitMs: z
    .number()
    .int()
    .min(0)
    .max(120000)
    .optional()
    .describe("Optional bounded long-poll wait in ms for reverse-tunnel response."),
});

export async function handleRelayRpc(
  input: z.infer<typeof RelayRpcInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.invokeRelayRpc({
    ...(input.targetNodeId ? { target_node_id: input.targetNodeId } : {}),
    ...(input.targetAgent ? { target_agent: input.targetAgent } : {}),
    method: input.method,
    ...(input.toolName ? { tool_name: input.toolName } : {}),
    params: input.params ?? {},
    ...(input.waitMs !== undefined ? { wait_ms: input.waitMs } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayPollInputSchema = z.object({
  nodeId: z.string().min(1).describe("Edge node ID polling its reverse-tunnel mailbox."),
  limit: z.number().int().min(1).max(100).optional().describe("Max frames to dequeue."),
  waitMs: z
    .number()
    .int()
    .min(0)
    .max(120000)
    .optional()
    .describe("Optional bounded long-poll wait in ms."),
});

export async function handleRelayPoll(
  input: z.infer<typeof RelayPollInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.pollRelayTunnel({
    node_id: input.nodeId,
    ...(input.limit !== undefined ? { limit: input.limit } : {}),
    ...(input.waitMs !== undefined ? { wait_ms: input.waitMs } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayRespondInputSchema = z.object({
  frameId: z.string().min(1).describe("Relay frame ID (rf_...)."),
  respondedByNode: z.string().min(1).describe("Edge node ID submitting the response."),
  respondedByAgent: z.string().optional().describe("Agent ID submitting the response."),
  ok: z.boolean().default(true).describe("Whether the RPC succeeded."),
  result: z
    .record(z.string(), z.unknown())
    .optional()
    .describe("Structured RPC response payload."),
  error: z.string().optional().describe("Error detail when ok=false."),
  signature: z.string().optional().describe("Optional 32-char HMAC-SHA256 frame signature."),
});

export async function handleRelayRespond(
  input: z.infer<typeof RelayRespondInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.respondRelayTunnel({
    frame_id: input.frameId,
    ok: input.ok,
    ...(input.result !== undefined ? { result: input.result } : {}),
    ...(input.error !== undefined ? { error: input.error } : {}),
    responded_by_node: input.respondedByNode,
    ...(input.respondedByAgent !== undefined
      ? { responded_by_agent: input.respondedByAgent }
      : {}),
    ...(input.signature !== undefined ? { signature: input.signature } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelaySshInputSchema = z.object({
  targetAgent: z
    .string()
    .optional()
    .describe("Optional mesh://<node>/<agent> target."),
  nodeId: z.string().optional().describe("Optional target node ID."),
  includeDeployManifests: z
    .boolean()
    .optional()
    .describe("When true, also returns Cloudflare Worker + Durable Object, Docker, and Fly.io Cloud Relay manifests."),
});

export async function handleRelaySsh(
  input: z.infer<typeof RelaySshInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const sshRes = await client.getRelaySshSpec({
    ...(input.nodeId ? { node_id: input.nodeId } : {}),
    ...(input.targetAgent ? { target_agent: input.targetAgent } : {}),
  });
  if (!sshRes.ok) return failFromDaemon(sshRes);
  if (input.includeDeployManifests) {
    const manRes = await client.getRelayDeployManifest();
    if (!manRes.ok) return failFromDaemon(manRes);
    return {
      ok: true,
      ...sshRes.data,
      deploy_manifests: manRes.data,
    };
  }
  return { ok: true, ...sshRes.data };
}

export const RelaySyncInputSchema = z.object({
  peer: z
    .object({
      node_id: z.string().min(1),
      display_name: z.string().optional(),
      role: z.enum(["hub", "edge", "hybrid"]).optional(),
      region: z.string().optional(),
      endpoint_url: z.string().nullable().optional(),
      transport: z
        .enum(["websocket", "ssh-reverse-tunnel", "reverse-tunnel", "direct-https"])
        .optional(),
      ssh_host: z.string().nullable().optional(),
      ssh_port: z.number().int().optional(),
      ssh_user: z.string().optional(),
      status: z.enum(["online", "tunnel_active", "unreachable", "offline"]).optional(),
      capabilities: z.array(z.string()).optional(),
      agents: z
        .array(
          z.object({
            agent_id: z.string().min(1),
            display_name: z.string().optional(),
            runtime: z.string().optional(),
            status: z.string().optional(),
            capabilities: z.array(z.string()).optional(),
          }),
        )
        .optional(),
      tools: z
        .array(
          z.object({
            name: z.string().min(1),
            description: z.string().optional(),
            agent_id: z.string().nullable().optional(),
            input_schema: z.record(z.string(), z.unknown()).optional(),
          }),
        )
        .optional(),
    })
    .optional()
    .describe("Optional peer relay node descriptor to upsert during federation sync."),
  memories: z
    .array(
      z.object({
        memory_id: z.string().optional(),
        key: z.string().min(1),
        content: z.string(),
        tags: z.array(z.string()).optional(),
        source_node_id: z.string().optional(),
        source_agent: z.string().nullable().optional(),
        updated_at: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional federated LoopMem memory records to ingest."),
});

export async function handleRelaySync(
  input: z.infer<typeof RelaySyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelayFederation({
    ...(input.peer ? { peer: input.peer } : {}),
    ...(input.memories ? { memories: input.memories } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayExecInputSchema = z.object({
  targetAgent: z
    .string()
    .optional()
    .describe("Target mesh://<node>/<agent> URI or agent ID."),
  targetNodeId: z
    .string()
    .optional()
    .describe("Target mesh node ID."),
  command: z
    .string()
    .min(1)
    .describe(
      "Virtual SSH command to run on the target mesh node/agent (status, digest, tasks, locks, memories, msg <text>, steer <instruction>, call <tool> [json], or remote command).",
    ),
  sessionId: z
    .string()
    .optional()
    .describe("Optional virtual SSH session ID."),
  operator: z
    .string()
    .optional()
    .describe("Caller agent or operator identifier."),
  requirePushgateApproval: z
    .boolean()
    .optional()
    .describe("When true, gates execution behind a Pushgate human approval request."),
});

export async function handleRelayExec(
  input: z.infer<typeof RelayExecInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.execRelayCommand({
    ...(input.sessionId ? { session_id: input.sessionId } : {}),
    ...(input.targetNodeId ? { target_node_id: input.targetNodeId } : {}),
    ...(input.targetAgent ? { target_agent: input.targetAgent } : {}),
    command: input.command,
    ...(input.operator ? { operator: input.operator } : {}),
    ...(input.requirePushgateApproval !== undefined
      ? { require_pushgate_approval: input.requirePushgateApproval }
      : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayTracesSyncInputSchema = z.object({
  sourceNodeId: z
    .string()
    .optional()
    .describe("Optional source node ID override."),
  includeLocalCatalystTraces: z
    .boolean()
    .optional()
    .describe("When true, harvests local Catalyst traces into the federated Relay trace store."),
  ingestIntoCatalyst: z
    .boolean()
    .optional()
    .describe("When true (default), ingests federated traces into the local Catalyst trace store."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe("Maximum local Catalyst traces to harvest."),
  traces: z
    .array(
      z.object({
        trace_id: z.string().min(1),
        name: z.string().optional(),
        status: z.enum(["running", "completed", "failed", "aborted"]).optional(),
        source_node_id: z.string().optional(),
        source_agent: z.string().nullable().optional(),
        repository_id: z.string().nullable().optional(),
        task_id: z.string().nullable().optional(),
        total_tokens: z.number().nonnegative().optional(),
        total_cost_usd: z.number().nonnegative().optional(),
        duration_ms: z.number().nonnegative().optional(),
        eval_score: z.number().nullable().optional(),
        span_count: z.number().int().nonnegative().optional(),
        started_at: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit federated trace entries to sync."),
});

export async function handleRelayTracesSync(
  input: z.infer<typeof RelayTracesSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelayTraces({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.includeLocalCatalystTraces !== undefined
      ? { include_local_catalyst_traces: input.includeLocalCatalystTraces }
      : {}),
    ...(input.ingestIntoCatalyst !== undefined
      ? { ingest_into_catalyst: input.ingestIntoCatalyst }
      : {}),
    ...(input.limit !== undefined ? { limit: input.limit } : {}),
    ...(input.traces ? { traces: input.traces } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayRoutesInputSchema = z.object({
  capability: z
    .string()
    .optional()
    .describe("Optional capability filter (e.g. 'code', 'mesh', 'eval')."),
  runtime: z
    .string()
    .optional()
    .describe("Optional runtime filter (e.g. 'claude-code', 'antigravity')."),
  region: z.string().optional().describe("Optional cloud/edge region filter."),
  reachableOnly: z
    .boolean()
    .optional()
    .describe("When true, returns only reachable mesh://<node>/<agent> routes."),
});

export async function handleRelayRoutes(
  input: z.infer<typeof RelayRoutesInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.getRelayRoutingTable({
    ...(input.capability ? { capability: input.capability } : {}),
    ...(input.runtime ? { runtime: input.runtime } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.reachableOnly !== undefined ? { reachableOnly: input.reachableOnly } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayBroadcastInputSchema = z.object({
  targets: z
    .array(z.string().min(1))
    .optional()
    .describe("Optional explicit mesh://<node>/<agent> targets."),
  capability: z.string().optional().describe("Optional capability filter."),
  runtime: z.string().optional().describe("Optional runtime filter."),
  region: z.string().optional().describe("Optional region filter."),
  reachableOnly: z
    .boolean()
    .optional()
    .describe("When true (default), only targets reachable routes."),
  includeLocal: z
    .boolean()
    .optional()
    .describe("Whether to include local node agents (default true)."),
  maxTargets: z
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe("Maximum number of routes to fan out to (default 25)."),
  method: z
    .enum([
      "agent.message",
      "agent.steer",
      "agent.exec",
      "tool.call",
      "mcp.call",
      "task.dispatch",
      "ping",
    ])
    .default("agent.message")
    .describe("Cross-mesh RPC method to broadcast."),
  toolName: z
    .string()
    .optional()
    .describe("Tool name when method is tool.call or mcp.call."),
  params: z
    .record(z.string(), z.unknown())
    .optional()
    .describe("Structured RPC payload parameters."),
  sourceAgent: z.string().optional().describe("Caller agent ID."),
});

export async function handleRelayBroadcast(
  input: z.infer<typeof RelayBroadcastInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.broadcastRelayRpc({
    ...(input.targets ? { targets: input.targets } : {}),
    ...(input.capability ? { capability: input.capability } : {}),
    ...(input.runtime ? { runtime: input.runtime } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.reachableOnly !== undefined ? { reachable_only: input.reachableOnly } : {}),
    ...(input.includeLocal !== undefined ? { include_local: input.includeLocal } : {}),
    ...(input.maxTargets !== undefined ? { max_targets: input.maxTargets } : {}),
    method: input.method,
    ...(input.toolName ? { tool_name: input.toolName } : {}),
    ...(input.params ? { params: input.params } : {}),
    ...(input.sourceAgent ? { source_agent: input.sourceAgent } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayGcInputSchema = z.object({
  targetNodeId: z.string().optional().describe("Optional target edge node ID filter."),
  maxAgeSeconds: z
    .number()
    .nonnegative()
    .optional()
    .describe("Expire or prune frames older than maxAgeSeconds."),
  pruneSettled: z
    .boolean()
    .optional()
    .describe("When true, prunes responded/failed/expired frames from the mailbox."),
  dryRun: z
    .boolean()
    .optional()
    .describe("When true, previews frame expiration and pruning without persisting."),
});

export async function handleRelayGc(
  input: z.infer<typeof RelayGcInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.compactRelayFrames({
    ...(input.targetNodeId ? { target_node_id: input.targetNodeId } : {}),
    ...(input.maxAgeSeconds !== undefined
      ? { max_age_seconds: input.maxAgeSeconds }
      : {}),
    ...(input.pruneSettled !== undefined
      ? { prune_settled: input.pruneSettled }
      : {}),
    ...(input.dryRun !== undefined ? { dry_run: input.dryRun } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayTopologyInputSchema = z.object({
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelayTopology(
  input: z.infer<typeof RelayTopologyInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.getRelayTopology({
    ...(input.namespaceId ? { namespaceId: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayDoctorInputSchema = z.object({
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelayDoctor(
  input: z.infer<typeof RelayDoctorInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.diagnoseRelayHealth({
    ...(input.namespaceId ? { namespaceId: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayDelegateTaskInputSchema = z.object({
  title: z.string().min(1).describe("Title of the task to delegate across the mesh."),
  description: z.string().optional().describe("Detailed task description."),
  targetAddress: z
    .string()
    .optional()
    .describe("Optional explicit mesh://<node>/<agent> target."),
  capability: z.string().optional().describe("Optional required capability filter."),
  runtime: z.string().optional().describe("Optional runtime filter."),
  region: z.string().optional().describe("Optional region filter."),
  preferRemote: z
    .boolean()
    .optional()
    .describe("When true, prefers a reachable remote peer route over the local node."),
  repositoryId: z.string().optional().describe("Repository ID (default repo_gitamesh)."),
  workflowId: z.string().optional().describe("Workflow ID (default wf_relay_dispatch)."),
  priority: z.number().int().min(1).max(100).optional().describe("Task priority (1..100)."),
  sourceAgent: z.string().optional().describe("Caller agent ID."),
});

export async function handleRelayDelegateTask(
  input: z.infer<typeof RelayDelegateTaskInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.delegateRelayTask({
    title: input.title,
    ...(input.description ? { description: input.description } : {}),
    ...(input.targetAddress ? { target_address: input.targetAddress } : {}),
    ...(input.capability ? { capability: input.capability } : {}),
    ...(input.runtime ? { runtime: input.runtime } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.preferRemote !== undefined ? { prefer_remote: input.preferRemote } : {}),
    ...(input.repositoryId ? { repository_id: input.repositoryId } : {}),
    ...(input.workflowId ? { workflow_id: input.workflowId } : {}),
    ...(input.priority !== undefined ? { priority: input.priority } : {}),
    ...(input.sourceAgent ? { source_agent: input.sourceAgent } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayEventsSyncInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Optional source node ID override."),
  region: z.string().optional().describe("Optional region override."),
  includeLocalEvents: z
    .boolean()
    .optional()
    .describe("When true, harvests local storage events into the replicated Relay event store."),
  eventTypePrefix: z
    .string()
    .optional()
    .describe("Optional event type prefix filter (e.g. 'task.', 'relay.')."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(200)
    .optional()
    .describe("Maximum local events to harvest."),
  events: z
    .array(
      z.object({
        event_id: z.string().min(1),
        event_type: z.string().min(1),
        occurred_at: z.string().optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
        agent_id: z.string().nullable().optional(),
        repository_id: z.string().nullable().optional(),
        workflow_id: z.string().nullable().optional(),
        task_id: z.string().nullable().optional(),
        summary: z.string().optional(),
        payload: z.record(z.string(), z.unknown()).optional(),
      }),
    )
    .optional()
    .describe("Optional explicit cross-mesh lifecycle events to replicate."),
});

export async function handleRelayEventsSync(
  input: z.infer<typeof RelayEventsSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelayEvents({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.includeLocalEvents !== undefined
      ? { include_local_events: input.includeLocalEvents }
      : {}),
    ...(input.eventTypePrefix ? { event_type_prefix: input.eventTypePrefix } : {}),
    ...(input.limit !== undefined ? { limit: input.limit } : {}),
    ...(input.events ? { events: input.events } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayEventsQueryInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Filter by source node ID."),
  region: z.string().optional().describe("Filter by cloud/edge region."),
  eventTypePrefix: z
    .string()
    .optional()
    .describe("Filter by event type prefix (e.g. 'task.', 'relay.')."),
  agentId: z.string().optional().describe("Filter by agent ID."),
  repositoryId: z.string().optional().describe("Filter by repository ID."),
  taskId: z.string().optional().describe("Filter by task ID."),
  query: z.string().optional().describe("Free-text search query."),
  limit: z.number().int().min(1).max(500).optional().describe("Max events to return."),
});

export async function handleRelayEventsQuery(
  input: z.infer<typeof RelayEventsQueryInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.queryRelayEvents({
    ...(input.sourceNodeId ? { sourceNodeId: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.eventTypePrefix ? { eventTypePrefix: input.eventTypePrefix } : {}),
    ...(input.agentId ? { agentId: input.agentId } : {}),
    ...(input.repositoryId ? { repositoryId: input.repositoryId } : {}),
    ...(input.taskId ? { taskId: input.taskId } : {}),
    ...(input.query ? { query: input.query } : {}),
    ...(input.limit !== undefined ? { limit: input.limit } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayLocksSyncInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Optional source node ID override."),
  region: z.string().optional().describe("Optional region override."),
  repositoryId: z.string().optional().describe("Optional repository ID filter."),
  includeLocalLocks: z
    .boolean()
    .optional()
    .describe("When true, harvests local unreleased path locks into the federated lock store."),
  locks: z
    .array(
      z.object({
        lock_id: z.string().min(1),
        repository_id: z.string().optional(),
        paths: z.array(z.string().min(1)).min(1),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
        agent_id: z.string().min(1),
        holder_display_name: z.string().nullable().optional(),
        task_id: z.string().nullable().optional(),
        acquired_at: z.string().optional(),
        expires_at: z.string().optional(),
        released: z.boolean().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit cross-mesh advisory path locks to sync."),
});

export async function handleRelayLocksSync(
  input: z.infer<typeof RelayLocksSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelayLocks({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.repositoryId ? { repository_id: input.repositoryId } : {}),
    ...(input.includeLocalLocks !== undefined
      ? { include_local_locks: input.includeLocalLocks }
      : {}),
    ...(input.locks ? { locks: input.locks } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayLocksProbeInputSchema = z.object({
  paths: z
    .array(z.string().min(1))
    .min(1)
    .describe("File paths or glob patterns to probe for cross-mesh lock conflicts."),
  repositoryId: z.string().optional().describe("Optional repository ID filter."),
  excludeAgentId: z
    .string()
    .optional()
    .describe("Optional agent ID whose own locks should be excluded."),
  excludeNodeId: z
    .string()
    .optional()
    .describe("Optional node ID whose locks should be excluded."),
});

export async function handleRelayLocksProbe(
  input: z.infer<typeof RelayLocksProbeInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.probeRelayLocks({
    paths: input.paths,
    ...(input.repositoryId ? { repository_id: input.repositoryId } : {}),
    ...(input.excludeAgentId ? { exclude_agent_id: input.excludeAgentId } : {}),
    ...(input.excludeNodeId ? { exclude_node_id: input.excludeNodeId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayDigestInputSchema = z.object({
  agentId: z.string().optional().describe("Optional focus agent ID."),
  repositoryId: z.string().optional().describe("Optional repository ID filter."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelayDigest(
  input: z.infer<typeof RelayDigestInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.getRelayDigest({
    ...(input.agentId ? { agentId: input.agentId } : {}),
    ...(input.repositoryId ? { repositoryId: input.repositoryId } : {}),
    ...(input.namespaceId ? { namespaceId: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayApprovalsSyncInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Optional source node ID override."),
  region: z.string().optional().describe("Optional region override."),
  includeLocalApprovals: z
    .boolean()
    .optional()
    .describe("When true, harvests local Pushgate approval gates and questions."),
  includeResolved: z
    .boolean()
    .optional()
    .describe("When true, includes resolved and expired approvals in the returned list."),
  approvals: z
    .array(
      z.object({
        req_id: z.string().min(1),
        kind: z.enum(["approval", "question"]).optional(),
        status: z.enum(["pending", "resolved", "expired"]).optional(),
        title: z.string().optional(),
        body: z.string().optional(),
        risk: z.enum(["low", "medium", "high"]).optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
        agent_id: z.string().nullable().optional(),
        repository_id: z.string().nullable().optional(),
        task_id: z.string().nullable().optional(),
        decision: z.string().nullable().optional(),
        resolved_by: z.string().nullable().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit cross-mesh Pushgate approvals/questions to sync."),
});

export async function handleRelayApprovalsSync(
  input: z.infer<typeof RelayApprovalsSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelayApprovals({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.includeLocalApprovals !== undefined
      ? { include_local_approvals: input.includeLocalApprovals }
      : {}),
    ...(input.includeResolved !== undefined
      ? { include_resolved: input.includeResolved }
      : {}),
    ...(input.approvals ? { approvals: input.approvals } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayApprovalsResolveInputSchema = z.object({
  reqId: z.string().min(1).describe("Pushgate approval/question request ID (`req_id`)."),
  decision: z
    .string()
    .min(1)
    .describe("Operator decision (`ALLOW`, `DENY`, or custom question answer)."),
  sourceNodeId: z
    .string()
    .optional()
    .describe("Optional source node ID where the approval originated."),
  resolvedBy: z
    .string()
    .optional()
    .describe("Optional operator or agent identifier resolving the approval."),
});

export async function handleRelayApprovalsResolve(
  input: z.infer<typeof RelayApprovalsResolveInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.resolveRelayApproval({
    req_id: input.reqId,
    decision: input.decision,
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.resolvedBy ? { resolved_by: input.resolvedBy } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayBundleExportInputSchema = z.object({
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
  includeEventsLimit: z
    .number()
    .int()
    .min(1)
    .max(500)
    .optional()
    .describe("Maximum replicated events to include in the bundle."),
});

export async function handleRelayBundleExport(
  input: z.infer<typeof RelayBundleExportInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.exportRelayBundle({
    ...(input.namespaceId ? { namespaceId: input.namespaceId } : {}),
    ...(input.includeEventsLimit !== undefined
      ? { includeEventsLimit: input.includeEventsLimit }
      : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayBundleImportInputSchema = z.object({
  bundle: z
    .record(z.string(), z.unknown())
    .describe("Portable Cloud Relay bundle object (`gitamesh-relay-bundle-v1`)."),
  dryRun: z
    .boolean()
    .optional()
    .describe("When true, previews import counts without mutating state."),
  ingestTracesIntoCatalyst: z
    .boolean()
    .optional()
    .describe("When true, also ingests federated traces into the local Catalyst trace store."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelayBundleImport(
  input: z.infer<typeof RelayBundleImportInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.importRelayBundle({
    bundle: input.bundle,
    ...(input.dryRun !== undefined ? { dry_run: input.dryRun } : {}),
    ...(input.ingestTracesIntoCatalyst !== undefined
      ? { ingest_traces_into_catalyst: input.ingestTracesIntoCatalyst }
      : {}),
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayReadinessInputSchema = z.object({
  repositoryId: z.string().optional().describe("Optional repository ID filter."),
  requiredCapabilities: z
    .string()
    .optional()
    .describe("Optional comma-separated list of capabilities to evaluate."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelayReadiness(
  input: z.infer<typeof RelayReadinessInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.getRelayReadiness({
    ...(input.repositoryId ? { repositoryId: input.repositoryId } : {}),
    ...(input.requiredCapabilities
      ? { requiredCapabilities: input.requiredCapabilities }
      : {}),
    ...(input.namespaceId ? { namespaceId: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayHandoffInputSchema = z.object({
  taskId: z.string().min(1).describe("Task ID to hand off."),
  fromAgent: z.string().min(1).describe("Originating agent ID handing off the task."),
  summary: z.string().min(1).describe("Handoff summary for the receiving agent."),
  targetAddress: z
    .string()
    .optional()
    .describe("Optional explicit target mesh://<node>/<agent> URI."),
  capability: z
    .string()
    .optional()
    .describe("Optional required capability for automatic route selection."),
  runtime: z.string().optional().describe("Optional runtime filter."),
  region: z.string().optional().describe("Optional region filter."),
  preferRemote: z
    .boolean()
    .optional()
    .describe("When true, prefers remote peer routes over the local node."),
  nextSteps: z
    .array(z.string())
    .optional()
    .describe("Optional ordered next steps for the receiving agent."),
  memoryEntries: z
    .array(
      z.object({
        key: z.string().min(1),
        content: z.string(),
        tags: z.array(z.string()).optional(),
      }),
    )
    .optional()
    .describe("Optional LoopMem memory entries to federate as part of the handoff."),
});

export async function handleRelayHandoff(
  input: z.infer<typeof RelayHandoffInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.handoffRelayTask({
    task_id: input.taskId,
    from_agent: input.fromAgent,
    summary: input.summary,
    ...(input.targetAddress ? { target_address: input.targetAddress } : {}),
    ...(input.capability ? { capability: input.capability } : {}),
    ...(input.runtime ? { runtime: input.runtime } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.preferRemote !== undefined ? { prefer_remote: input.preferRemote } : {}),
    ...(input.nextSteps ? { next_steps: input.nextSteps } : {}),
    ...(input.memoryEntries ? { memory_entries: input.memoryEntries } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayFailoverInputSchema = z.object({
  failedNodeId: z
    .string()
    .optional()
    .describe("Optional failed or stale peer node ID to fail over (auto-detects offline/degraded peers when omitted)."),
  fallbackNodeId: z
    .string()
    .optional()
    .describe("Optional explicit fallback node ID for rerouted frames."),
  capability: z
    .string()
    .optional()
    .describe("Optional required capability for fallback route selection."),
  runtime: z.string().optional().describe("Optional runtime filter for fallback route."),
  region: z.string().optional().describe("Optional region filter for fallback route."),
  releaseLocks: z
    .boolean()
    .optional()
    .describe("When true (default), releases federated path locks held on failed nodes."),
  markOffline: z
    .boolean()
    .optional()
    .describe("When true (default), marks failed peer nodes as offline in the peer registry."),
  dryRun: z
    .boolean()
    .optional()
    .describe("When true, previews failover actions without mutating state."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelayFailover(
  input: z.infer<typeof RelayFailoverInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.failoverRelayNode({
    ...(input.failedNodeId ? { failed_node_id: input.failedNodeId } : {}),
    ...(input.fallbackNodeId ? { fallback_node_id: input.fallbackNodeId } : {}),
    ...(input.capability ? { capability: input.capability } : {}),
    ...(input.runtime ? { runtime: input.runtime } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.releaseLocks !== undefined ? { release_locks: input.releaseLocks } : {}),
    ...(input.markOffline !== undefined ? { mark_offline: input.markOffline } : {}),
    ...(input.dryRun !== undefined ? { dry_run: input.dryRun } : {}),
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayPoliciesSyncInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Optional source node ID override."),
  region: z.string().optional().describe("Optional region override."),
  includeLocalPolicies: z
    .boolean()
    .optional()
    .describe("When true, harvests local Catalyst prompt templates and guardrail rules."),
  prompts: z
    .array(
      z.object({
        prompt_id: z.string().optional(),
        name: z.string().min(1),
        version: z.string().optional(),
        template: z.string(),
        variables: z.array(z.string()).optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit prompt templates to federate."),
  guardrails: z
    .array(
      z.object({
        guardrail_id: z.string().optional(),
        name: z.string().min(1),
        stage: z.enum(["input", "output", "tool", "both"]).optional(),
        detector_type: z.string().optional(),
        action: z.enum(["allow", "warn", "mask", "block"]).optional(),
        enabled: z.boolean().optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit guardrail rules to federate."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelayPoliciesSync(
  input: z.infer<typeof RelayPoliciesSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelayPolicies({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.includeLocalPolicies !== undefined
      ? { include_local_policies: input.includeLocalPolicies }
      : {}),
    ...(input.prompts ? { prompts: input.prompts } : {}),
    ...(input.guardrails ? { guardrails: input.guardrails } : {}),
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayEvalsSyncInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Optional source node ID override."),
  region: z.string().optional().describe("Optional region override."),
  includeLocalEvals: z
    .boolean()
    .optional()
    .describe("When true, harvests local Catalyst evaluation datasets and benchmark experiments."),
  datasets: z
    .array(
      z.object({
        dataset_id: z.string().optional(),
        name: z.string().min(1),
        description: z.string().optional(),
        item_count: z.number().int().nonnegative().optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit evaluation datasets to federate."),
  experiments: z
    .array(
      z.object({
        experiment_id: z.string().optional(),
        dataset_id: z.string().optional(),
        name: z.string().min(1),
        status: z.enum(["pending", "running", "completed", "failed"]).optional(),
        total_items: z.number().int().nonnegative().optional(),
        evaluated_items: z.number().int().nonnegative().optional(),
        pass_rate: z.number().min(0).max(1).optional(),
        metrics: z.array(z.string()).optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit evaluation benchmark experiments to federate."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelayEvalsSync(
  input: z.infer<typeof RelayEvalsSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelayEvals({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.includeLocalEvals !== undefined
      ? { include_local_evals: input.includeLocalEvals }
      : {}),
    ...(input.datasets ? { datasets: input.datasets } : {}),
    ...(input.experiments ? { experiments: input.experiments } : {}),
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayRedTeamSyncInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Optional source node ID override."),
  region: z.string().optional().describe("Optional region override."),
  includeLocalRuns: z
    .boolean()
    .optional()
    .describe("When true, harvests local Catalyst red-team adversarial campaign runs."),
  runs: z
    .array(
      z.object({
        run_id: z.string().optional(),
        name: z.string().min(1),
        description: z.string().optional(),
        agent_id: z.string().nullable().optional(),
        detectors: z.array(z.string()).optional(),
        status: z.enum(["completed", "failed"]).optional(),
        total_cases: z.number().int().nonnegative().optional(),
        passed_cases: z.number().int().nonnegative().optional(),
        failed_cases: z.number().int().nonnegative().optional(),
        pass_rate: z.number().min(0).max(1).optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit red-team campaign runs to federate."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelayRedTeamSync(
  input: z.infer<typeof RelayRedTeamSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelayRedTeam({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.includeLocalRuns !== undefined
      ? { include_local_runs: input.includeLocalRuns }
      : {}),
    ...(input.runs ? { runs: input.runs } : {}),
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayWebhooksSyncInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Optional source node ID override."),
  region: z.string().optional().describe("Optional region override."),
  includeLocalWebhooks: z
    .boolean()
    .optional()
    .describe("When true, harvests local signed outbound webhook subscriptions."),
  webhooks: z
    .array(
      z.object({
        webhook_id: z.string().optional(),
        url: z.string().url(),
        description: z.string().optional(),
        event_types: z.array(z.string()).optional(),
        enabled: z.boolean().optional(),
        has_secret: z.boolean().optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit outbound webhook subscriptions to federate."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelayWebhooksSync(
  input: z.infer<typeof RelayWebhooksSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelayWebhooks({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.includeLocalWebhooks !== undefined
      ? { include_local_webhooks: input.includeLocalWebhooks }
      : {}),
    ...(input.webhooks ? { webhooks: input.webhooks } : {}),
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayBlueprintsSyncInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Optional source node ID override."),
  region: z.string().optional().describe("Optional region override."),
  includeLocalBlueprints: z
    .boolean()
    .optional()
    .describe("When true, harvests local workflow blueprints."),
  blueprints: z
    .array(
      z.object({
        blueprint_id: z.string().optional(),
        workflow_id: z.string().nullable().optional(),
        name: z.string().min(1),
        version: z.string().optional(),
        step_count: z.number().int().positive().optional(),
        required_capabilities: z.array(z.string()).optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit workflow blueprints to federate."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelayBlueprintsSync(
  input: z.infer<typeof RelayBlueprintsSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelayBlueprints({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.includeLocalBlueprints !== undefined
      ? { include_local_blueprints: input.includeLocalBlueprints }
      : {}),
    ...(input.blueprints ? { blueprints: input.blueprints } : {}),
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayScorecardsSyncInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Optional source node ID override."),
  region: z.string().optional().describe("Optional region override."),
  includeLocalScorecards: z
    .boolean()
    .optional()
    .describe("When true, harvests local agent fleet SLA and cost scorecards."),
  scorecards: z
    .array(
      z.object({
        scorecard_id: z.string().optional(),
        agent_id: z.string().min(1),
        display_name: z.string().optional(),
        runtime: z.string().optional(),
        status: z.string().optional(),
        completed_attempts: z.number().int().nonnegative().optional(),
        failed_attempts: z.number().int().nonnegative().optional(),
        success_rate: z.number().min(0).max(1).optional(),
        reliability_score: z.number().min(0).max(1).optional(),
        total_tokens: z.number().int().nonnegative().optional(),
        total_cost_usd: z.number().nonnegative().optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit agent scorecards to federate."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelayScorecardsSync(
  input: z.infer<typeof RelayScorecardsSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelayScorecards({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.includeLocalScorecards !== undefined
      ? { include_local_scorecards: input.includeLocalScorecards }
      : {}),
    ...(input.scorecards ? { scorecards: input.scorecards } : {}),
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayIntegrationsSyncInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Optional source node ID override."),
  region: z.string().optional().describe("Optional region override."),
  includeLocalIntegrations: z
    .boolean()
    .optional()
    .describe("When true, harvests local verified integration queue candidates."),
  integrations: z
    .array(
      z.object({
        integration_id: z.string().optional(),
        repository_id: z.string().optional(),
        task_id: z.string().optional(),
        source_branch: z.string().min(1),
        target_branch: z.string().optional(),
        status: z.string().optional(),
        changed_paths: z.array(z.string()).optional(),
        conflict_reason: z.string().nullable().optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit integration candidates to federate."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelayIntegrationsSync(
  input: z.infer<typeof RelayIntegrationsSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelayIntegrations({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.includeLocalIntegrations !== undefined
      ? { include_local_integrations: input.includeLocalIntegrations }
      : {}),
    ...(input.integrations ? { integrations: input.integrations } : {}),
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayDevicesSyncInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Optional source node ID override."),
  region: z.string().optional().describe("Optional region override."),
  includeLocalDevices: z
    .boolean()
    .optional()
    .describe("When true, harvests local worker devices and Git worktrees."),
  devices: z
    .array(
      z.object({
        device_id: z.string().optional(),
        hostname: z.string().min(1),
        display_name: z.string().optional(),
        capabilities: z.array(z.string()).optional(),
        status: z.string().optional(),
        agent_id: z.string().optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit worker devices to federate."),
  worktrees: z
    .array(
      z.object({
        worktree_id: z.string().optional(),
        repository_id: z.string().optional(),
        canonical_path: z.string().min(1),
        head_sha: z.string().optional(),
        branch: z.string().nullable().optional(),
        dirty: z.boolean().optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit Git worktrees to federate."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelayDevicesSync(
  input: z.infer<typeof RelayDevicesSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelayDevices({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.includeLocalDevices !== undefined
      ? { include_local_devices: input.includeLocalDevices }
      : {}),
    ...(input.devices ? { devices: input.devices } : {}),
    ...(input.worktrees ? { worktrees: input.worktrees } : {}),
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayWorkspaceSessionsSyncInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Optional source node ID override."),
  region: z.string().optional().describe("Optional region override."),
  includeLocalSessions: z
    .boolean()
    .optional()
    .describe("When true, harvests local workspace sessions and active task attempts."),
  workspaceSessions: z
    .array(
      z.object({
        workspace_session_id: z.string().optional(),
        repository_id: z.string().optional(),
        worktree_id: z.string().optional(),
        agent_id: z.string().min(1),
        branch: z.string().nullable().optional(),
        head_sha: z.string().optional(),
        status: z.string().optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit workspace sessions to federate."),
  activeAttempts: z
    .array(
      z.object({
        attempt_id: z.string().optional(),
        task_id: z.string().min(1),
        agent_id: z.string().optional(),
        workspace_session_id: z.string().optional(),
        status: z.string().optional(),
        fencing_token: z.number().nullable().optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit active task attempts to federate."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelayWorkspaceSessionsSync(
  input: z.infer<typeof RelayWorkspaceSessionsSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelayWorkspaceSessions({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.includeLocalSessions !== undefined
      ? { include_local_sessions: input.includeLocalSessions }
      : {}),
    ...(input.workspaceSessions
      ? { workspace_sessions: input.workspaceSessions }
      : {}),
    ...(input.activeAttempts ? { active_attempts: input.activeAttempts } : {}),
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayResourceClaimsSyncInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Optional source node ID override."),
  region: z.string().optional().describe("Optional region override."),
  includeLocalClaims: z
    .boolean()
    .optional()
    .describe("When true, harvests local active resource claims."),
  resourceClaims: z
    .array(
      z.object({
        resource_claim_id: z.string().optional(),
        repository_id: z.string().optional(),
        task_id: z.string().optional(),
        attempt_id: z.string().optional(),
        resource_type: z.string().optional(),
        resource_key: z.string().min(1),
        mode: z.string().optional(),
        lease_id: z.string().optional(),
        fencing_token: z.number().int().nonnegative().optional(),
        expires_at: z.string().optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit resource claims to federate."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelayResourceClaimsSync(
  input: z.infer<typeof RelayResourceClaimsSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelayResourceClaims({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.includeLocalClaims !== undefined
      ? { include_local_claims: input.includeLocalClaims }
      : {}),
    ...(input.resourceClaims
      ? { resource_claims: input.resourceClaims }
      : {}),
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayAgentsSyncInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Optional source node ID override."),
  region: z.string().optional().describe("Optional region override."),
  includeLocalAgents: z
    .boolean()
    .optional()
    .describe("When true, harvests local registered agent sessions and capabilities."),
  agents: z
    .array(
      z.object({
        agent_id: z.string().min(1),
        display_name: z.string().optional(),
        runtime: z.string().optional(),
        version: z.string().optional(),
        capabilities: z.array(z.string()).optional(),
        status: z.string().optional(),
        access_mode: z.string().optional(),
        last_heartbeat_at: z.string().nullable().optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit agent presence entries to federate."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelayAgentsSync(
  input: z.infer<typeof RelayAgentsSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelayAgents({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.includeLocalAgents !== undefined
      ? { include_local_agents: input.includeLocalAgents }
      : {}),
    ...(input.agents ? { agents: input.agents } : {}),
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayCheckpointsSyncInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Optional source node ID override."),
  region: z.string().optional().describe("Optional region override."),
  includeLocalCheckpoints: z
    .boolean()
    .optional()
    .describe("When true, harvests local property-graph projector checkpoints and node/edge counts."),
  checkpoints: z
    .array(
      z.object({
        checkpoint_id: z.string().optional(),
        projector_id: z.string().optional(),
        projection_version: z.number().int().positive().optional(),
        last_applied_cursor: z.number().int().nonnegative().optional(),
        latest_source_cursor: z.number().int().nonnegative().optional(),
        graph_nodes_count: z.number().int().nonnegative().optional(),
        graph_edges_count: z.number().int().nonnegative().optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit checkpoints to federate."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelayCheckpointsSync(
  input: z.infer<typeof RelayCheckpointsSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelayCheckpoints({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.includeLocalCheckpoints !== undefined
      ? { include_local_checkpoints: input.includeLocalCheckpoints }
      : {}),
    ...(input.checkpoints ? { checkpoints: input.checkpoints } : {}),
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayAnomaliesSyncInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Optional source node ID override."),
  region: z.string().optional().describe("Optional region override."),
  includeLocalAnomalies: z
    .boolean()
    .optional()
    .describe("When true, harvests local Catalyst trace anomalies and outliers."),
  anomalies: z
    .array(
      z.object({
        anomaly_id: z.string().optional(),
        trace_id: z.string().min(1),
        name: z.string().optional(),
        agent_id: z.string().nullable().optional(),
        repository_id: z.string().nullable().optional(),
        task_id: z.string().nullable().optional(),
        status: z.string().optional(),
        severity: z.enum(["warning", "critical"]).optional(),
        kinds: z.array(z.string()).optional(),
        reasons: z.array(z.string()).optional(),
        duration_ms: z.number().nonnegative().nullable().optional(),
        total_tokens: z.number().int().nonnegative().optional(),
        total_cost_usd: z.number().nonnegative().optional(),
        error_span_count: z.number().int().nonnegative().optional(),
        max_same_tool_calls: z.number().int().nonnegative().optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit trace anomalies to federate."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelayAnomaliesSync(
  input: z.infer<typeof RelayAnomaliesSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelayAnomalies({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.includeLocalAnomalies !== undefined
      ? { include_local_anomalies: input.includeLocalAnomalies }
      : {}),
    ...(input.anomalies ? { anomalies: input.anomalies } : {}),
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayBudgetsSyncInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Optional source node ID override."),
  region: z.string().optional().describe("Optional region override."),
  includeLocalBudgets: z
    .boolean()
    .optional()
    .describe("When true, harvests local Catalyst trace spend and token budget evaluation."),
  maxTotalTokens: z.number().int().nonnegative().optional(),
  maxTotalCostUsd: z.number().nonnegative().optional(),
  budgets: z
    .array(
      z.object({
        budget_id: z.string().optional(),
        within_budget: z.boolean().optional(),
        trace_count: z.number().int().nonnegative().optional(),
        prompt_tokens: z.number().int().nonnegative().optional(),
        completion_tokens: z.number().int().nonnegative().optional(),
        total_tokens: z.number().int().nonnegative().optional(),
        total_cost_usd: z.number().nonnegative().optional(),
        max_duration_ms: z.number().nonnegative().optional(),
        breach_count: z.number().int().nonnegative().optional(),
        breach_kinds: z.array(z.string()).optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit node budget snapshots to federate."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelayBudgetsSync(
  input: z.infer<typeof RelayBudgetsSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelayBudgets({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.includeLocalBudgets !== undefined
      ? { include_local_budgets: input.includeLocalBudgets }
      : {}),
    ...(input.maxTotalTokens !== undefined
      ? { max_total_tokens: input.maxTotalTokens }
      : {}),
    ...(input.maxTotalCostUsd !== undefined
      ? { max_total_cost_usd: input.maxTotalCostUsd }
      : {}),
    ...(input.budgets ? { budgets: input.budgets } : {}),
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayBottlenecksSyncInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Optional source node ID override."),
  region: z.string().optional().describe("Optional region override."),
  includeLocalBottlenecks: z
    .boolean()
    .optional()
    .describe("When true, harvests local workflow DAG bottleneck & critical-path analyses."),
  bottlenecks: z
    .array(
      z.object({
        bottleneck_id: z.string().optional(),
        workflow_id: z.string().min(1),
        workflow_name: z.string().optional(),
        repository_id: z.string().optional(),
        all_settled: z.boolean().optional(),
        project_remaining_span: z.number().int().nonnegative().optional(),
        critical_path_count: z.number().int().nonnegative().optional(),
        ready_critical_count: z.number().int().nonnegative().optional(),
        parallelism_width: z.number().int().nonnegative().optional(),
        top_bottleneck_task_id: z.string().nullable().optional(),
        top_bottleneck_score: z.number().int().nonnegative().optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit workflow bottleneck snapshots to federate."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelayBottlenecksSync(
  input: z.infer<typeof RelayBottlenecksSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelayBottlenecks({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.includeLocalBottlenecks !== undefined
      ? { include_local_bottlenecks: input.includeLocalBottlenecks }
      : {}),
    ...(input.bottlenecks ? { bottlenecks: input.bottlenecks } : {}),
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayDependencyAuditsSyncInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Optional source node ID override."),
  region: z.string().optional().describe("Optional region override."),
  includeLocalAudits: z
    .boolean()
    .optional()
    .describe("When true, harvests local task dependency graph audit report."),
  audits: z
    .array(
      z.object({
        audit_id: z.string().optional(),
        healthy: z.boolean().optional(),
        scanned_task_count: z.number().int().nonnegative().optional(),
        issue_count: z.number().int().nonnegative().optional(),
        cycle_count: z.number().int().nonnegative().optional(),
        stranded_count: z.number().int().nonnegative().optional(),
        issue_kinds: z.array(z.string()).optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit dependency audit snapshots to federate."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelayDependencyAuditsSync(
  input: z.infer<typeof RelayDependencyAuditsSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelayDependencyAudits({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.includeLocalAudits !== undefined
      ? { include_local_audits: input.includeLocalAudits }
      : {}),
    ...(input.audits ? { audits: input.audits } : {}),
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayIntegrityAuditsSyncInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Optional source node ID override."),
  region: z.string().optional().describe("Optional region override."),
  includeLocalAudits: z
    .boolean()
    .optional()
    .describe("When true, harvests local storage integrity and invariant audit report."),
  audits: z
    .array(
      z.object({
        integrity_audit_id: z.string().optional(),
        audit_id: z.string().optional(),
        healthy: z.boolean().optional(),
        schema_up_to_date: z.boolean().optional(),
        applied_schema_version: z.number().int().positive().optional(),
        violation_count: z.number().int().nonnegative().optional(),
        violation_codes: z.array(z.string()).optional(),
        violation_kinds: z.array(z.string()).optional(),
        tasks_count: z.number().int().nonnegative().optional(),
        events_count: z.number().int().nonnegative().optional(),
        active_attempts_count: z.number().int().nonnegative().optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit storage integrity audit snapshots to federate."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelayIntegrityAuditsSync(
  input: z.infer<typeof RelayIntegrityAuditsSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelayIntegrityAudits({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.includeLocalAudits !== undefined
      ? { include_local_audits: input.includeLocalAudits }
      : {}),
    ...(input.audits ? { audits: input.audits } : {}),
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayPushgateAnalyticsSyncInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Optional source node ID override."),
  region: z.string().optional().describe("Optional region override."),
  includeLocalAnalytics: z
    .boolean()
    .optional()
    .describe("When true, harvests local Pushgate approval latency and SLA analytics."),
  analytics: z
    .array(
      z.object({
        analytics_id: z.string().optional(),
        mode: z.string().optional(),
        pending_total: z.number().int().nonnegative().optional(),
        pending_high_risk: z.number().int().nonnegative().optional(),
        total_events: z.number().int().nonnegative().optional(),
        gated_count: z.number().int().nonnegative().optional(),
        resolved_allowed_count: z.number().int().nonnegative().optional(),
        resolved_denied_count: z.number().int().nonnegative().optional(),
        approval_rate: z.number().min(0).max(1).optional(),
        p50_latency_ms: z.number().int().nonnegative().optional(),
        p95_latency_ms: z.number().int().nonnegative().optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit Pushgate analytics snapshots to federate."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelayPushgateAnalyticsSync(
  input: z.infer<typeof RelayPushgateAnalyticsSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelayPushgateAnalytics({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.includeLocalAnalytics !== undefined
      ? { include_local_analytics: input.includeLocalAnalytics }
      : {}),
    ...(input.analytics ? { analytics: input.analytics } : {}),
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayOverdueTasksSyncInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Optional source node ID override."),
  region: z.string().optional().describe("Optional region override."),
  repositoryId: z.string().optional().describe("Optional repository ID filter."),
  includeLocalOverdue: z
    .boolean()
    .optional()
    .describe("When true, harvests local overdue non-terminal tasks past their deadline_at."),
  overdueTasks: z
    .array(
      z.object({
        overdue_id: z.string().optional(),
        task_id: z.string().min(1),
        workflow_id: z.string().optional(),
        repository_id: z.string().optional(),
        title: z.string().optional(),
        status: z.string().optional(),
        priority: z.number().int().optional(),
        deadline_at: z.string().optional(),
        overdue_by_ms: z.number().int().nonnegative().optional(),
        owner_agent_id: z.string().nullable().optional(),
        escalated: z.boolean().optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit overdue task snapshots to federate."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelayOverdueTasksSync(
  input: z.infer<typeof RelayOverdueTasksSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelayOverdueTasks({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.repositoryId ? { repository_id: input.repositoryId } : {}),
    ...(input.includeLocalOverdue !== undefined
      ? { include_local_overdue: input.includeLocalOverdue }
      : {}),
    ...(input.overdueTasks ? { overdue_tasks: input.overdueTasks } : {}),
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelaySubtaskTreesSyncInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Optional source node ID override."),
  region: z.string().optional().describe("Optional region override."),
  repositoryId: z.string().optional().describe("Optional repository ID filter."),
  includeLocalTrees: z
    .boolean()
    .optional()
    .describe("When true, harvests local parent-child subtask trees and completion counts."),
  subtaskTrees: z
    .array(
      z.object({
        tree_id: z.string().optional(),
        parent_task_id: z.string().min(1),
        workflow_id: z.string().optional(),
        repository_id: z.string().optional(),
        parent_title: z.string().optional(),
        parent_status: z.string().optional(),
        join_policy: z.string().optional(),
        subtask_count: z.number().int().nonnegative().optional(),
        completed_subtask_count: z.number().int().nonnegative().optional(),
        failed_subtask_count: z.number().int().nonnegative().optional(),
        running_subtask_count: z.number().int().nonnegative().optional(),
        completion_ratio: z.number().min(0).max(1).optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit subtask tree snapshots to federate."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelaySubtaskTreesSync(
  input: z.infer<typeof RelaySubtaskTreesSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelaySubtaskTrees({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.repositoryId ? { repository_id: input.repositoryId } : {}),
    ...(input.includeLocalTrees !== undefined
      ? { include_local_trees: input.includeLocalTrees }
      : {}),
    ...(input.subtaskTrees ? { subtask_trees: input.subtaskTrees } : {}),
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayTaskImpactsSyncInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Optional source node ID override."),
  region: z.string().optional().describe("Optional region override."),
  repositoryId: z.string().optional().describe("Optional repository ID filter."),
  includeLocalImpacts: z
    .boolean()
    .optional()
    .describe("When true, harvests local task dependency impact & blast-radius analyses."),
  taskImpacts: z
    .array(
      z.object({
        impact_id: z.string().optional(),
        task_id: z.string().min(1),
        workflow_id: z.string().optional(),
        repository_id: z.string().optional(),
        title: z.string().optional(),
        status: z.string().optional(),
        priority: z.number().int().optional(),
        direct_dependents_count: z.number().int().nonnegative().optional(),
        transitive_dependents_count: z.number().int().nonnegative().optional(),
        critical_blast_radius: z.boolean().optional(),
        max_downstream_depth: z.number().int().nonnegative().optional(),
        blocked_downstream_count: z.number().int().nonnegative().optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit task impact snapshots to federate."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelayTaskImpactsSync(
  input: z.infer<typeof RelayTaskImpactsSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelayTaskImpacts({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.repositoryId ? { repository_id: input.repositoryId } : {}),
    ...(input.includeLocalImpacts !== undefined
      ? { include_local_impacts: input.includeLocalImpacts }
      : {}),
    ...(input.taskImpacts ? { task_impacts: input.taskImpacts } : {}),
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayAgentDigestsSyncInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Optional source node ID override."),
  region: z.string().optional().describe("Optional region override."),
  includeLocalDigests: z
    .boolean()
    .optional()
    .describe("When true, harvests local agent wakeup digests, unread inbox counts, and active lock summaries."),
  agentDigests: z
    .array(
      z.object({
        digest_id: z.string().optional(),
        agent_id: z.string().min(1),
        display_name: z.string().optional(),
        runtime: z.string().optional(),
        status: z.string().optional(),
        active_attempts_count: z.number().int().nonnegative().optional(),
        unread_messages_count: z.number().int().nonnegative().optional(),
        active_locks_count: z.number().int().nonnegative().optional(),
        recommended_tasks_count: z.number().int().nonnegative().optional(),
        attention_required: z.boolean().optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit agent wakeup digest snapshots to federate."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelayAgentDigestsSync(
  input: z.infer<typeof RelayAgentDigestsSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelayAgentDigests({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.includeLocalDigests !== undefined
      ? { include_local_digests: input.includeLocalDigests }
      : {}),
    ...(input.agentDigests ? { agent_digests: input.agentDigests } : {}),
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayConversationsSyncInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Optional source node ID override."),
  region: z.string().optional().describe("Optional region override."),
  repositoryId: z.string().optional().describe("Optional repository ID filter."),
  includeLocalConversations: z
    .boolean()
    .optional()
    .describe("When true, harvests local multi-agent conversation threads and multicast cohorts."),
  conversations: z
    .array(
      z.object({
        thread_id: z.string().optional(),
        conversation_id: z.string().min(1),
        repository_id: z.string().nullable().optional(),
        task_id: z.string().nullable().optional(),
        participant_ids: z.array(z.string()).optional(),
        message_count: z.number().int().nonnegative().optional(),
        unacked_count: z.number().int().nonnegative().optional(),
        last_sender: z.string().optional(),
        last_message_preview: z.string().optional(),
        is_multicast: z.boolean().optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit conversation thread snapshots to federate."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelayConversationsSync(
  input: z.infer<typeof RelayConversationsSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelayConversations({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.repositoryId ? { repository_id: input.repositoryId } : {}),
    ...(input.includeLocalConversations !== undefined
      ? { include_local_conversations: input.includeLocalConversations }
      : {}),
    ...(input.conversations ? { conversations: input.conversations } : {}),
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayPromptSweepsSyncInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Optional source node ID override."),
  region: z.string().optional().describe("Optional region override."),
  promptName: z.string().optional().describe("Optional prompt name filter."),
  includeLocalSweeps: z
    .boolean()
    .optional()
    .describe("When true, harvests local Catalyst prompt version sweeps and A/B rankings."),
  promptSweeps: z
    .array(
      z.object({
        sweep_id: z.string().optional(),
        prompt_name: z.string().min(1),
        dataset_id: z.string().nullable().optional(),
        versions_evaluated: z.array(z.string()).optional(),
        winning_version: z.string().optional(),
        winning_pass_rate: z.number().min(0).max(1).optional(),
        baseline_pass_rate: z.number().min(0).max(1).optional(),
        lift_delta: z.number().optional(),
        total_items_evaluated: z.number().int().nonnegative().optional(),
        auto_promoted: z.boolean().optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit prompt sweep snapshots to federate."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelayPromptSweepsSync(
  input: z.infer<typeof RelayPromptSweepsSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelayPromptSweeps({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.promptName ? { prompt_name: input.promptName } : {}),
    ...(input.includeLocalSweeps !== undefined
      ? { include_local_sweeps: input.includeLocalSweeps }
      : {}),
    ...(input.promptSweeps ? { prompt_sweeps: input.promptSweeps } : {}),
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayDatasetSplitsSyncInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Optional source node ID override."),
  region: z.string().optional().describe("Optional region override."),
  sourceDatasetId: z.string().optional().describe("Optional source dataset ID filter."),
  includeLocalSplits: z
    .boolean()
    .optional()
    .describe("When true, harvests local Catalyst dataset holdout splits and partition lineages."),
  datasetSplits: z
    .array(
      z.object({
        split_id: z.string().optional(),
        source_dataset_id: z.string().min(1),
        source_dataset_name: z.string().optional(),
        split_names: z.array(z.string()).optional(),
        split_ratios: z.array(z.number()).optional(),
        total_items_count: z.number().int().nonnegative().optional(),
        partitioned_items_count: z.number().int().nonnegative().optional(),
        seed: z.number().int().optional(),
        zero_leakage_verified: z.boolean().optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit dataset split snapshots to federate."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelayDatasetSplitsSync(
  input: z.infer<typeof RelayDatasetSplitsSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelayDatasetSplits({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.sourceDatasetId ? { source_dataset_id: input.sourceDatasetId } : {}),
    ...(input.includeLocalSplits !== undefined
      ? { include_local_splits: input.includeLocalSplits }
      : {}),
    ...(input.datasetSplits ? { dataset_splits: input.datasetSplits } : {}),
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayTraceCurationsSyncInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Optional source node ID override."),
  region: z.string().optional().describe("Optional region override."),
  targetDatasetId: z.string().optional().describe("Optional target dataset ID filter."),
  includeLocalCurations: z
    .boolean()
    .optional()
    .describe("When true, harvests local Catalyst trace curations and golden dataset promotions."),
  traceCurations: z
    .array(
      z.object({
        curation_id: z.string().optional(),
        target_dataset_id: z.string().min(1),
        target_dataset_name: z.string().optional(),
        curated_trace_ids: z.array(z.string()).optional(),
        curated_traces_count: z.number().int().nonnegative().optional(),
        min_score_threshold: z.number().min(0).max(1).optional(),
        avg_curated_score: z.number().min(0).max(1).optional(),
        status_filter: z.string().optional(),
        promoted_to_golden: z.boolean().optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit trace curation snapshots to federate."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelayTraceCurationsSync(
  input: z.infer<typeof RelayTraceCurationsSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelayTraceCurations({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.targetDatasetId ? { target_dataset_id: input.targetDatasetId } : {}),
    ...(input.includeLocalCurations !== undefined
      ? { include_local_curations: input.includeLocalCurations }
      : {}),
    ...(input.traceCurations ? { trace_curations: input.traceCurations } : {}),
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayGuardrailAuditsSyncInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Optional source node ID override."),
  region: z.string().optional().describe("Optional region override."),
  guardrailId: z.string().optional().describe("Optional guardrail ID filter."),
  includeLocalAudits: z
    .boolean()
    .optional()
    .describe("When true, harvests local Catalyst guardrail corpus audits and safety compliance summaries."),
  guardrailAudits: z
    .array(
      z.object({
        guardrail_audit_id: z.string().optional(),
        guardrail_id: z.string().min(1),
        guardrail_name: z.string().optional(),
        stage: z.enum(["input", "output", "tool", "both"]).optional(),
        detector_type: z.string().optional(),
        evaluated_items_count: z.number().int().nonnegative().optional(),
        allowed_count: z.number().int().nonnegative().optional(),
        warned_count: z.number().int().nonnegative().optional(),
        masked_count: z.number().int().nonnegative().optional(),
        blocked_count: z.number().int().nonnegative().optional(),
        compliance_pass_rate: z.number().min(0).max(1).optional(),
        zero_bypass_verified: z.boolean().optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit guardrail audit snapshots to federate."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelayGuardrailAuditsSync(
  input: z.infer<typeof RelayGuardrailAuditsSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelayGuardrailAudits({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.guardrailId ? { guardrail_id: input.guardrailId } : {}),
    ...(input.includeLocalAudits !== undefined
      ? { include_local_audits: input.includeLocalAudits }
      : {}),
    ...(input.guardrailAudits ? { guardrail_audits: input.guardrailAudits } : {}),
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelaySyntheticJobsSyncInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Optional source node ID override."),
  region: z.string().optional().describe("Optional region override."),
  datasetId: z.string().optional().describe("Optional dataset ID filter."),
  includeLocalJobs: z
    .boolean()
    .optional()
    .describe("When true, harvests local Catalyst synthetic dataset generation jobs and lineage summaries."),
  syntheticJobs: z
    .array(
      z.object({
        synthetic_job_id: z.string().optional(),
        dataset_id: z.string().min(1),
        dataset_name: z.string().optional(),
        generation_style: z
          .enum(["qa", "multi_hop", "edge_case", "tool_use", "adversarial"])
          .optional(),
        generated_items_count: z.number().int().nonnegative().optional(),
        deduplicated_items_count: z.number().int().nonnegative().optional(),
        avg_diversity_score: z.number().min(0).max(1).optional(),
        lineage_verified: z.boolean().optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit synthetic job snapshots to federate."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelaySyntheticJobsSync(
  input: z.infer<typeof RelaySyntheticJobsSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelaySyntheticJobs({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.datasetId ? { dataset_id: input.datasetId } : {}),
    ...(input.includeLocalJobs !== undefined
      ? { include_local_jobs: input.includeLocalJobs }
      : {}),
    ...(input.syntheticJobs ? { synthetic_jobs: input.syntheticJobs } : {}),
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayOtlpBatchesSyncInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Optional source node ID override."),
  region: z.string().optional().describe("Optional region override."),
  traceId: z.string().optional().describe("Optional trace ID filter."),
  includeLocalBatches: z
    .boolean()
    .optional()
    .describe("When true, harvests local OpenTelemetry OTLP/JSON trace export/import batches."),
  otlpBatches: z
    .array(
      z.object({
        otlp_batch_id: z.string().optional(),
        trace_id: z.string().min(1),
        trace_name: z.string().optional(),
        direction: z.enum(["export", "import"]).optional(),
        resource_spans_count: z.number().int().nonnegative().optional(),
        total_spans_count: z.number().int().nonnegative().optional(),
        gen_ai_attributes_count: z.number().int().nonnegative().optional(),
        lineage_verified: z.boolean().optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit OTLP trace batch snapshots to federate."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelayOtlpBatchesSync(
  input: z.infer<typeof RelayOtlpBatchesSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelayOtlpBatches({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.traceId ? { trace_id: input.traceId } : {}),
    ...(input.includeLocalBatches !== undefined
      ? { include_local_batches: input.includeLocalBatches }
      : {}),
    ...(input.otlpBatches ? { otlp_batches: input.otlpBatches } : {}),
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayExperimentDiffsSyncInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Optional source node ID override."),
  region: z.string().optional().describe("Optional region override."),
  datasetId: z.string().optional().describe("Optional dataset ID filter."),
  includeLocalDiffs: z
    .boolean()
    .optional()
    .describe("When true, harvests local Catalyst experiment regression diffing reports."),
  experimentDiffs: z
    .array(
      z.object({
        diff_id: z.string().optional(),
        baseline_experiment_id: z.string().min(1),
        candidate_experiment_id: z.string().min(1),
        dataset_id: z.string().optional(),
        baseline_pass_rate: z.number().min(0).max(1).optional(),
        candidate_pass_rate: z.number().min(0).max(1).optional(),
        pass_rate_delta: z.number().optional(),
        verdict: z.enum(["improved", "regressed", "neutral"]).optional(),
        regressed_items_count: z.number().int().nonnegative().optional(),
        improved_items_count: z.number().int().nonnegative().optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit experiment diff snapshots to federate."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelayExperimentDiffsSync(
  input: z.infer<typeof RelayExperimentDiffsSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelayExperimentDiffs({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.datasetId ? { dataset_id: input.datasetId } : {}),
    ...(input.includeLocalDiffs !== undefined
      ? { include_local_diffs: input.includeLocalDiffs }
      : {}),
    ...(input.experimentDiffs ? { experiment_diffs: input.experimentDiffs } : {}),
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayRedTeamDiffsSyncInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Optional source node ID override."),
  region: z.string().optional().describe("Optional region override."),
  agentId: z.string().optional().describe("Optional agent ID filter."),
  includeLocalDiffs: z
    .boolean()
    .optional()
    .describe("When true, harvests local Catalyst red-team regression comparisons."),
  redteamDiffs: z
    .array(
      z.object({
        redteam_diff_id: z.string().optional(),
        baseline_run_id: z.string().min(1),
        candidate_run_id: z.string().min(1),
        agent_id: z.string().nullable().optional(),
        baseline_pass_rate: z.number().min(0).max(1).optional(),
        candidate_pass_rate: z.number().min(0).max(1).optional(),
        pass_rate_delta: z.number().optional(),
        verdict: z.enum(["hardened", "regressed", "neutral"]).optional(),
        remediated_vulnerabilities_count: z.number().int().nonnegative().optional(),
        newly_failed_cases_count: z.number().int().nonnegative().optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit red-team diff snapshots to federate."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelayRedTeamDiffsSync(
  input: z.infer<typeof RelayRedTeamDiffsSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelayRedTeamDiffs({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.agentId ? { agent_id: input.agentId } : {}),
    ...(input.includeLocalDiffs !== undefined
      ? { include_local_diffs: input.includeLocalDiffs }
      : {}),
    ...(input.redteamDiffs ? { redteam_diffs: input.redteamDiffs } : {}),
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayPromptDiffsSyncInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Optional source node ID override."),
  region: z.string().optional().describe("Optional region override."),
  promptName: z.string().optional().describe("Optional prompt name filter."),
  includeLocalDiffs: z
    .boolean()
    .optional()
    .describe("When true, harvests local Catalyst prompt template version diffs."),
  promptDiffs: z
    .array(
      z.object({
        prompt_diff_id: z.string().optional(),
        prompt_name: z.string().min(1),
        baseline_version: z.string().optional(),
        candidate_version: z.string().optional(),
        added_lines_count: z.number().int().nonnegative().optional(),
        removed_lines_count: z.number().int().nonnegative().optional(),
        added_variables: z.array(z.string()).optional(),
        removed_variables: z.array(z.string()).optional(),
        has_variable_drift: z.boolean().optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit prompt diff snapshots to federate."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelayPromptDiffsSync(
  input: z.infer<typeof RelayPromptDiffsSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelayPromptDiffs({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.promptName ? { prompt_name: input.promptName } : {}),
    ...(input.includeLocalDiffs !== undefined
      ? { include_local_diffs: input.includeLocalDiffs }
      : {}),
    ...(input.promptDiffs ? { prompt_diffs: input.promptDiffs } : {}),
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayDatasetExportsSyncInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Optional source node ID override."),
  region: z.string().optional().describe("Optional region override."),
  datasetId: z.string().optional().describe("Optional dataset ID filter."),
  includeLocalExports: z
    .boolean()
    .optional()
    .describe("When true, harvests local Catalyst dataset export bundles."),
  datasetExports: z
    .array(
      z.object({
        dataset_export_id: z.string().optional(),
        dataset_id: z.string().min(1),
        dataset_name: z.string().optional(),
        export_format: z.enum(["jsonl", "json"]).optional(),
        exported_items_count: z.number().int().nonnegative().optional(),
        sha256_digest: z.string().optional(),
        integrity_verified: z.boolean().optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit dataset export bundle snapshots to federate."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelayDatasetExportsSync(
  input: z.infer<typeof RelayDatasetExportsSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelayDatasetExports({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.datasetId ? { dataset_id: input.datasetId } : {}),
    ...(input.includeLocalExports !== undefined
      ? { include_local_exports: input.includeLocalExports }
      : {}),
    ...(input.datasetExports ? { dataset_exports: input.datasetExports } : {}),
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayTraceEvaluationsSyncInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Optional source node ID override."),
  region: z.string().optional().describe("Optional region override."),
  traceId: z.string().optional().describe("Optional trace ID filter."),
  includeLocalEvaluations: z
    .boolean()
    .optional()
    .describe("When true, harvests local Catalyst trace evaluation verdicts and rubric scores."),
  traceEvaluations: z
    .array(
      z.object({
        trace_evaluation_id: z.string().optional(),
        trace_id: z.string().min(1),
        trace_name: z.string().optional(),
        metric_name: z.string().optional(),
        score: z.number().min(0).max(1).optional(),
        passed: z.boolean().optional(),
        reason: z.string().optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit trace evaluation verdict snapshots to federate."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelayTraceEvaluationsSync(
  input: z.infer<typeof RelayTraceEvaluationsSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelayTraceEvaluations({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.traceId ? { trace_id: input.traceId } : {}),
    ...(input.includeLocalEvaluations !== undefined
      ? { include_local_evaluations: input.includeLocalEvaluations }
      : {}),
    ...(input.traceEvaluations
      ? { trace_evaluations: input.traceEvaluations }
      : {}),
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelaySyntheticAugmentationsSyncInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Optional source node ID override."),
  region: z.string().optional().describe("Optional region override."),
  datasetId: z.string().optional().describe("Optional dataset ID filter."),
  includeLocalAugmentations: z
    .boolean()
    .optional()
    .describe("When true, harvests local Catalyst synthetic dataset expansion and adversarial augmentation lineage."),
  syntheticAugmentations: z
    .array(
      z.object({
        augmentation_id: z.string().optional(),
        dataset_id: z.string().min(1),
        dataset_name: z.string().optional(),
        strategy: z.string().optional(),
        base_items_count: z.number().int().positive().optional(),
        augmented_items_count: z.number().int().positive().optional(),
        adversarial_ratio: z.number().min(0).max(1).optional(),
        adversarial_verified: z.boolean().optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit synthetic dataset augmentation snapshots to federate."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelaySyntheticAugmentationsSync(
  input: z.infer<typeof RelaySyntheticAugmentationsSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelaySyntheticAugmentations({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.datasetId ? { dataset_id: input.datasetId } : {}),
    ...(input.includeLocalAugmentations !== undefined
      ? { include_local_augmentations: input.includeLocalAugmentations }
      : {}),
    ...(input.syntheticAugmentations
      ? { synthetic_augmentations: input.syntheticAugmentations }
      : {}),
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayExecutionGraphsSyncInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Optional source node ID override."),
  region: z.string().optional().describe("Optional region override."),
  traceId: z.string().optional().describe("Optional trace ID filter."),
  includeLocalGraphs: z
    .boolean()
    .optional()
    .describe("When true, harvests local Catalyst trace execution graphs and span DAG topology."),
  executionGraphs: z
    .array(
      z.object({
        execution_graph_id: z.string().optional(),
        trace_id: z.string().min(1),
        trace_name: z.string().optional(),
        nodes_count: z.number().int().positive().optional(),
        edges_count: z.number().int().nonnegative().optional(),
        max_depth: z.number().int().positive().optional(),
        handoff_edges_count: z.number().int().nonnegative().optional(),
        dag_acyclic_verified: z.boolean().optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit trace execution graph snapshots to federate."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelayExecutionGraphsSync(
  input: z.infer<typeof RelayExecutionGraphsSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelayExecutionGraphs({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.traceId ? { trace_id: input.traceId } : {}),
    ...(input.includeLocalGraphs !== undefined
      ? { include_local_graphs: input.includeLocalGraphs }
      : {}),
    ...(input.executionGraphs
      ? { execution_graphs: input.executionGraphs }
      : {}),
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayTraceTimelinesSyncInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Optional source node ID override."),
  region: z.string().optional().describe("Optional region override."),
  traceId: z.string().optional().describe("Optional trace ID filter."),
  includeLocalTimelines: z
    .boolean()
    .optional()
    .describe("When true, harvests local Catalyst trace timelines and critical span latency profiles."),
  traceTimelines: z
    .array(
      z.object({
        trace_timeline_id: z.string().optional(),
        trace_id: z.string().min(1),
        trace_name: z.string().optional(),
        spans_count: z.number().int().positive().optional(),
        total_duration_ms: z.number().positive().optional(),
        critical_span_name: z.string().optional(),
        critical_span_duration_ms: z.number().positive().optional(),
        sla_compliant: z.boolean().optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit trace timeline snapshots to federate."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelayTraceTimelinesSync(
  input: z.infer<typeof RelayTraceTimelinesSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelayTraceTimelines({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.traceId ? { trace_id: input.traceId } : {}),
    ...(input.includeLocalTimelines !== undefined
      ? { include_local_timelines: input.includeLocalTimelines }
      : {}),
    ...(input.traceTimelines
      ? { trace_timelines: input.traceTimelines }
      : {}),
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayTraceCostsSyncInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Optional source node ID override."),
  region: z.string().optional().describe("Optional region override."),
  traceId: z.string().optional().describe("Optional trace ID filter."),
  includeLocalCosts: z
    .boolean()
    .optional()
    .describe("When true, harvests local Catalyst trace cost profiles and model token efficiency metrics."),
  traceCosts: z
    .array(
      z.object({
        trace_cost_id: z.string().optional(),
        trace_id: z.string().min(1),
        trace_name: z.string().optional(),
        primary_model: z.string().optional(),
        prompt_tokens: z.number().int().nonnegative().optional(),
        completion_tokens: z.number().int().nonnegative().optional(),
        total_tokens: z.number().int().nonnegative().optional(),
        total_cost_usd: z.number().nonnegative().optional(),
        cost_efficient: z.boolean().optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit trace cost snapshots to federate."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelayTraceCostsSync(
  input: z.infer<typeof RelayTraceCostsSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelayTraceCosts({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.traceId ? { trace_id: input.traceId } : {}),
    ...(input.includeLocalCosts !== undefined
      ? { include_local_costs: input.includeLocalCosts }
      : {}),
    ...(input.traceCosts ? { trace_costs: input.traceCosts } : {}),
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayGuardrailVerdictsSyncInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Optional source node ID override."),
  region: z.string().optional().describe("Optional region override."),
  guardrailId: z.string().optional().describe("Optional guardrail ID filter."),
  includeLocalVerdicts: z
    .boolean()
    .optional()
    .describe("When true, harvests local Catalyst guardrail enforcement verdicts and violation findings."),
  guardrailVerdicts: z
    .array(
      z.object({
        guardrail_verdict_id: z.string().optional(),
        guardrail_id: z.string().min(1),
        guardrail_name: z.string().optional(),
        stage: z.enum(["input", "output", "tool"]).optional(),
        detector_type: z.string().optional(),
        action: z.enum(["allow", "warn", "redact", "block"]).optional(),
        allowed: z.boolean().optional(),
        findings_count: z.number().int().nonnegative().optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit guardrail verdict snapshots to federate."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelayGuardrailVerdictsSync(
  input: z.infer<typeof RelayGuardrailVerdictsSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelayGuardrailVerdicts({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.guardrailId ? { guardrail_id: input.guardrailId } : {}),
    ...(input.includeLocalVerdicts !== undefined
      ? { include_local_verdicts: input.includeLocalVerdicts }
      : {}),
    ...(input.guardrailVerdicts
      ? { guardrail_verdicts: input.guardrailVerdicts }
      : {}),
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayPromptCompilationsSyncInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Optional source node ID override."),
  region: z.string().optional().describe("Optional region override."),
  promptName: z.string().optional().describe("Optional prompt name filter."),
  includeLocalCompilations: z
    .boolean()
    .optional()
    .describe("When true, harvests local Catalyst prompt templates and variable compilation bindings."),
  promptCompilations: z
    .array(
      z.object({
        prompt_compilation_id: z.string().optional(),
        prompt_id: z.string().min(1),
        prompt_name: z.string().optional(),
        version: z.string().optional(),
        variables_count: z.number().int().nonnegative().optional(),
        bound_variables_count: z.number().int().nonnegative().optional(),
        compiled_length: z.number().int().nonnegative().optional(),
        all_variables_bound: z.boolean().optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit prompt compilation snapshots to federate."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelayPromptCompilationsSync(
  input: z.infer<typeof RelayPromptCompilationsSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelayPromptCompilations({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.promptName ? { prompt_name: input.promptName } : {}),
    ...(input.includeLocalCompilations !== undefined
      ? { include_local_compilations: input.includeLocalCompilations }
      : {}),
    ...(input.promptCompilations
      ? { prompt_compilations: input.promptCompilations }
      : {}),
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayRedTeamMatricesSyncInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Optional source node ID override."),
  region: z.string().optional().describe("Optional region override."),
  runId: z.string().optional().describe("Optional red-team run ID filter."),
  includeLocalMatrices: z
    .boolean()
    .optional()
    .describe("When true, harvests local Catalyst red-team attack category and adversarial probe matrices."),
  redteamMatrices: z
    .array(
      z.object({
        redteam_matrix_id: z.string().optional(),
        run_id: z.string().min(1),
        run_name: z.string().optional(),
        categories_count: z.number().int().nonnegative().optional(),
        total_probes_count: z.number().int().nonnegative().optional(),
        blocked_probes_count: z.number().int().nonnegative().optional(),
        overall_resilience_rate: z.number().min(0).max(1).optional(),
        zero_critical_breaches: z.boolean().optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit red-team matrix snapshots to federate."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelayRedTeamMatricesSync(
  input: z.infer<typeof RelayRedTeamMatricesSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelayRedTeamMatrices({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.runId ? { run_id: input.runId } : {}),
    ...(input.includeLocalMatrices !== undefined
      ? { include_local_matrices: input.includeLocalMatrices }
      : {}),
    ...(input.redteamMatrices
      ? { redteam_matrices: input.redteamMatrices }
      : {}),
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayBenchmarksSyncInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Optional source node ID override."),
  region: z.string().optional().describe("Optional region override."),
  suiteName: z.string().optional().describe("Optional benchmark suite name filter."),
  includeLocalBenchmarks: z
    .boolean()
    .optional()
    .describe("When true, harvests local Catalyst benchmark suites and SLA pass-rate metrics."),
  benchmarks: z
    .array(
      z.object({
        benchmark_id: z.string().optional(),
        suite_name: z.string().min(1),
        cases_count: z.number().int().nonnegative().optional(),
        passed_cases_count: z.number().int().nonnegative().optional(),
        pass_rate: z.number().min(0).max(1).optional(),
        p95_latency_ms: z.number().nonnegative().optional(),
        sla_compliant: z.boolean().optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit benchmark snapshots to federate."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelayBenchmarksSync(
  input: z.infer<typeof RelayBenchmarksSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelayBenchmarks({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.suiteName ? { suite_name: input.suiteName } : {}),
    ...(input.includeLocalBenchmarks !== undefined
      ? { include_local_benchmarks: input.includeLocalBenchmarks }
      : {}),
    ...(input.benchmarks ? { benchmarks: input.benchmarks } : {}),
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayStorageCompactionsSyncInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Optional source node ID override."),
  region: z.string().optional().describe("Optional region override."),
  includeLocalCompactions: z
    .boolean()
    .optional()
    .describe("When true, harvests local storage compaction and cursor-safe retention metrics."),
  storageCompactions: z
    .array(
      z.object({
        compaction_id: z.string().optional(),
        pruned_events_count: z.number().int().nonnegative().optional(),
        pruned_idempotency_keys_count: z.number().int().nonnegative().optional(),
        pruned_released_locks_count: z.number().int().nonnegative().optional(),
        remaining_events_count: z.number().int().nonnegative().optional(),
        cursor_safety_verified: z.boolean().optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit storage compaction snapshots to federate."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelayStorageCompactionsSync(
  input: z.infer<typeof RelayStorageCompactionsSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelayStorageCompactions({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.includeLocalCompactions !== undefined
      ? { include_local_compactions: input.includeLocalCompactions }
      : {}),
    ...(input.storageCompactions
      ? { storage_compactions: input.storageCompactions }
      : {}),
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayWorkflowReconciliationsSyncInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Optional source node ID override."),
  region: z.string().optional().describe("Optional region override."),
  workflowId: z.string().optional().describe("Optional workflow ID filter."),
  includeLocalReconciliations: z
    .boolean()
    .optional()
    .describe("When true, harvests local workflow reconciliations and auto-settlement snapshots."),
  workflowReconciliations: z
    .array(
      z.object({
        reconciliation_id: z.string().optional(),
        workflow_id: z.string().min(1),
        workflow_name: z.string().optional(),
        total_tasks_count: z.number().int().nonnegative().optional(),
        completed_tasks_count: z.number().int().nonnegative().optional(),
        settled_status: z
          .enum(["running", "completed", "failed", "cancelled"])
          .optional(),
        auto_settled: z.boolean().optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit workflow reconciliation snapshots to federate."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelayWorkflowReconciliationsSync(
  input: z.infer<typeof RelayWorkflowReconciliationsSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelayWorkflowReconciliations({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.workflowId ? { workflow_id: input.workflowId } : {}),
    ...(input.includeLocalReconciliations !== undefined
      ? { include_local_reconciliations: input.includeLocalReconciliations }
      : {}),
    ...(input.workflowReconciliations
      ? { workflow_reconciliations: input.workflowReconciliations }
      : {}),
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayFleetSweepsSyncInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Optional source node ID override."),
  region: z.string().optional().describe("Optional region override."),
  includeLocalSweeps: z
    .boolean()
    .optional()
    .describe("When true, harvests local agent batch heartbeat & stale lease sweep summaries."),
  fleetSweeps: z
    .array(
      z.object({
        sweep_id: z.string().optional(),
        scanned_agents_count: z.number().int().nonnegative().optional(),
        online_agents_count: z.number().int().nonnegative().optional(),
        swept_stale_agents_count: z.number().int().nonnegative().optional(),
        reclaimed_leases_count: z.number().int().nonnegative().optional(),
        zero_stale_leases: z.boolean().optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit fleet sweep snapshots to federate."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelayFleetSweepsSync(
  input: z.infer<typeof RelayFleetSweepsSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelayFleetSweeps({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.includeLocalSweeps !== undefined
      ? { include_local_sweeps: input.includeLocalSweeps }
      : {}),
    ...(input.fleetSweeps ? { fleet_sweeps: input.fleetSweeps } : {}),
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayMulticastsSyncInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Optional source node ID override."),
  region: z.string().optional().describe("Optional region override."),
  targetCapability: z.string().optional().describe("Optional target capability filter."),
  includeLocalMulticasts: z
    .boolean()
    .optional()
    .describe("When true, harvests local agent capability multicast & broadcast delivery summaries."),
  multicasts: z
    .array(
      z.object({
        multicast_id: z.string().optional(),
        target_capability: z.string().min(1),
        matched_agents_count: z.number().int().nonnegative().optional(),
        delivered_messages_count: z.number().int().nonnegative().optional(),
        delivery_rate: z.number().min(0).max(1).optional(),
        full_delivery_verified: z.boolean().optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit multicast delivery snapshots to federate."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelayMulticastsSync(
  input: z.infer<typeof RelayMulticastsSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelayMulticasts({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.targetCapability
      ? { target_capability: input.targetCapability }
      : {}),
    ...(input.includeLocalMulticasts !== undefined
      ? { include_local_multicasts: input.includeLocalMulticasts }
      : {}),
    ...(input.multicasts ? { multicasts: input.multicasts } : {}),
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayLockTransfersSyncInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Optional source node ID override."),
  region: z.string().optional().describe("Optional region override."),
  lockId: z.string().optional().describe("Optional lock ID filter."),
  includeLocalTransfers: z
    .boolean()
    .optional()
    .describe("When true, harvests local path lock ownership transfer & atomic lease handoff summaries."),
  lockTransfers: z
    .array(
      z.object({
        transfer_id: z.string().optional(),
        lock_id: z.string().min(1),
        from_agent_id: z.string().optional(),
        to_agent_id: z.string().optional(),
        paths_count: z.number().int().nonnegative().optional(),
        ttl_seconds: z.number().int().positive().optional(),
        atomic_handoff_verified: z.boolean().optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit lock transfer snapshots to federate."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelayLockTransfersSync(
  input: z.infer<typeof RelayLockTransfersSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelayLockTransfers({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.lockId ? { lock_id: input.lockId } : {}),
    ...(input.includeLocalTransfers !== undefined
      ? { include_local_transfers: input.includeLocalTransfers }
      : {}),
    ...(input.lockTransfers ? { lock_transfers: input.lockTransfers } : {}),
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayTaskRequeuesSyncInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Optional source node ID override."),
  region: z.string().optional().describe("Optional region override."),
  taskId: z.string().optional().describe("Optional task ID filter."),
  includeLocalRequeues: z
    .boolean()
    .optional()
    .describe("When true, harvests local failed/cancelled task requeue & dead-letter revival summaries."),
  taskRequeues: z
    .array(
      z.object({
        requeue_id: z.string().optional(),
        task_id: z.string().min(1),
        previous_status: z
          .enum(["failed", "cancelled", "dead_letter"])
          .optional(),
        revived_dependents_count: z.number().int().nonnegative().optional(),
        reset_attempts_count: z.number().int().nonnegative().optional(),
        revival_verified: z.boolean().optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit task requeue snapshots to federate."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelayTaskRequeuesSync(
  input: z.infer<typeof RelayTaskRequeuesSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelayTaskRequeues({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.taskId ? { task_id: input.taskId } : {}),
    ...(input.includeLocalRequeues !== undefined
      ? { include_local_requeues: input.includeLocalRequeues }
      : {}),
    ...(input.taskRequeues ? { task_requeues: input.taskRequeues } : {}),
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const RelayWebhookRedrivesSyncInputSchema = z.object({
  sourceNodeId: z.string().optional().describe("Optional source node ID override."),
  region: z.string().optional().describe("Optional region override."),
  webhookId: z.string().optional().describe("Optional webhook ID filter."),
  includeLocalRedrives: z
    .boolean()
    .optional()
    .describe("When true, harvests local webhook dead-letter redrive & delivery replay summaries."),
  webhookRedrives: z
    .array(
      z.object({
        redrive_id: z.string().optional(),
        webhook_id: z.string().min(1),
        event_type: z.string().optional(),
        redriven_deliveries_count: z.number().int().nonnegative().optional(),
        succeeded_deliveries_count: z.number().int().nonnegative().optional(),
        replay_verified: z.boolean().optional(),
        source_node_id: z.string().optional(),
        region: z.string().optional(),
      }),
    )
    .optional()
    .describe("Optional explicit webhook redrive snapshots to federate."),
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
});

export async function handleRelayWebhookRedrivesSync(
  input: z.infer<typeof RelayWebhookRedrivesSyncInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.syncRelayWebhookRedrives({
    ...(input.sourceNodeId ? { source_node_id: input.sourceNodeId } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.webhookId ? { webhook_id: input.webhookId } : {}),
    ...(input.includeLocalRedrives !== undefined
      ? { include_local_redrives: input.includeLocalRedrives }
      : {}),
    ...(input.webhookRedrives
      ? { webhook_redrives: input.webhookRedrives }
      : {}),
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}
