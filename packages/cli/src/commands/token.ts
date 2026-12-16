import { Command } from "commander";

import { createClient } from "../context.js";
import type { CliDeps } from "../context.js";
import { printJson, printTable } from "../output.js";

interface TokenSummary {
  token_id: string;
  scopes: string[];
  namespaces?: string[] | null;
  created_at: string;
  expires_at: string | null;
  revoked_at: string | null;
}

export function registerTokenCommands(program: Command, deps: CliDeps): void {
  const token = program
    .command("token")
    .description("Admin bearer-token lifecycle: mint, list, and revoke daemon auth tokens");

  token
    .command("mint")
    .description("Mint a new bearer token via POST /v1/tokens (requires admin scope)")
    .option(
      "--scope <scope>",
      "grant a scope (repeatable; defaults to admin when omitted)",
      collect,
      [] as string[],
    )
    .option(
      "--namespace <namespaceId>",
      "restrict token to one or more tenant namespaces (repeatable)",
      collect,
      [] as string[],
    )
    .option("--expires-at <iso>", "optional ISO-8601 expiration timestamp")
    .option("--json", "machine-readable output", false)
    .action(async (options: { scope: string[]; namespace: string[]; expiresAt?: string; json: boolean }) => {
      const { client } = await createClient(deps);
      const scopes = options.scope.length > 0 ? options.scope : ["admin"];
      const result = (await client.mintToken({
        scopes,
        ...(options.namespace.length > 0 ? { namespaces: options.namespace } : {}),
        ...(options.expiresAt ? { expires_at: options.expiresAt } : {}),
      })) as {
        token?: {
          token_id: string;
          raw_token: string;
          scopes: string[];
          namespaces?: string[] | null;
          created_at: string;
          expires_at: string | null;
        };
      };
      if (options.json) {
        printJson(deps.sink, result);
        return;
      }
      const minted = result.token;
      deps.sink.log(`Minted token ${minted?.token_id ?? ""}:`);
      deps.sink.log(`  raw_token:   ${minted?.raw_token ?? ""}`);
      deps.sink.log(`  scopes:      ${(minted?.scopes ?? []).join(", ")}`);
      deps.sink.log(`  namespaces:  ${minted?.namespaces?.join(", ") ?? "all (unrestricted)"}`);
      deps.sink.log(`  expires_at:  ${minted?.expires_at ?? "never"}`);
    });

  token
    .command("list")
    .description("List stored token metadata (never exposes raw tokens or hashes)")
    .option("--json", "machine-readable output", false)
    .action(async (options: { json: boolean }) => {
      const { client } = await createClient(deps);
      const result = (await client.listTokens()) as { tokens?: TokenSummary[] };
      const tokens = result.tokens ?? [];
      if (options.json) {
        printJson(deps.sink, tokens);
        return;
      }
      printTable(
        deps.sink,
        ["token_id", "scopes", "created_at", "expires_at", "revoked_at"],
        tokens.map((t) => ({
          token_id: t.token_id,
          scopes: t.scopes.join(","),
          created_at: t.created_at,
          expires_at: t.expires_at ?? "-",
          revoked_at: t.revoked_at ?? "-",
        })),
      );
    });

  token
    .command("revoke <tokenId>")
    .description("Revoke a bearer token immediately via POST /v1/tokens/:tokenId/revoke")
    .option("--json", "machine-readable output", false)
    .action(async (tokenId: string, options: { json: boolean }) => {
      const { client } = await createClient(deps);
      const result = (await client.revokeToken(tokenId)) as {
        revoked?: boolean;
        already_revoked?: boolean;
      };
      if (options.json) {
        printJson(deps.sink, result);
        return;
      }
      deps.sink.log(
        result.already_revoked
          ? `Token ${tokenId} was already revoked.`
          : `Token ${tokenId} revoked.`,
      );
    });
}

function collect(value: string, previous: string[]): string[] {
  return [...previous, value];
}
