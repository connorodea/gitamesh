import { z } from "zod";

/**
 * Gitamesh Cloud Relay, Reverse-Tunnel Agent Bridge & Federated Internet Agent Mesh
 * ("Universal Agent Mesh / MCP for All Agents Across the Internet").
 */

export const RELAY_NODE_ROLES = ["hub", "edge", "hybrid"] as const;
export type RelayNodeRole = (typeof RELAY_NODE_ROLES)[number];
export const RelayNodeRoleSchema = z.enum(RELAY_NODE_ROLES);

export const RELAY_TRANSPORT_MODES = [
  "direct-https",
  "reverse-tunnel",
  "ssh-tunnel",
  "auto",
] as const;
export type RelayTransportMode = (typeof RELAY_TRANSPORT_MODES)[number];
export const RelayTransportModeSchema = z.enum(RELAY_TRANSPORT_MODES);

export const RELAY_RPC_METHODS = [
  "agent.message",
  "agent.steer",
  "agent.exec",
  "tool.call",
  "mcp.call",
  "task.dispatch",
  "ping",
] as const;
export type RelayRpcMethod = (typeof RELAY_RPC_METHODS)[number];
export const RelayRpcMethodSchema = z.enum(RELAY_RPC_METHODS);

export const RelayExposedToolSchema = z.object({
  name: z.string().min(1),
  description: z.string(),
  node_id: z.string(),
  agent_id: z.string().nullable().optional(),
  input_schema: z.record(z.string(), z.unknown()).default({}),
});
export type RelayExposedTool = z.infer<typeof RelayExposedToolSchema>;

export const RelayFederatedAgentSchema = z.object({
  agent_id: z.string(),
  display_name: z.string(),
  runtime: z.string(),
  status: z.string(),
  capabilities: z.array(z.string()),
  node_id: z.string(),
  node_name: z.string(),
  region: z.string(),
  transport: RelayTransportModeSchema,
  address: z.string(),
  ssh_target: z.string().nullable().optional(),
  last_seen_at: z.string(),
});
export type RelayFederatedAgent = z.infer<typeof RelayFederatedAgentSchema>;

export const RelayNodeConfigSchema = z.object({
  namespace_id: z.string(),
  node_id: z.string(),
  display_name: z.string(),
  role: RelayNodeRoleSchema,
  region: z.string(),
  public_url: z.string().nullable(),
  hub_url: z.string().nullable(),
  has_shared_secret: z.boolean(),
  ssh_host: z.string().nullable(),
  ssh_port: z.number().int().min(1).max(65535),
  ssh_user: z.string(),
  remote_forward_port: z.number().int().min(1).max(65535),
  auto_expose_local_agents: z.boolean(),
  exposed_tools: z.array(RelayExposedToolSchema),
  updated_at: z.string(),
});
export type RelayNodeConfig = z.infer<typeof RelayNodeConfigSchema>;

export const RelayPeerNodeSchema = z.object({
  node_id: z.string(),
  namespace_id: z.string(),
  display_name: z.string(),
  role: RelayNodeRoleSchema,
  region: z.string(),
  endpoint_url: z.string().nullable(),
  transport: RelayTransportModeSchema,
  ssh_host: z.string().nullable().optional(),
  ssh_port: z.number().int().optional(),
  ssh_user: z.string().optional(),
  has_shared_secret: z.boolean(),
  status: z.enum(["online", "tunnel_active", "unreachable", "offline"]),
  capabilities: z.array(z.string()),
  agents: z.array(RelayFederatedAgentSchema),
  tools: z.array(RelayExposedToolSchema),
  latency_ms: z.number().nonnegative().nullable(),
  last_heartbeat_at: z.string(),
});
export type RelayPeerNode = z.infer<typeof RelayPeerNodeSchema>;

export const RelayFrameResponseSchema = z.object({
  ok: z.boolean(),
  result: z.record(z.string(), z.unknown()).nullable().optional(),
  error: z.string().nullable().optional(),
  responded_by_node: z.string(),
  responded_by_agent: z.string().nullable().optional(),
  responded_at: z.string(),
  latency_ms: z.number().nonnegative(),
  signature_verified: z.boolean(),
});
export type RelayFrameResponse = z.infer<typeof RelayFrameResponseSchema>;

export const RelayFrameSchema = z.object({
  frame_id: z.string(),
  namespace_id: z.string(),
  source_node_id: z.string(),
  source_agent: z.string().nullable().optional(),
  target_node_id: z.string(),
  target_agent: z.string().nullable().optional(),
  method: RelayRpcMethodSchema,
  tool_name: z.string().nullable().optional(),
  params: z.record(z.string(), z.unknown()),
  signature: z.string(),
  status: z.enum(["queued", "delivered", "responded", "failed", "expired"]),
  response: RelayFrameResponseSchema.nullable().optional(),
  created_at: z.string(),
  expires_at: z.number().int(),
});
export type RelayFrame = z.infer<typeof RelayFrameSchema>;

export const RelaySshSpecSchema = z.object({
  node_id: z.string(),
  target_agent: z.string().nullable(),
  mesh_uri: z.string(),
  ssh_reverse_tunnel_cmd: z.string(),
  ssh_local_forward_cmd: z.string(),
  ssh_interactive_attach_cmd: z.string(),
  websocket_tunnel_url: z.string(),
  http_rpc_endpoint: z.string(),
});
export type RelaySshSpec = z.infer<typeof RelaySshSpecSchema>;
