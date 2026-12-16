import { Command } from "commander";

import { createClient } from "../context.js";
import type { CliDeps } from "../context.js";
import { printJson, printTable } from "../output.js";

interface ClaimRecord {
  resource_claim_id: string;
  resource_type: string;
  resource_key: string;
  mode: string;
  task_id: string;
  expires_at: string;
}

export function registerClaimCommands(program: Command, deps: CliDeps): void {
  const claim = program
    .command("claim")
    .description("Inspect and administratively release active task resource claims");

  claim
    .command("list")
    .description("List active resource claims held by task attempts")
    .option("--repository-id <id>", "filter by repository id")
    .option("--json", "machine-readable output", false)
    .action(async (options: { repositoryId?: string; json: boolean }) => {
      const { client } = await createClient(deps);
      const result = (await client.listClaims({ repositoryId: options.repositoryId })) as {
        claims?: ClaimRecord[];
      };
      const claims = result.claims ?? [];
      if (options.json) {
        printJson(deps.sink, claims);
      } else {
        printTable(
          deps.sink,
          ["resource_claim_id", "resource_type", "resource_key", "mode", "task_id", "expires_at"],
          claims,
        );
      }
    });

  claim
    .command("release <claimId>")
    .description("Administratively release a task resource claim (requires admin scope)")
    .option("--json", "machine-readable output", false)
    .action(async (claimId: string, options: { json: boolean }) => {
      const { client } = await createClient(deps);
      const result = await client.releaseClaim(claimId);
      if (options.json) {
        printJson(deps.sink, result);
      } else {
        deps.sink.log(`Claim ${claimId} released.`);
      }
    });
}
