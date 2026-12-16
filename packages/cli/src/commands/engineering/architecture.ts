import { Command } from "commander";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { analyzeRepository, runArchify, git, digest, DEFAULT_ANALYSIS_CONFIG } from "@gitamesh/archintel";
import type { Execution, Holder } from "@gitamesh/archintel";
import type { CliDeps } from "../../context.js";
import { createClient } from "../../context.js";
import { EngineeringExit } from "../engineering.js";

interface Options {
  repo?: string; all?: boolean; checkout?: string; json?: boolean; dryRun?: boolean;
  agentId?: string; workspaceSessionId?: string; key?: string; artifacts?: string; archifyCli?: string;
  taskId?: string; attemptId?: string; fencingToken?: string; snapshot?: string; finding?: string;
  receipt?: string; receiptId?: string; contract?: string; parentExecution?: string;
}
const protocol = "gitamesh-architecture/1";
const holder = (o: Options): Holder => {
  if (!o.taskId || !o.attemptId || !/^\d+$/.test(o.fencingToken ?? "")) throw new Error("HOLDER_REQUIRED: pass --task-id, --attempt-id and --fencing-token from a current claim");
  return { task_id: o.taskId, attempt_id: o.attemptId, fencing_token: Number(o.fencingToken) };
};

export function registerArchitectureCommands(engineering: Command, deps: CliDeps) {
  const output = {
    writeOut: (str: string) => deps.sink.log(str.replace(/\n$/, "")),
    writeErr: (str: string) => deps.sink.error(str.replace(/\n$/, "")),
  };
  const architecture = engineering.command("architecture").description("Architecture evidence through GitaMesh")
    .exitOverride()
    .configureOutput(output);
  for (const operation of ["status", "discover", "analyze", "diagnose", "diff", "findings", "contracts", "verify", "reconcile", "open", "doctor"]) {
    const command = architecture.command(operation)
      .exitOverride()
      .configureOutput(output)
      .option("--repo <name>", "registered repository id, display name or owner/name")
      .option("--all", "analyze only explicitly configured repository checkouts")
      .option("--checkout <path>", "local checkout; defaults to current directory")
      .option("--json", "print a structured JSON envelope")
      .option("--dry-run", "preview writes without creating tasks, claims or artifacts")
      .option("--agent-id <id>", "registered GitaMesh agent")
      .option("--workspace-session-id <id>", "GitaMesh workspace session")
      .option("--key <key>", "idempotency key")
      .option("--artifacts <path>", "local Archify output directory")
      .option("--archify-cli <path>", "installed Archify CLI path; no installation or model calls")
      .option("--parent-execution <attempt>", "existing parent implementation attempt")
      .option("--task-id <id>").option("--attempt-id <id>").option("--fencing-token <token>")
      .option("--snapshot <id>", "current snapshot id").option("--finding <id>", "finding to propose as a gated contract")
      .option("--receipt <path>", "independent validation receipt JSON")
      .option("--contract <id>", "contract to reconcile").option("--receipt-id <id>", "accepted receipt id");
    command.action(async () => {
      const options = command.opts<Options>(), controller = new AbortController();
      const cancel = () => controller.abort(); process.once("SIGINT", cancel);
      try {
        const result = await run(operation, options, deps, controller.signal);
        const envelope = { protocol, command: operation, ok: true, mutations: options.dryRun ? 0 : undefined, result };
        if (options.json) deps.sink.log(JSON.stringify(envelope));
        else deps.sink.log(JSON.stringify(envelope, null, 2));
      } catch (error) {
        const cancelled = controller.signal.aborted;
        const detail = error instanceof Error ? error.message : String(error);
        const envelope = { protocol, command: operation, ok: false, error: { code: cancelled ? "CANCELLED" : detail.split(":")[0], detail } };
        if (options.json) deps.sink.log(JSON.stringify(envelope));
        else deps.sink.error(`${envelope.error.code}: ${detail}`);
        throw new EngineeringExit(cancelled ? 130 : 2);
      } finally { process.removeListener("SIGINT", cancel); }
    });
  }
}

