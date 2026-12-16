import { z } from "zod";

export const ARCHITECTURE = "gitamesh-architecture/1";
const id = z.string().trim().min(1);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const revision = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
export const ArchitectureRequest = z.object({
  repo: id.optional(), all: z.boolean().optional(), dryRun: z.boolean().optional(),
  agentId: id.optional(), workspaceSessionId: id.optional(), findingId: id.optional(),
  snapshot: digest.optional(), paths: z.array(id).max(256).optional(),
  component: id.optional(), from: revision.optional(), to: revision.optional(),
  taskId: id.optional(), attemptId: id.optional(),
}).strict();
export type ArchitectureRequest = z.infer<typeof ArchitectureRequest>;

export const ARCHITECTURE_LIFECYCLE_STATES = [
  "DISCOVERED",
  "DIAGNOSED",
  "PROPOSED",
  "APPROVED",
  "CLAIMED",
  "EXECUTING",
  "VERIFYING",
  "RESOLVED",
  "BLOCKED",
  "FAILED",
  "STALE",
  "CONFLICTED",
  "REJECTED",
  "REOPENED",
  "CANCELLED",
] as const;
export const ArchitectureLifecycleState = z.enum(ARCHITECTURE_LIFECYCLE_STATES);
export type ArchitectureLifecycleState = z.infer<typeof ArchitectureLifecycleState>;

export const architectureReads = ["status", "discover", "diff", "findings", "contracts",
  "open", "doctor", "dependencies", "affected", "evidence", "lineage"] as const;
export const architectureWrites = ["analyze", "diagnose", "propose", "verify", "reconcile"] as const;
export type ArchitectureAction = typeof architectureReads[number] | typeof architectureWrites[number];

export const ArchitectureFacts = z.object({
  analyzer: id, configDigest: digest, evidenceDigest: digest,
  files: z.record(id, id),
  edges: z.array(z.object({ from: id, to: id }).strict()),
  findings: z.array(z.object({
    id, code: id, severity: z.enum(["info", "warning", "error"]),
    paths: z.array(id), components: z.array(id), evidenceDigest: digest,
    symbols: z.array(id).optional(), interfaces: z.array(id).optional(),
    subsystems: z.array(id).optional(), schemas: z.array(id).optional(),
    boundaries: z.array(id).optional(),
  }).strict()),
}).strict();
export type ArchitectureFacts = z.infer<typeof ArchitectureFacts>;

export const ArchitectureSnapshot = ArchitectureFacts.extend({
  schema: z.literal(ARCHITECTURE), repositoryId: id, revision, fingerprint: digest.nullable(),
  artifactDigest: digest, taskId: id, attemptId: id, agentId: id, workspaceSessionId: id,
  parentAttemptId: id.nullable(), inputSnapshot: digest.nullable(), completedAt: z.string().datetime(),
}).strict();
export type ArchitectureSnapshot = z.infer<typeof ArchitectureSnapshot>;

export const ArchitectureProposal = z.object({
  schema: z.literal(ARCHITECTURE), repositoryId: id, revision, findingId: id,
  inputSnapshot: digest, contractDigest: digest, paths: z.array(id),
  dependencies: z.array(id), acceptance: id,
}).strict();
export type ArchitectureProposal = z.infer<typeof ArchitectureProposal>;

export const ArchitectureVerificationReceipt = z.object({
  schema: z.literal(ARCHITECTURE),
  repositoryId: id,
  revision,
  inputSnapshot: digest,
  verifiedSnapshot: digest,
  taskId: id,
  attemptId: id,
  parentAttemptId: id.nullable(),
  agentId: id,
  workspaceSessionId: id,
  contractDigest: digest.nullable(),
  resolvedFindingIds: z.array(id),
  remainingFindingIds: z.array(id),
  reopenedFindingIds: z.array(id),
  verdict: z.enum(["verified", "unresolved", "failed"]),
  completedAt: z.string().datetime(),
}).strict();
export type ArchitectureVerificationReceipt = z.infer<typeof ArchitectureVerificationReceipt>;

export const ArchitectureEvent = z.enum([
  "analysis.requested", "analysis.started", "analysis.failed", "snapshot.created",
  "snapshot.invalidated", "finding.detected", "finding.updated", "finding.resolved",
  "finding.reopened", "remediation.proposed", "remediation.approved", "verification.completed",
]);
export type ArchitectureEvent = z.infer<typeof ArchitectureEvent>;

export const ARCHITECTURE_EVENT_PREFIX = "architecture." as const;
export const ARCHITECTURE_EVENT_TYPES = ArchitectureEvent.options.map(
  (event) => `${ARCHITECTURE_EVENT_PREFIX}${event}` as const,
);
export type ArchitectureEventType = `${typeof ARCHITECTURE_EVENT_PREFIX}${ArchitectureEvent}`;

export function architectureEventType(event: ArchitectureEvent): ArchitectureEventType {
  return `${ARCHITECTURE_EVENT_PREFIX}${event}`;
}

/** Implemented by a trusted analyzer. The coordinator supplies immutable inputs only. */
export interface ArchitectureProvider {
  schema: typeof ARCHITECTURE;
  revision(repositoryId: string): string;
  changes(repositoryId: string, from: string, to: string): string[];
  analyze(input: {
    repositoryId: string; revision: string; previous?: ArchitectureSnapshot;
    changedPaths: string[]; signal: AbortSignal;
  }): Promise<ArchitectureFacts>;
}

