import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { DaemonClient } from "../internal-client.js";

const Repository = z.string().min(1).max(256);
const Digest = z.string().regex(/^[a-f0-9]{64}$/);
const Read = z.object({ repositoryId: Repository, paths: z.array(z.string().min(1)).max(100).default([]) }).strict();
const Request = z.object({ repositoryId: Repository, revision: z.string().regex(/^[a-f0-9]{40}$/), configurationDigest: Digest, key: Repository }).strict();
const Propose = z.object({ repositoryId: Repository, taskId: Repository, attemptId: Repository, fencingToken: z.number().int().nonnegative(), snapshotId: Digest, findingId: Digest }).strict();

export async function readArchitecture(client: DaemonClient, input: z.infer<typeof Read>, selection: string): Promise<Record<string, unknown>> {
  const result = await client.architectureRead(input.repositoryId);
  if (!result.ok) return { ok: false, error: result };
  const view = result.data as any, snapshot = view.snapshots.find((s: any) => s.snapshot_id === view.current_snapshot);
  let data: unknown = view;
  if (selection === "dependencies") data = snapshot?.dependencies ?? [];
  if (selection === "findings") data = view.findings;
  if (selection === "evidence") data = view.receipts;
  if (selection === "lineage") data = {
    records: view.lineage ?? [],
    snapshots: view.snapshots.map((s: any) => ({ snapshot_id: s.snapshot_id, execution: s.execution })),
    receipts: view.receipts.map((r: any) => ({ receipt_id: r.receipt_id, execution: r.execution, input_snapshot: r.input_snapshot, candidate_snapshot: r.candidate_snapshot })),
  };
  if (selection === "affected") {
    const affected = new Set(input.paths); let changed = true;
    while (changed) { changed = false; for (const edge of snapshot?.dependencies ?? []) if (affected.has(edge.to) && !affected.has(edge.from)) { affected.add(edge.from); changed = true; } }
    const directSet = new Set(input.paths);
    const sharedDeps = [...new Set((snapshot?.dependencies ?? []).filter((e: any) => directSet.has(e.from) || directSet.has(e.to)).map((e: any) => e.to))].sort();
    data = {
      paths: [...affected].sort(),
      components: snapshot?.components.filter((c: any) => c.paths.some((p: string) => affected.has(p))) ?? [],
      shared_dependencies: sharedDeps,
      advisory_conflicts: view.semantic_conflicts ?? [],
      advisory: true,
    };
  }
  return { ok: true, repository_id: input.repositoryId, current_snapshot: view.current_snapshot, data };
}

function response(payload: Record<string, unknown>) { return { isError: payload.ok === false, structuredContent: payload, content: [{ type: "text" as const, text: JSON.stringify(payload) }] }; }

export function registerArchitectureTools(server: McpServer, client: DaemonClient) {
  for (const [name, selection] of [["get_architecture", "architecture"], ["component_dependencies", "dependencies"], ["architecture_findings", "findings"], ["architecture_affected_components", "affected"], ["architecture_evidence", "evidence"], ["architecture_lineage", "lineage"]]) {
    server.registerTool(`gitamesh_${name}`, { description: `Read repository architecture ${selection}; no tasks or artifacts are created.`, inputSchema: Read.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false } }, async input => response(await readArchitecture(client, input, selection!)));
  }
  server.registerTool("gitamesh_architecture_request_analysis", { description: "Request a bounded architecture task through GitaMesh; worker must claim it before publishing. Scheduling remains off.", inputSchema: Request.shape,
    annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: false } }, async input => {
      const result = await client.architectureWrite(input.repositoryId, "request", { revision: input.revision, configuration_digest: input.configurationDigest, key: input.key });
      return response(result.ok ? result.data : { ok: false, error: result });
    });
  server.registerTool("gitamesh_architecture_propose_remediation", { description: "Propose remediation from a current snapshot using a live fenced attempt; requires separate owner/ADC approval before execution.", inputSchema: Propose.shape,
    annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: false } }, async input => {
      const result = await client.architectureWrite(input.repositoryId, "propose", { holder: { task_id: input.taskId, attempt_id: input.attemptId, fencing_token: input.fencingToken }, snapshot_id: input.snapshotId, finding_id: input.findingId });
      return response(result.ok ? result.data : { ok: false, error: result });
    });
}
