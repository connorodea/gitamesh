import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { createHash } from "node:crypto";
import { SnapshotSchema, RevisionSchema, ANALYZER_VERSION, digest } from "./contracts.js";
import type { Execution, Snapshot, Finding } from "./contracts.js";

const exec = promisify(execFile);
export interface AnalysisConfig { max_files: number; max_bytes: number; large_file_lines: number }
export const DEFAULT_ANALYSIS_CONFIG: AnalysisConfig = { max_files: 500, max_bytes: 8 * 1024 * 1024, large_file_lines: 1200 };
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const sourceFile = (p: string) => /\.(?:[cm]?js|jsx|tsx?|py|rs|go|java|c|cpp|h)$/.test(p) && !p.split("/").some(part => ["node_modules", "dist", "vendor", ".venv", ".git"].includes(part));

export async function git(cwd: string, args: string[], signal?: AbortSignal): Promise<string> {
  const result = await exec("git", args, { cwd, encoding: "utf8", maxBuffer: 16 * 1024 * 1024, timeout: 60000, signal });
  return result.stdout;
}

function readBlobs(cwd: string, refs: string[], limit: number, signal?: AbortSignal): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn("git", ["cat-file", "--batch"], { cwd, stdio: ["pipe", "pipe", "pipe"], signal });
    const chunks: Buffer[] = []; let bytes = 0, errorText = "";
    const timeout = setTimeout(() => child.kill("SIGTERM"), 60000);
    child.stdout.on("data", (chunk: Buffer) => { bytes += chunk.length; if (bytes > limit) { child.kill("SIGTERM"); reject(new Error("ANALYSIS_BUDGET: Git blob output exceeded byte budget")); } else chunks.push(chunk); });
    child.stderr.on("data", chunk => { errorText += String(chunk).slice(0, 1000); });
    child.on("error", error => { clearTimeout(timeout); reject(error); });
    child.on("close", code => { clearTimeout(timeout); if (code !== 0) reject(new Error(`GIT_READ_FAILED: ${errorText.slice(0, 1000)}`)); else resolve(Buffer.concat(chunks)); });
    child.stdin.on("error", error => { if ((error as NodeJS.ErrnoException).code !== "EPIPE") reject(error); });
    child.stdin.end(refs.join("\n") + "\n");
  });
}

/** Read exact committed blobs; do not execute repository code or inspect .env files. */
export async function analyzeRepository(cwd: string, execution: Execution, options: { config?: AnalysisConfig; signal?: AbortSignal; archify?: Snapshot["archify"] } = {}): Promise<Snapshot> {
  const revision = RevisionSchema.parse(execution.revision), config = options.config ?? DEFAULT_ANALYSIS_CONFIG;
  if (!Number.isInteger(config.max_files) || config.max_files < 1 || config.max_files > 1000 || !Number.isInteger(config.max_bytes) || config.max_bytes < 1 || config.max_bytes > 8 * 1024 * 1024 || config.large_file_lines < 1) throw new Error("INVALID_ANALYSIS_CONFIG");
  const actual = (await git(cwd, ["rev-parse", "--verify", `${revision}^{commit}`], options.signal)).trim();
  if (actual !== revision) throw new Error("REVISION_MISMATCH");
  const listing = await git(cwd, ["ls-tree", "-rlz", revision], options.signal);
  const entries = listing.split("\0").filter(Boolean).map(line => {
    const tab = line.indexOf("\t"), [mode, type, oid, rawSize] = line.slice(0, tab).trim().split(/\s+/);
    return { mode, type, oid: oid!, size: Number(rawSize), path: line.slice(tab + 1) };
  }).filter(e => e.mode === "100644" || e.mode === "100755").filter(e => e.type === "blob" && sourceFile(e.path) && !/[\x00-\x1f]/.test(e.path)).sort((a, b) => a.path.localeCompare(b.path));
  let bytes = 0;
  const selected = entries.filter(e => { if (e.size > 512 * 1024 || bytes + e.size > config.max_bytes) return false; bytes += e.size; return true; }).slice(0, config.max_files);
  const texts = new Map<string, string>();
  if (selected.length) {
    const buffer = await readBlobs(cwd, selected.map(e => e.oid), config.max_bytes + selected.length * 100, options.signal);
    let offset = 0;
    for (const entry of selected) {
      const newline = buffer.indexOf(10, offset);
      const [oid, type, size] = buffer.subarray(offset, newline).toString().split(" ");
      if (oid !== entry.oid || type !== "blob" || Number(size) !== entry.size) throw new Error("GIT_BLOB_BINDING");
      offset = newline + 1; texts.set(entry.path, buffer.subarray(offset, offset + entry.size).toString("utf8")); offset += entry.size + 1;
    }
  }
  return snapshotFromSources(execution, texts, { config, omitted: entries.length - selected.length, archify: options.archify });
}

