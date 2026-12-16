import { describe, expect, it } from "vitest";
import { runCli } from "../src/cli.js";
import { memoryNamespace } from "../src/commands/memory.js";
import type { LoopMemExecFn } from "../src/context.js";

function runMemoryCli(
  args: string[],
  exec: LoopMemExecFn,
  env: NodeJS.ProcessEnv = { GITAMESH_LOOPMEM_STORE: "/tmp/shared-loopmem" },
) {
  const logs: string[] = [];
  const errors: string[] = [];
  return runCli(["node", "gitamesh", ...args], {
    cwd: "/tmp",
    env,
    sink: {
      log: (line) => logs.push(line),
      error: (line) => errors.push(line),
    },
    loopmemExec: exec,
  }).then((code) => ({ code, logs, errors }));
}

describe("gitamesh memory CLI bridge", () => {
  it("initializes, remembers (with task/attempt evidence), recalls, gets, and builds context", async () => {
    const repoId = "repo_gitamesh";
    const ns = memoryNamespace(repoId);
    const seenCalls: Array<{ executable: string; args: string[] }> = [];

    const mockExec: LoopMemExecFn = async (executable, args) => {
      seenCalls.push({ executable, args });
      const sub = args[4];
      if (sub === "init") {
        return JSON.stringify({
          namespace: ns,
          description: "Mesh facts",
          store: "/tmp/shared-loopmem",
          stored_memories: 0,
          active_memories: 0,
          max_context_bytes: 32768,
        });
      }
      if (sub === "remember") {
        return JSON.stringify({
          id: 1,
          kind: "decision",
          text: "Use fencing tokens on all attempt writes",
          evidence: ["gitamesh:task:task_1", "gitamesh:attempt:attempt_1"],
          supersedes: null,
          provenance: {
            agent_id: "agent_1",
            session_id: "ws_agent_1",
            recorded_at_unix_ms: 1700000000000,
          },
        });
      }
      if (sub === "recall") {
        return JSON.stringify({
          namespace: ns,
          memories: [
            {
              id: 1,
              kind: "decision",
              text: "Use fencing tokens on all attempt writes",
              evidence: ["gitamesh:task:task_1"],
              supersedes: null,
              provenance: {
                agent_id: "agent_1",
                session_id: "ws_agent_1",
                recorded_at_unix_ms: 1700000000000,
              },
            },
          ],
          total_matches: 1,
          has_more: false,
        });
      }
      if (sub === "get") {
        return JSON.stringify({
          id: 1,
          kind: "decision",
          text: "Use fencing tokens on all attempt writes",
          evidence: ["gitamesh:task:task_1"],
          supersedes: null,
          provenance: {
            agent_id: "agent_1",
            session_id: "ws_agent_1",
            recorded_at_unix_ms: 1700000000000,
          },
        });
      }
      if (sub === "context") {
        return "## Shared Decisions\n- Use fencing tokens on all attempt writes\n";
      }
      throw new Error(`unexpected subcommand: ${sub}`);
    };

    const initRes = await runMemoryCli(
      ["memory", "init", "--repository-id", repoId, "--goal", "Mesh facts", "--json"],
      mockExec,
    );
    expect(initRes.code).toBe(0);
    expect(JSON.parse(initRes.logs.join("\n"))).toMatchObject({
      store: { namespace: ns, max_context_bytes: 32768 },
    });

    const remRes = await runMemoryCli(
      [
        "memory",
        "remember",
        "--repository-id",
        repoId,
        "--kind",
        "decision",
        "--text",
        "Use fencing tokens on all attempt writes",
        "--agent-id",
        "agent_1",
        "--task-id",
        "task_1",
        "--attempt-id",
        "attempt_1",
        "--json",
      ],
      mockExec,
    );
    expect(remRes.code).toBe(0);
    expect(seenCalls[1]!.args).toContain("--evidence=gitamesh:task:task_1");
    expect(seenCalls[1]!.args).toContain("--evidence=gitamesh:attempt:attempt_1");

    const recRes = await runMemoryCli(
      ["memory", "recall", "--repository-id", repoId, "--kind", "decision", "--limit", "10", "--json"],
      mockExec,
    );
    expect(recRes.code).toBe(0);
    expect(JSON.parse(recRes.logs.join("\n")).memories).toHaveLength(1);

    const getRes = await runMemoryCli(["memory", "get", "1", "--repository-id", repoId, "--json"], mockExec);
    expect(getRes.code).toBe(0);
    expect(JSON.parse(getRes.logs.join("\n")).memory.id).toBe(1);

    const ctxRes = await runMemoryCli(["memory", "context", "--repository-id", repoId], mockExec);
    expect(ctxRes.code).toBe(0);
    expect(ctxRes.logs.join("\n")).toContain("Use fencing tokens");
  });

  it("fails cleanly when GITAMESH_LOOPMEM_STORE is missing or non-absolute", async () => {
    const res = await runMemoryCli(
      ["memory", "recall", "--repository-id", "repo_1"],
      async () => "{}",
      {},
    );
    expect(res.code).not.toBe(0);
    expect(res.errors.join("\n")).toContain("GITAMESH_LOOPMEM_STORE");
  });

  it("falls back cleanly to GITAMESH_LOOPMEM_FALLBACK_STORE when /Volumes drive is unmounted", async () => {
    const repoId = "repo_gitamesh";
    const ns = memoryNamespace(repoId);
    const seenArgs: string[][] = [];
    const res = await runMemoryCli(
      ["memory", "recall", "--repository-id", repoId, "--json"],
      async (_exe, args) => {
        seenArgs.push(args);
        return JSON.stringify({
          namespace: ns,
          memories: [],
          total_matches: 0,
          has_more: false,
        });
      },
      {
        GITAMESH_LOOPMEM_STORE: "/Volumes/__gitamesh_unmounted_gdrive_test__/Gitamesh/memory/loopmem",
        GITAMESH_LOOPMEM_FALLBACK_STORE: "/tmp/fallback-loopmem-store",
      },
    );
    expect(res.code).toBe(0);
    expect(seenArgs[0]?.slice(0, 2)).toEqual(["--store", "/tmp/fallback-loopmem-store"]);
    expect(res.errors.join("\n")).toContain("falling back LoopMem store");
  });
});
