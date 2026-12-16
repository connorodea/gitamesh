import { Command } from "commander";

import { createClient } from "../context.js";
import type { CliDeps } from "../context.js";
import { CliError, printJson, printTable } from "../output.js";

export interface EventRecord {
  cursor: number;
  event_id: string;
  event_type: string;
  entity_type?: string;
  entity_id?: string;
  repository_id: string | null;
  agent_id?: string | null;
  task_id?: string | null;
  occurred_at: string;
}

function formatEntityLabel(ev: EventRecord): string {
  return ev.entity_type && ev.entity_id
    ? `${ev.entity_type}:${ev.entity_id}`
    : ev.task_id ?? ev.agent_id ?? "";
}

export function registerEventsCommands(program: Command, deps: CliDeps): void {
  const events = program
    .command("events")
    .description("Inspect and stream durable daemon coordination and execution events");

  events
    .command("list")
    .description("List daemon events after a cursor")
    .option("--since <cursor>", "event cursor to replay from (default: 0)", (v) => Number.parseInt(v, 10))
    .option("--limit <n>", "maximum number of events to return (default: 50)", (v) => Number.parseInt(v, 10))
    .option("--repository-id <id>", "filter events by repository id")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        since?: number;
        limit?: number;
        repositoryId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const result = (await client.listEvents({
          since: options.since ?? 0,
          limit: options.limit ?? 50,
          repositoryId: options.repositoryId,
        })) as { events?: EventRecord[]; nextCursor?: number };
        const rows = (result.events ?? []).map((ev) => ({
          cursor: ev.cursor,
          event_type: ev.event_type,
          entity: formatEntityLabel(ev),
          repository_id: ev.repository_id ?? "",
          occurred_at: ev.occurred_at,
        }));
        if (options.json) {
          printJson(deps.sink, result);
          return;
        }
        printTable(deps.sink, ["cursor", "event_type", "entity", "repository_id", "occurred_at"], rows);
      },
    );

  events
    .command("watch")
    .description("Stream live coordination events over WebSocket (/v1/events/stream)")
    .option("--since <cursor>", "event cursor to start streaming from (default: 0)", (v) => Number.parseInt(v, 10))
    .option("--repository-id <id>", "filter events by repository id")
    .option("--max-events <n>", "stop after receiving N events", (v) => Number.parseInt(v, 10))
    .option("--timeout-ms <ms>", "stop after N milliseconds", (v) => Number.parseInt(v, 10))
    .option("--json", "emit newline-delimited JSON events", false)
    .action(
      async (options: {
        since?: number;
        repositoryId?: string;
        maxEvents?: number;
        timeoutMs?: number;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const { baseUrl, token } = client.getConnectionInfo();
        const wsBase = baseUrl.replace(/^http:/i, "ws:").replace(/^https:/i, "wss:");
        const url = new URL(`${wsBase}/v1/events/stream`);
        url.searchParams.set("since", String(options.since ?? 0));
        if (options.repositoryId) url.searchParams.set("repositoryId", options.repositoryId);
        if (token) url.searchParams.set("token", token);

        const WsCtor = (globalThis as unknown as {
          WebSocket?: new (u: string) => {
            addEventListener: (type: string, cb: (ev: { data?: unknown; message?: string }) => void) => void;
            close: () => void;
          };
        }).WebSocket;
        if (!WsCtor) {
          throw new CliError("Global WebSocket is unavailable in this Node runtime.");
        }

        await new Promise<void>((resolve, reject) => {
          const ws = new WsCtor(url.toString());
          let count = 0;
          let settled = false;
          let timer: ReturnType<typeof setTimeout> | undefined;

          const finish = (err?: Error) => {
            if (settled) return;
            settled = true;
            if (timer) clearTimeout(timer);
            try {
              ws.close();
            } catch {
              // ignore close error
            }
            if (err) reject(err);
            else resolve();
          };

          if (options.timeoutMs && options.timeoutMs > 0) {
            timer = setTimeout(() => finish(), options.timeoutMs);
          }

          ws.addEventListener("message", (ev) => {
            try {
              const text = typeof ev.data === "string" ? ev.data : String(ev.data ?? "");
              if (!text) return;
              const parsed = JSON.parse(text) as EventRecord;
              if (options.json) {
                deps.sink.log(JSON.stringify(parsed));
              } else {
                const entity = formatEntityLabel(parsed);
                deps.sink.log(
                  `[${parsed.cursor}] ${parsed.occurred_at}  ${parsed.event_type}${entity ? `  (${entity})` : ""}${parsed.repository_id ? `  repo=${parsed.repository_id}` : ""}`,
                );
              }
              count += 1;
              if (options.maxEvents && count >= options.maxEvents) {
                finish();
              }
            } catch {
              // Ignore non-JSON frames
            }
          });

          ws.addEventListener("error", (ev) => {
            finish(new CliError(`WebSocket stream error: ${ev.message ?? "connection failed"}`));
          });

          ws.addEventListener("close", () => {
            finish();
          });
        });
      },
    );

  events
    .command("trail")
    .description("Query filtered entity event audit trail by workflow, task, attempt, agent, or event_type prefix (GET /v1/events/audit-trail)")
    .option("--since <cursor>", "event cursor to start from (default: 0)", (v) => Number.parseInt(v, 10))
    .option("--limit <n>", "max events to return (default: 100)", (v) => Number.parseInt(v, 10))
    .option("--namespace-id <id>", "filter by namespace id")
    .option("--repository-id <id>", "filter by repository id")
    .option("--workflow-id <id>", "filter by workflow id")
    .option("--task-id <id>", "filter by task id")
    .option("--attempt-id <id>", "filter by attempt id")
    .option("--agent-id <id>", "filter by agent id")
    .option("--correlation-id <id>", "filter by correlation id")
    .option("--type <eventType>", "exact event_type match")
    .option("--type-prefix <prefix>", "event_type prefix e.g. task., lock., workflow.")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        since?: number;
        limit?: number;
        namespaceId?: string;
        repositoryId?: string;
        workflowId?: string;
        taskId?: string;
        attemptId?: string;
        agentId?: string;
        correlationId?: string;
        type?: string;
        typePrefix?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const result = (await client.getAuditTrail({
          since: options.since ?? 0,
          limit: options.limit ?? 100,
          namespaceId: options.namespaceId,
          repositoryId: options.repositoryId,
          workflowId: options.workflowId,
          taskId: options.taskId,
          attemptId: options.attemptId,
          agentId: options.agentId,
          correlationId: options.correlationId,
          eventType: options.type,
          eventTypePrefix: options.typePrefix,
        })) as {
          total_matched: number;
          returned_count: number;
          next_cursor: number;
          counts_by_type: Record<string, number>;
          events: EventRecord[];
        };

        if (options.json) {
          printJson(deps.sink, result);
          return;
        }
        deps.sink.log(
          `Audit Trail: matched=${result.total_matched}, returned=${result.returned_count}, next_cursor=${result.next_cursor}`,
        );
        if (result.events.length > 0) {
          printTable(
            deps.sink,
            ["cursor", "event_type", "entity", "repository_id", "occurred_at"],
            result.events.map((ev) => ({
              cursor: ev.cursor,
              event_type: ev.event_type,
              entity: formatEntityLabel(ev),
              repository_id: ev.repository_id ?? "",
              occurred_at: ev.occurred_at,
            })),
          );
        }
      },
    );
}
