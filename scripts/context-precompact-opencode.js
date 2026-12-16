// OpenCode v1 plugin: save a durable checkpoint before a summary is generated.
import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export const GitameshContextCheckpoint = async ({ directory }) => {
  const briefings = new Map();
  const checkpoint = async (event, sessionID) => {
    const binary = process.env.GITAMESH_CONTEXT_CHECKPOINT_BIN || join(homedir(), ".local/bin/context-checkpoint");
    try {
      const execution = run(binary, [
        "hook", event, "--repo", directory, "--agent", "opencode",
        "--session-id", sessionID || "", "--quiet",
      ], { timeout: 60000, maxBuffer: 1024 * 1024 });
      execution.child.stdin.end();
      const { stdout } = await execution;
      return stdout.trim();
    } catch (error) {
      console.error(`Gitamesh checkpoint ${event} failed:`, error.message);
      return "";
    }
  };
  const precompact = async (sessionID) => {
    const binary = process.env.GITAMESH_CONTEXT_CHECKPOINT_BIN || join(homedir(), ".local/bin/context-checkpoint");
    const execution = run(binary, [
      "precompact", "--repo", directory, "--agent", "opencode", "--json",
      "--session-id", sessionID || "",
    ], { timeout: 45000, maxBuffer: 1024 * 1024 });
    execution.child.stdin.end();
    const { stdout } = await execution;
    const result = JSON.parse(stdout);
    if (["uninitialized", "disabled"].includes(result.status)) return result.status;
    if (!["ok", "noop"].includes(result.status)) throw new Error(`checkpoint ${result.status || "unknown"}`);
    const root = join(result.repo, result.agent_dir || ".agent");
    for (const name of ["CHECKPOINT.md", "HANDOFF.md"]) {
      if (!(await stat(join(root, name))).isFile()) throw new Error(`missing ${name}`);
    }
    return "saved";
  };
  return {
    "experimental.chat.system.transform": async (input, output) => {
      if (!input.sessionID) return;
      if (!briefings.has(input.sessionID)) {
        briefings.set(input.sessionID, await checkpoint("SessionStart", input.sessionID));
      }
      const briefing = briefings.get(input.sessionID);
      if (briefing) output.system.push(briefing);
    },
    "experimental.session.compacting": async (input, output) => {
      try {
        const status = await precompact(input.sessionID);
        if (status !== "saved") {
          output.context.push(`Context checkpoint is ${status}; no checkpoint was saved.`);
          return;
        }
        const briefing = await checkpoint("SessionStart", input.sessionID);
        if (!briefing) throw new Error("checkpoint briefing unavailable");
        briefings.set(input.sessionID, briefing);
        output.context.push(briefing);
      } catch (error) {
        throw new Error(`Gitamesh checkpoint could not be verified before compaction: ${error.message}`);
      }
    },
  };
};
