import { describe, expect, it } from "vitest";
import {
  CatalystEngine,
  exportTraceToOtlpJson,
  importOtlpJsonTraces,
} from "../src/index.js";
import { MemoryStorageAdapter } from "./support/memory-storage-adapter.js";

describe("OpenTelemetry OTLP/JSON export & import interoperability", () => {
  it("exports Catalyst traces with W3C hex IDs and gen_ai.* attributes and round-trips idempotently into a fresh store", () => {
    const srcStorage = new MemoryStorageAdapter();
    const srcCatalyst = new CatalystEngine(srcStorage);

    const tr = srcCatalyst.startTrace({
      namespaceId: "ns_otlp",
      repositoryId: "repo_otlp",
      agentId: "agent_1",
      taskId: "task_1",
      runtime: "claude-code",
      name: "otlp-roundtrip",
      input: "Summarize engine.ts",
      groundTruth: "engine.ts implements lease fencing.",
      context: ["engine.ts implements lease fencing and claim locks."],
    });
    const rootSpan = srcCatalyst.recordSpan(tr.trace_id, {
      namespaceId: "ns_otlp",
      spanKind: "agent",
      name: "planner",
      input: "Summarize engine.ts",
      output: "engine.ts implements lease fencing.",
      durationMs: 40,
    });
    srcCatalyst.recordSpan(tr.trace_id, {
      namespaceId: "ns_otlp",
      parentSpanId: rootSpan.span_id,
      spanKind: "llm",
      name: "claude-3-7-sonnet",
      provider: "anthropic",
      model: "claude-3-7-sonnet",
      tokenUsage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 },
      costUsd: 0.0025,
      input: "Summarize engine.ts",
      output: "engine.ts implements lease fencing.",
      durationMs: 25,
      attributes: { temperature: 0.1 },
    });
    srcCatalyst.updateTrace(tr.trace_id, {
      namespaceId: "ns_otlp",
      status: "completed",
      output: "engine.ts implements lease fencing.",
      totalCostUsd: 0.0025,
    });

    const otlp = exportTraceToOtlpJson(srcStorage, tr.trace_id, { namespaceId: "ns_otlp" });
    expect(otlp.resourceSpans).toHaveLength(1);
    const spans = otlp.resourceSpans[0]!.scopeSpans[0]!.spans;
    expect(spans).toHaveLength(3); // synthetic trace_root + 2 real spans
    expect(spans[0]!.traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(spans[2]!.spanId).toMatch(/^[0-9a-f]{16}$/);

    // Import into a brand-new storage instance
    const dstStorage = new MemoryStorageAdapter();
    const imported1 = importOtlpJsonTraces(dstStorage, otlp);
    expect(imported1.imported_trace_count).toBe(1);
    expect(imported1.imported_span_count).toBe(2);
    expect(imported1.skipped_duplicate_traces).toBe(0);

    const srcSummary = srcCatalyst.getTraceWithAnalytics(tr.trace_id, "ns_otlp").analytics.summary;
    const dstTrace = imported1.traces[0]!;
    expect(dstTrace.namespace_id).toBe("ns_otlp");
    expect(dstTrace.repository_id).toBe("repo_otlp");
    expect(dstTrace.token_usage).toEqual(srcSummary.token_usage);
    expect(dstTrace.total_cost_usd).toBe(0.0025);

    const dstSpans = dstStorage.listSpansForTrace(dstTrace.trace_id);
    expect(dstSpans).toHaveLength(2);
    const llmSpan = dstSpans.find((s) => s.span_kind === "llm")!;
    const agentSpan = dstSpans.find((s) => s.span_kind === "agent")!;
    expect(llmSpan.parent_span_id).toBe(agentSpan.span_id);
    expect(llmSpan.token_usage).toEqual({
      prompt_tokens: 120,
      completion_tokens: 30,
      total_tokens: 150,
    });
    expect(llmSpan.provider).toBe("anthropic");
    expect(llmSpan.model).toBe("claude-3-7-sonnet");
    expect(llmSpan.attributes.temperature).toBe(0.1);

    // Re-importing the exact same OTLP payload is a safe no-op!
    const imported2 = importOtlpJsonTraces(dstStorage, otlp);
    expect(imported2.imported_trace_count).toBe(0);
    expect(imported2.skipped_duplicate_traces).toBe(1);
  });

  it("imports external third-party OpenTelemetry / OpenInference gen_ai.* payloads without synthetic trace_root", () => {
    const storage = new MemoryStorageAdapter();
    const externalPayload = {
      resourceSpans: [
        {
          resource: {
            attributes: [{ key: "service.name", value: { stringValue: "langgraph-worker" } }],
          },
          scopeSpans: [
            {
              spans: [
                {
                  traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
                  spanId: "00f067aa0ba902b7",
                  name: "chat.completions",
                  kind: 3,
                  startTimeUnixNano: "1700000000000000000",
                  endTimeUnixNano: "1700000000250000000",
                  attributes: [
                    { key: "gen_ai.system", value: { stringValue: "openai" } },
                    { key: "gen_ai.request.model", value: { stringValue: "gpt-4o" } },
                    { key: "gen_ai.usage.input_tokens", value: { intValue: "80" } },
                    { key: "gen_ai.usage.output_tokens", value: { intValue: "20" } },
                    { key: "input.value", value: { stringValue: "Hello" } },
                    { key: "output.value", value: { stringValue: "World" } },
                  ],
                  status: { code: 1 },
                },
              ],
            },
          ],
        },
      ],
    };

    const res = importOtlpJsonTraces(storage, externalPayload, {
      namespaceId: "ns_ext",
      repositoryId: "repo_ext",
    });
    expect(res.imported_trace_count).toBe(1);
    expect(res.traces[0]).toMatchObject({
      namespace_id: "ns_ext",
      repository_id: "repo_ext",
      runtime: "langgraph-worker",
      duration_ms: 250,
      token_usage: { prompt_tokens: 80, completion_tokens: 20, total_tokens: 100 },
    });
    expect(res.spans[0]).toMatchObject({
      span_kind: "llm",
      provider: "openai",
      model: "gpt-4o",
      input: "Hello",
      output: "World",
    });
  });
});
