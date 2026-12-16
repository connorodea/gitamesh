import { AsyncLocalStorage } from "node:async_hooks";
import type {
  AgentTrace,
  SpanKind,
  SpanMetric,
  TokenUsage,
  TraceSpan,
} from "@gitamesh/protocol";
import type { GitameshClient } from "./client.js";

export interface GitameshTracerOptions {
  client: GitameshClient;
  namespaceId?: string;
  repositoryId?: string | null;
  agentId?: string | null;
  runtime?: string | null;
  tracerType?: string;
}

export interface ActiveSpanContext {
  traceId: string;
  spanId: string | null;
  addGroundTruth: (gt: string) => Promise<void>;
  addContext: (chunks: string[]) => Promise<void>;
  addMetric: (metric: Omit<SpanMetric, "evaluated_at"> & { evaluated_at?: string }) => Promise<void>;
}

interface InternalTraceState {
  trace: AgentTrace;
  currentSpan: TraceSpan | null;
}

const traceStorage = new AsyncLocalStorage<InternalTraceState>();

/**
 * Catalyst-style `Tracer` with automatic async-context span parenting:
 *
 * ```ts
 * const tracer = new GitameshTracer({ client, agentId: "agent_1", tracerType: "agentic" });
 * await tracer.withTrace("solve-issue", { input: prompt }, async () => {
 *   const docs = await tracer.traceTool("search_codebase", { query }, () => search(query));
 *   return tracer.traceLlm("synthesize", { model: "claude-opus", prompt }, () => callLlm(docs));
 * });
 * ```
 */
export class GitameshTracer {
  constructor(private readonly opts: GitameshTracerOptions) {}

  currentSpan(): ActiveSpanContext | undefined {
    const state = traceStorage.getStore();
    if (!state) return undefined;
    const { trace, currentSpan } = state;
    return {
      traceId: trace.trace_id,
      spanId: currentSpan?.span_id ?? null,
      addGroundTruth: async (gt: string) => {
        if (currentSpan) {
          await this.opts.client.updateSpan(trace.trace_id, currentSpan.span_id, {
            ground_truth: gt,
          });
        } else {
          await this.opts.client.updateTrace(trace.trace_id, { ground_truth: gt });
        }
      },
      addContext: async (chunks: string[]) => {
        if (currentSpan) {
          await this.opts.client.updateSpan(trace.trace_id, currentSpan.span_id, {
            context: chunks,
          });
        } else {
          await this.opts.client.updateTrace(trace.trace_id, { context: chunks });
        }
      },
      addMetric: async (metric) => {
        const fullMetric: SpanMetric = {
          ...metric,
          reasoning: metric.reasoning ?? "",
          evaluated_at: metric.evaluated_at ?? new Date().toISOString(),
        };
        if (currentSpan) {
          await this.opts.client.updateSpan(trace.trace_id, currentSpan.span_id, {
            metrics: [fullMetric],
          });
        } else {
          await this.opts.client.updateTrace(trace.trace_id, { metrics: [fullMetric] });
        }
      },
    };
  }

  async withTrace<T>(
    name: string,
    meta: {
      input?: string;
      taskId?: string;
      workflowId?: string;
      groundTruth?: string;
      context?: string[];
      metadata?: Record<string, unknown>;
    },
    fn: (trace: AgentTrace) => Promise<T>,
  ): Promise<{ result: T; traceId: string }> {
    const { trace } = await this.opts.client.startTrace({
      namespace_id: this.opts.namespaceId ?? "default",
      repository_id: this.opts.repositoryId ?? null,
      agent_id: this.opts.agentId ?? null,
      runtime: this.opts.runtime ?? null,
      tracer_type: this.opts.tracerType ?? "agentic",
      name,
      input: meta.input ?? null,
      task_id: meta.taskId ?? null,
      workflow_id: meta.workflowId ?? null,
      ground_truth: meta.groundTruth ?? null,
      context: meta.context ?? [],
      metadata: meta.metadata ?? {},
    });

    return traceStorage.run({ trace, currentSpan: null }, async () => {
      try {
        const result = await fn(trace);
        const outStr = typeof result === "string" ? result : JSON.stringify(result);
        await this.opts.client.updateTrace(trace.trace_id, {
          status: "completed",
          output: outStr,
        });
        return { result, traceId: trace.trace_id };
      } catch (err) {
        await this.opts.client.updateTrace(trace.trace_id, {
          status: "failed",
          error: err instanceof Error ? err.message : String(err),
        });
        throw err;
      }
    });
  }

  async withSpan<T>(
    spanKind: SpanKind,
    name: string,
    meta: {
      input?: string;
      model?: string;
      provider?: string;
      peerAgentId?: string;
      tokenUsage?: TokenUsage;
      costUsd?: number;
      attributes?: Record<string, unknown>;
    },
    fn: (span: TraceSpan) => Promise<T>,
  ): Promise<T> {
    const parentState = traceStorage.getStore();
    if (!parentState) {
      throw new Error(`GitameshTracer.withSpan("${name}") called outside an active withTrace() context.`);
    }
    const { span } = await this.opts.client.recordSpan(parentState.trace.trace_id, {
      parent_span_id: parentState.currentSpan?.span_id ?? null,
      agent_id: this.opts.agentId ?? parentState.trace.agent_id,
      peer_agent_id: meta.peerAgentId ?? null,
      span_kind: spanKind,
      name,
      status: "running",
      model: meta.model ?? null,
      provider: meta.provider ?? null,
      token_usage: meta.tokenUsage,
      cost_usd: meta.costUsd ?? 0,
      input: meta.input ?? null,
      attributes: meta.attributes ?? {},
    });

    return traceStorage.run(
      { trace: parentState.trace, currentSpan: span },
      async () => {
        try {
          const result = await fn(span);
          const outStr = typeof result === "string" ? result : JSON.stringify(result);
          await this.opts.client.updateSpan(parentState.trace.trace_id, span.span_id, {
            status: "ok",
            output: outStr,
          });
          return result;
        } catch (err) {
          await this.opts.client.updateSpan(parentState.trace.trace_id, span.span_id, {
            status: "error",
            error: err instanceof Error ? err.message : String(err),
          });
          throw err;
        }
      },
    );
  }

  traceLlm<T>(
    name: string,
    meta: { input?: string; model?: string; provider?: string; costUsd?: number; attributes?: Record<string, unknown> },
    fn: (span: TraceSpan) => Promise<T>,
  ): Promise<T> {
    return this.withSpan("llm", name, meta, fn);
  }

  traceTool<T>(
    name: string,
    meta: { input?: string; attributes?: Record<string, unknown> },
    fn: (span: TraceSpan) => Promise<T>,
  ): Promise<T> {
    return this.withSpan("tool", name, meta, fn);
  }

  traceAgent<T>(
    name: string,
    meta: { input?: string; peerAgentId?: string; attributes?: Record<string, unknown> },
    fn: (span: TraceSpan) => Promise<T>,
  ): Promise<T> {
    return this.withSpan("agent", name, meta, fn);
  }
}
