import { z } from "zod";
import type { FastifyInstance } from "fastify";
import {
  auditStorageIntegrity,
  compactStorage,
  exportPortableSnapshot,
  importPortableSnapshot,
  type PortableSnapshot,
  type StorageAdapter,
} from "@gitamesh/core";
import { requireScope } from "../auth.js";
import { sendInvalidRequest } from "../collab.js";
import { sendError } from "../problem.js";
import type { RateLimiter } from "../rate-limit.js";

const CompactBody = z
  .object({
    retain_events_days: z.number().nonnegative().max(3650).optional(),
    retain_events_before_iso: z.string().datetime().optional(),
    retain_webhook_deliveries_days: z.number().nonnegative().max(3650).optional(),
    retain_webhook_deliveries_before_iso: z.string().datetime().optional(),
    retain_idempotency_days: z.number().nonnegative().max(3650).optional(),
    retain_idempotency_before_iso: z.string().datetime().optional(),
    retain_released_locks_days: z.number().nonnegative().max(3650).optional(),
    retain_released_locks_before_iso: z.string().datetime().optional(),
    dry_run: z.boolean().default(false),
    now: z.string().datetime().optional(),
  })
  .strict();

const SnapshotQuery = z.object({
  namespaceId: z.string().min(1).optional(),
});

const RestoreSnapshotBody = z
  .object({
    snapshot: z.record(z.string(), z.unknown()),
    dry_run: z.boolean().default(false),
  })
  .strict();

export function registerAdminRoutes(
  app: FastifyInstance,
  storage: StorageAdapter,
  rateLimiter: RateLimiter,
): void {
  const adminRead = requireScope(storage, "admin");
  const adminWrite = requireScope(storage, "admin", { rateLimiter });

  app.get(
    "/v1/admin/integrity",
    { preHandler: adminRead },
    async (_request, reply) => {
      try {
        return auditStorageIntegrity(storage);
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    "/v1/admin/compact",
    { preHandler: adminWrite },
    async (request, reply) => {
      const parsed = CompactBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        return compactStorage(storage, {
          now: parsed.data.now,
          retainEventsDays: parsed.data.retain_events_days,
          retainEventsBeforeIso: parsed.data.retain_events_before_iso,
          retainWebhookDeliveriesDays: parsed.data.retain_webhook_deliveries_days,
          retainWebhookDeliveriesBeforeIso: parsed.data.retain_webhook_deliveries_before_iso,
          retainIdempotencyDays: parsed.data.retain_idempotency_days,
          retainIdempotencyBeforeIso: parsed.data.retain_idempotency_before_iso,
          retainReleasedLocksDays: parsed.data.retain_released_locks_days,
          retainReleasedLocksBeforeIso: parsed.data.retain_released_locks_before_iso,
          dryRun: parsed.data.dry_run,
        });
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.get(
    "/v1/admin/snapshot",
    { preHandler: adminRead },
    async (request, reply) => {
      const parsed = SnapshotQuery.safeParse(request.query ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        return exportPortableSnapshot(storage, {
          namespaceId: parsed.data.namespaceId,
        });
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.post(
    "/v1/admin/restore",
    { preHandler: adminWrite },
    async (request, reply) => {
      const parsed = RestoreSnapshotBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        return importPortableSnapshot(
          storage,
          parsed.data.snapshot as unknown as PortableSnapshot,
          { dryRun: parsed.data.dry_run },
        );
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );
}
