import { writeFileSync } from "node:fs";
import { Command } from "commander";

import { resolveBody } from "../body.js";
import { createClient } from "../context.js";
import type { CliDeps } from "../context.js";
import { CliError, printJson } from "../output.js";

export function registerAdminCommands(program: Command, deps: CliDeps): void {
  const admin = program
    .command("admin")
    .description("Admin storage maintenance: referential integrity audit, retention compaction, and portable snapshots");

  admin
    .command("integrity")
    .description("Audit coordination invariants and schema health across durable storage (GET /v1/admin/integrity)")
    .option("--json", "machine-readable output", false)
    .action(async (options: { json: boolean }) => {
      const { client } = await createClient(deps);
      const report = (await client.getAdminIntegrity()) as {
        healthy: boolean;
        schema: { applied_version: number; current_version: number };
        counts: Record<string, number>;
        violations: Array<{ code: string; entity_id: string; detail: string }>;
      };
      if (options.json) {
        printJson(deps.sink, report);
        return;
      }
      deps.sink.log(
        `Storage integrity: ${report.healthy ? "HEALTHY" : "VIOLATIONS DETECTED"} (schema v${report.schema.applied_version}/${report.schema.current_version}, violations=${report.violations.length})`,
      );
      deps.sink.log(
        `Counts: repos=${report.counts.repositories ?? 0}, agents=${report.counts.agents ?? 0}, tasks=${report.counts.tasks ?? 0}, events=${report.counts.events ?? 0}, messages=${report.counts.messages ?? 0}, webhooks=${report.counts.webhooks ?? 0}`,
      );
      for (const v of report.violations) {
        deps.sink.error(`  [${v.code}] ${v.entity_id}: ${v.detail}`);
      }
    });

  admin
    .command("compact")
    .description("Safely prune historical events, delivered webhooks, expired idempotency keys, and released locks")
    .option("--retain-events-days <n>", "retain events newer than N days")
    .option("--retain-webhook-days <n>", "retain terminal webhook deliveries newer than N days")
    .option("--retain-idempotency-days <n>", "retain idempotency keys newer than N days")
    .option("--retain-locks-days <n>", "retain released path locks newer than N days")
    .option("--dry-run", "preview row counts without deleting anything", false)
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        retainEventsDays?: string;
        retainWebhookDays?: string;
        retainIdempotencyDays?: string;
        retainLocksDays?: string;
        dryRun: boolean;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const body: Record<string, unknown> = { dry_run: options.dryRun };
        if (options.retainEventsDays !== undefined) {
          body.retain_events_days = Number(options.retainEventsDays);
        }
        if (options.retainWebhookDays !== undefined) {
          body.retain_webhook_deliveries_days = Number(options.retainWebhookDays);
        }
        if (options.retainIdempotencyDays !== undefined) {
          body.retain_idempotency_days = Number(options.retainIdempotencyDays);
        }
        if (options.retainLocksDays !== undefined) {
          body.retain_released_locks_days = Number(options.retainLocksDays);
        }
        const report = (await client.compactStorage(body)) as {
          dry_run: boolean;
          pruned_events: number;
          pruned_webhook_deliveries: number;
          pruned_idempotency_keys: number;
          pruned_released_locks: number;
        };
        if (options.json) {
          printJson(deps.sink, report);
          return;
        }
        deps.sink.log(
          `Compaction (${report.dry_run ? "dry-run" : "executed"}): events=${report.pruned_events}, webhook_deliveries=${report.pruned_webhook_deliveries}, idempotency_keys=${report.pruned_idempotency_keys}, released_locks=${report.pruned_released_locks}`,
        );
      },
    );

  admin
    .command("snapshot")
    .description("Export a secret-redacted portable JSON snapshot of mesh entities (GET /v1/admin/snapshot)")
    .option("--namespace-id <id>", "restrict snapshot to a single tenant namespace")
    .option("--out <path>", "write formatted JSON snapshot to disk")
    .option("--json", "print JSON snapshot to stdout", false)
    .action(async (options: { namespaceId?: string; out?: string; json: boolean }) => {
      const { client } = await createClient(deps);
      const snapshot = (await client.exportAdminSnapshot(
        options.namespaceId ? { namespaceId: options.namespaceId } : undefined,
      )) as {
        schema_version: number;
        exported_at: string;
        repositories: unknown[];
        tasks: unknown[];
      };
      if (options.out) {
        writeFileSync(options.out, `${JSON.stringify(snapshot, null, 2)}\n`, "utf8");
      }
      if (options.json || !options.out) {
        printJson(deps.sink, snapshot);
        return;
      }
      deps.sink.log(
        `Wrote portable snapshot (schema v${snapshot.schema_version}, repos=${snapshot.repositories.length}, tasks=${snapshot.tasks.length}) to ${options.out}`,
      );
    });

  admin
    .command("restore")
    .description("Validate or restore a portable JSON snapshot into durable storage (POST /v1/admin/restore)")
    .requiredOption("--from <json|@file|->", "portable snapshot JSON (literal, @path, or - for stdin)")
    .option("--dry-run", "validate and preview counts without writing to storage", false)
    .option("--json", "machine-readable output", false)
    .action(async (options: { from: string; dryRun: boolean; json: boolean }) => {
      const raw = await resolveBody(options.from, deps);
      let snapshot: Record<string, unknown>;
      try {
        const parsed = JSON.parse(raw) as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new CliError(`--from must be a JSON snapshot object.`);
        }
        snapshot = parsed as Record<string, unknown>;
      } catch (err) {
        if (err instanceof CliError) throw err;
        throw new CliError(
          `--from is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
        );
      }

      const { client } = await createClient(deps);
      const report = (await client.restoreAdminSnapshot({
        snapshot,
        dry_run: options.dryRun,
      })) as {
        dry_run: boolean;
        integrity_healthy: boolean;
        counts: Record<string, number>;
      };

      if (options.json) {
        printJson(deps.sink, report);
        return;
      }

      deps.sink.log(
        `Snapshot restore (${report.dry_run ? "dry-run" : "APPLIED"}): repos=${report.counts.repositories ?? 0}, agents=${report.counts.agents ?? 0}, tasks=${report.counts.tasks ?? 0} (requeued=${report.counts.requeued_inflight_tasks ?? 0}), integrity=${report.integrity_healthy ? "HEALTHY" : "VIOLATIONS"}`,
      );
    });
}
