import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import {
  ARCHITECTURE,
  ArchitectureFacts,
  type ArchitectureProvider,
} from "@gitamesh/protocol";
import { sha256 } from "./adapter.js";

export interface ArchifyRepoConfig {
  root: string;
  language?: string;
  config?: string;
}

const REVISION_RE = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const SHA256_RE = /^[a-f0-9]{64}$/;

function resolveGitCommonDir(root: string): string {
  const raw = execFileSync("git", ["-C", root, "rev-parse", "--git-common-dir"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
  const abs = isAbsolute(raw) ? raw : resolve(root, raw);
  return realpathSync(abs);
}

function runNodeArchify(
  scriptPath: string,
  args: string[],
  cwd: string,
  signal: AbortSignal,
): Promise<{ stdout: string; stderr: string; code: number }> {
  return new Promise((resolvePromise, rejectPromise) => {
    if (signal.aborted) {
      rejectPromise(new Error("Archify analysis cancelled before launch."));
      return;
    }
    const child = execFile(
      process.execPath,
      [scriptPath, ...args],
      { cwd, encoding: "utf8", maxBuffer: 32 * 1024 * 1024, signal },
      (error, stdout, stderr) => {
        if (error) {
          const code = typeof (error as NodeJS.ErrnoException & { code?: unknown }).code === "number"
            ? Number((error as { code: number }).code)
            : 2;
          // Archify `code-analysis check --fail-on never` exits 0 on success; exit 1 means gate failed, 2 means error.
          if (error.name === "AbortError" || signal.aborted) {
            rejectPromise(new Error("Archify analysis cancelled."));
            return;
          }
          rejectPromise(new Error(`Archify check failed (exit ${code}): ${stderr || stdout || error.message}`));
          return;
        }
        resolvePromise({ stdout, stderr, code: 0 });
      },
    );
    const onAbort = () => {
      child.kill("SIGTERM");
    };
    signal.addEventListener("abort", onAbort, { once: true });
    child.once("exit", () => signal.removeEventListener("abort", onAbort));
  });
}

function normalizeSeverity(raw: unknown): "info" | "warning" | "error" {
  if (raw === "error" || raw === "warning" || raw === "info") return raw;
  return "warning";
}

function extractDiagnosticPaths(
  diag: Record<string, unknown>,
  fileModules: Record<string, string>,
): string[] {
  const paths = new Set<string>();
  const evidenceDigest = diag.evidenceDigest as Record<string, unknown> | undefined;
  if (Array.isArray(evidenceDigest?.files)) {
    for (const f of evidenceDigest.files) if (typeof f === "string" && f.trim()) paths.add(f.trim());
  }
  const evidence = diag.evidence as Record<string, unknown> | undefined;
  if (Array.isArray(evidence?.files)) {
    for (const f of evidence.files) if (typeof f === "string" && f.trim()) paths.add(f.trim());
  }
  if (typeof evidence?.file === "string" && evidence.file.trim()) paths.add(evidence.file.trim());
  const subject = diag.subject as Record<string, unknown> | undefined;
  if (typeof subject?.file === "string" && subject.file.trim()) paths.add(subject.file.trim());
  if (Array.isArray(subject?.files)) {
    for (const f of subject.files) if (typeof f === "string" && f.trim()) paths.add(f.trim());
  }
  if (paths.size === 0) {
    const modIds = new Set<string>();
    if (Array.isArray(diag.moduleIds)) {
      for (const m of diag.moduleIds) if (typeof m === "string") modIds.add(m);
    }
    if (typeof subject?.module === "string") modIds.add(subject.module);
    if (Array.isArray(subject?.modules)) {
      for (const m of subject.modules) if (typeof m === "string") modIds.add(m);
    }
    for (const [file, mod] of Object.entries(fileModules)) {
      if (modIds.has(mod)) paths.add(file);
    }
  }
  return [...paths].sort();
}

function extractDiagnosticComponents(
  diag: Record<string, unknown>,
  paths: readonly string[],
  fileModules: Record<string, string>,
): string[] {
  const comps = new Set<string>();
  if (Array.isArray(diag.moduleIds)) {
    for (const m of diag.moduleIds) if (typeof m === "string" && m.trim()) comps.add(m.trim());
  }
  const subject = diag.subject as Record<string, unknown> | undefined;
  if (typeof subject?.module === "string" && subject.module.trim()) comps.add(subject.module.trim());
  if (Array.isArray(subject?.modules)) {
    for (const m of subject.modules) if (typeof m === "string" && m.trim()) comps.add(m.trim());
  }
  for (const p of paths) {
    const mod = fileModules[p];
    if (mod) comps.add(mod);
  }
  return [...comps].sort();
}

/**
 * Trusted, source-backed ArchitectureProvider bridged onto Archify's headless
 * `code-analysis check` and pinned Git tree archives.
 *
 * Guarantees:
 * - Only approved repositories explicitly mapped in `repos` can be inspected.
 * - Verifies the target checkout's Git common dir matches the registered
 *   repository's `git_common_dir` when `getRegisteredGitCommonDir` is supplied.
 * - Exports ONLY the immutable committed tree (`git archive <revision>`) into
 *   an isolated temp directory — uncommitted working-tree edits and untracked
 *   files never leak into snapshots, and the target repository is never modified.
 */
export function archifyProvider(
  repos: Record<string, ArchifyRepoConfig>,
  archifyScript: string,
  cwd: string = process.cwd(),
  getRegisteredGitCommonDir?: (repositoryId: string) => string | undefined,
): ArchitectureProvider {
  function resolveRepoConfig(repositoryId: string): ArchifyRepoConfig {
    const entry = repos[repositoryId];
    if (!entry) {
      throw new Error(`Repository "${repositoryId}" is not configured for Archify analysis.`);
    }
    const actualCommonDir = resolveGitCommonDir(entry.root);
    if (getRegisteredGitCommonDir) {
      const expected = getRegisteredGitCommonDir(repositoryId);
      if (!expected) {
        throw new Error(`Repository "${repositoryId}" has no registered git_common_dir.`);
      }
      const expectedCanonical = realpathSync(expected);
      if (actualCommonDir !== expectedCanonical) {
        throw new Error(
          `Git directory mismatch for repository "${repositoryId}": expected ${expectedCanonical}, got ${actualCommonDir}.`,
        );
      }
    }
    return entry;
  }

  return {
    schema: ARCHITECTURE,

    revision(repositoryId: string): string {
      const entry = resolveRepoConfig(repositoryId);
      const rev = execFileSync("git", ["-C", entry.root, "rev-parse", "HEAD"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }).trim();
      if (!REVISION_RE.test(rev)) {
        throw new Error(`git rev-parse HEAD returned invalid revision "${rev}" for "${repositoryId}".`);
      }
      return rev;
    },

    changes(repositoryId: string, from: string, to: string): string[] {
      const entry = resolveRepoConfig(repositoryId);
      if (!REVISION_RE.test(from) || !REVISION_RE.test(to)) {
        throw new Error(`changes() requires immutable Git commit SHAs (got "${from}" -> "${to}").`);
      }
      if (from === to) return [];
      const out = execFileSync("git", ["-C", entry.root, "diff", "--name-only", from, to], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      return out
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
    },

    async analyze(input): Promise<ArchitectureFacts> {
      const entry = resolveRepoConfig(input.repositoryId);
      if (!REVISION_RE.test(input.revision)) {
        throw new Error(`analyze() requires an immutable Git commit SHA (got "${input.revision}").`);
      }

      const workDir = mkdtempSync(join(tmpdir(), "gm-archify-"));
      const srcDir = join(workDir, "src");
      const outDir = join(workDir, "out");
      mkdirSync(srcDir, { recursive: true });
      mkdirSync(outDir, { recursive: true });

      try {
        // Export ONLY committed blobs for `input.revision` via git archive -> tar.
        const tarBuffer = execFileSync(
          "git",
          ["-C", entry.root, "archive", "--format=tar", input.revision],
          { maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] },
        );
        execFileSync("tar", ["-xf", "-", "-C", srcDir], {
          input: tarBuffer,
          stdio: ["pipe", "ignore", "pipe"],
        });

        const args = [
          "code-analysis",
          "check",
          srcDir,
          "--out",
          outDir,
          "--fail-on",
          "never",
          "--json",
        ];
        if (entry.language) args.push("--language", entry.language);
        if (entry.config) args.push("--config", entry.config);

        await runNodeArchify(archifyScript, args, cwd, input.signal);

        const graphPath = join(outDir, "module-graph.json");
        const findingsPath = join(outDir, "findings.json");
        if (!existsSync(graphPath) || !existsSync(findingsPath)) {
          throw new Error("Archify check did not emit module-graph.json and findings.json.");
        }

        const graphDoc = JSON.parse(readFileSync(graphPath, "utf8")) as {
          fileModules?: Record<string, string>;
          edges?: Array<{ from: string; to: string }>;
        };
        const findingsDoc = JSON.parse(readFileSync(findingsPath, "utf8")) as {
          diagnostics?: Array<Record<string, unknown>>;
          analysis?: {
            analyzer?: { name?: string; version?: string };
            configDigest?: string;
            coverage?: { parseErrors?: unknown[] };
          };
        };

        const fileModules: Record<string, string> = {};
        for (const [file, mod] of Object.entries(graphDoc.fileModules ?? {})) {
          if (file.trim() && typeof mod === "string" && mod.trim()) {
            fileModules[file] = mod;
          }
        }

        const edges = (graphDoc.edges ?? [])
          .filter((e) => typeof e.from === "string" && typeof e.to === "string" && e.from.trim() && e.to.trim())
          .map((e) => ({ from: e.from, to: e.to }))
          .sort((a, b) => (a.from === b.from ? a.to.localeCompare(b.to) : a.from.localeCompare(b.from)));

        const findings = (findingsDoc.diagnostics ?? []).map((diag, idx) => {
          const id = typeof diag.id === "string" && diag.id.trim() ? diag.id.trim() : `DIAG-${idx + 1}`;
          const code = typeof diag.code === "string" && diag.code.trim() ? diag.code.trim() : "architecture/diagnostic";
          const severity = normalizeSeverity(diag.severity);
          const paths = extractDiagnosticPaths(diag, fileModules);
          const components = extractDiagnosticComponents(diag, paths, fileModules);
          const rawDigest = (diag.evidenceDigest as { sha256?: unknown } | undefined)?.sha256;
          const evidenceDigest =
            typeof rawDigest === "string" && SHA256_RE.test(rawDigest)
              ? rawDigest
              : sha256({ id, code, severity, paths, components, subject: diag.subject ?? null, evidence: diag.evidence ?? null });
          const subject = diag.subject as Record<string, unknown> | undefined;
          const symbols: string[] = [];
          if (typeof subject?.function === "string" && subject.function.trim()) symbols.push(subject.function.trim());
          if (typeof subject?.symbol === "string" && subject.symbol.trim()) symbols.push(subject.symbol.trim());

          return {
            id,
            code,
            severity,
            paths,
            components,
            evidenceDigest,
            ...(symbols.length > 0 ? { symbols } : {}),
          };
        });

        const analyzerMeta = findingsDoc.analysis?.analyzer;
        const analyzer =
          analyzerMeta?.name && analyzerMeta?.version
            ? `${analyzerMeta.name}/${analyzerMeta.version}`
            : "archify/unknown";
        const rawConfigDigest = findingsDoc.analysis?.configDigest;
        const configDigest =
          typeof rawConfigDigest === "string" && SHA256_RE.test(rawConfigDigest)
            ? rawConfigDigest
            : sha256({ analyzer, language: entry.language ?? null, config: entry.config ?? null });
        const evidenceDigest = sha256({
          revision: input.revision,
          analyzer,
          configDigest,
          files: fileModules,
          edges,
          findings,
        });

        return ArchitectureFacts.parse({
          analyzer,
          configDigest,
          evidenceDigest,
          files: fileModules,
          edges,
          findings,
        });
      } finally {
        rmSync(workDir, { recursive: true, force: true });
      }
    },
  };
}
