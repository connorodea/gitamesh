import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import type { StorageAdapter } from "@gitamesh/core";
import {
  createFileSqliteStorage,
  createInMemorySqliteStorage,
} from "@gitamesh/storage-sqlite";
import { buildServer } from "./server.js";
import { parseUnregisteredRepositoryPolicy } from "./collab.js";
import { mintToken, verifyToken, type Scope } from "./auth.js";
import type { RedisSignal } from "./redis-signal.js";

const LEASE_SWEEP_INTERVAL_MS = 5_000;

function parseArgs(argv: string[]): { bootstrapAdminToken: boolean; tokenFile?: string } {
  let tokenFile = process.env.GITAMESH_TOKEN_FILE;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--token-file" && argv[i + 1]) {
      tokenFile = argv[i + 1]!;
      i += 1;
    }
  }
  return {
    bootstrapAdminToken: argv.includes("--bootstrap-admin-token"),
    ...(tokenFile ? { tokenFile } : {}),
  };
}

function ensureTokenFile(storage: StorageAdapter, tokenFilePath: string): void {
  const resolved = path.resolve(tokenFilePath);
  try {
    const existing = readFileSync(resolved, "utf8").trim();
    if (existing.length > 0 && verifyToken(storage, existing)) {
      return;
    }
  } catch {
    // File doesn't exist yet or isn't readable; mint a fresh admin token below.
  }
  mkdirSync(path.dirname(resolved), { recursive: true });
  const minted = mintToken(storage, ["admin"] as Scope[]);
  writeFileSync(resolved, `${minted.rawToken}\n`, { encoding: "utf8", mode: 0o600 });
}

/**
 * Selects the storage backend at startup. Default is `sqlite` — zero
 * behavior change for existing single-process deployments. Set
 * `GITAMESH_STORAGE_DRIVER=postgres` (+ `GITAMESH_POSTGRES_URL` or
 * `DATABASE_URL`) for multi-process/multi-daemon production deployments.
 * `@gitamesh/storage-postgres` is imported dynamically so daemon
 * deployments that never opt into Postgres don't need `pg` resolvable at
 * all (see this function's Dockerfile / package.json notes).
 */
async function createStorage(): Promise<StorageAdapter> {
  const driver = (process.env.GITAMESH_STORAGE_DRIVER ?? "sqlite").toLowerCase();

  if (driver === "postgres" || driver === "postgresql") {
    const connectionString =
      process.env.GITAMESH_POSTGRES_URL ?? process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error(
        "GITAMESH_STORAGE_DRIVER=postgres requires GITAMESH_POSTGRES_URL (or DATABASE_URL) to be set.",
      );
    }
    const { createPostgresStorage } = await import("@gitamesh/storage-postgres");
    const ssl =
      process.env.GITAMESH_POSTGRES_SSL === "true" ? { rejectUnauthorized: false } : undefined;
    return createPostgresStorage(connectionString, { ssl });
  }

  if (driver !== "sqlite") {
    throw new Error(
      `Unknown GITAMESH_STORAGE_DRIVER "${driver}". Supported: "sqlite" (default), "postgres".`,
    );
  }

  const dbPath = process.env.GITAMESH_DB_PATH ?? "./gitamesh.db";
  return process.env.GITAMESH_DB_PATH === ":memory:"
    ? createInMemorySqliteStorage()
    : createFileSqliteStorage(dbPath);
}

/**
 * Optional cross-process live event delivery. Unset (the default) means
 * zero behavior change and `ioredis` is never resolved — see
 * `apps/daemon/src/redis-signal.ts` and `apps/daemon/src/events-bus.ts`
 * for the full design. Meaningful primarily alongside
 * `GITAMESH_STORAGE_DRIVER=postgres` (several daemon processes sharing
 * one database); it is harmless but pointless with the default `sqlite`
 * driver, since SQLite itself isn't multi-daemon-safe either way.
 */
async function createRedisSignalIfConfigured(
  broadcaster: { notifyFromRemoteSignal: () => void; setSignalPublisher: (p: RedisSignal | undefined) => void },
  logger: { error: (obj: Record<string, unknown>, msg: string) => void },
): Promise<RedisSignal | undefined> {
  const url = process.env.GITAMESH_REDIS_URL;
  if (!url) return undefined;

  const { createRedisSignal } = await import("./redis-signal.js");
  const signal = createRedisSignal({
    url,
    onSignal: () => broadcaster.notifyFromRemoteSignal(),
    logger,
  });
  await signal.ready;
  broadcaster.setSignalPublisher(signal);
  return signal;
}

