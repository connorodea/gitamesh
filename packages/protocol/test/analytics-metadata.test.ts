import { describe, expect, it } from "vitest";
import { GraphFreshnessSchema, getProtocolJsonSchemas } from "../src/index.js";

const global = {
  projector_id: "coordination_graph_v1", projection_version: 1,
  last_applied_cursor: 7, latest_source_cursor: 9, lag_events: 2,
  is_current: false, updated_at: "2026-01-01T00:00:00.000Z",
};
const redacted = {
  projector_id: "coordination_graph_v1", projection_version: 1,
  metadata_visibility: "redacted", last_applied_cursor: null,
  latest_source_cursor: null, lag_events: null, is_current: null, updated_at: null,
};

describe("public graph freshness metadata", () => {
  it("retains the existing truthful unrestricted wire shape", () => {
    expect(GraphFreshnessSchema.parse(global)).toEqual(global);
  });
  it("represents restricted global metadata explicitly, without fabricated zeros", () => {
    expect(GraphFreshnessSchema.parse(redacted)).toEqual(redacted);
  });
  it.each(["last_applied_cursor", "latest_source_cursor", "lag_events", "is_current", "updated_at"])(
    "refuses a mixed redacted receipt exposing %s", (field) => {
      expect(GraphFreshnessSchema.safeParse({ ...redacted, [field]: global[field as keyof typeof global] }).success).toBe(false);
    },
  );
  it("publishes the public freshness union in the existing OpenAPI components", () => {
    const schema = getProtocolJsonSchemas().GraphFreshness;
    expect(schema).toBeDefined();
    expect(JSON.stringify(schema)).toContain("metadata_visibility");
    expect(JSON.stringify(schema)).toContain("redacted");
  });
});
