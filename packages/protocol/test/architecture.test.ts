import { expect, it } from "vitest";
import {
  ARCHITECTURE,
  ARCHITECTURE_LIFECYCLE_STATES,
  ArchitectureLifecycleState,
  ArchitectureProposal,
  ArchitectureRequest,
  ArchitectureSnapshot,
  ArchitectureVerificationReceipt,
  architectureEventType,
} from "../src/architecture.js";

it("pins a versioned snapshot to Git, evidence and a real attempt reference", () => {
  const snapshot = {
    schema: ARCHITECTURE, repositoryId: "repo", revision: "a".repeat(40),
    fingerprint: null, analyzer: "fixture/1", configDigest: "b".repeat(64),
    evidenceDigest: "c".repeat(64), artifactDigest: "d".repeat(64),
    taskId: "t", attemptId: "a", agentId: "worker", workspaceSessionId: "ws",
    parentAttemptId: null, inputSnapshot: null, completedAt: new Date().toISOString(),
    files: { "src/a.ts": "a" }, edges: [], findings: [],
  };
  expect(ArchitectureSnapshot.parse(snapshot)).toEqual(snapshot);
  for (const change of [{ schema: "v2" }, { revision: "main" }, { evidenceDigest: "bad" }, { attemptId: "" }]) {
    expect(ArchitectureSnapshot.safeParse({ ...snapshot, ...change }).success).toBe(false);
  }
});

it("validates versioned proposals, verification receipts, lifecycle states and event names", () => {
  const proposal = {
    schema: ARCHITECTURE,
    repositoryId: "repo",
    revision: "a".repeat(40),
    findingId: "F-1",
    inputSnapshot: "b".repeat(64),
    contractDigest: "c".repeat(64),
    paths: ["src/a.ts"],
    dependencies: ["DB"],
    acceptance: "Recompute architecture snapshot independently and verify finding F-1 is absent.",
  };
  expect(ArchitectureProposal.parse(proposal)).toEqual(proposal);
  expect(ArchitectureProposal.safeParse({ ...proposal, revision: "HEAD" }).success).toBe(false);
  expect(ArchitectureProposal.safeParse({ ...proposal, contractDigest: "short" }).success).toBe(false);

  const receipt = {
    schema: ARCHITECTURE,
    repositoryId: "repo",
    revision: "a".repeat(40),
    inputSnapshot: "b".repeat(64),
    verifiedSnapshot: "d".repeat(64),
    taskId: "task_1",
    attemptId: "attempt_2",
    parentAttemptId: "attempt_1",
    agentId: "reviewer",
    workspaceSessionId: "ws_review",
    contractDigest: "c".repeat(64),
    resolvedFindingIds: ["F-1"],
    remainingFindingIds: [],
    reopenedFindingIds: [],
    verdict: "verified" as const,
    completedAt: new Date().toISOString(),
  };
  expect(ArchitectureVerificationReceipt.parse(receipt)).toEqual(receipt);
  expect(ArchitectureVerificationReceipt.safeParse({ ...receipt, schema: "bad" }).success).toBe(false);

  expect(ARCHITECTURE_LIFECYCLE_STATES).toContain("DISCOVERED");
  expect(ARCHITECTURE_LIFECYCLE_STATES).toContain("RESOLVED");
  expect(ARCHITECTURE_LIFECYCLE_STATES).toContain("STALE");
  expect(ArchitectureLifecycleState.parse("VERIFYING")).toBe("VERIFYING");
  expect(architectureEventType("snapshot.created")).toBe("architecture.snapshot.created");
});

it("does not accept client-defined provider paths, evidence or approval", () => {
  for (const input of [{ provider: "/tmp/run" }, { approved: true }, { verified: true }]) {
    expect(ArchitectureRequest.safeParse({ repo: "repo", ...input }).success).toBe(false);
  }
});
