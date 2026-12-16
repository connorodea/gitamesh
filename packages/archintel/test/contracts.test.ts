import { describe, expect, it } from "vitest";
import { AuthorizationSchema, ExecutionSchema, PathSchema, RevisionSchema, canonical, contentId, digest } from "../src/contracts.js";

describe("architecture v1 trust boundaries", () => {
  it.each(["../escape", "/absolute", "a/../escape", "a\\escape", "line\nbreak", "./relative"])("rejects unsafe source path %j", value => {
    expect(PathSchema.safeParse(value).success).toBe(false);
  });
  it("requires an immutable full revision", () => {
    for (const value of ["main", "HEAD", "abc123", "-option"]) expect(RevisionSchema.safeParse(value).success).toBe(false);
    expect(RevisionSchema.parse("a".repeat(40))).toHaveLength(40);
  });
  it("does not accept unversioned or remote authorization", () => {
    const auth = { protocol: "gitamesh-architecture-authorization/1", contract_id: digest("c"), input_snapshot: digest("s"), expected_revision: "a".repeat(40), authority: "owner", decision_ref: "owner request", expires_at: "2030-01-01T00:00:00.000Z", allow_remote: false };
    expect(AuthorizationSchema.safeParse(auth).success).toBe(true);
    expect(AuthorizationSchema.safeParse({ ...auth, allow_remote: true }).success).toBe(false);
    expect(AuthorizationSchema.safeParse({ ...auth, grantAdmin: true }).success).toBe(false);
  });
  it("hashes object key order canonically but retains array order", () => {
    expect(digest({ a: 1, b: 2 })).toBe(digest({ b: 2, a: 1 }));
    expect(digest([1, 2])).not.toBe(digest([2, 1]));
    expect(JSON.parse(canonical({ b: 2, a: [1] }))).toEqual({ a: [1], b: 2 });
    expect(contentId({ id: "old", x: 1 }, "id")).toBe(contentId({ x: 1, id: "new" }, "id"));
  });
  it("rejects extra identity fields rather than accepting invented authority", () => {
    expect(ExecutionSchema.safeParse({ repository_id: "r", revision: "a".repeat(40), task_id: "t", execution_id: "a", attempt_id: "a", workspace_session_id: "s", agent_id: "g", fencing_token: 1, parent_execution_id: null, authority: "admin" }).success).toBe(false);
  });
});
