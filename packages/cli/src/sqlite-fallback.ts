import { existsSync, readFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

export function resolveDefaultTokenFromDisk(): string | null {
  const tokenFile =
    process.env.GITAMESH_TOKEN_FILE ?? path.join(os.homedir(), ".gitamesh", "daemon.token");
  try {
    if (!existsSync(tokenFile)) return null;
    const raw = readFileSync(tokenFile, "utf8").trim();
    return raw.length > 0 ? raw : null;
  } catch {
    return null;
  }
}

export async function trySqliteFallbackFetch(
  url: string,
  init: {
    method: "GET" | "POST" | "PATCH" | "DELETE";
    headers: Record<string, string>;
    body?: string;
  },
): Promise<Response | null> {
  if (process.env.GITAMESH_SQLITE_FALLBACK === "0") {
    return null;
  }
  const dbPath =
    process.env.GITAMESH_DB_PATH ?? path.join(os.homedir(), ".gitamesh", "gitamesh.db");
  if (!existsSync(dbPath)) {
    return null;
  }

  try {
    const sqliteModUrl = new URL(
      "../../../packages/storage-sqlite/dist/index.js",
      import.meta.url,
    ).href;
    const daemonServerModUrl = new URL(
      "../../../apps/daemon/dist/server.js",
      import.meta.url,
    ).href;

    const sqliteMod = (await import(sqliteModUrl)) as {
      createFileSqliteStorage: (p: string) => { close: () => void };
    };
    const daemonMod = (await import(daemonServerModUrl)) as {
      buildServer: (opts: {
        storage: unknown;
        logger: boolean;
        webhookFetchImpl?: typeof fetch;
      }) => {
        app: {
          inject: (opts: {
            method: "GET" | "POST" | "PATCH" | "DELETE";
            url: string;
            headers?: Record<string, string>;
            payload?: string;
          }) => Promise<{
            statusCode: number;
            body: string;
            headers: Record<string, unknown>;
          }>;
          close: () => Promise<void>;
        };
      };
    };

    const storage = sqliteMod.createFileSqliteStorage(dbPath);
    const built = daemonMod.buildServer({
      storage,
      logger: false,
      // Suppress live outbound HTTP webhook dispatch during one-shot offline SQLite fallback
      // so background flushes never make network calls or race storage.close().
      webhookFetchImpl: async () => new Response("", { status: 202 }),
    });
    try {
      const parsedUrl = new URL(url);
      const headers = { ...init.headers };
      const hasAuthHeader = Object.keys(headers).some(
        (k) => k.toLowerCase() === "authorization" && Boolean(headers[k]),
      );
      if (!hasAuthHeader) {
        const diskToken = resolveDefaultTokenFromDisk();
        if (diskToken) {
          headers.Authorization = `Bearer ${diskToken}`;
        }
      }
      let payload = init.body;
      if (
        init.method === "POST" &&
        (/^\/v1\/tasks\/[^/]+\/wait$/.test(parsedUrl.pathname) ||
          parsedUrl.pathname === "/v1/pushgate/gate" ||
          parsedUrl.pathname === "/v1/pushgate/ask" ||
          parsedUrl.pathname === "/v1/pushgate/hook" ||
          parsedUrl.pathname === "/v1/relay/rpc" ||
          parsedUrl.pathname === "/v1/relay/poll" ||
          parsedUrl.pathname === "/v1/relay/exec" ||
          parsedUrl.pathname === "/v1/relay/broadcast" ||
          parsedUrl.pathname === "/v1/relay/delegate-task" ||
          parsedUrl.pathname === "/v1/relay/approvals/resolve" ||
          parsedUrl.pathname === "/v1/relay/handoff")
      ) {
        // In single-shot offline SQLite fallback there is no persistent daemon
        // broadcaster to wake a long-poll; evaluate current state immediately.
        let parsedBody: Record<string, unknown> = {};
        if (payload) {
          try {
            parsedBody = JSON.parse(payload) as Record<string, unknown>;
          } catch {
            parsedBody = {};
          }
        }
        if (
          parsedUrl.pathname === "/v1/relay/exec" ||
          parsedUrl.pathname === "/v1/relay/broadcast" ||
          parsedUrl.pathname === "/v1/relay/delegate-task" ||
          parsedUrl.pathname === "/v1/relay/approvals/resolve" ||
          parsedUrl.pathname === "/v1/relay/handoff"
        ) {
          payload = JSON.stringify({ ...parsedBody, forward_http: false });
        } else if (
          parsedUrl.pathname.startsWith("/v1/pushgate/") ||
          parsedUrl.pathname.startsWith("/v1/relay/")
        ) {
          payload = JSON.stringify({ ...parsedBody, wait_ms: 0 });
        } else {
          payload = JSON.stringify({ ...parsedBody, timeout_ms: 0 });
        }
      }
      const res = await built.app.inject({
        method: init.method,
        url: `${parsedUrl.pathname}${parsedUrl.search}`,
        headers,
        payload,
      });
      return new Response(res.body, {
        status: res.statusCode,
        headers: {
          "content-type": String(res.headers["content-type"] ?? "application/json"),
          "x-gitamesh-fallback": "sqlite",
        },
      });
    } finally {
      await built.app.close();
      storage.close();
    }
  } catch {
    return null;
  }
}
