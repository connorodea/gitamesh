import { z } from "zod";
import type { DaemonClient } from "../internal-client.js";
import { ToolErrorSchema, fromDaemonResult, type ToolError } from "../tool-result.js";

const id = z.string().min(1);
const record = z.record(z.string(), z.unknown());

export const RegisterDeviceInputSchema = z.object({
  hostname: z.string().min(1).describe("Device hostname or network identifier."),
  displayName: z.string().min(1).describe("Human-readable device label."),
  agentId: id.describe("Agent ID running on this device."),
  namespaceId: z.string().min(1).optional().describe("Namespace ID (default 'default')."),
  capabilities: z.array(z.string()).optional().describe("Capability tags (e.g., ['gpu', 'cuda:12.0'])."),
  metadata: record.optional(),
});
export type RegisterDeviceInput = z.infer<typeof RegisterDeviceInputSchema>;

export const RegisterDeviceOutputSchema = z.union([
  z.object({ ok: z.literal(true), device: record }),
  ToolErrorSchema,
]);

export async function handleRegisterDevice(
  input: RegisterDeviceInput,
  client: DaemonClient,
): Promise<{ ok: true; device: Record<string, unknown> } | ToolError> {
  const result = await client.registerDevice({
    hostname: input.hostname,
    display_name: input.displayName,
    agent_id: input.agentId,
    ...(input.namespaceId ? { namespace_id: input.namespaceId } : {}),
    ...(input.capabilities ? { capabilities: input.capabilities } : {}),
    ...(input.metadata ? { metadata: input.metadata } : {}),
  });
  return fromDaemonResult(result, (device) => ({
    ok: true as const,
    device,
  }));
}

export const ListDevicesInputSchema = z.object({
  capability: z.string().min(1).optional().describe("Filter devices by capability tag."),
  namespaceId: z.string().min(1).optional().describe("Filter devices by namespace ID."),
  status: z.enum(["registered", "online", "stale", "offline"]).optional(),
});
export type ListDevicesInput = z.infer<typeof ListDevicesInputSchema>;

export const ListDevicesOutputSchema = z.union([
  z.object({ ok: z.literal(true), devices: z.array(record) }),
  ToolErrorSchema,
]);

export async function handleListDevices(
  input: ListDevicesInput,
  client: DaemonClient,
): Promise<{ ok: true; devices: Record<string, unknown>[] } | ToolError> {
  const result = await client.listDevices({
    capability: input.capability,
    namespaceId: input.namespaceId,
    status: input.status,
  });
  return fromDaemonResult(result, (data) => ({
    ok: true as const,
    devices: data.devices as Record<string, unknown>[],
  }));
}

export const HeartbeatDeviceInputSchema = z.object({
  deviceId: id.describe("Registered device ID to heartbeat."),
});
export type HeartbeatDeviceInput = z.infer<typeof HeartbeatDeviceInputSchema>;

export const HeartbeatDeviceOutputSchema = z.union([
  z.object({ ok: z.literal(true), device: record }),
  ToolErrorSchema,
]);

export async function handleHeartbeatDevice(
  input: HeartbeatDeviceInput,
  client: DaemonClient,
): Promise<{ ok: true; device: Record<string, unknown> } | ToolError> {
  const result = await client.heartbeatDevice(input.deviceId);
  return fromDaemonResult(result, (device) => ({
    ok: true as const,
    device,
  }));
}
