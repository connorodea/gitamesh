import { describe, expect, it } from "vitest";
import { runSimulation } from "../src/runner.js";

describe("100-seed deterministic fuzzing across all registered scenarios", () => {
  it("runs seeds 1..100 with zero invariant failures and stable pass/skip counts", () => {
    const subtaskReasons = new Set<string>();

    for (let seed = 1; seed <= 100; seed += 1) {
      const { report, exitCode } = runSimulation({
        seed,
        agentCount: 16,
        taskCount: 32,
      });

      expect(exitCode).toBe(0);
      expect(report.summary.failed).toBe(0);
      expect(report.summary.total).toBe(84);
      expect(report.summary.passed).toBe(82);
      expect(report.summary.skipped).toBe(2);

      const orchScenario = report.scenarios.find(
        (s) => s.name === "subtask-orchestration-and-graph-replay",
      );
      expect(orchScenario?.status).toBe("pass");
      if (orchScenario) {
        subtaskReasons.add(orchScenario.reason);
      }
    }

    // Subtask fan-out count is PRNG-driven in [3, 5], so 100 seeds must exercise multiple widths.
    expect(subtaskReasons.size).toBeGreaterThan(1);
  }, 90_000);
});
