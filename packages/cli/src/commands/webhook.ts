import { Command } from "commander";

import { createClient } from "../context.js";
import type { CliDeps } from "../context.js";
import { printJson, printTable } from "../output.js";

function collect(value: string, prev: string[]): string[] {
  return [...prev, value];
}

export function registerWebhookCommands(program: Command, deps: CliDeps): void {
  const webhook = program
    .command("webhook")
    .description("Signed outbound webhook subscriptions and delivery ledger");

  webhook
    .command("create")
    .description("Register a signed outbound webhook subscription via POST /v1/webhooks")
    .requiredOption("--url <url>", "HTTPS/HTTP target URL (must pass SSRF policy)")
    .option("--namespace-id <id>", "tenant namespace ID (defaults to repository or default)")
    .option("--repository-id <id>", "optional repository ID filter")
    .option(
      "--event <eventType>",
      "subscribe to specific event_type (repeatable; omit for all events)",
      collect,
      [] as string[],
    )
    .option("--description <text>", "human-readable description", "")
    .option("--max-attempts <n>", "max delivery attempts before dead-lettering (1..10)", "3")
    .option("--secret <secret>", "custom signing secret (>= 8 chars; auto-generated when omitted)")
    .option("--disabled", "create in disabled state", false)
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        url: string;
        namespaceId?: string;
        repositoryId?: string;
        event: string[];
        description: string;
        maxAttempts: string;
        secret?: string;
        disabled: boolean;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const result = (await client.createWebhook({
          url: options.url,
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.repositoryId ? { repository_id: options.repositoryId } : {}),
          ...(options.secret ? { secret: options.secret } : {}),
          event_types: options.event,
          enabled: !options.disabled,
          description: options.description,
          max_attempts: Number.parseInt(options.maxAttempts, 10) || 3,
        })) as {
          webhook?: { webhook_id: string; url: string; namespace_id: string };
          signing_secret?: string;
        };
        if (options.json) {
          printJson(deps.sink, result);
          return;
        }
        deps.sink.log(`Created webhook ${result.webhook?.webhook_id ?? ""}:`);
        deps.sink.log(`  url:            ${result.webhook?.url ?? ""}`);
        deps.sink.log(`  namespace_id:   ${result.webhook?.namespace_id ?? ""}`);
        deps.sink.log(`  signing_secret: ${result.signing_secret ?? ""}`);
      },
    );

  webhook
    .command("list")
    .description("List webhook subscriptions (secrets redacted)")
    .option("--namespace-id <id>", "filter by namespace ID")
    .option("--repository-id <id>", "filter by repository ID")
    .option("--enabled-only", "only return enabled subscriptions", false)
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        namespaceId?: string;
        repositoryId?: string;
        enabledOnly: boolean;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const result = (await client.listWebhooks({
          ...(options.namespaceId ? { namespaceId: options.namespaceId } : {}),
          ...(options.repositoryId ? { repositoryId: options.repositoryId } : {}),
          ...(options.enabledOnly ? { enabledOnly: "true" } : {}),
        })) as {
          webhooks?: Array<{
            webhook_id: string;
            namespace_id: string;
            repository_id: string | null;
            url: string;
            enabled: boolean;
            event_types: string[];
            last_dispatched_cursor: number;
          }>;
        };
        const hooks = result.webhooks ?? [];
        if (options.json) {
          printJson(deps.sink, hooks);
          return;
        }
        printTable(
          deps.sink,
          ["webhook_id", "enabled", "namespace_id", "repository_id", "events", "cursor", "url"],
          hooks.map((h) => ({
            webhook_id: h.webhook_id,
            enabled: String(h.enabled),
            namespace_id: h.namespace_id,
            repository_id: h.repository_id ?? "*",
            events: h.event_types.length > 0 ? h.event_types.join(",") : "*",
            cursor: String(h.last_dispatched_cursor),
            url: h.url,
          })),
        );
      },
    );

  webhook
    .command("get <webhookId>")
    .description("Inspect a webhook subscription and its recent delivery ledger")
    .option("--status <status>", "filter deliveries by status (pending|delivered|retrying|dead_letter)")
    .option("--limit <n>", "max delivery rows", "50")
    .option("--json", "machine-readable output", false)
    .action(async (webhookId: string, options: { status?: string; limit: string; json: boolean }) => {
      const { client } = await createClient(deps);
      const result = (await client.getWebhook(webhookId, {
        ...(options.status ? { status: options.status } : {}),
        limit: Number.parseInt(options.limit, 10) || 50,
      })) as {
        webhook?: { webhook_id: string; url: string; enabled: boolean };
        deliveries?: Array<{
          delivery_id: string;
          event_type: string;
          status: string;
          attempt_count: number;
          response_status: number | null;
          created_at: string;
        }>;
      };
      if (options.json) {
        printJson(deps.sink, result);
        return;
      }
      deps.sink.log(
        `Webhook ${result.webhook?.webhook_id ?? webhookId} (${result.webhook?.enabled ? "enabled" : "disabled"}) -> ${result.webhook?.url ?? ""}`,
      );
      printTable(
        deps.sink,
        ["delivery_id", "event_type", "status", "attempts", "http_status", "created_at"],
        (result.deliveries ?? []).map((d) => ({
          delivery_id: d.delivery_id,
          event_type: d.event_type,
          status: d.status,
          attempts: String(d.attempt_count),
          http_status: d.response_status !== null ? String(d.response_status) : "-",
          created_at: d.created_at,
        })),
      );
    });

  webhook
    .command("test <webhookId>")
    .description("Send a signed webhook.ping test delivery immediately")
    .option("--json", "machine-readable output", false)
    .action(async (webhookId: string, options: { json: boolean }) => {
      const { client } = await createClient(deps);
      const result = (await client.testWebhook(webhookId)) as {
        delivery?: {
          delivery_id: string;
          status: string;
          response_status: number | null;
          last_error: string | null;
        };
      };
      if (options.json) {
        printJson(deps.sink, result);
        return;
      }
      const d = result.delivery;
      deps.sink.log(
        `Ping ${d?.delivery_id ?? ""}: status=${d?.status ?? "unknown"} http=${d?.response_status ?? "-"}${d?.last_error ? ` error=${d.last_error}` : ""}`,
      );
    });

  webhook
    .command("dispatch")
    .description("Flush pending/retrying outbound webhook deliveries immediately")
    .option("--json", "machine-readable output", false)
    .action(async (options: { json: boolean }) => {
      const { client } = await createClient(deps);
      const result = (await client.dispatchWebhooks()) as {
        enqueued?: number;
        attempted?: number;
        delivered?: number;
        retrying?: number;
        dead_letter?: number;
      };
      if (options.json) {
        printJson(deps.sink, result);
        return;
      }
      deps.sink.log(
        `Webhook flush: enqueued=${result.enqueued ?? 0}, attempted=${result.attempted ?? 0}, delivered=${result.delivered ?? 0}, retrying=${result.retrying ?? 0}, dead_letter=${result.dead_letter ?? 0}`,
      );
    });

  webhook
    .command("delete <webhookId>")
    .description("Delete a webhook subscription and its delivery ledger")
    .option("--json", "machine-readable output", false)
    .action(async (webhookId: string, options: { json: boolean }) => {
      const { client } = await createClient(deps);
      const result = await client.deleteWebhook(webhookId);
      if (options.json) {
        printJson(deps.sink, result);
        return;
      }
      deps.sink.log(`Deleted webhook ${webhookId}`);
    });

  webhook
    .command("redrive <webhookId>")
    .description("Reset dead-letter (and optionally retrying) webhook deliveries to pending and replay")
    .option("--delivery-id <id>", "specific delivery ID to redrive (repeatable)", collect, [] as string[])
    .option("--include-retrying", "also reset retrying deliveries back to attempt 0", false)
    .option("--limit <n>", "max deliveries to redrive", "100")
    .option("--no-flush", "queue for next background flush instead of delivering immediately")
    .option("--json", "machine-readable output", false)
    .action(
      async (
        webhookId: string,
        options: {
          deliveryId: string[];
          includeRetrying: boolean;
          limit: string;
          flush: boolean;
          json: boolean;
        },
      ) => {
        const { client } = await createClient(deps);
        const result = (await client.redriveWebhook(webhookId, {
          ...(options.deliveryId.length > 0 ? { delivery_ids: options.deliveryId } : {}),
          include_retrying: options.includeRetrying,
          limit: Number.parseInt(options.limit, 10) || 100,
          flush_now: options.flush,
        })) as {
          redriven_count: number;
          flush_result?: { delivered?: number; dead_letter?: number } | null;
        };
        if (options.json) {
          printJson(deps.sink, result);
          return;
        }
        const flushNote = result.flush_result
          ? ` (delivered=${result.flush_result.delivered ?? 0}, dead_letter=${result.flush_result.dead_letter ?? 0})`
          : "";
        deps.sink.log(`Redrove ${result.redriven_count} delivery(ies) for ${webhookId}${flushNote}.`);
      },
    );

  webhook
    .command("health")
    .description("Summarize fleet-wide and per-webhook delivery health, cursor lag, and dead-letter counts via GET /v1/webhooks/health")
    .option("--namespace-id <id>", "filter by namespace ID")
    .option("--repository-id <id>", "filter by repository ID")
    .option("--enabled-only", "only evaluate enabled subscriptions", false)
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        namespaceId?: string;
        repositoryId?: string;
        enabledOnly: boolean;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const result = (await client.getWebhookHealth({
          ...(options.namespaceId ? { namespaceId: options.namespaceId } : {}),
          ...(options.repositoryId ? { repositoryId: options.repositoryId } : {}),
          ...(options.enabledOnly ? { enabledOnly: "true" } : {}),
        })) as {
          fleet_healthy: boolean;
          head_cursor: number;
          totals: {
            max_cursor_lag: number;
            dead_letter_deliveries: number;
            fleet_success_rate: number;
          };
          webhooks: Array<{
            webhook: { webhook_id: string; url: string };
            health_status: string;
            cursor_lag: number;
            counts: { delivered: number; retrying: number; dead_letter: number };
            delivery_success_rate: number;
          }>;
        };
        if (options.json) {
          printJson(deps.sink, result);
          return;
        }
        deps.sink.log(
          `Webhook Fleet Health: ${result.fleet_healthy ? "HEALTHY" : "UNHEALTHY"} (head_cursor=${result.head_cursor}, max_lag=${result.totals.max_cursor_lag}, dead_letter=${result.totals.dead_letter_deliveries}, success_rate=${(result.totals.fleet_success_rate * 100).toFixed(1)}%)`,
        );
        printTable(
          deps.sink,
          ["webhook_id", "health", "lag", "delivered", "retrying", "dead_letter", "success_rate", "url"],
          result.webhooks.map((w) => ({
            webhook_id: w.webhook.webhook_id,
            health: w.health_status,
            lag: String(w.cursor_lag),
            delivered: String(w.counts.delivered),
            retrying: String(w.counts.retrying),
            dead_letter: String(w.counts.dead_letter),
            success_rate: `${(w.delivery_success_rate * 100).toFixed(1)}%`,
            url: w.webhook.url,
          })),
        );
      },
    );

  webhook
    .command("redrive-all")
    .description("Bulk redrive dead-letter (and optionally retrying) deliveries across all matching webhooks via POST /v1/webhooks/redrive-all")
    .option("--namespace-id <id>", "filter by namespace ID")
    .option("--repository-id <id>", "filter by repository ID")
    .option("--include-retrying", "also reset retrying deliveries back to attempt 0", false)
    .option("--limit-per-webhook <n>", "max deliveries to redrive per webhook", "100")
    .option("--no-flush", "queue for next background flush instead of delivering immediately")
    .option("--dry-run", "preview candidate deliveries without mutating or flushing", false)
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        namespaceId?: string;
        repositoryId?: string;
        includeRetrying: boolean;
        limitPerWebhook: string;
        flush: boolean;
        dryRun: boolean;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const result = (await client.redriveAllWebhooks({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.repositoryId ? { repository_id: options.repositoryId } : {}),
          include_retrying: options.includeRetrying,
          limit_per_webhook: Number.parseInt(options.limitPerWebhook, 10) || 100,
          flush_now: options.flush,
          dry_run: options.dryRun,
        })) as {
          dry_run: boolean;
          evaluated_webhook_count: number;
          redriven_webhook_count: number;
          total_redriven_deliveries: number;
          flush_result?: { delivered?: number; dead_letter?: number } | null;
        };
        if (options.json) {
          printJson(deps.sink, result);
          return;
        }
        const prefix = result.dry_run ? "[DRY RUN] Would redrive" : "Redrove";
        const flushNote = result.flush_result
          ? ` (delivered=${result.flush_result.delivered ?? 0}, dead_letter=${result.flush_result.dead_letter ?? 0})`
          : "";
        deps.sink.log(
          `${prefix} ${result.total_redriven_deliveries} delivery(ies) across ${result.redriven_webhook_count}/${result.evaluated_webhook_count} webhook(s)${flushNote}.`,
        );
      },
    );
}
