import { z } from "zod";
import type { FastifyInstance } from "fastify";
import { GitameshError } from "@gitamesh/protocol";
import type { StorageAdapter } from "@gitamesh/core";
import { mintToken, requireScope, SCOPES, type Scope } from "../auth.js";
import { emitEvent, sendInvalidRequest } from "../collab.js";
import { sendError } from "../problem.js";
import type { EventBroadcaster } from "../events-bus.js";
import type { RateLimiter } from "../rate-limit.js";

const ScopeEnum = z.enum(SCOPES);

const MintTokenBody = z.object({
  scopes: z.array(ScopeEnum).min(1).default(["admin"]),
  namespaces: z.array(z.string().min(1)).nullable().optional(),
  expires_at: z.string().datetime().nullable().optional(),
});

function tokenNotFound(tokenId: string): GitameshError {
  return new GitameshError({
    type: "https://gitamesh.dev/problems/token-not-found",
    title: "Token not found",
    status: 404,
    detail: `No token exists with id ${tokenId}.`,
    extensions: { token_id: tokenId },
  });
}

export function registerTokenRoutes(
  app: FastifyInstance,
  storage: StorageAdapter,
  broadcaster: EventBroadcaster,
  rateLimiter: RateLimiter,
): void {
  app.post(
    "/v1/tokens",
    { preHandler: requireScope(storage, "admin", { rateLimiter }) },
    async (request, reply) => {
      const parsed = MintTokenBody.safeParse(request.body ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        const minted = storage.transaction(() => {
          const created = mintToken(storage, parsed.data.scopes as Scope[], {
            expiresAt: parsed.data.expires_at ?? null,
            namespaces: parsed.data.namespaces ?? null,
          });
          emitEvent(storage, {
            event_type: "token.minted",
            namespace_id: created.namespaces?.[0] ?? "default",
            repository_id: null,
            task_id: null,
            agent_id: null,
            payload: {
              token_id: created.tokenId,
              scopes: created.scopes,
              namespaces: created.namespaces,
              expires_at: created.expiresAt,
            },
          });
          return created;
        });
        broadcaster.notifyNew();
        reply.code(201);
        return {
          token: {
            token_id: minted.tokenId,
            raw_token: minted.rawToken,
            scopes: minted.scopes,
            namespaces: minted.namespaces,
            created_at: minted.createdAt,
            expires_at: minted.expiresAt,
          },
        };
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.get(
    "/v1/tokens",
    { preHandler: requireScope(storage, "admin") },
    async () => {
      const tokens = storage.listTokens().map((t) => ({
        token_id: t.token_id,
        scopes: t.scopes,
        namespaces: t.namespaces ?? null,
        created_at: t.created_at,
        expires_at: t.expires_at,
        revoked_at: t.revoked_at,
      }));
      return { tokens };
    },
  );

  app.post(
    "/v1/tokens/:tokenId/revoke",
    { preHandler: requireScope(storage, "admin", { rateLimiter }) },
    async (request, reply) => {
      const { tokenId } = request.params as { tokenId: string };
      try {
        const outcome = storage.transaction(() => {
          const existing = storage.listTokens().find((t) => t.token_id === tokenId);
          if (!existing) throw tokenNotFound(tokenId);
          const now = storage.now();
          const revoked = storage.revokeToken(tokenId, now);
          if (revoked) {
            emitEvent(storage, {
              event_type: "token.revoked",
              namespace_id: "default",
              repository_id: null,
              task_id: null,
              agent_id: null,
              payload: { token_id: tokenId },
            });
          }
          return {
            token_id: tokenId,
            revoked,
            already_revoked: !revoked,
          };
        });
        if (outcome.revoked) broadcaster.notifyNew();
        return outcome;
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );
}
