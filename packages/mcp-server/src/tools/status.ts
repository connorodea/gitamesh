import { z } from "zod";
import { AccessModeSchema, TASK_STATES, type AccessMode } from "@gitamesh/protocol";
import type { DaemonClient } from "../internal-client.js";
import { ToolErrorSchema, fromDaemonResult, type ToolError } from "../tool-result.js";

export const StatusInputSchema = z.object({
  repositoryId: z
    .string()
    .optional()
    .describe("Restrict task/claim counts to this repository. Omit for an all-repositories count."),
});
export type StatusInput = z.infer<typeof StatusInputSchema>;

const TaskCountsSchema = z.object({
  open: z.number().int(),
  byStatus: z.record(z.enum(TASK_STATES), z.number().int()),
});

const StatusSuccessSchema = z.object({
  ok: z.literal(true),
  daemon: z.object({
    reachable: z.boolean(),
    status: z.string().optional(),
  }),
  tasks: TaskCountsSchema.optional(),
  claims: z
    .object({
      active: z.number().int(),
    })
    .optional(),
  config: z.object({
    daemonUrl: z.string(),
    accessMode: AccessModeSchema.optional(),
  }),
});
export type StatusSuccess = z.infer<typeof StatusSuccessSchema>;

export const StatusOutputSchema = z.union([StatusSuccessSchema, ToolErrorSchema]);
export type StatusOutput = StatusSuccess | ToolError;

const OPEN_TASK_STATES = new Set<string>([
  "pending",
  "queued",
  "claiming",
  "running",
  "blocked",
  "awaiting_approval",
]);

function summarizeTasks(list: Array<{ status: string }>): z.infer<typeof TaskCountsSchema> {
  const byStatus: Record<string, number> = {};
  for (const state of TASK_STATES) byStatus[state] = 0;
  let open = 0;
  for (const task of list) {
    byStatus[task.status] = (byStatus[task.status] ?? 0) + 1;
    if (OPEN_TASK_STATES.has(task.status)) open += 1;
  }
  return { open, byStatus: byStatus as z.infer<typeof TaskCountsSchema>["byStatus"] };
}

/**
 * `gitamesh_status` never surfaces a "tool failed" `ok: false` result for
 * an unreachable daemon — that IS the status being reported, not an error
 * in the reporting itself. Only genuinely unexpected situations (none
 * currently) would return `ToolError`; the return type keeps that door
 * open for consistency with every other tool.
 */
export async function handleStatus(
  input: StatusInput,
  client: DaemonClient,
  daemonUrl: string,
  accessMode?: AccessMode,
): Promise<StatusOutput> {
  const configBlock = {
    daemonUrl,
    ...(accessMode ? { accessMode } : {}),
  };
  const health = await client.healthz();
  if (!health.ok) {
    return {
      ok: true,
      daemon: { reachable: false },
      config: configBlock,
    };
  }

  const query = input.repositoryId ? { repositoryId: input.repositoryId } : undefined;
  const [tasksResult, claimsResult] = await Promise.all([
    client.listTasks(query),
    client.listClaims(query),
  ]);

  const tasks = tasksResult.ok
    ? summarizeTasks((tasksResult.data as { tasks: Array<{ status: string }> }).tasks)
    : undefined;
  const claims = claimsResult.ok
    ? { active: (claimsResult.data as { claims: unknown[] }).claims.length }
    : undefined;

  return {
    ok: true,
    daemon: { reachable: true, status: (health.data as { status: string }).status },
    tasks,
    claims,
    config: configBlock,
  };
}

export const GetSchemaInputSchema = z.object({});

export async function handleGetSchema(
  client: DaemonClient,
): Promise<Record<string, unknown> | ToolError> {
  const result = await client.getSchemaStatus();
  return fromDaemonResult(result, (data) => ({
    ok: true as const,
    ...data,
  }));
}

export const AdminIntegrityInputSchema = z.object({});

export async function handleAdminIntegrity(
  client: DaemonClient,
): Promise<Record<string, unknown> | ToolError> {
  const result = await client.getAdminIntegrity();
  return fromDaemonResult(result, (data) => ({
    ok: true as const,
    ...data,
  }));
}

export const AdminCompactInputSchema = z.object({
  retainEventsDays: z
    .number()
    .nonnegative()
    .max(3650)
    .optional()
    .describe("Prune projected/dispatched events older than this many days."),
  retainWebhookDeliveriesDays: z
    .number()
    .nonnegative()
    .max(3650)
    .optional()
    .describe("Prune settled webhook delivery ledger rows older than this many days."),
  retainIdempotencyDays: z
    .number()
    .nonnegative()
    .max(3650)
    .optional()
    .describe("Prune cached idempotency records older than this many days."),
  retainReleasedLocksDays: z
    .number()
    .nonnegative()
    .max(3650)
    .optional()
    .describe("Prune released advisory path locks older than this many days."),
  dryRun: z
    .boolean()
    .optional()
    .default(false)
    .describe("When true, report candidate row counts without deleting rows."),
});
export type AdminCompactInput = z.infer<typeof AdminCompactInputSchema>;

export async function handleAdminCompact(
  input: AdminCompactInput,
  client: DaemonClient,
): Promise<Record<string, unknown> | ToolError> {
  const body: Record<string, unknown> = { dry_run: Boolean(input.dryRun) };
  if (input.retainEventsDays !== undefined) body.retain_events_days = input.retainEventsDays;
  if (input.retainWebhookDeliveriesDays !== undefined)
    body.retain_webhook_deliveries_days = input.retainWebhookDeliveriesDays;
  if (input.retainIdempotencyDays !== undefined)
    body.retain_idempotency_days = input.retainIdempotencyDays;
  if (input.retainReleasedLocksDays !== undefined)
    body.retain_released_locks_days = input.retainReleasedLocksDays;
  const result = await client.compactStorage(body);
  return fromDaemonResult(result, (data) => ({
    ok: true as const,
    ...data,
  }));
}

export const AdminRestoreInputSchema = z.object({
  snapshot: z
    .record(z.string(), z.unknown())
    .describe("Portable snapshot JSON exported from GET /v1/admin/snapshot."),
  dryRun: z
    .boolean()
    .optional()
    .default(false)
    .describe("When true, validates and previews counts without writing to storage."),
});

export async function handleAdminRestore(
  input: z.infer<typeof AdminRestoreInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown> | ToolError> {
  const res = await client.restoreAdminSnapshot({
    snapshot: input.snapshot,
    dry_run: Boolean(input.dryRun),
  });
  return fromDaemonResult(res, (data) => ({
    ok: true as const,
    ...data,
  }));
}
