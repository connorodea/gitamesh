import { Command } from "commander";

import { createClient } from "../context.js";
import type { CliDeps } from "../context.js";
import { printJson } from "../output.js";

function parsePrometheusMetrics(raw: string): Array<{
  metric: string;
  labels: Record<string, string>;
  value: number;
}> {
  const out: Array<{ metric: string; labels: Record<string, string>; value: number }> = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const match = trimmed.match(/^([a-zA-Z_:][a-zA-Z0-9_:]*)(?:\{([^}]*)\})?\s+(-?\d+(?:\.\d+)?)$/);
    if (!match) continue;
    const [, metric, labelStr, valStr] = match;
    const labels: Record<string, string> = {};
    if (labelStr) {
      for (const pair of labelStr.split(",")) {
        const m = pair.trim().match(/^([a-zA-Z_][a-zA-Z0-9_]*)="([^"]*)"$/);
        if (m) labels[m[1]!] = m[2]!;
      }
    }
    out.push({ metric: metric!, labels, value: Number(valStr) });
  }
  return out;
}

export function registerMetricsCommand(program: Command, deps: CliDeps): void {
  program
    .command("metrics")
    .description("Fetch Prometheus metrics from GET /metrics (requires admin scope)")
    .option("--json", "parse Prometheus metrics into structured JSON", false)
    .action(async (options: { json: boolean }) => {
      const { client } = await createClient(deps);
      const raw = await client.getMetrics();
      if (options.json) {
        printJson(deps.sink, { metrics: parsePrometheusMetrics(raw), raw });
        return;
      }
      deps.sink.log(raw.replace(/\n$/, ""));
    });
}
