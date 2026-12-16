import { writeFileSync } from "node:fs";
import * as path from "node:path";
import { Command } from "commander";

import type { CliDeps } from "../context.js";
import { CliError, printJson } from "../output.js";

interface SimulatorModule {
  runSimulation: (opts: {
    seed: number;
    scenario?: string;
    agentCount?: number;
    taskCount?: number;
  }) => {
    report: unknown;
    serialized: string;
    exitCode: number;
  };
  printConsoleSummary: (report: unknown, log: (line: string) => void) => void;
}

export function registerSimulateCommand(program: Command, deps: CliDeps): void {
  program
    .command("simulate")
    .description("Run the deterministic adversarial coordination-engine simulation harness")
    .option("--seed <n>", "PRNG seed (same seed => identical outcome)", "1")
    .option("--scenario <name>", "run a single named scenario instead of all scenarios")
    .option("--agents <n>", "synthetic agent fleet size")
    .option("--tasks <n>", "synthetic task pool size hint")
    .option("--out <path>", "optional path to write the JSON simulation report")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        seed: string;
        scenario?: string;
        agents?: string;
        tasks?: string;
        out?: string;
        json: boolean;
      }) => {
        const seed = Number(options.seed);
        if (!Number.isFinite(seed)) {
          throw new CliError(`--seed must be a finite number, got "${options.seed}"`);
        }
        const agentCount = options.agents !== undefined ? Number(options.agents) : undefined;
        const taskCount = options.tasks !== undefined ? Number(options.tasks) : undefined;

        const simModUrl = new URL(
          "../../../simulator/dist/index.js",
          import.meta.url,
        ).href;
        let simMod: SimulatorModule;
        try {
          simMod = (await import(simModUrl)) as SimulatorModule;
        } catch (err) {
          throw new CliError(
            `Simulator module unavailable (${err instanceof Error ? err.message : String(err)}). Run 'pnpm --filter @gitamesh/simulator build' first.`,
          );
        }

        const { report, serialized, exitCode } = simMod.runSimulation({
          seed,
          scenario: options.scenario,
          agentCount,
          taskCount,
        });

        if (options.out) {
          const outPath = path.isAbsolute(options.out)
            ? options.out
            : path.resolve(deps.cwd, options.out);
          writeFileSync(outPath, serialized, "utf8");
        }

        if (options.json) {
          printJson(deps.sink, report);
        } else {
          simMod.printConsoleSummary(report, (line) => deps.sink.log(line));
          if (options.out) {
            deps.sink.log(`Report written to ${options.out}`);
          }
        }

        if (exitCode !== 0) {
          throw new CliError("one or more simulation scenarios failed", exitCode);
        }
      },
    );
}
