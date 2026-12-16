import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { FastifyInstance } from "fastify";
import type { Repository } from "@gitamesh/protocol";
import { GitameshError } from "@gitamesh/protocol";
import type { StorageAdapter } from "@gitamesh/core";
import { assessMergeConflict, getChangedPaths, getMergeBase } from "@gitamesh/git-adapter";
import { requireScope } from "../auth.js";
import { sendError } from "../problem.js";
import { emitEvent, sendInvalidRequest } from "../collab.js";
import type { EventBroadcaster } from "../events-bus.js";
import type { RateLimiter } from "../rate-limit.js";

const MergeCheckBody = z.object({
  target_branch: z.string().min(1).optional(),
  source_branch: z.string().min(1),
});

export function resolveRepositoryWorktreeRoot(repo: Repository): string {
  const gitDir = repo.git_common_dir;
  if (gitDir.endsWith(`${path.sep}.git`) || gitDir.endsWith("/.git")) {
    return path.dirname(gitDir);
  }
  return gitDir;
}

const RegisterRepositoryBody = z.object({
  namespace_id: z.string().min(1).default("default"),
  display_name: z.string().min(1),
  git_common_dir: z.string().min(1),
  default_branch: z.string().min(1),
  metadata: z.record(z.string(), z.unknown()).default({}),
});

/** The id the CLI derived for this clone (`gitamesh repo status`), if it sent one. */
function localRepositoryId(metadata: Record<string, unknown>): string | undefined {
  const id = metadata.local_repository_id;
  return typeof id === "string" && id.length > 0 ? id : undefined;
}

/**
 * The already-registered repository this request names, if any. A local id
 * is the stronger identity (it survives moving the clone), so it is the
 * only key consulted when the client sends one; `git_common_dir` is the
 * fallback, scoped to the namespace.
 */
function findRegistered(
  storage: StorageAdapter,
  body: z.infer<typeof RegisterRepositoryBody>,
): Repository | undefined {
  const localId = localRepositoryId(body.metadata);
  if (localId) return storage.getRepository(localId);
  return storage
    .listRepositories()
    .find((r) => r.namespace_id === body.namespace_id && r.git_common_dir === body.git_common_dir);
}

export function registerRepositoryRoutes(
  app: FastifyInstance,
  storage: StorageAdapter,
  broadcaster: EventBroadcaster,
  rateLimiter: RateLimiter,
): void {
  // Registration is naturally idempotent (no Idempotency-Key needed):
  // re-registering returns the stored record unchanged with `replayed: true`.
  app.post(
    "/v1/repositories",
    { preHandler: requireScope(storage, "repository:write", { rateLimiter }) },
    async (request, reply) => {
      const parsed = RegisterRepositoryBody.safeParse(request.body);
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        const { repository, replayed } = storage.transaction(() => {
          const existing = findRegistered(storage, parsed.data);
          if (existing) return { repository: existing, replayed: true };

          const created: Repository = {
            repository_id: localRepositoryId(parsed.data.metadata) ?? storage.generateId("repo"),
            namespace_id: parsed.data.namespace_id,
            display_name: parsed.data.display_name,
            git_common_dir: parsed.data.git_common_dir,
            default_branch: parsed.data.default_branch,
            created_at: storage.now(),
            metadata: parsed.data.metadata,
          };
          storage.saveRepository(created);
          emitEvent(storage, {
            event_type: "repository.registered",
            namespace_id: created.namespace_id,
            repository_id: created.repository_id,
            payload: { display_name: created.display_name, default_branch: created.default_branch },
          });
          return { repository: created, replayed: false };
        });
        if (!replayed) broadcaster.notifyNew();
        reply.code(replayed ? 200 : 201);
        return { repository, replayed };
      } catch (err) {
        return sendError(reply, err);
      }
    },
  );

  app.get(
    "/v1/repositories",
    { preHandler: requireScope(storage, "repository:read") },
    async () => {
      return { repositories: storage.listRepositories() };
    },
  );

  app.get(
    "/v1/repositories/:repositoryId",
    { preHandler: requireScope(storage, "repository:read") },
    async (request, reply) => {
      const { repositoryId } = request.params as { repositoryId: string };
      const repository = storage.getRepository(repositoryId);
      if (!repository) {
        return sendError(
          reply,
          new GitameshError({
            type: "https://gitamesh.dev/problems/repository-not-found",
            title: "Repository not found",
            status: 404,
            detail: `No repository exists with id ${repositoryId}.`,
            extensions: { repository_id: repositoryId },
          }),
        );
      }
      return { repository };
    },
  );

  app.post(
    "/v1/repositories/:repositoryId/merge-check",
    { preHandler: requireScope(storage, "repository:read", { rateLimiter }) },
    async (request, reply) => {
      const { repositoryId } = request.params as { repositoryId: string };
      const parsed = MergeCheckBody.safeParse(request.body);
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      const repository = storage.getRepository(repositoryId);
      if (!repository) {
        return sendError(
          reply,
          new GitameshError({
            type: "https://gitamesh.dev/problems/repository-not-found",
            title: "Repository not found",
            status: 404,
            detail: `No repository exists with id ${repositoryId}.`,
            extensions: { repository_id: repositoryId },
          }),
        );
      }
      const worktreeRoot = resolveRepositoryWorktreeRoot(repository);
      if (!fs.existsSync(worktreeRoot)) {
        return sendError(
          reply,
          new GitameshError({
            type: "https://gitamesh.dev/problems/repository-checkout-unavailable",
            title: "Repository checkout unavailable",
            status: 409,
            detail: `Checkout path "${worktreeRoot}" for repository ${repositoryId} does not exist on this host.`,
            extensions: { repository_id: repositoryId, worktree_root: worktreeRoot },
          }),
        );
      }
      const targetBranch = parsed.data.target_branch ?? repository.default_branch;
      const sourceBranch = parsed.data.source_branch;
      try {
        const status = await assessMergeConflict(worktreeRoot, targetBranch, sourceBranch);
        let changedPaths: string[] = [];
        if (status !== "stale") {
          try {
            const mergeBase = await getMergeBase(worktreeRoot, targetBranch, sourceBranch);
            changedPaths = await getChangedPaths(worktreeRoot, mergeBase, sourceBranch);
          } catch {
            changedPaths = [];
          }
        }
        return {
          repository_id: repositoryId,
          target_branch: targetBranch,
          source_branch: sourceBranch,
          status,
          changed_paths: changedPaths,
        };
      } catch (err) {
        return reply.code(400).type("application/problem+json").send({
          type: "https://gitamesh.dev/problems/git-operation-failed",
          title: "Git merge assessment failed",
          status: 400,
          detail: err instanceof Error ? err.message : String(err),
        });
      }
    },
  );
}