async function run(operation: string, options: Options, deps: CliDeps, signal: AbortSignal): Promise<unknown> {
  const { client } = await createClient(deps);
  const inventory = await client.architectureRead();
  if (operation === "discover") return inventory;
  if (operation === "doctor") return { daemon: "reachable", scheduling_enabled: false, adc_intake: inventory.adc_intake, registered_repositories: inventory.repositories.length, analyzer: "archintel/1" };
  if (options.all) {
    if (operation !== "analyze" && operation !== "diagnose") throw new Error("INVALID_ALL: --all is only supported for analysis");
    const configPath = deps.env.GITAMESH_ARCHITECTURE_REPOS;
    if (!configPath) throw new Error("CHECKOUTS_REQUIRED: set GITAMESH_ARCHITECTURE_REPOS to an explicit JSON mapping");
    const configured = JSON.parse(await readFile(path.resolve(deps.cwd, configPath), "utf8")) as { repo: string; checkout: string }[];
    if (!Array.isArray(configured) || configured.length > 20) throw new Error("ANALYSIS_BUDGET: configure at most 20 repositories");
    const result = [];
    for (const item of configured) result.push(await run(operation, { ...options, all: false, repo: item.repo, checkout: item.checkout }, deps, signal));
    return result;
  }
  if (!options.repo) {
    if (operation === "status") return { registered_repositories: inventory.repositories.length, scheduling_enabled: false };
    if (operation === "reconcile") {
      const summaries = [];
      for (const item of inventory.repositories) {
        const state = await client.architectureRead(item.repository_id);
        summaries.push({
          repository_id: item.repository_id,
          current_snapshot: state.current_snapshot,
          verified_baseline: state.verified_baseline,
          open_contracts: state.contracts.filter((c: any) => c.state !== "resolved").length,
          receipts: state.receipts.length,
        });
      }
      return { mutations: 0, repositories: summaries };
    }
    throw new Error("REPOSITORY_REQUIRED: pass --repo");
  }
  const matches = inventory.repositories.filter((r: any) => [r.repository_id, r.display_name, r.metadata?.github_repo].includes(options.repo));
  if (matches.length !== 1) throw new Error("REPOSITORY_AMBIGUOUS: use a registered repository id with exactly one match");
  const repo = matches[0], repositoryId: string = repo.repository_id;
  const view = () => client.architectureRead(repositoryId);
  const write = async (name: string, body: unknown) => (await client.architectureWrite(repositoryId, name, body, signal)).result;
  if (operation === "analyze" || operation === "diagnose") {
    const checkout = path.resolve(deps.cwd, options.checkout ?? ".");
    const revision = (await git(checkout, ["rev-parse", "HEAD"], signal)).trim();
    const expectedName = repo.metadata?.github_repo ?? (options.repo.includes("/") ? options.repo : null);
    const common = (await git(checkout, ["rev-parse", "--path-format=absolute", "--git-common-dir"], signal)).trim();
    if (expectedName) {
      let origin = "";
      try { origin = (await git(checkout, ["remote", "get-url", "origin"], signal)).trim(); } catch { throw new Error("REPOSITORY_BINDING: checkout has no origin remote matching the registered repository"); }
      const remoteName = origin.replace(/^.*(?:github\.com[:/])/, "").replace(/\.git$/, "");
      if (remoteName !== expectedName) throw new Error("REPOSITORY_BINDING: checkout does not match the registered repository");
    } else if (path.resolve(common).toLowerCase() !== path.resolve(repo.git_common_dir).toLowerCase()) {
      throw new Error("REPOSITORY_BINDING: checkout does not match the registered repository");
    }
    if (options.dryRun) return { repository_id: repositoryId, revision, configuration_digest: digest(DEFAULT_ANALYSIS_CONFIG), mutations: 0, plan: ["register analysis", "claim existing GitaMesh task", "read committed Git blobs", "publish fenced snapshot", "complete analysis"], dirty_source: (await git(checkout, ["status", "--porcelain"], signal)).length > 0 };
    if (!options.agentId || !options.workspaceSessionId) throw new Error("IDENTITY_REQUIRED: pass --agent-id and --workspace-session-id");
    const key = options.key ?? `analyze:${revision}:${digest(DEFAULT_ANALYSIS_CONFIG)}`;
    const task = await write("request", { revision, configuration_digest: digest(DEFAULT_ANALYSIS_CONFIG), key });
    const previous = await view();
    const replay = previous.snapshots.find((s: any) => s.execution.task_id === task.task_id);
    if (task.status === "completed" && replay) return { snapshot: replay, replayed: true };
    const claim = await write("claim", { task_id: task.task_id, agent_id: options.agentId, workspace_session_id: options.workspaceSessionId });
    const active: Holder = { task_id: task.task_id, attempt_id: claim.attempt.attempt_id, fencing_token: claim.fencingToken };
    try {
      const execution: Execution = { repository_id: repositoryId, revision, task_id: task.task_id, execution_id: claim.attempt.attempt_id, attempt_id: claim.attempt.attempt_id,
        agent_id: claim.attempt.agent_id, workspace_session_id: claim.attempt.workspace_session_id, fencing_token: claim.fencingToken, parent_execution_id: options.parentExecution ?? null };
      const archify = options.archifyCli ? await runArchify(checkout, path.resolve(deps.cwd, options.archifyCli), path.resolve(deps.cwd, options.artifacts ?? ".archify"), signal) : undefined;
      const snapshot = await analyzeRepository(checkout, execution, { signal, archify });
      await write("publish", { holder: active, snapshot, key });
      await write("finish", { holder: active, result: { snapshot_id: snapshot.snapshot_id } });
      return { snapshot, replayed: false };
    } catch (error) {
      if (signal.aborted) await client.cancelTask(task.task_id).catch(() => undefined);
      else await client.architectureWrite(repositoryId, "fail", { holder: active, detail: "Local architecture analysis failed; no baseline was replaced" }).catch(() => undefined);
      throw error;
    }
  }
  const current = await view();
  if (operation === "status") return { repository_id: repositoryId, current_snapshot: current.current_snapshot, verified_baseline: current.verified_baseline, scheduling_enabled: false };
  if (operation === "diff") return current.diff;
  if (operation === "findings") return current.findings;
  if (operation === "contracts") {
    if (!options.finding) return current.contracts;
    const body = { holder: holder(options), snapshot_id: options.snapshot ?? current.current_snapshot, finding_id: options.finding };
    return options.dryRun ? { mutations: 0, proposal: body } : write("propose", body);
  }
  if (operation === "verify") {
    if (!options.receipt) return current.receipts;
    const receipt = JSON.parse(await readFile(path.resolve(deps.cwd, options.receipt), "utf8"));
    const body = { holder: holder(options), receipt, key: options.key ?? receipt.receipt_id };
    return options.dryRun ? { mutations: 0, validation: body } : write("validate", body);
  }
  if (operation === "reconcile") {
    if (!options.contract || !options.receiptId) throw new Error("RECONCILIATION_INPUTS: pass --contract and --receipt-id");
    const body = { holder: holder(options), contract_id: options.contract, receipt_id: options.receiptId };
    return options.dryRun ? { mutations: 0, reconciliation: body } : write("reconcile", body);
  }
  if (operation === "open") {
    if (!options.artifacts) throw new Error("ARTIFACTS_REQUIRED: pass --artifacts with the local Archify output directory");
    const candidates = ["analysis/repo.analysis.html", "architecture.html", "index.html"].map(rel => path.resolve(deps.cwd, options.artifacts!, rel));
    let artifact: string | null = null;
    for (const candidate of candidates) {
      if ((await stat(candidate).catch(() => null))?.isFile()) { artifact = candidate; break; }
    }
    if (!artifact) throw new Error("ARTIFACT_NOT_FOUND");
    // Returning a path keeps browser launching under the host's normal file-opening controls.
    return { path: artifact, opened: false };
  }
  return current;
}
