import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { ARCHITECTURE } from "@gitamesh/protocol";
import type { DaemonClient } from "../internal-client.js";
import { fromDaemonResult, unreachableError, type ToolError } from "../tool-result.js";

const id = z.string().trim().min(1);
const digest = z.string().regex(/^[a-f0-9]{64}$/);

export const ArchitectureGetInputSchema = z.object({
  repo: id,
});

export const ArchitectureDependenciesInputSchema = z.object({
  repo: id,
  component: id.optional(),
  snapshot: digest.optional(),
});

export const ArchitectureFindingsInputSchema = z.object({
  repo: id,
  snapshot: digest.optional(),
});

export const ArchitectureAffectedInputSchema = z.object({
  repo: id,
  paths: z.array(id).max(256).default([]),
  snapshot: digest.optional(),
});

export const ArchitectureEvidenceInputSchema = z.object({
  repo: id,
  snapshot: digest.optional(),
});

export const ArchitectureLineageInputSchema = z.object({
  repo: id,
  snapshot: digest.optional(),
  taskId: id.optional(),
  attemptId: id.optional(),
});

export const ArchitectureAnalyzeInputSchema = z.object({
  repo: id.optional(),
  all: z.boolean().optional(),
  dryRun: z.boolean().optional(),
  agentId: id.optional(),
  workspaceSessionId: id.optional(),
});

export const ArchitectureProposeInputSchema = z.object({
  repo: id,
  findingId: id,
  snapshot: digest.optional(),
  dryRun: z.boolean().optional(),
  agentId: id.optional(),
  workspaceSessionId: id.optional(),
});

const READ_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

const WRITE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
} as const;

async function callRead(
  client: DaemonClient,
  action: string,
  query: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<{ ok: true; protocol: string; command: string; result: unknown } | ToolError> {
  if (signal?.aborted) {
    return unreachableError("Request cancelled before reaching daemon.");
  }
  const res = await client.architectureRead(action, query, signal);
  return fromDaemonResult(res, (data) => ({
    ok: true as const,
    protocol: ARCHITECTURE,
    command: action,
    result: data.result,
  }));
}

async function callWrite(
  client: DaemonClient,
  action: string,
  body: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<{ ok: true; protocol: string; command: string; result: unknown } | ToolError> {
  if (signal?.aborted) {
    return unreachableError("Request cancelled before reaching daemon.");
  }
  const res = await client.architectureWrite(action, body, signal);
  return fromDaemonResult(res, (data) => ({
    ok: true as const,
    protocol: ARCHITECTURE,
    command: action,
    result: data.result,
  }));
}

export function registerArchitectureTools(
  server: McpServer,
  client: DaemonClient,
  toCallToolResult: (payload: Record<string, unknown>) => CallToolResult,
): void {
  // --- Read-only architecture intelligence tools ---
  server.registerTool(
    "gitamesh_architecture_get",
    {
      title: "Get repository architecture",
      description: "Read-only summary of a registered repository's latest architecture snapshot, verified baseline, open findings, and lifecycle state.",
      inputSchema: ArchitectureGetInputSchema.shape,
      annotations: READ_ANNOTATIONS,
    },
    async (input, extra) =>
      toCallToolResult(await callRead(client, "status", { repo: input.repo }, extra?.signal)),
  );

  server.registerTool(
    "gitamesh_architecture_dependencies",
    {
      title: "Get architecture component dependencies",
      description: "Read-only component dependency graph and file ownership for a registered repository (optionally filtered to one component).",
      inputSchema: ArchitectureDependenciesInputSchema.shape,
      annotations: READ_ANNOTATIONS,
    },
    async (input, extra) =>
      toCallToolResult(
        await callRead(
          client,
          "dependencies",
          { repo: input.repo, component: input.component, snapshot: input.snapshot },
          extra?.signal,
        ),
      ),
  );

  server.registerTool(
    "gitamesh_architecture_findings",
    {
      title: "Get architecture findings",
      description: "Read-only list of source-backed architecture findings, staleness status, and resolved/reopened history.",
      inputSchema: ArchitectureFindingsInputSchema.shape,
      annotations: READ_ANNOTATIONS,
    },
    async (input, extra) =>
      toCallToolResult(
        await callRead(client, "findings", { repo: input.repo, snapshot: input.snapshot }, extra?.signal),
      ),
  );

  server.registerTool(
    "gitamesh_architecture_affected",
    {
      title: "Get affected architecture components",
      description: "Read-only advisory impact analysis for proposed file paths: names affected components, dependencies, and shared dependencies without acquiring locks.",
      inputSchema: ArchitectureAffectedInputSchema.shape,
      annotations: READ_ANNOTATIONS,
    },
    async (input, extra) =>
      toCallToolResult(
        await callRead(
          client,
          "affected",
          { repo: input.repo, paths: input.paths, snapshot: input.snapshot },
          extra?.signal,
        ),
      ),
  );

  server.registerTool(
    "gitamesh_architecture_evidence",
    {
      title: "Get architecture verification evidence",
      description: "Read-only snapshot evidence digests and independent verification receipts for a registered repository.",
      inputSchema: ArchitectureEvidenceInputSchema.shape,
      annotations: READ_ANNOTATIONS,
    },
    async (input, extra) =>
      toCallToolResult(
        await callRead(client, "evidence", { repo: input.repo, snapshot: input.snapshot }, extra?.signal),
      ),
  );

  server.registerTool(
    "gitamesh_architecture_lineage",
    {
      title: "Get architecture execution lineage",
      description: "Read-only provenance lookup resolving a snapshot, task, or attempt back to its GitaMesh repository, immutable Git revision, attempt, and verification receipts.",
      inputSchema: ArchitectureLineageInputSchema.shape,
      annotations: READ_ANNOTATIONS,
    },
    async (input, extra) =>
      toCallToolResult(
        await callRead(
          client,
          "lineage",
          { repo: input.repo, snapshot: input.snapshot, taskId: input.taskId, attemptId: input.attemptId },
          extra?.signal,
        ),
      ),
  );

  // --- State-changing architecture intelligence tools ---
  server.registerTool(
    "gitamesh_architecture_analyze",
    {
      title: "Request architecture analysis",
      description: "State-changing: coordinates a leased, fenced, source-backed architecture analysis task through GitaMesh. Enforces daemon write scopes; supports dryRun.",
      inputSchema: ArchitectureAnalyzeInputSchema.shape,
      annotations: WRITE_ANNOTATIONS,
    },
    async (input, extra) =>
      toCallToolResult(
        await callWrite(
          client,
          "analyze",
          {
            repo: input.repo,
            all: input.all,
            dryRun: input.dryRun,
            agentId: input.agentId,
            workspaceSessionId: input.workspaceSessionId,
          },
          extra?.signal,
        ),
      ),
  );

  server.registerTool(
    "gitamesh_architecture_propose",
    {
      title: "Propose architecture remediation contract",
      description: "State-changing: creates a deduplicated, held (awaiting_approval) remediation proposal task for a non-stale architecture finding. Respects active path locks and never auto-authorizes execution.",
      inputSchema: ArchitectureProposeInputSchema.shape,
      annotations: WRITE_ANNOTATIONS,
    },
    async (input, extra) =>
      toCallToolResult(
        await callWrite(
          client,
          "propose",
          {
            repo: input.repo,
            findingId: input.findingId,
            snapshot: input.snapshot,
            dryRun: input.dryRun,
            agentId: input.agentId,
            workspaceSessionId: input.workspaceSessionId,
          },
          extra?.signal,
        ),
      ),
  );
}
