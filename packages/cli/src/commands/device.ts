import { Command } from "commander";

import { createClient } from "../context.js";
import type { CliDeps } from "../context.js";
import { CliError, printJson, printTable } from "../output.js";

interface DeviceRecord {
  device_id: string;
  namespace_id: string;
  hostname: string;
  display_name: string;
  status: string;
  capabilities: string[];
  agent_id: string;
  last_heartbeat_at: string | null;
  created_at: string;
  metadata?: Record<string, unknown>;
}

export function registerDeviceCommands(program: Command, deps: CliDeps): void {
  const device = program
    .command("device")
    .description("Multi-device mesh registration, capability discovery, and heartbeats");

  device
    .command("register")
    .description("Register a new worker device with the daemon")
    .requiredOption("--hostname <hostname>", "device hostname or network identifier")
    .requiredOption("--display-name <name>", "human-readable device name")
    .requiredOption("--agent-id <id>", "agent id running on this device")
    .option("--namespace-id <id>", "namespace id", "default")
    .option("--capability <cap>", "a capability tag, e.g. gpu or cuda:12.0 (repeatable)", collect, [] as string[])
    .option("--idempotency-key <key>", "idempotency key for safe retries")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        hostname: string;
        displayName: string;
        agentId: string;
        namespaceId: string;
        capability: string[];
        idempotencyKey?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const result = (await client.registerDevice(
          {
            namespace_id: options.namespaceId,
            hostname: options.hostname,
            display_name: options.displayName,
            agent_id: options.agentId,
            capabilities: options.capability,
          },
          { idempotencyKey: options.idempotencyKey },
        )) as DeviceRecord;
        if (options.json) {
          printJson(deps.sink, result);
        } else {
          deps.sink.log(`Device ${result.device_id} registered (${result.hostname}).`);
        }
      },
    );

  device
    .command("heartbeat <deviceId>")
    .description("Send a heartbeat for a device (transitions status -> online)")
    .option("--json", "machine-readable output", false)
    .action(async (deviceId: string, options: { json: boolean }) => {
      const { client } = await createClient(deps);
      const result = await client.heartbeatDevice(deviceId);
      if (options.json) {
        printJson(deps.sink, result);
      } else {
        deps.sink.log(`Heartbeat sent for device ${deviceId}.`);
      }
    });

  device
    .command("list")
    .description("List registered devices")
    .option("--capability <cap>", "filter by capability tag")
    .option("--namespace-id <id>", "filter by namespace id")
    .option("--status <status>", "filter by device status")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        capability?: string;
        namespaceId?: string;
        status?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const result = (await client.listDevices({
          capability: options.capability,
          namespaceId: options.namespaceId,
          status: options.status,
        })) as { devices?: DeviceRecord[] };
        const devices = result.devices ?? [];
        if (options.json) {
          printJson(deps.sink, devices);
        } else {
          printTable(
            deps.sink,
            ["device_id", "hostname", "display_name", "status", "agent_id", "capabilities", "last_heartbeat_at"],
            devices.map((d) => ({
              device_id: d.device_id,
              hostname: d.hostname,
              display_name: d.display_name,
              status: d.status,
              agent_id: d.agent_id,
              capabilities: (d.capabilities ?? []).join(","),
              last_heartbeat_at: d.last_heartbeat_at,
            })),
          );
        }
      },
    );

  device
    .command("show <deviceId>")
    .description("Show details for a device")
    .option("--json", "machine-readable output", false)
    .action(async (deviceId: string, _options: { json: boolean }) => {
      const { client } = await createClient(deps);
      const result = await client.getDevice(deviceId);
      printJson(deps.sink, result);
    });

  device
    .command("update <deviceId>")
    .description("Update a device's display name, status, or capabilities")
    .option("--display-name <name>", "new display name")
    .option("--status <status>", "registered | online | stale | offline")
    .option("--capability <cap>", "replace capabilities with these tags (repeatable)", collect, [] as string[])
    .option("--clear-capabilities", "remove all capabilities", false)
    .option("--json", "machine-readable output", false)
    .action(
      async (
        deviceId: string,
        options: {
          displayName?: string;
          status?: string;
          capability: string[];
          clearCapabilities: boolean;
          json: boolean;
        },
      ) => {
        if (options.clearCapabilities && options.capability.length > 0) {
          throw new CliError("--clear-capabilities and --capability cannot be used together");
        }
        const body: Record<string, unknown> = {};
        if (options.displayName !== undefined) body.display_name = options.displayName;
        if (options.status !== undefined) body.status = options.status;
        if (options.capability.length > 0) body.capabilities = options.capability;
        if (options.clearCapabilities) body.capabilities = [];
        if (Object.keys(body).length === 0) {
          throw new CliError("nothing to update: give --display-name, --status, --capability, or --clear-capabilities");
        }
        const { client } = await createClient(deps);
        const result = await client.updateDevice(deviceId, body);
        if (options.json) {
          printJson(deps.sink, result);
        } else {
          deps.sink.log(`Device ${deviceId} updated.`);
        }
      },
    );
}

function collect(value: string, previous: string[]): string[] {
  return [...previous, value];
}
