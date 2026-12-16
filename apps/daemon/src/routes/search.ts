import { z } from "zod";
import type { FastifyInstance } from "fastify";
import {
  ALL_SEARCH_ENTITY_TYPES,
  searchMeshEntities,
  type SearchEntityType,
  type StorageAdapter,
} from "@gitamesh/core";
import { requireScope } from "../auth.js";
import { sendInvalidRequest } from "../collab.js";

const SearchQuerySchema = z.object({
  q: z.string().trim().min(1).max(512),
  types: z.string().optional(),
  repositoryId: z.string().min(1).optional(),
  namespaceId: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

export function registerSearchRoutes(
  app: FastifyInstance,
  storage: StorageAdapter,
): void {
  app.get(
    "/v1/search",
    {
      preHandler: requireScope(storage, "repository:read", {
        additionalAcceptedScopes: ["task:read", "trace:read"],
      }),
    },
    async (request, reply) => {
      const parsed = SearchQuerySchema.safeParse(request.query ?? {});
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);

      let types: SearchEntityType[] | undefined;
      if (parsed.data.types) {
        const rawTypes = parsed.data.types
          .split(",")
          .map((t) => t.trim().toLowerCase())
          .filter(Boolean);
        const allowed = new Set<string>(ALL_SEARCH_ENTITY_TYPES);
        const invalid = rawTypes.filter((t) => !allowed.has(t));
        if (invalid.length > 0) {
          return reply.code(400).type("application/problem+json").send({
            type: "https://gitamesh.dev/problems/invalid-request",
            title: "Invalid search entity types",
            status: 400,
            detail: `Unsupported search type(s): ${invalid.join(", ")}. Expected subset of ${ALL_SEARCH_ENTITY_TYPES.join(", ")}.`,
          });
        }
        types = rawTypes as SearchEntityType[];
      }

      return searchMeshEntities(storage, {
        query: parsed.data.q,
        types,
        repositoryId: parsed.data.repositoryId,
        namespaceId: parsed.data.namespaceId,
        allowedNamespaces: request.authNamespaces ?? undefined,
        limit: parsed.data.limit,
      });
    },
  );
}