async function main(): Promise<void> {
  const { bootstrapAdminToken, tokenFile } = parseArgs(process.argv.slice(2));

  const storageDriver = (process.env.GITAMESH_STORAGE_DRIVER ?? "sqlite").toLowerCase();
  const dbPath = process.env.GITAMESH_DB_PATH ?? "./gitamesh.db";
  const storage = await createStorage();

  // Secure-by-default bind: loopback only unless explicitly opted out.
  // This matches the spec's "secure defaults for remote listening"
  // requirement — production TLS-termination + remote exposure is
  // Caddy's job in front of this daemon, not this daemon's.
  const bindHost = process.env.GITAMESH_BIND_HOST === "0.0.0.0" ? "0.0.0.0" : "127.0.0.1";
  const port = Number(process.env.GITAMESH_PORT ?? 8787);
  const rawRateLimit = process.env.GITAMESH_RATE_LIMIT_PER_MINUTE;
  const parsedRateLimit =
    rawRateLimit !== undefined && rawRateLimit.trim() !== ""
      ? Number(rawRateLimit)
      : 600;
  const rateLimitPerMinute =
    Number.isFinite(parsedRateLimit) && parsedRateLimit >= 1
      ? Math.floor(parsedRateLimit)
      : 600;

  const {
    app,
    broadcaster,
    webhookDispatcher,
    sweepExpiredLeases,
    sweepStaleAgents,
    sweepOverdueTasks,
  } = buildServer({
    storage,
    rateLimitPerMinute,
    unregisteredRepository: parseUnregisteredRepositoryPolicy(process.env.GITAMESH_UNREGISTERED_REPOSITORY),
  });

  const redisSignal = await createRedisSignalIfConfigured(broadcaster, app.log);
  if (redisSignal) {
    // Deliberately does not log the URL itself: it may embed a password
    // (redis://:password@host:port), same redaction discipline as the
    // Postgres connection string / bearer tokens elsewhere in this file.
    app.log.info("redis cross-process signaling enabled");
  }

  if (tokenFile) {
    ensureTokenFile(storage, tokenFile);
    app.log.info({ tokenFile: path.resolve(tokenFile) }, "admin token file ready");
  }

  if (bootstrapAdminToken) {
    const minted = mintToken(storage, ["admin"] as Scope[]);
    // Deliberately bypasses the structured pino logger: this is the ONE
    // place the raw token is meant to be visible, and only once, only for
    // local dev bootstrap. Never logged again after this.
    // eslint-disable-next-line no-console
    console.log(
      [
        "",
        "==================== GITAMESH BOOTSTRAP ADMIN TOKEN ====================",
        `  ${minted.rawToken}`,
        "",
        "  This token has the `admin` scope (satisfies every route's scope",
        "  check) and is shown ONLY ONCE. Store it somewhere safe (e.g. your",
        "  shell's secret manager) — it is not recoverable from the database,",
        "  which stores only its SHA-256 hash.",
        "==========================================================================",
        "",
      ].join("\n"),
    );
  }

  const sweepTimer = setInterval(() => {
    try {
      sweepExpiredLeases();
      sweepStaleAgents();
      sweepOverdueTasks();
      void webhookDispatcher.flush().catch((err) => {
        app.log.error(
          { err: err instanceof Error ? err.message : String(err) },
          "webhook dispatch flush failed",
        );
      });
    } catch (err) {
      app.log.error(
        { err: err instanceof Error ? err.message : String(err) },
        "periodic sweep failed",
      );
    }
  }, LEASE_SWEEP_INTERVAL_MS);
  sweepTimer.unref();

  await app.listen({ host: bindHost, port });
  app.log.info(
    {
      host: bindHost,
      port,
      storageDriver,
      redisSignaling: redisSignal !== undefined,
      ...(storageDriver === "postgres" || storageDriver === "postgresql"
        ? {}
        : { dbPath: process.env.GITAMESH_DB_PATH ?? dbPath }),
    },
    "gitamesh daemon listening",
  );

  const shutdown = async () => {
    clearInterval(sweepTimer);
    await app.close();
    if (redisSignal) await redisSignal.close();
    storage.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error("gitamesh daemon failed to start:", err);
  process.exit(1);
});
