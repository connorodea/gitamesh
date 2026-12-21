import { Command } from "commander";
import { GraphFreshnessSchema } from "@gitamesh/protocol";

import { resolveBody } from "../body.js";
import { createClient } from "../context.js";
import type { CliDeps } from "../context.js";
import { CliError, printJson, printTable } from "../output.js";

export function registerAnalyticsCommands(program: Command, deps: CliDeps): void {
  const analytics = program
    .command("analytics")
    .description("Conversation & coordination property-graph projection, statistical summaries, and pattern analysis");

  analytics
    .command("freshness")
    .description("Check property-graph projector checkpoint and event lag")
    .option("--json", "machine-readable output", false)
    .action(async (options: { json: boolean }) => {
      const { client } = await createClient(deps);
      const result = (await client.getAnalyticsFreshness()) as {
        freshness: unknown;
      };
      const f = GraphFreshnessSchema.parse(result.freshness);
      if (options.json) {
        printJson(deps.sink, result);
      } else {
        deps.sink.log(f.metadata_visibility === "redacted"
          ? `${f.projector_id} v${f.projection_version}: global metadata is restricted.`
          : `${f.projector_id} v${f.projection_version}: cursor=${f.last_applied_cursor}/${f.latest_source_cursor} lag=${f.lag_events} current=${f.is_current}`);
      }
    });

  analytics
    .command("project")
    .description("Sync (or --rebuild from scratch) the conversation & coordination property graph")
    .option("--rebuild", "drop and rebuild all projected graph nodes and edges from retained source records", false)
    .option("--json", "machine-readable output", false)
    .action(async (options: { rebuild: boolean; json: boolean }) => {
      const { client } = await createClient(deps);
      const result = (await client.projectAnalyticsGraph({ rebuild: options.rebuild })) as {
        projector_id: string;
        metadata_visibility?: "global" | "redacted";
        last_applied_cursor: number | null;
        nodes_upserted: number | null;
        edges_upserted: number | null;
      };
      if (options.json) {
        printJson(deps.sink, result);
      } else if (result.metadata_visibility === "redacted") {
        deps.sink.log("Projection complete. Global metadata is restricted.");
      } else {
        deps.sink.log(
          `Projected ${result.nodes_upserted} node(s) and ${result.edges_upserted} edge(s) up to cursor ${result.last_applied_cursor}.`,
        );
      }
    });

  analytics
    .command("ingest")
    .description("Idempotently ingest external runtime transcript messages keyed by source_ref")
    .requiredOption("--from-json <json|@file|->", "JSON array of message objects with source_ref, from, to, body")
    .option("--json", "machine-readable output", false)
    .action(async (options: { fromJson: string; json: boolean }) => {
      const raw = await resolveBody(options.fromJson, deps);
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw new CliError("--from-json must be valid JSON");
      }
      const messages = Array.isArray(parsed)
        ? parsed
        : typeof parsed === "object" && parsed !== null && Array.isArray((parsed as { messages?: unknown }).messages)
          ? (parsed as { messages: unknown[] }).messages
          : null;
      if (!messages || messages.length === 0) {
        throw new CliError("--from-json must contain a non-empty array of messages");
      }
      const { client } = await createClient(deps);
      const result = (await client.ingestAnalyticsMessages({ messages })) as {
        ingested_count: number;
        skipped_duplicate_count: number;
      };
      if (options.json) {
        printJson(deps.sink, result);
      } else {
        deps.sink.log(
          `Ingested ${result.ingested_count} message(s) (${result.skipped_duplicate_count} duplicate(s) skipped).`,
        );
      }
    });

  analytics
    .command("summary")
    .description("Compute statistical summary (message volume, ack/reply latency quantiles, task outcomes, token/cost)")
    .option("--repository-id <id>", "bounded repository id")
    .option("--namespace-id <id>", "bounded namespace id")
    .option("--since <iso>", "start of time window (ISO-8601)")
    .option("--until <iso>", "end of time window (ISO-8601)")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        repositoryId?: string;
        namespaceId?: string;
        since?: string;
        until?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const result = (await client.getAnalyticsSummary({
          repositoryId: options.repositoryId,
          namespaceId: options.namespaceId,
          since: options.since,
          until: options.until,
        })) as {
          metric_version: string;
          coverage: { total_messages_evaluated: number; native_messages: number; imported_messages: number };
          ack_latency: { sample_count: number; median_ms: number | null; p95_ms: number | null; missing_ack_count: number };
          reply_latency: { sample_count: number; median_ms: number | null; p95_ms: number | null };
          task_outcomes: { total_tasks: number; completed_tasks: number; failed_tasks: number; retry_attempts: number };
        };
        if (options.json) {
          printJson(deps.sink, result);
        } else {
          deps.sink.log(
            `Messages: ${result.coverage.total_messages_evaluated} (${result.coverage.native_messages} native, ${result.coverage.imported_messages} imported)`,
          );
          deps.sink.log(
            `Ack latency: median=${result.ack_latency.median_ms ?? "-"}ms p95=${result.ack_latency.p95_ms ?? "-"}ms (n=${result.ack_latency.sample_count}, missing=${result.ack_latency.missing_ack_count})`,
          );
          deps.sink.log(
            `Reply latency: median=${result.reply_latency.median_ms ?? "-"}ms p95=${result.reply_latency.p95_ms ?? "-"}ms (n=${result.reply_latency.sample_count})`,
          );
          deps.sink.log(
            `Tasks: ${result.task_outcomes.completed_tasks}/${result.task_outcomes.total_tasks} completed, ${result.task_outcomes.failed_tasks} failed, ${result.task_outcomes.retry_attempts} retries`,
          );
        }
      },
    );

  analytics
    .command("graph")
    .description("Query bounded repository-isolated property graph nodes and edges")
    .option("--repository-id <id>", "bounded repository id")
    .option("--namespace-id <id>", "bounded namespace id")
    .option("--since <iso>", "start of time window (ISO-8601)")
    .option("--until <iso>", "end of time window (ISO-8601)")
    .option("--root-node-id <id>", "optional starting node id for bounded BFS")
    .option("--max-depth <n>", "BFS traversal depth (0..10)")
    .option("--limit <n>", "max nodes/edges returned")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        repositoryId?: string;
        namespaceId?: string;
        since?: string;
        until?: string;
        rootNodeId?: string;
        maxDepth?: string;
        limit?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const result = (await client.getAnalyticsGraph({
          repositoryId: options.repositoryId,
          namespaceId: options.namespaceId,
          since: options.since,
          until: options.until,
          rootNodeId: options.rootNodeId,
          maxDepth: options.maxDepth,
          limit: options.limit,
        })) as { nodes: Array<Record<string, unknown>>; edges: Array<Record<string, unknown>> };
        if (options.json) {
          printJson(deps.sink, result);
        } else {
          deps.sink.log(`Graph: ${result.nodes.length} node(s), ${result.edges.length} edge(s)`);
          printTable(deps.sink, ["node_id", "label", "repository_id", "source_id"], result.nodes);
        }
      },
    );

  analytics
    .command("patterns")
    .description("Analyze communities, Brandes centrality bottlenecks, temporal handoff loops, and dependency chains")
    .option("--repository-id <id>", "bounded repository id")
    .option("--namespace-id <id>", "bounded namespace id")
    .option("--since <iso>", "start of time window (ISO-8601)")
    .option("--until <iso>", "end of time window (ISO-8601)")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        repositoryId?: string;
        namespaceId?: string;
        since?: string;
        until?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const result = (await client.getAnalyticsPatterns({
          repositoryId: options.repositoryId,
          namespaceId: options.namespaceId,
          since: options.since,
          until: options.until,
        })) as {
          communities: { groups: Array<{ community_id: string; members: string[]; internal_weight: number }> };
          bottlenecks: { agents: Array<Record<string, unknown>> };
          temporal_handoff_loops: { loops: Array<Record<string, unknown>>; rejected_reversed_timestamp_pairs: number };
        };
        if (options.json) {
          printJson(deps.sink, result);
        } else {
          deps.sink.log(`Communities: ${result.communities.groups.length}`);
          deps.sink.log(
            `Temporal handoff loops: ${result.temporal_handoff_loops.loops.length} (rejected reversed: ${result.temporal_handoff_loops.rejected_reversed_timestamp_pairs})`,
          );
          printTable(
            deps.sink,
            [
              "agent_id",
              "betweenness_centrality",
              "median_ack_delay_ms",
              "missing_ack_count",
              "is_empirical_bottleneck",
            ],
            result.bottlenecks.agents,
          );
        }
      },
    );

  analytics
    .command("scorecard")
    .description("Compute per-agent SLA, reliability, collaboration, and Catalyst cost scorecard")
    .option("--repository-id <id>", "filter by repository id")
    .option("--namespace-id <id>", "filter by namespace id")
    .option("--runtime <runtime>", "filter by runtime (e.g. claude-code, antigravity)")
    .option("--agent-id <id>", "filter by agent_id or display_name")
    .option("--since <iso>", "start of window (ISO-8601)")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        repositoryId?: string;
        namespaceId?: string;
        runtime?: string;
        agentId?: string;
        since?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const result = (await client.getAnalyticsScorecard({
          repositoryId: options.repositoryId,
          namespaceId: options.namespaceId,
          runtime: options.runtime,
          agentId: options.agentId,
          since: options.since,
        })) as {
          fleet_totals: {
            agent_count: number;
            online_agent_count: number;
            total_completed_attempts: number;
            overall_success_rate: number | null;
            total_cost_usd: number;
          };
          agents: Array<{
            agent_id: string;
            display_name: string;
            runtime: string;
            status: string;
            attempts: { completed: number; failed: number; expired: number; success_rate: number | null };
            collaboration: { messages_sent: number; unread_inbox_count: number };
            catalyst: { total_tokens: number; total_cost_usd: number };
            reliability_score: number | null;
          }>;
        };
        if (options.json) {
          printJson(deps.sink, result);
          return;
        }
        const f = result.fleet_totals;
        deps.sink.log(
          `Fleet scorecard: agents=${f.online_agent_count}/${f.agent_count} online, completed=${f.total_completed_attempts}, success_rate=${f.overall_success_rate ?? "-"}, total_cost=$${f.total_cost_usd}`,
        );
        printTable(
          deps.sink,
          [
            "agent_id",
            "display_name",
            "runtime",
            "completed",
            "failed",
            "success_rate",
            "unread",
            "tokens",
            "cost_usd",
            "reliability",
          ],
          result.agents.map((a) => ({
            agent_id: a.agent_id,
            display_name: a.display_name,
            runtime: a.runtime,
            completed: a.attempts.completed,
            failed: a.attempts.failed,
            success_rate: a.attempts.success_rate ?? "-",
            unread: a.collaboration.unread_inbox_count,
            tokens: a.catalyst.total_tokens,
            cost_usd: a.catalyst.total_cost_usd,
            reliability: a.reliability_score ?? "-",
          })),
        );
      },
    );
}