/** Public pure analyzer entry for deterministic synthetic integration fixtures. */
export function snapshotFromSources(execution: Execution, texts: Map<string, string>, options: { config?: AnalysisConfig; omitted?: number; archify?: Snapshot["archify"]; generatedAt?: string } = {}): Snapshot {
  const config = options.config ?? DEFAULT_ANALYSIS_CONFIG;
  const sources = [...texts].sort(([a], [b]) => a.localeCompare(b)).map(([p, text]) => ({ path: p, line: 1, end_line: Math.max(1, text.split("\n").length), digest: sha256(text) }));
  const component = (p: string) => p.includes("/") ? p.split("/").slice(0, p.startsWith("packages/") || p.startsWith("apps/") || p.startsWith("server/") ? 3 : 2).join("/") : "root";
  const groups = new Map<string, string[]>();
  for (const source of sources) { const key = component(source.path); groups.set(key, [...(groups.get(key) ?? []), source.path]); }
  const dependencies: Snapshot["dependencies"] = [];
  const resolve = (p: string) => [p, ...[".ts", ".tsx", ".js", ".mjs", ".cjs", ".py", "/index.ts", "/index.tsx", "/index.js", "/__init__.py"].map(ext => p + ext)].find(candidate => texts.has(candidate));
  for (const [p, text] of texts) for (const [index, line] of text.split("\n").entries()) {
    for (const match of line.matchAll(/(?:\bfrom\s*|\bimport\s*\(?|\brequire\s*\()\s*["'](\.[^"']+)["']/g)) {
      const imported = path.posix.normalize(path.posix.join(path.posix.dirname(p), match[1]!));
      const target = resolve(imported) ?? resolve(imported.replace(/\.js$/, ".ts"));
      if (target) dependencies.push({ from: p, to: target, line: index + 1, kind: line.includes("require(") ? "require" : "import" });
    }
    if (p.endsWith(".py")) {
      const match = /^\s*from\s+(\.*)([\w.]+)\s+import\s/.exec(line);
      if (match) {
        const prefix = match[1] ? path.posix.dirname(p) : p.split("/").slice(0, -1).findIndex(x => x === "aside_api") >= 0 ? "server" : "";
        const target = resolve(path.posix.join(prefix, match[2]!.replace(/\./g, "/")));
        if (target) dependencies.push({ from: p, to: target, line: index + 1, kind: "python-import" });
      }
    }
  }
  const findings: Finding[] = [];
  const finding = (rule: string, title: string, paths: string[], severity: Finding["severity"] = "advisory") => {
    const sorted = [...paths].sort();
    findings.push({ schema_version: 1, finding_id: digest({ repository_id: execution.repository_id, rule_id: rule, paths: sorted }), repository_id: execution.repository_id,
      rule_id: rule, severity, title, paths: sorted, components: [...new Set(paths.map(component))], evidence: sources.filter(s => sorted.includes(s.path)) });
  };
  for (const source of sources) if (source.end_line > config.large_file_lines) finding("large-source-file", `${source.path} exceeds ${config.large_file_lines} lines; review cohesion`, [source.path]);
  const viteConfigs = [...texts].filter(([p, text]) => /vite\.config\.[cm]?[jt]s$/.test(p) && /strictPort\s*:\s*true/.test(text));
  for (const [p, text] of texts) {
    if (!/\bcreateServer\s*\(/.test(text) || !/\bport\s*:\s*0\b/.test(text) || /\bstrictPort\s*:\s*false/.test(text) || !p.includes("scripts/")) continue;
    for (const [configPath] of viteConfigs) finding("vite-ephemeral-strict-port", `${p} inherits a strict Vite port despite requesting port 0`, [p, configPath], "warning");
  }
  const body = { schema_version: 1 as const, repository_id: execution.repository_id, revision: execution.revision, working_tree_fingerprint: null,
    analyzer_version: ANALYZER_VERSION, configuration_digest: digest(config), evidence_digest: digest(sources), execution, generated_at: options.generatedAt ?? new Date().toISOString(),
    components: [...groups].map(([component_id, paths]) => ({ component_id, paths })), dependencies, findings, sources,
    coverage: { captured_files: texts.size, omitted_files: options.omitted ?? 0,
      limitations: ["Committed supported source files only; no secrets or raw source are published", "Regex local-import graph; dynamic imports, IPC, HTTP and runtime behavior require source review", "Static findings require diagnosis; missing findings do not prove runtime correctness"] },
    archify: options.archify ?? { status: "not-run" as const, receipt_digest: null } };
  return SnapshotSchema.parse({ ...body, snapshot_id: digest(body) });
}

export function classifyFindings(snapshot: Snapshot, verifiedBaseline?: Snapshot) {
  const old = new Set(verifiedBaseline?.findings.map(f => f.finding_id) ?? []), current = new Set(snapshot.findings.map(f => f.finding_id));
  return { baseline: verifiedBaseline?.snapshot_id ?? null, findings: snapshot.findings.map(f => ({ finding: f, classification: !verifiedBaseline ? "unclassified" : old.has(f.finding_id) ? "existing" : "introduced" })),
    absent_since_baseline: verifiedBaseline?.findings.filter(f => !current.has(f.finding_id)).map(f => f.finding_id) ?? [],
    changed_paths: verifiedBaseline ? snapshot.sources.filter(s => verifiedBaseline.sources.find(p => p.path === s.path)?.digest !== s.digest).map(s => s.path) : snapshot.sources.map(s => s.path) };
}

export async function runArchify(cwd: string, cli: string, out: string, signal?: AbortSignal) {
  try {
    const result = await exec(process.execPath, [cli, "code-analysis", "prepare", cwd, "--out", out, "--locale", "en"], { cwd, encoding: "utf8", maxBuffer: 1024 * 1024, timeout: 120000, signal });
    return { status: "passed" as const, receipt_digest: digest({ stdout: result.stdout, stderr: result.stderr }) };
  } catch (error) {
    if (signal?.aborted) throw error;
    return { status: "failed" as const, receipt_digest: digest({ error: error instanceof Error ? error.message : String(error) }) };
  }
}
