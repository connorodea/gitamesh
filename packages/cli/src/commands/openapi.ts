import { writeFileSync } from "node:fs";
import { Command } from "commander";

import { createClient } from "../context.js";
import type { CliDeps } from "../context.js";
import { printJson } from "../output.js";

export function registerOpenApiCommand(program: Command, deps: CliDeps): void {
  program
    .command("openapi")
    .description("Fetch or export the daemon's OpenAPI 3.1.0 specification (GET /openapi.json)")
    .option("--out <path>", "write formatted OpenAPI 3.1 JSON document to disk")
    .option("--json", "print full OpenAPI 3.1 JSON document to stdout", false)
    .action(async (options: { out?: string; json: boolean }) => {
      const { client } = await createClient(deps);
      const spec = (await client.getOpenApiSpec()) as {
        openapi: string;
        info: { title: string; version: string };
        paths: Record<string, Record<string, unknown>>;
        components?: { schemas?: Record<string, unknown> };
      };

      if (options.out) {
        writeFileSync(options.out, `${JSON.stringify(spec, null, 2)}\n`, "utf8");
      }

      if (options.json || !options.out) {
        printJson(deps.sink, spec);
        return;
      }

      const pathCount = Object.keys(spec.paths ?? {}).length;
      const opCount = Object.values(spec.paths ?? {}).reduce(
        (acc, item) => acc + Object.keys(item).length,
        0,
      );
      const schemaCount = Object.keys(spec.components?.schemas ?? {}).length;
      deps.sink.log(
        `Wrote OpenAPI ${spec.openapi} spec (${pathCount} paths, ${opCount} operations, ${schemaCount} schemas) to ${options.out}`,
      );
    });
}
