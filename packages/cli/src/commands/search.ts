import { Command } from "commander";

import { createClient } from "../context.js";
import type { CliDeps } from "../context.js";
import { printJson, printTable } from "../output.js";

export function registerSearchCommand(program: Command, deps: CliDeps): void {
  program
    .command("search <query>")
    .description(
      "Search across tasks, task notes, messages, and Catalyst traces with ranked snippets",
    )
    .option(
      "--types <list>",
      "comma-separated subset of tasks,notes,messages,traces,relay_memories,relay_sessions",
    )
    .option("--repository-id <id>", "filter by repository id")
    .option("--namespace-id <id>", "filter by namespace id")
    .option("--limit <n>", "maximum hits returned (1..200)", "25")
    .option("--json", "machine-readable output", false)
    .action(
      async (
        query: string,
        options: {
          types?: string;
          repositoryId?: string;
          namespaceId?: string;
          limit: string;
          json: boolean;
        },
      ) => {
        const { client } = await createClient(deps);
        const result = (await client.searchMesh({
          q: query,
          types: options.types,
          repositoryId: options.repositoryId,
          namespaceId: options.namespaceId,
          limit: Number(options.limit),
        })) as {
          total_matches: number;
          hits: Array<{
            entity_type: string;
            entity_id: string;
            score: number;
            repository_id: string | null;
            title: string;
            snippet: string;
          }>;
        };
        if (options.json) {
          printJson(deps.sink, result);
          return;
        }
        deps.sink.log(
          `${result.total_matches} match(es) for "${query}" (showing ${result.hits.length}):`,
        );
        if (result.hits.length === 0) return;
        printTable(
          deps.sink,
          ["entity_type", "entity_id", "score", "repository_id", "title", "snippet"],
          result.hits.map((h) => ({
            entity_type: h.entity_type,
            entity_id: h.entity_id,
            score: h.score,
            repository_id: h.repository_id ?? "-",
            title: h.title.slice(0, 40),
            snippet: h.snippet.slice(0, 72),
          })),
        );
      },
    );
}
