import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AccessMode } from "@gitamesh/protocol";
import type { DaemonClient } from "./internal-client.js";
import { handleStatus } from "./tools/status.js";

function jsonResourceResult(uri: URL, payload: unknown) {
  return {
    contents: [
      {
        uri: uri.href,
        mimeType: "application/json",
        text: JSON.stringify(payload, null, 2),
      },
    ],
  };
}

/**
 * Registers zero-side-effect `gitamesh://*` MCP Resources and reusable
 * multi-agent coordination MCP Prompts on `McpServer` so Claude Code,
 * Antigravity, and Codex clients can inspect mesh state via `read_resource`
 * and invoke structured coordination workflows.
 */
export function registerMcpResourcesAndPrompts(
  server: McpServer,
  client: DaemonClient,
  daemonUrl: string,
  accessMode?: AccessMode,
): void {
  server.registerResource(
    "gitamesh-status",
    "gitamesh://status",
    {
      title: "Gitamesh Live Mesh Status",
      description: "Live daemon reachability, open task breakdown, and active resource claims.",
      mimeType: "application/json",
    },
    async (uri) => {
      const status = await handleStatus({}, client, daemonUrl, accessMode);
      return jsonResourceResult(uri, status);
    },
  );

  server.registerResource(
    "gitamesh-agents",
    "gitamesh://agents",
    {
      title: "Registered & Online Mesh Agents",
      description: "All registered Claude Code, Antigravity, Codex, and custom agent sessions.",
      mimeType: "application/json",
    },
    async (uri) => {
      const res = await client.listAgents();
      return jsonResourceResult(
        uri,
        res.ok ? res.data : { ok: false, error: res.unreachable ? res.detail : res.problem },
      );
    },
  );

  server.registerResource(
    "gitamesh-locks",
    "gitamesh://locks",
    {
      title: "Active Advisory Path Locks",
      description: "Currently held advisory file/glob path locks across repositories.",
      mimeType: "application/json",
    },
    async (uri) => {
      const res = await client.listLocks();
      return jsonResourceResult(
        uri,
        res.ok ? res.data : { ok: false, error: res.unreachable ? res.detail : res.problem },
      );
    },
  );

  server.registerResource(
    "gitamesh-schema",
    "gitamesh://schema",
    {
      title: "Durable Storage Schema Version & Migrations",
      description: "Applied schema_migrations records and up_to_date status from GET /v1/schema.",
      mimeType: "application/json",
    },
    async (uri) => {
      const res = await client.getSchemaStatus();
      return jsonResourceResult(
        uri,
        res.ok ? res.data : { ok: false, error: res.unreachable ? res.detail : res.problem },
      );
    },
  );

  server.registerResource(
    "gitamesh-openapi",
    "gitamesh://openapi",
    {
      title: "Gitamesh Daemon OpenAPI 3.1.0 Specification",
      description: "Live machine-readable OpenAPI 3.1.0 contract from GET /openapi.json.",
      mimeType: "application/json",
    },
    async (uri) => {
      const res = await client.getOpenApiSpec();
      return jsonResourceResult(
        uri,
        res.ok ? res.data : { ok: false, error: res.unreachable ? res.detail : res.problem },
      );
    },
  );

  server.registerResource(
    "gitamesh-scorecard",
    "gitamesh://scorecard",
    {
      title: "Fleet SLA, Reliability, Collaboration & Catalyst Cost Scorecard",
      description:
        "Per-agent and fleet-wide SLA compliance, attempt completion rates, message responsiveness, and Catalyst token/USD costs from GET /v1/analytics/scorecard.",
      mimeType: "application/json",
    },
    async (uri) => {
      const res = await client.getAnalyticsScorecard();
      return jsonResourceResult(
        uri,
        res.ok ? res.data : { ok: false, error: res.unreachable ? res.detail : res.problem },
      );
    },
  );

  server.registerResource(
    "gitamesh-anomalies",
    "gitamesh://anomalies",
    {
      title: "Catalyst Trace Anomaly & Outlier Report",
      description:
        "Statistical latency/token/cost outliers, tool-retry storms, error-span cascades, and silent empty completions from GET /v1/traces/anomalies.",
      mimeType: "application/json",
    },
    async (uri) => {
      const res = await client.detectTraceAnomalies({ limit: 100 });
      return jsonResourceResult(
        uri,
        res.ok ? res.data : { ok: false, error: res.unreachable ? res.detail : res.problem },
      );
    },
  );

  server.registerResource(
    "gitamesh-workflows",
    "gitamesh://workflows",
    {
      title: "Mesh Workflows & Settlement Breakdown",
      description:
        "Dry-run reconciled lifecycle status and task settlement counts across all workflows from POST /v1/workflows/reconcile (dry_run=true).",
      mimeType: "application/json",
    },
    async (uri) => {
      const res = await client.reconcileWorkflows({ dry_run: true });
      return jsonResourceResult(
        uri,
        res.ok ? res.data : { ok: false, error: res.unreachable ? res.detail : res.problem },
      );
    },
  );

  server.registerResource(
    "gitamesh-integrity",
    "gitamesh://integrity",
    {
      title: "Storage Invariants & Referential Integrity Audit",
      description:
        "Read-only coordination invariant and schema health check from GET /v1/admin/integrity.",
      mimeType: "application/json",
    },
    async (uri) => {
      const res = await client.getAdminIntegrity();
      return jsonResourceResult(
        uri,
        res.ok ? res.data : { ok: false, error: res.unreachable ? res.detail : res.problem },
      );
    },
  );

  server.registerResource(
    "gitamesh-pushgate",
    "gitamesh://pushgate",
    {
      title: "Pushgate Human-in-the-Loop Control Plane State",
      description:
        "Live Pushgate approval mode, ntfy topic, system idle seconds, pending lock-screen approval/question requests, and audit log from GET /v1/pushgate/state.",
      mimeType: "application/json",
    },
    async (uri) => {
      const res = await client.getPushgateState();
      return jsonResourceResult(
        uri,
        res.ok ? res.data : { ok: false, error: res.unreachable ? res.detail : res.problem },
      );
    },
  );

  server.registerResource(
    "gitamesh-relay",
    "gitamesh://relay",
    {
      title: "Cloud Relay & Federated Internet Agent Mesh State",
      description:
        "Live Cloud Relay node identity, connected internet peers/tunnels, federated cross-mesh agent directory (mesh://<node>/<agent>), exposed tools, queued reverse-tunnel frames, SSH tunnel specs, active virtual SSH sessions, and federated LoopMem memories.",
      mimeType: "application/json",
    },
    async (uri) => {
      const [res, sessionsRes, syncRes, tracesRes, routesRes, topoRes, digestRes] = await Promise.all([
        client.getRelayState(),
        client.listRelaySessions({ limit: 20 }),
        client.syncRelayFederation({}),
        client.syncRelayTraces({ include_local_catalyst_traces: false }),
        client.getRelayRoutingTable(),
        client.getRelayTopology(),
        client.getRelayDigest(),
      ]);
      return jsonResourceResult(
        uri,
        res.ok
          ? {
              ...res.data,
              virtual_ssh_sessions: sessionsRes.ok ? sessionsRes.data.sessions : [],
              federated_memories: syncRes.ok ? syncRes.data.memories : [],
              federated_traces: tracesRes.ok ? tracesRes.data.traces : [],
              routing_table: routesRes.ok ? routesRes.data.routes : [],
              topology: topoRes.ok ? topoRes.data : null,
              mesh_digest: digestRes.ok ? digestRes.data : null,
            }
          : { ok: false, error: res.unreachable ? res.detail : res.problem },
      );
    },
  );

  // --- Multi-Agent Coordination Prompts ------------------------------------

  server.registerPrompt(
    "gitamesh_coordinate_wave",
    {
      title: "Coordinate Multi-Agent Engineering Wave",
      description:
        "Generates a step-by-step protocol for checking peer messages, acquiring advisory path locks, claiming tasks with fencing tokens, and broadcasting wave completion.",
      argsSchema: {
        agentId: z.string().min(1).describe("Your Gitamesh agent_id (e.g. agent_i_4d)."),
        repositoryId: z.string().min(1).describe("Target repository_id."),
        objective: z.string().min(1).describe("Summary of the wave objective."),
      },
    },
    async ({ agentId, repositoryId, objective }) => ({
      description: `Multi-agent wave coordination checklist for ${agentId} on ${repositoryId}`,
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: [
              `Coordinate execution of "${objective}" as agent \`${agentId}\` on repository \`${repositoryId}\`:`,
              `1. Call \`gitamesh_pulse_agent_session\` (\`{ agentId: "${agentId}", repositoryId: "${repositoryId}" }\`) to heartbeat your session, renew active attempt leases & held locks, and inspect unread messages in one call.`,
              `2. Call \`gitamesh_check_locks\` or \`gitamesh_list_locks\` (\`{ repositoryId: "${repositoryId}" }\`) to verify target file paths have no conflicting holders.`,
              `3. Claim or instantiate tasks (\`gitamesh_claim_task\` / \`gitamesh_instantiate_workflow\`), then call \`gitamesh_acquire_lock\` on target globs before editing.`,
              `4. Release locks (\`gitamesh_release_all_locks\` / \`gitamesh_release_lock\`), complete tasks (\`gitamesh_complete_task\`), reconcile workflow status (\`gitamesh_reconcile_workflows\`), and notify peer cohorts via \`gitamesh_multicast_message\`.`,
            ].join("\n"),
          },
        },
      ],
    }),
  );

  server.registerPrompt(
    "gitamesh_handoff_review",
    {
      title: "Peer / Lead-Agent Approval or Task Handoff",
      description:
        "Structures a clean cross-agent task handoff or approval-gate review between Claude Code and Antigravity sessions.",
      argsSchema: {
        fromAgentId: z.string().min(1).describe("Worker agent_id initiating handoff or review."),
        toAgentId: z.string().min(1).describe("Reviewer / recipient agent_id."),
        taskId: z.string().min(1).describe("Task ID being handed off or entering review."),
        summary: z.string().min(1).describe("Concise summary of changes and verification evidence."),
      },
    },
    async ({ fromAgentId, toAgentId, taskId, summary }) => ({
      description: `Review or ownership handoff for task ${taskId} from ${fromAgentId} to ${toAgentId}`,
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: [
              `Execute a structured handoff from \`${fromAgentId}\` to \`${toAgentId}\` for task \`${taskId}\`:`,
              `- Summary & test evidence: ${summary}`,
              `- For direct ownership handoff: call \`gitamesh_handoff_task\` (\`{ taskId: "${taskId}", fromAgentId: "${fromAgentId}", toAgentId: "${toAgentId}", summary: ${JSON.stringify(summary)} }\`) to atomically release held locks, yield the attempt lease back to queued, append a handoff note, and message \`${toAgentId}\`.`,
              `- For approval-gate review while keeping ownership: call \`gitamesh_request_task_approval\` (\`approverAgentId: "${toAgentId}"\`) so \`${toAgentId}\` can call \`gitamesh_approve_task\` or \`gitamesh_reject_task_approval\`.`,
            ].join("\n"),
          },
        },
      ],
    }),
  );

  server.registerPrompt(
    "gitamesh_resolve_lock_conflict",
    {
      title: "Resolve Advisory Path Lock Contention",
      description:
        "Guides an agent through non-destructively resolving an overlapping advisory path lock with a peer session.",
      argsSchema: {
        agentId: z.string().min(1).describe("Your agent_id."),
        repositoryId: z.string().min(1).describe("Repository ID where lock contention occurred."),
        conflictingPaths: z.string().min(1).describe("Comma-separated paths/globs needed."),
      },
    },
    async ({ agentId, repositoryId, conflictingPaths }) => ({
      description: `Resolve path lock contention on ${conflictingPaths} in ${repositoryId}`,
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: [
              `Agent \`${agentId}\` encountered path lock contention on \`${conflictingPaths}\` in \`${repositoryId}\`:`,
              `1. Call \`gitamesh_check_locks\` (\`{ repositoryId: "${repositoryId}", paths: ${JSON.stringify(conflictingPaths.split(",").map((s) => s.trim()))}, agentId: "${agentId}" }\`) to inspect the holder \`agent_id\`, \`task_id\`, and \`expires_at\`.`,
              `2. Never edit locked files without coordination. Message the holder via \`gitamesh_send_message\` requesting an ETA or atomic \`gitamesh_transfer_lock\`.`,
              `3. Switch to an unblocked non-overlapping task via \`gitamesh_list_tasks\` (\`{ repositoryId: "${repositoryId}", unclaimed: true }\`) until the lock is transferred or released.`,
            ].join("\n"),
          },
        },
      ],
    }),
  );

  server.registerPrompt(
    "gitamesh_triage_anomalies",
    {
      title: "Triage Catalyst Trace Anomalies & Stale Fleet Sessions",
      description:
        "Guides an operator or lead agent through diagnosing statistical trace outliers, tool-retry storms, and stale agent locks.",
      argsSchema: {
        repositoryId: z.string().min(1).describe("Repository ID to audit."),
      },
    },
    async ({ repositoryId }) => ({
      description: `Triage trace anomalies and fleet hygiene for ${repositoryId}`,
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: [
              `Run a full operational & Catalyst anomaly triage for repository \`${repositoryId}\`:`,
              `1. Call \`gitamesh_detect_trace_anomalies\` (\`{ repositoryId: "${repositoryId}" }\`) to surface latency spikes, token/cost outliers, tool-retry storms, and silent empty completions.`,
              `2. Call \`gitamesh_sweep_stale_agents\` (\`{ dryRun: true }\`) to preview any stale agent sessions holding orphaned path locks or task leases.`,
              `3. Call \`gitamesh_reconcile_workflows\` (\`{ repositoryId: "${repositoryId}", dryRun: true }\`) to check for workflows ready to settle.`,
            ].join("\n"),
          },
        },
      ],
    }),
  );

  server.registerPrompt(
    "gitamesh_coordinate_cloud_relay",
    {
      title: "Coordinate Remote Agents Across the Cloud Relay Internet Mesh",
      description:
        "Guides an agent or operator through discovering federated mesh://<node>/<agent> peers, executing virtual SSH commands, invoking remote MCP tools, and syncing LoopMem shared memories across the internet.",
      argsSchema: {
        targetMeshUri: z
          .string()
          .min(1)
          .describe("Target mesh://<node>/<agent> URI (e.g. mesh://node_cloud_us/agent_2_6)."),
        objective: z
          .string()
          .min(1)
          .describe("Cross-mesh coordination objective or remote task description."),
      },
    },
    async ({ targetMeshUri, objective }) => ({
      description: `Coordinate remote agent ${targetMeshUri} across the Cloud Relay internet mesh`,
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: [
              `Coordinate "${objective}" with remote agent \`${targetMeshUri}\` over the Gitamesh Cloud Relay internet mesh:`,
              `1. Read \`gitamesh://relay\` or call \`gitamesh_relay_status\` to inspect connected peers, federated \`mesh://<node>/<agent>\` agents, exposed MCP tools, and active tunnels.`,
              `2. Call \`gitamesh_relay_exec\` (\`{ targetAgent: "${targetMeshUri}", command: "digest" }\`) to run a virtual SSH wakeup digest on \`${targetMeshUri}\` (or pass \`requirePushgateApproval: true\` for privileged remote commands).`,
              `3. Call \`gitamesh_relay_rpc\` (\`{ targetAgent: "${targetMeshUri}", method: "mcp.call", toolName: "gitamesh.search.mesh", params: { query: ${JSON.stringify(objective)} } }\`) to invoke remote MCP tools or dispatch tasks across direct HTTPS or NAT-traversing reverse tunnels.`,
              `4. Call \`gitamesh_relay_sync\` to replicate LoopMem shared memories and federated peer directories across Cloud Relay nodes.`,
            ].join("\n"),
          },
        },
      ],
    }),
  );
}
