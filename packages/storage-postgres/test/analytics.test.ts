import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { GraphAnalyticsEngine } from "@gitamesh/core";
import {
  createEmbeddedPostgresStorageForTests,
  PostgresStorageAdapter,
} from "../src/index.js";

const openAdapters: PostgresStorageAdapter[] = [];
function freshStorage(): PostgresStorageAdapter {
  const storage = createEmbeddedPostgresStorageForTests();
  openAdapters.push(storage);
  return storage;
}

beforeAll(() => {
  createEmbeddedPostgresStorageForTests().close();
}, 60_000);

afterEach(() => {
  while (openAdapters.length > 0) {
    openAdapters.pop()!.close();
  }
});

describe("PostgresStorageAdapter: Property-Graph Projection & Redaction", () => {
  it("projects, deduplicates on crash-replay, isolates repositories, and preserves redaction across rebuilds", () => {
    const storage = freshStorage();
    const analytics = new GraphAnalyticsEngine(storage);

    analytics.ingestMessages([
      {
        source_ref: "pg:conv:1",
        from: "agent_pg_1",
        to: "agent_pg_2",
        repository_id: "repo_pg_a",
        conversation_id: "conv_pg_1",
        body: "Postgres graph edge 1",
        created_at: "2026-11-09T12:00:00.000Z",
      },
      {
        source_ref: "pg:conv:2",
        from: "agent_pg_1",
        to: "agent_pg_3",
        repository_id: "repo_pg_b",
        body: "Other repo secret",
        created_at: "2026-11-09T12:01:00.000Z",
      },
    ]);

    // Replay same ingestion -> 0 new records
    expect(
      analytics.ingestMessages([
        {
          source_ref: "pg:conv:1",
          from: "agent_pg_1",
          to: "agent_pg_2",
          repository_id: "repo_pg_a",
          body: "Postgres graph edge 1",
        },
      ]).ingested_count,
    ).toBe(0);

    const graphA = analytics.queryGraph({
      repositoryId: "repo_pg_a",
      rootNodeId: "Agent:default:agent_pg_1",
      maxDepth: 4,
    });
    expect(graphA.edges.every((e) => e.repository_id === "repo_pg_a")).toBe(true);
    expect(graphA.nodes.some((n) => n.repository_id === "repo_pg_b")).toBe(false);

    const msgA = storage.listMessages({ repositoryId: "repo_pg_a" })[0]!;
    expect(analytics.redactMessage(msgA.message_id, "gdpr")).toBe(true);
    analytics.rebuildGraph();
    expect(analytics.queryGraph({ repositoryId: "repo_pg_a" }).nodes.some((n) => n.source_id === msgA.message_id)).toBe(false);
  });
});
