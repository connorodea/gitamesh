import type { FastifyInstance } from "fastify";
import { CURRENT_SCHEMA_VERSION, type StorageAdapter } from "@gitamesh/core";
import type { Metrics } from "../metrics.js";
import { renderPrometheus } from "../metrics.js";
import { requireScope } from "../auth.js";

export function registerHealthRoutes(
  app: FastifyInstance,
  storage: StorageAdapter,
  metrics: Metrics,
): void {
  // No auth required — used by load balancers / orchestrators.
  app.get("/healthz", async () => ({ status: "ok" }));

  app.get("/readyz", async (_request, reply) => {
    try {
      const ok = storage.ping();
      if (!ok) {
        reply.code(503);
        return { status: "not_ready" };
      }
      return { status: "ok" };
    } catch {
      reply.code(503);
      return { status: "not_ready" };
    }
  });

  app.get(
    "/v1/schema",
    {
      preHandler: requireScope(storage, "repository:read", {
        additionalAcceptedScopes: ["task:read"],
      }),
    },
    async () => {
      const migrations = storage.listSchemaMigrations();
      const appliedVersion =
        migrations.length > 0 ? migrations[migrations.length - 1]!.version : 0;
      return {
        current_version: CURRENT_SCHEMA_VERSION,
        applied_version: appliedVersion,
        up_to_date: appliedVersion >= CURRENT_SCHEMA_VERSION,
        migrations,
      };
    },
  );

  // Gated behind `admin` — task counts/labels could leak repository
  // structure to an unauthenticated caller otherwise.
  app.get(
    "/metrics",
    { preHandler: requireScope(storage, "admin") },
    async (_request, reply) => {
      reply.type("text/plain; version=0.0.4");
      return renderPrometheus(storage, metrics);
    },
  );
}
