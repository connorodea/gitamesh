import { describe, expect, it } from "vitest";
import { runCli } from "../src/cli.js";
import { createFakeFetch } from "./support/fake-fetch.js";
import { createFakeSink } from "./support/fake-sink.js";

const redacted = {
  projector_id: "coordination_graph_v1", projection_version: 1,
  metadata_visibility: "redacted", last_applied_cursor: null,
  latest_source_cursor: null, lag_events: null, is_current: null, updated_at: null,
};

describe("analytics metadata visibility output (fixture transport)", () => {
  it.each(["freshness", "project"])("explains restricted %s without printing false counters", async (command) => {
    const sink = createFakeSink();
    const body = command === "freshness" ? { freshness: redacted } : {
      ...redacted, previous_cursor: null, nodes_upserted: null, edges_upserted: null, freshness: redacted,
    };
    const { fetchImpl } = createFakeFetch({ [command === "freshness" ? "GET /v1/analytics/freshness" : "POST /v1/analytics/project"]: { body } });
    expect(await runCli(["node", "gitamesh", "analytics", command], { cwd: "/synthetic", env: { GITAMESH_TOKEN: "gm_synthetic" }, sink, fetchImpl })).toBe(0);
    expect(sink.logs.join("\n")).toMatch(/metadata.*restricted/i);
    expect(sink.logs.join("\n")).not.toContain("null");
    expect(sink.logs.join("\n")).not.toContain("0 node");
  });
  it("keeps the existing unrestricted freshness numbers", async () => {
    const sink = createFakeSink();
    const { fetchImpl } = createFakeFetch({ "GET /v1/analytics/freshness": { body: { freshness: { ...redacted, metadata_visibility: "global", last_applied_cursor: 7, latest_source_cursor: 9, lag_events: 2, is_current: false } } } });
    expect(await runCli(["node", "gitamesh", "analytics", "freshness"], { cwd: "/synthetic", env: { GITAMESH_TOKEN: "gm_synthetic" }, sink, fetchImpl })).toBe(0);
    expect(sink.logs.join("\n")).toContain("cursor=7/9 lag=2 current=false");
  });
  it("preserves the redacted JSON wire receipt", async () => {
    const sink = createFakeSink();
    const { fetchImpl } = createFakeFetch({ "GET /v1/analytics/freshness": { body: { freshness: redacted } } });
    expect(await runCli(["node", "gitamesh", "analytics", "freshness", "--json"], { cwd: "/synthetic", env: { GITAMESH_TOKEN: "gm_synthetic" }, sink, fetchImpl })).toBe(0);
    expect(JSON.parse(sink.logs.join("\n"))).toEqual({ freshness: redacted });
  });
});
