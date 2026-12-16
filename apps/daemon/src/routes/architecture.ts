import { z } from "zod";
import type { FastifyInstance } from "fastify";
import type { StorageAdapter } from "@gitamesh/core";
import { ArchitectureAdapter, HolderSchema, SnapshotSchema, ValidationReceiptSchema, AuthorizationSchema, DigestSchema, RevisionSchema, classifyFindings, semanticConflicts, architectureError } from "@gitamesh/archintel";
import { requireScope } from "../auth.js";
import type { Scope } from "../auth.js";
import { sendInvalidRequest } from "../collab.js";
import { sendError } from "../problem.js";
import type { RateLimiter } from "../rate-limit.js";
import type { EventBroadcaster } from "../events-bus.js";

const Key = z.string().min(1).max(256);
const Request = z.object({ revision: RevisionSchema, configuration_digest: DigestSchema, key: Key }).strict();
const Claim = z.object({ task_id: Key, agent_id: Key, workspace_session_id: Key }).strict();
const Publish = z.object({ holder: HolderSchema, snapshot: SnapshotSchema, key: Key }).strict();
const Propose = z.object({ holder: HolderSchema, snapshot_id: DigestSchema, finding_id: DigestSchema }).strict();
const Approve = z.object({ holder: HolderSchema, authorization: AuthorizationSchema }).strict();
const Verification = z.object({ candidate_snapshot: DigestSchema, target_kind: z.enum(["snapshot", "remediation"]), target_id: DigestSchema, key: Key }).strict();
const Validate = z.object({ holder: HolderSchema, receipt: ValidationReceiptSchema, key: Key }).strict();
const Reconcile = z.object({ holder: HolderSchema, contract_id: DigestSchema, receipt_id: DigestSchema }).strict();
const Finish = z.object({ holder: HolderSchema, result: z.record(z.string(), z.unknown()).default({}) }).strict();
const Fail = z.object({ holder: HolderSchema, detail: z.string().min(1).max(2000) }).strict();

export function registerArchitectureRoutes(app: FastifyInstance, storage: StorageAdapter, broadcaster: EventBroadcaster, rateLimiter: RateLimiter) {
  const adapter = new ArchitectureAdapter(storage);
  app.get("/v1/architecture", { preHandler: requireScope(storage, "repository:read") }, async () => ({ ok: true, repositories: storage.listRepositories(), scheduling_enabled: false, adc_intake: "contract-only" }));
  app.get<{ Params: { repositoryId: string } }>("/v1/architecture/:repositoryId", { preHandler: requireScope(storage, "task:read") }, async (request, reply) => {
    try {
      const view = adapter.view(request.params.repositoryId);
      const current = view.snapshots.find(s => s.snapshot_id === view.current_snapshot), baseline = view.snapshots.find(s => s.snapshot_id === view.verified_baseline);
      const activeTargets: { task_id: string; paths: string[] }[] = [
        ...view.contracts.filter(c => c.state === "proposed" || c.state === "approved").map(c => ({ task_id: c.task_id, paths: c.contract.paths })),
        ...storage.listUnreleasedPathLocks(request.params.repositoryId)
          .filter(lock => Date.parse(lock.expires_at) > Date.parse(storage.now()) && !view.contracts.some(c => c.task_id === lock.task_id))
          .map(lock => ({ task_id: lock.task_id ?? lock.lock_id, paths: lock.paths })),
      ];
      return {
        ok: true,
        ...view,
        lineage: adapter.lineage(request.params.repositoryId),
        diff: current ? classifyFindings(current, baseline) : null,
        semantic_conflicts: current ? semanticConflicts(current, activeTargets) : [],
        scheduling_enabled: false,
      };
    } catch (error) { return sendError(reply, error); }
  });

  const write = (operation: string, schema: z.ZodTypeAny, scope: Scope, action: (repositoryId: string, body: any) => unknown) => {
    app.post<{ Params: { repositoryId: string } }>(`/v1/architecture/:repositoryId/${operation}`, { preHandler: requireScope(storage, scope, { rateLimiter }) }, async (request, reply) => {
      const parsed = schema.safeParse(request.body);
      if (!parsed.success) return sendInvalidRequest(reply, parsed.error);
      try {
        const body = parsed.data;
        const taskId = body.holder?.task_id ?? (operation === "claim" ? body.task_id : null);
        const existingTask = taskId ? storage.getTask(taskId) : undefined;
        if (existingTask && existingTask.repository_id !== request.params.repositoryId) architectureError("repository-mismatch", "Task is outside the selected repository", 403);
        const result = action(request.params.repositoryId, body); broadcaster.notifyNew();
        return { ok: true, result };
      } catch (error) { return sendError(reply, error); }
    });
  };
  write("request", Request, "task:create", (repo, b) => adapter.requestAnalysis(repo, b.revision, b.configuration_digest, b.key));
  write("claim", Claim, "task:claim", (_repo, b) => adapter.claim(b.task_id, b.agent_id, b.workspace_session_id));
  write("publish", Publish, "task:complete", (_repo, b) => adapter.publishSnapshot(b.holder, b.snapshot, b.key));
  write("propose", Propose, "task:create", (_repo, b) => adapter.propose(b.holder, b.snapshot_id, b.finding_id));
  write("approve", Approve, "admin", (_repo, b) => adapter.approve(b.holder, b.authorization));
  write("verification", Verification, "task:create", (repo, b) => adapter.requestVerification(repo, b.candidate_snapshot, b.target_kind, b.target_id, b.key));
  write("validate", Validate, "task:complete", (_repo, b) => adapter.recordValidation(b.holder, b.receipt, b.key));
  write("reconcile", Reconcile, "task:complete", (_repo, b) => adapter.reconcile(b.holder, b.contract_id, b.receipt_id));
  write("finish", Finish, "task:complete", (_repo, b) => adapter.finish(b.holder, b.result));
  write("fail", Fail, "task:complete", (_repo, b) => adapter.fail(b.holder, b.detail));
}
