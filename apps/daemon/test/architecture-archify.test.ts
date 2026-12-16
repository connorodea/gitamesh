import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { archifyProvider } from "../src/architecture/archify.js";

it("reads pinned Python blobs, excludes working edits, computes git changes, and binds the registered Git directory", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gm-source-"));
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" });
  try {
    git("init", "-q");
    writeFileSync(join(dir, "a.py"), "import b\n");
    git("add", "a.py");
    git("-c", "user.name=fixture", "-c", "user.email=fixture@example.test", "commit", "-qm", "fixture");
    const rev1 = git("rev-parse", "HEAD").trim();

    writeFileSync(join(dir, "b.py"), "x = 1\n");
    git("add", "b.py");
    git("-c", "user.name=fixture", "-c", "user.email=fixture@example.test", "commit", "-qm", "second");
    const rev2 = git("rev-parse", "HEAD").trim();

    // Uncommitted edit + untracked file must NOT leak into pinned analysis.
    writeFileSync(join(dir, "a.py"), "working copy\n");
    const script = join(dir, "stub.cjs");
    writeFileSync(script, `
      const fs = require('node:fs');
      const root = process.argv[4], out = process.argv[process.argv.indexOf('--out') + 1];
      if (fs.readFileSync(root+'/a.py','utf8') !== 'import b\\n' || fs.existsSync(root+'/stub.cjs')) process.exit(2);
      fs.mkdirSync(out,{recursive:true});
      fs.writeFileSync(out+'/module-graph.json', JSON.stringify({fileModules:{'a.py':'A','b.py':'B'},edges:[{from:'A',to:'B'}]}));
      fs.writeFileSync(out+'/findings.json', JSON.stringify({diagnostics:[{
        id:'diag-1', code:'cycle/direct', severity:'warning',
        evidence:{ files:['a.py'] }, moduleIds:['A']
      }],analysis:{
        analyzer:{name:'fixture',version:'1'},configDigest:'a'.repeat(64),coverage:{parseErrors:[]}}}));
    `);

    const provider = archifyProvider(
      { repo: { root: dir, language: "py" } },
      script,
      dir,
      () => join(dir, ".git"),
    );
    const revision = provider.revision("repo");
    expect(revision).toBe(rev2);
    expect(provider.changes("repo", rev1, rev2)).toEqual(["b.py"]);

    const result = await provider.analyze({
      repositoryId: "repo",
      revision,
      changedPaths: [],
      signal: new AbortController().signal,
    });
    expect(result.files).toEqual({ "a.py": "A", "b.py": "B" });
    expect(result.edges).toEqual([{ from: "A", to: "B" }]);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      id: "diag-1",
      code: "cycle/direct",
      severity: "warning",
      paths: ["a.py"],
      components: ["A"],
    });

    expect(() => provider.revision("other")).toThrow();
    expect(() => archifyProvider(
      { repo: { root: dir, language: "py" } },
      script,
      dir,
      () => dir,
    ).revision("repo")).toThrow();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 30000);
