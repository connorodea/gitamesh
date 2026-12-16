import { createHash } from "node:crypto";
import { z } from "zod";

export const SCHEMA_VERSION = 1;
export const ANALYZER_VERSION = "archintel/1";
const id = z.string().min(1).max(256);
export const DigestSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const RevisionSchema = z.string().regex(/^[a-f0-9]{40}$/);
export const PathSchema = z.string().min(1).max(1024).refine(
  value => !value.startsWith("/") && !value.includes("\\") && !value.split("/").some(p => p === ".." || p === ".") && !/[\x00-\x1f]/.test(value),
  "repository-relative path required",
);

/** execution_id is an alias for GitaMesh attempt_id, never a new registry. */
export const ExecutionSchema = z.object({
  repository_id: id, revision: RevisionSchema, task_id: id,
  execution_id: id, attempt_id: id, workspace_session_id: id, agent_id: id,
  fencing_token: z.number().int().nonnegative(), parent_execution_id: id.nullable(),
}).strict();
export type Execution = z.infer<typeof ExecutionSchema>;

export const EvidenceSchema = z.object({
  path: PathSchema, line: z.number().int().positive(), end_line: z.number().int().positive(),
  digest: DigestSchema,
}).strict().refine(value => value.end_line >= value.line, "invalid source range");

export const FindingSchema = z.object({
  schema_version: z.literal(1), finding_id: DigestSchema, repository_id: id,
  rule_id: id, severity: z.enum(["advisory", "warning", "error"]),
  title: z.string().min(1).max(1000), paths: z.array(PathSchema).min(1).max(100),
  components: z.array(id).max(100), evidence: z.array(EvidenceSchema).min(1).max(100),
}).strict();
export type Finding = z.infer<typeof FindingSchema>;

export const SnapshotSchema = z.object({
  schema_version: z.literal(1), snapshot_id: DigestSchema, repository_id: id,
  revision: RevisionSchema, working_tree_fingerprint: DigestSchema.nullable(),
  analyzer_version: z.literal(ANALYZER_VERSION), configuration_digest: DigestSchema,
  evidence_digest: DigestSchema, execution: ExecutionSchema, generated_at: z.string().datetime(),
  components: z.array(z.object({ component_id: id, paths: z.array(PathSchema).max(1000) }).strict()).max(1000),
  dependencies: z.array(z.object({ from: PathSchema, to: PathSchema, line: z.number().int().positive(), kind: z.enum(["import", "require", "python-import"]) }).strict()).max(10000),
  findings: z.array(FindingSchema).max(1000),
  sources: z.array(EvidenceSchema).max(1000),
  coverage: z.object({ captured_files: z.number().int().nonnegative(), omitted_files: z.number().int().nonnegative(), limitations: z.array(z.string().max(1000)).max(20) }).strict(),
  archify: z.object({ status: z.enum(["not-run", "passed", "failed"]), receipt_digest: DigestSchema.nullable() }).strict(),
}).strict();
export type Snapshot = z.infer<typeof SnapshotSchema>;

export const RemediationContractSchema = z.object({
  schema_version: z.literal(1), contract_id: DigestSchema, repository_id: id,
  finding_id: DigestSchema, input_snapshot: DigestSchema, expected_revision: RevisionSchema,
  paths: z.array(PathSchema).min(1).max(100), components: z.array(id).max(100),
  shared_contracts: z.array(id).max(100), acceptance_rule: id,
  constraints: z.array(z.string().max(1000)).min(1).max(20),
  execution: ExecutionSchema, created_at: z.string().datetime(),
  adc: z.object({ protocol: z.literal("gitamesh-architecture-proposal/1"), target: z.literal("agent-delivery-control"), authorization_required: z.literal(true) }).strict(),
}).strict();
export type RemediationContract = z.infer<typeof RemediationContractSchema>;

export const ValidationReceiptSchema = z.object({
  schema_version: z.literal(1), receipt_id: DigestSchema, repository_id: id,
  target_kind: z.enum(["snapshot", "remediation"]), target_id: DigestSchema,
  input_snapshot: DigestSchema, candidate_snapshot: DigestSchema,
  contract_digest: DigestSchema.nullable(), execution: ExecutionSchema,
  checks: z.array(z.object({ command: z.string().min(1).max(2000), exit_code: z.number().int(), passed_count: z.number().int().nonnegative(), evidence_digest: DigestSchema }).strict()).min(1).max(100),
  passed: z.boolean(), completed_at: z.string().datetime(),
}).strict();
export type ValidationReceipt = z.infer<typeof ValidationReceiptSchema>;

export const ARCHITECTURE_EVENTS = [
  "architecture.analysis.requested", "architecture.analysis.started", "architecture.analysis.failed",
  "architecture.snapshot.created", "architecture.snapshot.invalidated",
  "architecture.finding.detected", "architecture.finding.updated", "architecture.finding.resolved", "architecture.finding.reopened",
  "architecture.remediation.proposed", "architecture.remediation.approved", "architecture.verification.completed",
] as const;
export const ArchitectureEventSchema = z.object({
  schema_version: z.literal(1), event_type: z.enum(ARCHITECTURE_EVENTS),
  artifact_digest: DigestSchema, data: z.record(z.string(), z.unknown()),
}).strict();

export const AuthorizationSchema = z.object({
  protocol: z.literal("gitamesh-architecture-authorization/1"),
  contract_id: DigestSchema, input_snapshot: DigestSchema, expected_revision: RevisionSchema,
  authority: z.enum(["owner", "adc"]), decision_ref: z.string().min(1).max(2000),
  expires_at: z.string().datetime(), allow_remote: z.literal(false),
}).strict();
export type Authorization = z.infer<typeof AuthorizationSchema>;

export const HolderSchema = z.object({ task_id: id, attempt_id: id, fencing_token: z.number().int().nonnegative() }).strict();
export type Holder = z.infer<typeof HolderSchema>;

export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(",")}}`;
  return JSON.stringify(value);
}
export function digest(value: unknown): string {
  return createHash("sha256").update(canonical(value)).digest("hex");
}
export function contentId<T extends Record<string, unknown>>(value: T, field: string): string {
  const body = { ...value }; delete body[field]; return digest(body);
}
export function assertContentId(value: Record<string, unknown>, field: string): void {
  if (value[field] !== contentId(value, field)) throw new Error(`DIGEST_MISMATCH: ${field}`);
}
