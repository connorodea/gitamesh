import { describe, expect, it } from "vitest";
import { createInMemorySqliteStorage } from "@gitamesh/storage-sqlite";
import {
  ARCHITECTURE,
  architectureEventType,
  type ArchitectureFacts,
  type EventEnvelope,
} from "@gitamesh/protocol";
import { GitameshClient } from "../../../packages/sdk-typescript/src/index.js";
import { buildServer } from "../src/server.js";
import { mintToken } from "../src/auth.js";
import { project } from "../src/architecture/adapter.js";

describe("Phase 5: architecture events, provenance, replay safety, and SDK integration", () => {
  it("streams and replays versioned architecture events on existing GitaMesh infra with full attempt lineage", async () => {
    const storage = createInMemorySqliteStorage();
    let rev = "1".repeat(40);
    let currentFacts: ArchitectureFacts = {
      analyzer: "archify/3.3.5",
      configDigest: "2".repeat(64),
      evidenceDigest: "3".repeat(64),
      files: { "src/core.ts": "core", "src/api.ts": "api" },
      edges: [{ from: "api", to: "core" }],
      findings: [{
        id: "ARC-0001",
        code: "coupling/cycle",
        severity: "warning",
        paths: ["src/api.ts"],
        components: ["api"],
        evidenceDigest: "4".repeat(64),
      }],
    };

    const built = buildServer({
      storage,
      logger: false,
      architecture: {
        provider: {
          schema: ARCHITECTURE,
          revision: () => rev,
          changes: () => ["src/api.ts"],
          analyze: async () => currentFacts,
        },
        allowedRepos: ["repo-alpha"],
      },
    });

    storage.saveRepository({
      repository_id: "repo-alpha",
      namespace_id: "default",
      display_name: "alpha",
      git_common_dir: "/alpha/.git",
      default_branch: "main",
      created_at: storage.now(),
      metadata: {},
    });
    for (const id of ["author-1", "verifier-2", "verifier-3"]) {
      storage.saveAgent({
        agent_id: id,
        namespace_id: "default",
        display_name: id,
        runtime: "custom",
        version: "1",
        capabilities: [],
        status: "registered",
        last_heartbeat_at: null,
        metadata: {},
      });
    }

    const adminToken = mintToken(storage, ["admin"]).rawToken;
    const streamedEvents: EventEnvelope[] = [];
    const unsubscribe = built.broadcaster.subscribe(
      {
        repositoryId: "repo-alpha",
        send: (batch) => streamedEvents.push(...batch),
      },
      0,
    );

    const injectFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const target = new URL(typeof input === "string" ? input : input.toString());
      const res = await built.app.inject({
        method: (init?.method ?? "GET") as "GET" | "POST",
        url: `${target.pathname}${target.search}`,
        headers: init?.headers as Record<string, string>,
        payload: init?.body as string | undefined,
      });
      return new Response(res.body, {
        status: res.statusCode,
        headers: { "content-type": String(res.headers["content-type"] ?? "") },
      });
    }) as typeof fetch;

    try {
      const sdk = new GitameshClient({ baseUrl: "http://daemon.test", token: adminToken, fetchImpl: injectFetch });

      // 1. Initial analysis via SDK.
      const a1 = await sdk.architectureWrite<{
        snapshot: { artifactDigest: string; attemptId: string; taskId: string };
      }>("analyze", {
        repo: "alpha",
        agentId: "author-1",
        workspaceSessionId: "ws-author",
      });
      const snap1 = a1.result.snapshot;

      // 2. Propose remediation (held awaiting_approval).
      const prop = await sdk.architectureWrite<{
        proposal: { contractDigest: string };
        taskId: string;
      }>("propose", {
        repo: "alpha",
        findingId: "ARC-0001",
        snapshot: snap1.artifactDigest,
        agentId: "author-1",
        workspaceSessionId: "ws-author",
      });
      expect(storage.getTask(prop.result.taskId)?.status).toBe("awaiting_approval");

      // 3. Finding evidence updates on next commit -> emits finding.updated.
      rev = "5".repeat(40);
      currentFacts = {
        ...currentFacts,
        evidenceDigest: "6".repeat(64),
        findings: [{
          ...currentFacts.findings[0]!,
          evidenceDigest: "7".repeat(64),
        }],
      };
      const a2 = await sdk.architectureWrite<{
        snapshot: { artifactDigest: string; attemptId: string; inputSnapshot: string | null };
      }>("analyze", {
        repo: "alpha",
        agentId: "author-1",
        workspaceSessionId: "ws-author",
      });
      expect(a2.result.snapshot.inputSnapshot).toBe(snap1.artifactDigest);

      // 4. Independent verification after remediation removes finding -> emits finding.resolved + verification.completed.
      rev = "8".repeat(40);
      currentFacts = { ...currentFacts, evidenceDigest: "9".repeat(64), findings: [] };
      const v1 = await sdk.architectureWrite<{
        snapshot: { artifactDigest: string; attemptId: string; parentAttemptId: string | null };
        receipt: { resolvedFindingIds: string[]; parentAttemptId: string | null; verdict: string };
      }>("verify", {
        repo: "alpha",
        agentId: "verifier-2",
        workspaceSessionId: "ws-verify",
      });
      expect(v1.result.snapshot.parentAttemptId).toBe(a2.result.snapshot.attemptId);
      expect(v1.result.receipt.resolvedFindingIds).toEqual(["ARC-0001"]);
      expect(v1.result.receipt.verdict).toBe("verified");

      // 5. Regression reintroduces finding -> independent verification emits finding.reopened.
      rev = "a".repeat(40);
      currentFacts = {
        ...currentFacts,
        evidenceDigest: "b".repeat(64),
        findings: [{
          id: "ARC-0001",
          code: "coupling/cycle",
          severity: "warning",
          paths: ["src/api.ts"],
          components: ["api"],
          evidenceDigest: "c".repeat(64),
        }],
      };
      const v2 = await sdk.architectureWrite<{
        receipt: { reopenedFindingIds: string[] };
      }>("verify", {
        repo: "alpha",
        agentId: "verifier-2",
        workspaceSessionId: "ws-reverify",
      });
      expect(v2.result.receipt.reopenedFindingIds).toEqual(["ARC-0001"]);

      // 6. Verify cursor-based GET /v1/events matches streamed events and replays idempotently.
      const res = await built.app.inject({
        method: "GET",
        url: "/v1/events?repositoryId=repo-alpha&since=0&limit=500",
        headers: { authorization: `Bearer ${adminToken}` },
      });
      expect(res.statusCode).toBe(200);
      const fetched = (res.json() as { events: EventEnvelope[] }).events;

      const types = new Set(fetched.map((e) => e.event_type));
      for (const expected of [
        "analysis.requested",
        "analysis.started",
        "snapshot.created",
        "finding.detected",
        "finding.updated",
        "remediation.proposed",
        "finding.resolved",
        "finding.reopened",
        "verification.completed",
      ] as const) {
        expect(types.has(architectureEventType(expected))).toBe(true);
      }

      // Every architecture event carries real repository_id and monotonic repository_sequence.
      const archEvents = fetched.filter((e) => e.event_type.startsWith("architecture."));
      expect(archEvents.length).toBeGreaterThanOrEqual(9);
      for (let i = 1; i < archEvents.length; i += 1) {
        expect(archEvents[i]!.repository_id).toBe("repo-alpha");
        expect(archEvents[i]!.repository_sequence).toBeGreaterThan(archEvents[i - 1]!.repository_sequence);
      }

      // Broadcaster delivered the same architecture events live.
      const streamedTypes = new Set(streamedEvents.map((e) => e.event_type));
      expect(streamedTypes.has(architectureEventType("verification.completed"))).toBe(true);

      // Replay (including duplicated delivery) yields exact identical projection.
      const projectedOnce = project(fetched);
      const projectedTwice = project([...fetched, ...fetched]);
      expect(projectedTwice).toEqual(projectedOnce);
      expect(projectedOnce.reopened).toEqual(["ARC-0001"]);
      expect(projectedOnce.lifecycle["ARC-0001"]).toBe("REOPENED");

      // Provenance lookup resolves parentAttempt chain via SDK read.
      const lineage = await sdk.architectureRead<{
        parentAttempt: { attempt_id: string; agent_id: string } | null;
        attempt: { attempt_id: string; agent_id: string };
      }>("lineage", { repo: "alpha", snapshot: v1.result.snapshot.artifactDigest });
      expect(lineage.result.attempt.agent_id).toBe("verifier-2");
      expect(lineage.result.parentAttempt?.attempt_id).toBe(a2.result.snapshot.attemptId);

      // Same-revision independent verification keeps distinct attempt lineage even when content digest matches.
      const vSame = await sdk.architectureWrite<{
        snapshot: { artifactDigest: string; attemptId: string; parentAttemptId: string | null };
      }>("verify", {
        repo: "alpha",
        agentId: "verifier-3",
        workspaceSessionId: "ws-verify-same",
      });
      const sameLineage = await sdk.architectureRead<{
        parentAttempt: { attempt_id: string } | null;
        attempt: { attempt_id: string };
      }>("lineage", { repo: "alpha", attemptId: vSame.result.snapshot.attemptId });
      expect(sameLineage.result.attempt.attempt_id).toBe(vSame.result.snapshot.attemptId);
      expect(sameLineage.result.parentAttempt?.attempt_id).toBe(vSame.result.snapshot.parentAttemptId);
    } finally {
      unsubscribe();
      await built.app.close();
      storage.close();
    }
  }, 20_000);
});
