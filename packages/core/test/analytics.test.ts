import { describe, expect, it } from "vitest";
import { CatalystEngine, CoordinationEngine, GraphAnalyticsEngine } from "../src/index.js";
import { MemoryStorageAdapter } from "./support/memory-storage-adapter.js";
import { buildAgent, buildTask } from "./support/fixtures.js";

describe("GraphAnalyticsEngine (docs/conversation-analytics-proposal.md acceptance suite)", () => {
  it("idempotently ingests transcripts by source_ref without inflating counts or metrics", () => {
    const storage = new MemoryStorageAdapter();
    const analytics = new GraphAnalyticsEngine(storage);

    const batch = [
      {
        source_ref: "transcript:claude:001",
        from: "agent_a",
        to: "agent_b",
        repository_id: "repo_1",
        task_id: "task_1",
        conversation_id: "conv_1",
        body: "Please review auth.ts",
        created_at: "2026-11-09T10:00:00.000Z",
      },
      {
        source_ref: "transcript:claude:002",
        from: "agent_b",
        to: "agent_a",
        repository_id: "repo_1",
        task_id: "task_1",
        conversation_id: "conv_1",
        body: "LGTM",
        created_at: "2026-11-09T10:01:00.000Z",
      },
    ];

    const first = analytics.ingestMessages(batch);
    expect(first.ingested_count).toBe(2);
    expect(first.skipped_duplicate_count).toBe(0);

    const summaryBefore = analytics.computeSummary({ repositoryId: "repo_1" });
    expect(summaryBefore.coverage.total_messages_evaluated).toBe(2);
    expect(summaryBefore.coverage.imported_messages).toBe(2);

    // Re-importing the exact same source_refs must not increase counts or change metrics
    const second = analytics.ingestMessages(batch);
    expect(second.ingested_count).toBe(0);
    expect(second.skipped_duplicate_count).toBe(2);

    const summaryAfter = analytics.computeSummary({ repositoryId: "repo_1" });
    expect(summaryAfter.coverage).toEqual(summaryBefore.coverage);
    expect(summaryAfter.directed_interactions).toEqual(summaryBefore.directed_interactions);
  });

  it("computes exact counts, directed weights, ack quantiles, explicit reply latency, and measured token/cost", () => {
    const storage = new MemoryStorageAdapter();
    const engine = new CoordinationEngine(storage);
    const catalyst = new CatalystEngine(storage);
    const analytics = new GraphAnalyticsEngine(storage);

    storage.saveRepository({
      repository_id: "repo_1",
      namespace_id: "ns_1",
      display_name: "Repo 1",
      git_common_dir: "/tmp/r1/.git",
      default_branch: "main",
      created_at: "2026-11-09T09:00:00.000Z",
      metadata: {},
    });
    for (const id of ["agent_a", "agent_b", "agent_c"]) {
      storage.saveAgent(buildAgent({ agent_id: id, namespace_id: "ns_1", status: "online" }));
    }

    const t1 = buildTask({
      task_id: "task_1",
      repository_id: "repo_1",
      created_at: "2026-11-09T10:00:00.000Z",
      updated_at: "2026-11-09T10:00:00.000Z",
    });
    const t2 = buildTask({
      task_id: "task_2",
      repository_id: "repo_1",
      dependencies: ["task_1"],
      created_at: "2026-11-09T10:00:00.000Z",
      updated_at: "2026-11-09T10:00:00.000Z",
    });
    storage.saveTask(t1);
    storage.saveTask(t2);

    // Complete task_1 after 1 retry (2 attempts total)
    const c1 = engine.claimTask({ taskId: "task_1", agentId: "agent_a", workspaceSessionId: "ws_a", requiredResources: [] });
    engine.failAttempt({ attemptId: c1.attempt.attempt_id, fencingToken: c1.fencingToken, error: "transient" });
    const c2 = engine.claimTask({ taskId: "task_1", agentId: "agent_a", workspaceSessionId: "ws_a", requiredResources: [] });
    engine.completeAttempt({ attemptId: c2.attempt.attempt_id, fencingToken: c2.fencingToken, result: { ok: true } });

    // Record measured trace only on task_1; task_2 remains unmeasured
    const tr = catalyst.startTrace({
      namespaceId: "ns_1",
      repositoryId: "repo_1",
      taskId: "task_1",
      agentId: "agent_a",
      name: "exec-t1",
    });
    catalyst.updateTrace(tr.trace_id, {
      status: "completed",
      tokenUsage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
      totalCostUsd: 0.015,
    });

    // Messages: m1 (acked in 1000ms), m2 (explicit reply to m1 after 3000ms, unacked!), m3 (adjacent, NO reply_to_id, acked in 5000ms)
    storage.appendMessage({
      message_id: "m1",
      from: "agent_a",
      to: "agent_b",
      repository_id: "repo_1",
      task_id: "task_1",
      body: "ping",
      created_at: "2026-11-09T10:00:00.000Z",
      acked_by: [],
    });
    storage.ackMessage("m1", "agent_b", "2026-11-09T10:00:01.000Z");

    storage.appendMessage({
      message_id: "m2",
      from: "agent_b",
      to: "agent_a",
      repository_id: "repo_1",
      task_id: "task_1",
      reply_to_id: "m1",
      body: "pong",
      created_at: "2026-11-09T10:00:03.000Z",
      acked_by: [],
    });

    storage.appendMessage({
      message_id: "m3",
      from: "agent_b",
      to: "agent_c",
      repository_id: "repo_1",
      task_id: "task_2",
      body: "adjacent non-reply",
      created_at: "2026-11-09T10:00:04.000Z",
      acked_by: [],
    });
    storage.ackMessage("m3", "agent_c", "2026-11-09T10:00:09.000Z");

    const report = analytics.computeSummary({ repositoryId: "repo_1" });
    expect(report.coverage.total_messages_evaluated).toBe(3);
    expect(report.ack_latency).toMatchObject({
      sample_count: 2,
      median_ms: 3_000,
      p95_ms: 4_800,
      missing_ack_count: 1,
    });
    // Only m2 had explicit reply_to_id -> sample_count MUST be 1 (3000ms), never inferred for m3!
    expect(report.reply_latency).toEqual({
      sample_count: 1,
      median_ms: 3_000,
      p95_ms: 3_000,
    });
    expect(report.task_outcomes).toMatchObject({
      total_tasks: 2,
      completed_tasks: 1,
      total_attempts: 2,
      retry_attempts: 1,
    });
    expect(report.token_cost_attribution).toEqual({
      measured_trace_count: 1,
      tasks_missing_measurements: 1,
      prompt_tokens: 100,
      completion_tokens: 50,
      total_tokens: 150,
      total_cost_usd: 0.015,
    });
  });

  it("computes Brandes betweenness bottlenecks, communities, temporal loops (rejecting reversed timestamps), and disconnected components", () => {
    const storage = new MemoryStorageAdapter();
    const analytics = new GraphAnalyticsEngine(storage);

    // Directed path A -> B -> C, temporal loop A -> B -> A on task_loop, reversed timestamp pair on task_rev, and disconnected D -> E
    storage.saveTask(buildTask({ task_id: "task_loop", repository_id: "repo_1", created_at: "2026-11-09T10:00:00.000Z", updated_at: "2026-11-09T10:00:00.000Z" }));
    storage.saveTask(buildTask({ task_id: "task_rev", repository_id: "repo_1", created_at: "2026-11-09T10:00:00.000Z", updated_at: "2026-11-09T10:00:00.000Z" }));

    // A -> B (m1 at 10:00:10), B -> A reply (m2 at 10:00:25 => 15,000ms loop), B -> C (m3 at 10:00:30, unacked on C)
    storage.appendMessage({
      message_id: "m1",
      from: "agent_a",
      to: "agent_b",
      repository_id: "repo_1",
      task_id: "task_loop",
      body: "handoff to B",
      created_at: "2026-11-09T10:00:10.000Z",
      acked_by: [],
    });
    // Leave m1 unacked on agent_b so agent_b has both positive betweenness AND missing ack!
    storage.appendMessage({
      message_id: "m2",
      from: "agent_b",
      to: "agent_a",
      repository_id: "repo_1",
      task_id: "task_loop",
      reply_to_id: "m1",
      body: "back to A",
      created_at: "2026-11-09T10:00:25.000Z",
      acked_by: [],
    });
    storage.ackMessage("m2", "agent_a", "2026-11-09T10:00:26.000Z");

    storage.appendMessage({
      message_id: "m3",
      from: "agent_b",
      to: "agent_c",
      repository_id: "repo_1",
      task_id: "task_loop",
      body: "forward to C",
      created_at: "2026-11-09T10:00:30.000Z",
      acked_by: [],
    });
    storage.ackMessage("m3", "agent_c", "2026-11-09T10:00:31.000Z");

    // Reversed timestamp pair: rev2 claims reply_to_id=rev1, but rev2.created_at < rev1.created_at!
    storage.appendMessage({
      message_id: "rev1",
      from: "agent_d",
      to: "agent_e",
      repository_id: "repo_1",
      task_id: "task_rev",
      body: "later timestamp",
      created_at: "2026-11-09T10:05:00.000Z",
      acked_by: [],
    });
    storage.appendMessage({
      message_id: "rev2",
      from: "agent_e",
      to: "agent_d",
      repository_id: "repo_1",
      task_id: "task_rev",
      reply_to_id: "rev1",
      body: "clock skew earlier timestamp",
      created_at: "2026-11-09T10:04:00.000Z",
      acked_by: [],
    });

    // Disconnected component: agent_d -> agent_e
    storage.appendMessage({
      message_id: "disc1",
      from: "agent_d",
      to: "agent_e",
      repository_id: "repo_1",
      task_id: null,
      body: "isolated pair",
      created_at: "2026-11-09T10:01:00.000Z",
      acked_by: [],
    });

    const patterns = analytics.analyzePatterns({ repositoryId: "repo_1" });
    // agent_b sits on shortest path agent_a -> agent_b -> agent_c and has 1 missing ack => empirical bottleneck!
    const bNode = patterns.bottlenecks.agents.find((a) => a.agent_id === "agent_b")!;
    expect(bNode.betweenness_centrality).toBeGreaterThan(0);
    expect(bNode.is_empirical_bottleneck).toBe(true);

    // Disconnected component D-E forms its own community separate from A-B-C
    expect(patterns.communities.groups.length).toBeGreaterThanOrEqual(2);
    const deComm = patterns.communities.groups.find((g) => g.members.includes("agent_d"))!;
    expect(deComm.members).toEqual(["agent_d", "agent_e"]);

    // Valid temporal loop A->B->A captured; reversed pair rejected!
    expect(patterns.temporal_handoff_loops.rejected_reversed_timestamp_pairs).toBe(1);
    expect(patterns.temporal_handoff_loops.loops).toEqual([
      expect.objectContaining({
        task_id: "task_loop",
        agent_a: "agent_a",
        agent_b: "agent_b",
        turnaround_ms: 15_000,
      }),
    ]);
  });

  it("recovers cleanly from crash-before-checkpoint without duplicating nodes/edges, and enforces repository boundary + redaction tombstones across rebuilds", () => {
    const storage = new MemoryStorageAdapter();
    const analytics = new GraphAnalyticsEngine(storage);

    // Shared agent participates in BOTH repo_public and repo_secret
    storage.saveAgent(buildAgent({ agent_id: "agent_shared", namespace_id: "default" }));
    storage.saveAgent(buildAgent({ agent_id: "agent_peer", namespace_id: "default" }));
    storage.saveTask(buildTask({ task_id: "task_pub", repository_id: "repo_public" }));
    storage.saveTask(buildTask({ task_id: "task_sec", repository_id: "repo_secret" }));

    storage.appendMessage({
      message_id: "msg_pub",
      from: "agent_shared",
      to: "agent_peer",
      repository_id: "repo_public",
      task_id: "task_pub",
      body: "public coordination",
      created_at: "2026-11-09T10:00:00.000Z",
      acked_by: [],
    });
    storage.appendMessage({
      message_id: "msg_sec",
      from: "agent_shared",
      to: "agent_peer",
      repository_id: "repo_secret",
      task_id: "task_sec",
      body: "TOP SECRET CONTENT",
      created_at: "2026-11-09T10:01:00.000Z",
      acked_by: [],
    });

    // Simulate crash AFTER writing graph nodes/edges but BEFORE checkpointing!
    expect(() =>
      analytics.syncProjection({
        beforeCheckpoint: () => {
          throw new Error("simulated projector crash before checkpoint");
        },
      }),
    ).toThrow(/simulated projector crash/);

    // Checkpoint was NOT saved yet, so freshness reports is_current: false
    expect(analytics.getFreshness().last_applied_cursor).toBe(0);

    // Replay projection after crash -> zero duplicate nodes or edges!
    analytics.syncProjection();
    const nodesAfterReplay = storage.listGraphNodes({ includeRedacted: true });
    const edgesAfterReplay = storage.listGraphEdges({ includeRedacted: true });

    // Full rebuild must produce the exact same node & edge sets
    analytics.rebuildGraph();
    expect(storage.listGraphNodes({ includeRedacted: true })).toEqual(nodesAfterReplay);
    expect(storage.listGraphEdges({ includeRedacted: true })).toEqual(edgesAfterReplay);

    // Strict repository boundary check: BFS from shared Agent node scoped to repo_public
    // MUST NEVER reach msg_sec or task_sec in repo_secret!
    const pubGraph = analytics.queryGraph({
      repositoryId: "repo_public",
      rootNodeId: "Agent:default:agent_shared",
      maxDepth: 5,
    });
    expect(pubGraph.nodes.some((n) => n.source_id === "msg_pub")).toBe(true);
    expect(pubGraph.nodes.some((n) => n.source_id === "msg_sec")).toBe(false);
    expect(pubGraph.nodes.some((n) => n.source_id === "task_sec")).toBe(false);
    expect(pubGraph.edges.every((e) => e.repository_id === "repo_public")).toBe(true);

    // Redaction tombstone check: redacting msg_pub removes it from graph queries AND survives rebuildGraph()!
    expect(analytics.redactMessage("msg_pub", "sensitive")).toBe(true);
    const afterRedact = analytics.queryGraph({ repositoryId: "repo_public" });
    expect(afterRedact.nodes.some((n) => n.source_id === "msg_pub")).toBe(false);

    analytics.rebuildGraph();
    const afterRebuild = analytics.queryGraph({ repositoryId: "repo_public" });
    expect(afterRebuild.nodes.some((n) => n.source_id === "msg_pub")).toBe(false);
    expect(storage.getMessage("msg_pub")?.body).toBe("[REDACTED]");
  });
});
