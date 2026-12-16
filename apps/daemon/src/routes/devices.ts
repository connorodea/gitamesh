import { z } from "zod";
import type { FastifyInstance } from "fastify";
import { DeviceStateSchema, type Device } from "@gitamesh/protocol";
import type { StorageAdapter } from "@gitamesh/core";
import { requireScope } from "../auth.js";
import { sendError } from "../problem.js";
import { sendInvalidRequest } from "../collab.js";
import { getIdempotencyKey, withIdempotency } from "../idempotency.js";
import type { EventBroadcaster } from "../events-bus.js";
import type { RateLimiter } from "../rate-limit.js";

const RegisterDeviceBody = z.object({
  namespace_id: z.string().min(1).default("default"),
  hostname: z.string().min(1),
  display_name: z.string().min(1),
  capabilities: z.array(z.string()).default([]),
  agent_id: z.string().min(1),
  metadata: z.record(z.string(), z.unknown()).default({}),
});

const UpdateDeviceBody = z.object({
  display_name: z.string().min(1).optional(),
  capabilities: z.array(z.string()).optional(),
  status: DeviceStateSchema.optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

const ListDevicesQuery = z.object({
  capability: z.string().min(1).optional(),
  namespaceId: z.string().min(1).optional(),
  status: DeviceStateSchema.optional(),
});

export function registerDeviceRoutes(
  app: FastifyInstance,
  storage: StorageAdapter,
  broadcaster: EventBroadcaster,
  rateLimiter: RateLimiter,
): void {
  const readDevicePreHandler = requireScope(storage, "device:read", {
    additionalAcceptedScopes: ["agent:read", "repository:read"],
  });

  app.post(
    "/v1/devices",
    { preHandler: requireScope(storage, "device:register", { rateLimiter }) },
    async (request, reply) => {
      const parsed = RegisterDeviceBody.safeParse(request.body ?? {});
      if (!parsed.success) {
        return sendInvalidRequest(reply, parsed.error);
      }
      const idempotencyKey = getIdempotencyKey(request);
      try {
        const { result: device, replayed } = storage.transaction(() =>
          withIdempotency<Device>(
            storage,
            "createDevice",
            idempotencyKey,
            () => {
              const now = storage.now();
              const created: Device = {
                device_id: storage.generateId("device"),
                namespace_id: parsed.data.namespace_id,
                hostname: parsed.data.hostname,
                display_name: parsed.data.display_name,
                capabilities: parsed.data.capabilities,
                status: "registered",
                agent_id: parsed.data.agent_id,
                last_heartbeat_at: null,
                created_at: now,
                metadata: parsed.data.metadata,
              };
              storage.saveDevice(created);
              storage.appendEvent({
                schema_version: 1,
                event_type: "device.registered",
                occurred_at: now,
                namespace_id: created.namespace_id,
                repository_id: null,
                workflow_id: null,
                task_id: null,
                attempt_id: null,
                agent_id: created.agent_id,
                workspace_session_id: null,
                correlation_id: null,
                causation_id: null,
                idempotency_key: idempotencyKey ?? null,
                payload: {
                  device_id: created.device_id,
                  hostname: created.hostname,
                  capabilities: created.capabilities,
                },
                metadata: {},
              });
              return created;
            },
          ),
        );
        if (!replayed) broadcaster.notifyNew();
        return reply.code(201).type("application/json").send(device);
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.get(
    "/v1/devices/:deviceId",
    { preHandler: readDevicePreHandler },
    async (request, reply) => {
      const { deviceId } = request.params as { deviceId: string };
      const device = storage.getDevice(deviceId);
      if (!device) {
        return reply.code(404).type("application/problem+json").send({
          type: "https://gitamesh.dev/problems/not-found",
          title: "Device Not Found",
          status: 404,
          detail: `Device ${deviceId} not found.`,
        });
      }
      return reply.type("application/json").send(device);
    },
  );

  app.get(
    "/v1/devices",
    { preHandler: readDevicePreHandler },
    async (request, reply) => {
      const parsed = ListDevicesQuery.safeParse(request.query ?? {});
      if (!parsed.success) {
        return sendInvalidRequest(reply, parsed.error);
      }
      let devices = parsed.data.capability
        ? storage.listDevicesWithCapability(parsed.data.capability)
        : storage.listDevices();
      if (parsed.data.namespaceId) {
        devices = devices.filter((d) => d.namespace_id === parsed.data.namespaceId);
      }
      if (parsed.data.status) {
        devices = devices.filter((d) => d.status === parsed.data.status);
      }
      return reply.type("application/json").send({ devices });
    },
  );

  app.post(
    "/v1/devices/:deviceId/heartbeat",
    { preHandler: requireScope(storage, "device:heartbeat", { rateLimiter }) },
    async (request, reply) => {
      const { deviceId } = request.params as { deviceId: string };
      const device = storage.getDevice(deviceId);
      if (!device) {
        return reply.code(404).type("application/problem+json").send({
          type: "https://gitamesh.dev/problems/not-found",
          title: "Device Not Found",
          status: 404,
          detail: `Device ${deviceId} not found.`,
        });
      }
      const now = storage.now();
      const updated: Device = { ...device, last_heartbeat_at: now, status: "online" };
      storage.saveDevice(updated);
      storage.appendEvent({
        schema_version: 1,
        event_type: "device.heartbeat",
        occurred_at: now,
        namespace_id: device.namespace_id,
        repository_id: null,
        workflow_id: null,
        task_id: null,
        attempt_id: null,
        agent_id: device.agent_id,
        workspace_session_id: null,
        correlation_id: null,
        causation_id: null,
        idempotency_key: null,
        payload: { device_id: device.device_id },
        metadata: {},
      });
      broadcaster.notifyNew();
      return reply.type("application/json").send(updated);
    },
  );

  app.patch(
    "/v1/devices/:deviceId",
    { preHandler: requireScope(storage, "device:register", { rateLimiter }) },
    async (request, reply) => {
      const { deviceId } = request.params as { deviceId: string };
      const parsed = UpdateDeviceBody.safeParse(request.body ?? {});
      if (!parsed.success) {
        return sendInvalidRequest(reply, parsed.error);
      }
      const device = storage.getDevice(deviceId);
      if (!device) {
        return reply.code(404).type("application/problem+json").send({
          type: "https://gitamesh.dev/problems/not-found",
          title: "Device Not Found",
          status: 404,
          detail: `Device ${deviceId} not found.`,
        });
      }
      const now = storage.now();
      const updated: Device = {
        ...device,
        ...(parsed.data.display_name !== undefined ? { display_name: parsed.data.display_name } : {}),
        ...(parsed.data.capabilities !== undefined ? { capabilities: parsed.data.capabilities } : {}),
        ...(parsed.data.status !== undefined ? { status: parsed.data.status } : {}),
        ...(parsed.data.metadata !== undefined ? { metadata: parsed.data.metadata } : {}),
      };
      storage.saveDevice(updated);
      storage.appendEvent({
        schema_version: 1,
        event_type: "device.updated",
        occurred_at: now,
        namespace_id: updated.namespace_id,
        repository_id: null,
        workflow_id: null,
        task_id: null,
        attempt_id: null,
        agent_id: updated.agent_id,
        workspace_session_id: null,
        correlation_id: null,
        causation_id: null,
        idempotency_key: null,
        payload: { device_id: updated.device_id, status: updated.status },
        metadata: {},
      });
      broadcaster.notifyNew();
      return reply.type("application/json").send(updated);
    },
  );
}
