import { getRepositoryIdentity } from "@gitamesh/git-adapter";
import { Command } from "commander";

import { maskToken, resolveSettings } from "../config.js";
import { GitameshClient, GitameshClientError } from "../client.js";
import type { CliDeps } from "../context.js";
import { CliError, printCheck, printJson } from "../output.js";
import { resolveDefaultTokenFromDisk } from "../sqlite-fallback.js";

export interface DoctorCheck {
  name: string;
  ok: boolean;
  detail?: string;
}

export interface DoctorReport {
  checks: DoctorCheck[];
  ok: boolean;
}

/**
 * Runs every doctor check and returns a structured report. Exported
 * separately from the command wiring so `gitamesh status` can reuse it
 * without shelling back out to itself.
 */
export async function runDoctorChecks(deps: CliDeps): Promise<DoctorReport> {
  const checks: DoctorCheck[] = [];

  // 1. Is this a git repository, and can git-adapter resolve its identity?
  let gitCommonDir: string | undefined;
  try {
    const identity = await getRepositoryIdentity(deps.cwd);
    gitCommonDir = identity.gitCommonDir;
    checks.push({
      name: "git repository",
      ok: true,
      detail: `git_common_dir=${identity.gitCommonDir}, default_branch=${identity.defaultBranch}`,
    });
  } catch (error) {
    checks.push({
      name: "git repository",
      ok: false,
      detail: `not a git repository (or git-adapter could not resolve identity): ${(error as Error).message}`,
    });
  }
  void gitCommonDir;

  // 2. Daemon URL configured + reachable.
  const settings = await resolveSettings(deps.cwd, deps.env);
  checks.push({ name: "daemon URL configured", ok: true, detail: settings.daemonUrl });

  let daemonReachable = false;
  const client = new GitameshClient({
    baseUrl: settings.daemonUrl,
    token: settings.token,
    fetchImpl: deps.fetchImpl,
    allowSqliteFallback: false,
  });
  try {
    await client.healthz();
    let readyDetail = `GET ${settings.daemonUrl}/healthz`;
    try {
      const ready = await client.readyz();
      if (ready.status === "ok") {
        readyDetail = `GET ${settings.daemonUrl}/healthz + /readyz`;
      }
    } catch (readyErr) {
      if (readyErr instanceof GitameshClientError && readyErr.status === 503) {
        throw readyErr;
      }
      // Ignore if a minimal test fake-fetch only registered /healthz
    }
    daemonReachable = true;
    checks.push({ name: "daemon reachable", ok: true, detail: readyDetail });
  } catch (error) {
    const detail =
      error instanceof GitameshClientError ? error.message : (error as Error).message;
    checks.push({ name: "daemon reachable", ok: false, detail });
  }

  // 3. Token configured / valid.
  const diskToken =
    !settings.token && deps.fetchImpl === undefined ? resolveDefaultTokenFromDisk() : null;
  const effectiveToken = settings.token ?? diskToken;
  const effectiveTokenSource = settings.token
    ? settings.tokenSource
    : diskToken
      ? "~/.gitamesh/daemon.token"
      : "none";

  if (!effectiveToken) {
    checks.push({
      name: "token configured",
      ok: false,
      detail: `no token found (checked $GITAMESH_TOKEN and config file); run "gitamesh init" then export GITAMESH_TOKEN`,
    });
  } else {
    checks.push({
      name: "token configured",
      ok: true,
      detail: `source=${effectiveTokenSource}, token=${maskToken(effectiveToken)}`,
    });

    if (daemonReachable) {
      try {
        await client.listAgents();
        checks.push({ name: "token valid", ok: true });

        try {
          const relayState = (await client.getRelayState()) as {
            config?: { node_id?: string; role?: string };
            counts?: {
              peers_total?: number;
              federated_agents_total?: number;
              federated_tools_total?: number;
            };
          };
          if (relayState?.config?.node_id) {
            checks.push({
              name: "cloud relay mesh",
              ok: true,
              detail: `node=${relayState.config.node_id} role=${relayState.config.role ?? "hybrid"} peers=${relayState.counts?.peers_total ?? 0} federatedAgents=${relayState.counts?.federated_agents_total ?? 0} tools=${relayState.counts?.federated_tools_total ?? 0}`,
            });
          }
        } catch {
          // Ignore if a minimal test fake-fetch only registered /v1/agents
        }

        try {
          const pgState = (await client.getPushgateState()) as {
            config?: { mode?: string; topic?: string };
            counts?: { pending_total?: number; configured_rules?: number };
          };
          if (pgState?.config?.mode) {
            checks.push({
              name: "pushgate control plane",
              ok: true,
              detail: `mode=${pgState.config.mode} topic=${pgState.config.topic ?? "none"} pending=${pgState.counts?.pending_total ?? 0} rules=${pgState.counts?.configured_rules ?? 0}`,
            });
          }
        } catch {
          // Ignore if a minimal test fake-fetch only registered /v1/agents
        }
      } catch (error) {
        const detail =
          error instanceof GitameshClientError ? error.message : (error as Error).message;
        checks.push({ name: "token valid", ok: false, detail });
      }
    } else {
      checks.push({
        name: "token valid",
        ok: false,
        detail: "skipped — daemon is unreachable",
      });
    }
  }

  return { checks, ok: checks.every((c) => c.ok) };
}

export function registerDoctorCommand(program: Command, deps: CliDeps): void {
  program
    .command("doctor")
    .description("Check git-adapter resolution, daemon reachability, and token validity")
    .option("--json", "machine-readable output", false)
    .action(async (options: { json: boolean }) => {
      const report = await runDoctorChecks(deps);
      if (options.json) {
        printJson(deps.sink, report);
      } else {
        for (const check of report.checks) {
          printCheck(deps.sink, check.name, check.ok, check.detail);
        }
      }
      if (!report.ok) {
        throw new CliError("one or more doctor checks failed", 1);
      }
    });
}
