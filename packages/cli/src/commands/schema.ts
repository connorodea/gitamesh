import { Command } from "commander";

import { createClient } from "../context.js";
import type { CliDeps } from "../context.js";
import { printJson, printTable } from "../output.js";

export function registerSchemaCommand(program: Command, deps: CliDeps): void {
  program
    .command("schema")
    .description("Inspect durable storage schema version and applied migrations (GET /v1/schema)")
    .option("--json", "machine-readable output", false)
    .action(async (options: { json: boolean }) => {
      const { client } = await createClient(deps);
      const result = await client.getSchemaStatus();
      if (options.json) {
        printJson(deps.sink, result);
        return;
      }
      deps.sink.log(
        `Schema status: v${result.applied_version}/${result.current_version} (${result.up_to_date ? "up to date" : "pending migrations"})`,
      );
      printTable(
        deps.sink,
        ["version", "name", "applied_at"],
        result.migrations.map((m) => ({
          version: String(m.version),
          name: m.name,
          applied_at: m.applied_at,
        })),
      );
    });
}
