import { z } from "zod";
import { RepositorySchema } from "@gitamesh/protocol";
import type { DaemonClient } from "../internal-client.js";
import { ToolErrorSchema, fromDaemonResult, type ToolError } from "../tool-result.js";

type Repository = z.infer<typeof RepositorySchema>;

export const RegisterRepositoryInputSchema = z.object({
  displayName: z.string().min(1),
  gitCommonDir: z.string().min(1).describe("Absolute path of the repository's common .git directory."),
  defaultBranch: z.string().min(1),
  namespaceId: z.string().min(1).optional(),
  repositoryId: z
    .string()
    .min(1)
    .optional()
    .describe(
      "The id the gitamesh CLI derived for this clone (`gitamesh repo status`). Sent as metadata.local_repository_id, which the daemon uses as the repository_id.",
    ),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const RegisterRepositoryOutputSchema = z.union([
  z.object({ ok: z.literal(true), repository: RepositorySchema, replayed: z.boolean() }),
  ToolErrorSchema,
]);

export async function handleRegisterRepository(
  input: z.infer<typeof RegisterRepositoryInputSchema>,
  client: DaemonClient,
): Promise<{ ok: true; repository: Repository; replayed: boolean } | ToolError> {
  const metadata = { ...(input.metadata ?? {}) };
  if (input.repositoryId !== undefined) metadata.local_repository_id = input.repositoryId;

  const result = await client.registerRepository({
    namespace_id: input.namespaceId,
    display_name: input.displayName,
    git_common_dir: input.gitCommonDir,
    default_branch: input.defaultBranch,
    metadata,
  });
  return fromDaemonResult(result, (data) => ({
    ok: true as const,
    repository: data.repository as Repository,
    replayed: data.replayed,
  }));
}

export const ListRepositoriesInputSchema = z.object({});

export const ListRepositoriesOutputSchema = z.union([
  z.object({ ok: z.literal(true), repositories: z.array(RepositorySchema) }),
  ToolErrorSchema,
]);

export async function handleListRepositories(
  _input: z.infer<typeof ListRepositoriesInputSchema>,
  client: DaemonClient,
): Promise<{ ok: true; repositories: Repository[] } | ToolError> {
  const result = await client.listRepositories();
  return fromDaemonResult(result, (data) => ({
    ok: true as const,
    repositories: data.repositories as Repository[],
  }));
}

export const GetRepositoryInputSchema = z.object({
  repositoryId: z
    .string()
    .min(1)
    .describe("Repository ID or display_name to inspect."),
});

export async function handleGetRepository(
  input: z.infer<typeof GetRepositoryInputSchema>,
  client: DaemonClient,
): Promise<
  | {
      ok: true;
      repository: Repository;
      tasks: unknown[];
      locks: unknown[];
      summary: { total_tasks: number; active_locks: number };
    }
  | ToolError
> {
  const repoResult = await client.listRepositories();
  if (!repoResult.ok) {
    return fromDaemonResult(repoResult, () => ({
      ok: true as const,
      repository: null as unknown as Repository,
      tasks: [],
      locks: [],
      summary: { total_tasks: 0, active_locks: 0 },
    }));
  }
  const repositories = (repoResult.data.repositories ?? []) as Repository[];
  const found =
    repositories.find((r) => r.repository_id === input.repositoryId) ??
    repositories.find(
      (r) => r.display_name.toLowerCase() === input.repositoryId.toLowerCase(),
    );
  if (!found) {
    return {
      ok: false,
      error: {
        type: "https://gitamesh.dev/problems/repository-not-found",
        title: "Repository not found",
        status: 404,
        detail: `No repository exists with id or display_name "${input.repositoryId}".`,
      },
    };
  }

  const [tasksRes, locksRes] = await Promise.all([
    client.listTasks({ repositoryId: found.repository_id }),
    client.listLocks({ repositoryId: found.repository_id }),
  ]);
  const tasks = tasksRes.ok ? tasksRes.data.tasks : [];
  const locks = locksRes.ok ? locksRes.data.locks : [];

  return {
    ok: true as const,
    repository: found,
    tasks,
    locks,
    summary: {
      total_tasks: tasks.length,
      active_locks: locks.length,
    },
  };
}
