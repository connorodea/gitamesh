import { z } from "zod";
import { IntegrationCandidateSchema, type IntegrationCandidate } from "@gitamesh/protocol";
import type { DaemonClient } from "../internal-client.js";
import { ToolErrorSchema, fromDaemonResult, type ToolError } from "../tool-result.js";

export const EnqueueIntegrationInputSchema = z.object({
  taskId: z
    .string()
    .min(1)
    .describe("The task whose completed work becomes an integration candidate."),
  repositoryId: z.string().min(1),
  branch: z
    .string()
    .min(1)
    .optional()
    .describe("Source branch to integrate (defaults to task.branch when omitted)."),
  targetBranch: z
    .string()
    .min(1)
    .optional()
    .describe("Target branch to integrate into (defaults to repository default branch)."),
  notes: z.string().optional(),
  changedPaths: z.array(z.string()).optional(),
});
export type EnqueueIntegrationInput = z.infer<typeof EnqueueIntegrationInputSchema>;

export const EnqueueIntegrationOutputSchema = z.union([
  z.object({
    ok: z.literal(true),
    supported: z.literal(true),
    candidate: IntegrationCandidateSchema,
    replayed: z.boolean(),
  }),
  ToolErrorSchema,
]);
export type EnqueueIntegrationOutput = z.infer<typeof EnqueueIntegrationOutputSchema>;

export async function handleEnqueueIntegration(
  input: EnqueueIntegrationInput,
  client: DaemonClient,
): Promise<EnqueueIntegrationOutput | ToolError> {
  const result = await client.enqueueIntegration({
    repository_id: input.repositoryId,
    task_id: input.taskId,
    ...(input.branch ? { source_branch: input.branch } : {}),
    ...(input.targetBranch ? { target_branch: input.targetBranch } : {}),
    ...(input.notes !== undefined ? { notes: input.notes } : {}),
    ...(input.changedPaths ? { changed_paths: input.changedPaths } : {}),
  });
  return fromDaemonResult(result, (data) => ({
    ok: true as const,
    supported: true as const,
    candidate: data.candidate as IntegrationCandidate,
    replayed: data.replayed,
  }));
}

export const ListIntegrationsInputSchema = z.object({
  repositoryId: z.string().min(1).optional(),
  status: z.string().min(1).optional(),
  taskId: z.string().min(1).optional(),
});

export async function handleListIntegrations(
  input: z.infer<typeof ListIntegrationsInputSchema>,
  client: DaemonClient,
): Promise<{ ok: true; candidates: IntegrationCandidate[] } | ToolError> {
  const result = await client.listIntegrations({
    repositoryId: input.repositoryId,
    status: input.status,
    taskId: input.taskId,
  });
  return fromDaemonResult(result, (data) => ({
    ok: true as const,
    candidates: (data.candidates ?? []) as IntegrationCandidate[],
  }));
}

export const VerifyIntegrationInputSchema = z.object({
  integrationId: z.string().min(1),
  outcome: z.enum(["ready", "conflicted", "stale", "failed"]).optional(),
  changedPaths: z.array(z.string()).optional(),
  conflictReason: z.string().optional(),
});

export async function handleVerifyIntegration(
  input: z.infer<typeof VerifyIntegrationInputSchema>,
  client: DaemonClient,
): Promise<{ ok: true; candidate: IntegrationCandidate } | ToolError> {
  const result = await client.verifyIntegration(input.integrationId, {
    ...(input.outcome ? { outcome: input.outcome } : {}),
    ...(input.changedPaths ? { changed_paths: input.changedPaths } : {}),
    ...(input.conflictReason !== undefined ? { conflict_reason: input.conflictReason } : {}),
  });
  return fromDaemonResult(result, (data) => ({
    ok: true as const,
    candidate: data.candidate as IntegrationCandidate,
  }));
}

export const ResolveIntegrationInputSchema = z.object({
  integrationId: z.string().min(1),
  resolution: z.enum(["integrated", "rejected", "queued"]),
  reason: z.string().optional(),
});

export async function handleResolveIntegration(
  input: z.infer<typeof ResolveIntegrationInputSchema>,
  client: DaemonClient,
): Promise<
  { ok: true; candidate: IntegrationCandidate; invalidatedIds: string[] } | ToolError
> {
  const result = await client.resolveIntegration(input.integrationId, {
    resolution: input.resolution,
    ...(input.reason ? { reason: input.reason } : {}),
  });
  return fromDaemonResult(result, (data) => ({
    ok: true as const,
    candidate: data.candidate as IntegrationCandidate,
    invalidatedIds: data.invalidated_ids ?? [],
  }));
}

export const PlanIntegrationsInputSchema = z.object({
  repositoryId: z.string().min(1).optional(),
  targetBranch: z.string().min(1).optional(),
});

export async function handlePlanIntegrations(
  input: z.infer<typeof PlanIntegrationsInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown> | ToolError> {
  const result = await client.planIntegrationMergeOrder({
    repositoryId: input.repositoryId,
    targetBranch: input.targetBranch,
  });
  return fromDaemonResult(result, (data) => ({
    ok: true as const,
    ...data,
  }));
}
