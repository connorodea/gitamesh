import { createHash } from "node:crypto";
import {
  SPAN_KINDS,
  type AgentTrace,
  type SpanKind,
  type SpanStatus,
  type TraceSpan,
  type TraceStatus,
} from "@gitamesh/protocol";
import { catalystNotFound, namespaceForbidden } from "./catalyst.js";
import type { StorageAdapter } from "./storage-adapter.js";

/**
 * OpenTelemetry OTLP/JSON Trace Export & Import Interoperability
 * (`ExportTraceServiceRequest` wire format + `gen_ai.*` semantic conventions).
 */

export interface OtlpAnyValue {
  stringValue?: string;
  intValue?: string | number;
  doubleValue?: number;
  boolValue?: boolean;
  arrayValue?: { values: OtlpAnyValue[] };
}

export interface OtlpKeyValue {
  key: string;
  value: OtlpAnyValue;
}

export interface OtlpSpanEvent {
  timeUnixNano: string;
  name: string;
  attributes?: OtlpKeyValue[];
}

export interface OtlpSpan {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind?: number;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  attributes?: OtlpKeyValue[];
  events?: OtlpSpanEvent[];
  status?: {
    code?: number;
    message?: string;
  };
}

export interface OtlpResourceSpans {
  resource?: {
    attributes?: OtlpKeyValue[];
  };
  scopeSpans: Array<{
    scope?: {
      name?: string;
      version?: string;
    };
    spans: OtlpSpan[];
  }>;
}

export interface OtlpExportTraceServiceRequest {
  resourceSpans: OtlpResourceSpans[];
}

export interface ImportOtlpResult {
  imported_trace_count: number;
  imported_span_count: number;
  skipped_duplicate_traces: number;
  traces: AgentTrace[];
  spans: TraceSpan[];
}

function toHexId(raw: string, hexChars: 16 | 32): string {
  const clean = raw.trim().toLowerCase();
  if (new RegExp(`^[0-9a-f]{${hexChars}}$`).test(clean) && !/^0+$/.test(clean)) {
    return clean;
  }
  return createHash("sha256").update(raw, "utf8").digest("hex").slice(0, hexChars);
}

function isoToUnixNano(iso: string | null | undefined, fallbackIso: string): string {
  const ms = Date.parse(iso ?? fallbackIso);
  const safeMs = Number.isFinite(ms) ? Math.max(0, Math.round(ms)) : Date.now();
  return (BigInt(safeMs) * 1_000_000n).toString();
}

function unixNanoToIso(nanoRaw: string | number | undefined, fallbackIso: string): { iso: string; ms: number } {
  if (nanoRaw === undefined || nanoRaw === "") {
    const fallbackMs = Date.parse(fallbackIso);
    return { iso: fallbackIso, ms: Number.isFinite(fallbackMs) ? fallbackMs : Date.now() };
  }
  try {
    const ns = BigInt(String(nanoRaw));
    const ms = Number(ns / 1_000_000n);
    if (!Number.isFinite(ms) || ms <= 0) {
      const fallbackMs = Date.parse(fallbackIso);
      return { iso: fallbackIso, ms: Number.isFinite(fallbackMs) ? fallbackMs : Date.now() };
    }
    return { iso: new Date(ms).toISOString(), ms };
  } catch {
    const fallbackMs = Date.parse(fallbackIso);
    return { iso: fallbackIso, ms: Number.isFinite(fallbackMs) ? fallbackMs : Date.now() };
  }
}

function kvStr(key: string, value: string | null | undefined): OtlpKeyValue | null {
  if (value === null || value === undefined) return null;
  return { key, value: { stringValue: value } };
}

function kvInt(key: string, value: number | null | undefined): OtlpKeyValue | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  return { key, value: { intValue: String(Math.round(value)) } };
}

function kvDouble(key: string, value: number | null | undefined): OtlpKeyValue | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  return { key, value: { doubleValue: value } };
}

function kvAny(key: string, val: unknown): OtlpKeyValue | null {
  if (val === null || val === undefined) return null;
  if (typeof val === "string") return { key, value: { stringValue: val } };
  if (typeof val === "boolean") return { key, value: { boolValue: val } };
  if (typeof val === "number") {
    return Number.isInteger(val)
      ? { key, value: { intValue: String(val) } }
      : { key, value: { doubleValue: val } };
  }
  if (Array.isArray(val)) {
    const values = val
      .map((item) => kvAny("_", item)?.value)
      .filter((v): v is OtlpAnyValue => v !== undefined);
    return { key, value: { arrayValue: { values } } };
  }
  return { key, value: { stringValue: JSON.stringify(val) } };
}

function unwrapOtlpValue(v: OtlpAnyValue | undefined): unknown {
  if (!v) return undefined;
  if (v.stringValue !== undefined) return v.stringValue;
  if (v.boolValue !== undefined) return v.boolValue;
  if (v.doubleValue !== undefined) return v.doubleValue;
  if (v.intValue !== undefined) {
    const n = Number(v.intValue);
    return Number.isFinite(n) ? n : v.intValue;
  }
  if (v.arrayValue?.values) {
    return v.arrayValue.values.map((item) => unwrapOtlpValue(item));
  }
  return undefined;
}

function attrsToMap(attrs: OtlpKeyValue[] | undefined): Map<string, unknown> {
  const m = new Map<string, unknown>();
  for (const attr of attrs ?? []) {
    m.set(attr.key, unwrapOtlpValue(attr.value));
  }
  return m;
}

function strAttr(m: Map<string, unknown>, ...keys: string[]): string | null {
  for (const k of keys) {
    const v = m.get(k);
    if (typeof v === "string" && v.length > 0) return v;
  }
  return null;
}

function numAttr(m: Map<string, unknown>, ...keys: string[]): number | null {
  for (const k of keys) {
    const v = m.get(k);
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) {
      return Number(v);
    }
  }
  return null;
}

export function exportTraceToOtlpJson(
  storage: StorageAdapter,
  traceId: string,
  options?: { namespaceId?: string },
): OtlpExportTraceServiceRequest {
  const trace = storage.getTrace(traceId);
  if (!trace) throw catalystNotFound("trace", traceId);
  if (options?.namespaceId && trace.namespace_id !== options.namespaceId) {
    throw namespaceForbidden("trace", traceId, options.namespaceId);
  }

  const spans = storage.listSpansForTrace(traceId);
  const otlpTraceId = toHexId(trace.trace_id, 32);
  const rootSpanHexId = toHexId(`root:${trace.trace_id}`, 16);

  const resourceAttrs = [
    kvStr("service.name", "gitamesh"),
    kvStr("gitamesh.trace_id", trace.trace_id),
    kvStr("gitamesh.namespace_id", trace.namespace_id),
    kvStr("gitamesh.repository_id", trace.repository_id),
    kvStr("gitamesh.workflow_id", trace.workflow_id),
    kvStr("gitamesh.task_id", trace.task_id),
    kvStr("gitamesh.attempt_id", trace.attempt_id),
    kvStr("gitamesh.agent_id", trace.agent_id),
    kvStr("gitamesh.runtime", trace.runtime),
    kvStr("gitamesh.tracer_type", trace.tracer_type),
  ].filter((x): x is OtlpKeyValue => x !== null);

  const spanIdMap = new Map<string, string>();
  for (const s of spans) {
    spanIdMap.set(s.span_id, toHexId(s.span_id, 16));
  }

  const rootEndIso = trace.ended_at ?? trace.started_at;
  const rootAttrs = [
    kvStr("gitamesh.span.role", "trace_root"),
    kvStr("gen_ai.operation.name", "agent_workflow"),
    kvStr("gen_ai.prompt", trace.input),
    kvStr("gen_ai.completion", trace.output),
    kvStr("gitamesh.ground_truth", trace.ground_truth),
    kvInt("gen_ai.usage.input_tokens", trace.token_usage.prompt_tokens),
    kvInt("gen_ai.usage.output_tokens", trace.token_usage.completion_tokens),
    kvInt("gen_ai.usage.total_tokens", trace.token_usage.total_tokens),
    kvDouble("gen_ai.usage.cost_usd", trace.total_cost_usd),
    trace.context.length > 0 ? kvAny("gitamesh.context", trace.context) : null,
  ].filter((x): x is OtlpKeyValue => x !== null);

  const rootOtlpSpan: OtlpSpan = {
    traceId: otlpTraceId,
    spanId: rootSpanHexId,
    name: trace.name,
    kind: 1,
    startTimeUnixNano: isoToUnixNano(trace.started_at, trace.started_at),
    endTimeUnixNano: isoToUnixNano(rootEndIso, trace.started_at),
    attributes: rootAttrs,
    events: trace.metrics.map((m) => ({
      timeUnixNano: isoToUnixNano(m.evaluated_at, trace.started_at),
      name: "catalyst.evaluation.metric",
      attributes: [
        kvStr("metric.name", m.name),
        kvDouble("metric.score", m.score),
        kvAny("metric.passed", m.passed),
        kvStr("metric.reasoning", m.reasoning),
      ].filter((x): x is OtlpKeyValue => x !== null),
    })),
    status:
      trace.status === "failed" || trace.status === "aborted"
        ? { code: 2, ...(trace.error ? { message: trace.error } : {}) }
        : trace.status === "completed"
          ? { code: 1 }
          : { code: 0 },
  };

  const childOtlpSpans: OtlpSpan[] = spans.map((s) => {
    const parentHex =
      s.parent_span_id && spanIdMap.has(s.parent_span_id)
        ? spanIdMap.get(s.parent_span_id)!
        : rootSpanHexId;
    const endIso = s.ended_at ?? s.started_at;
    const attrs: OtlpKeyValue[] = [
      kvStr("gitamesh.span.id", s.span_id),
      kvStr("gitamesh.span.kind", s.span_kind),
      kvStr("gen_ai.operation.name", s.span_kind),
      kvStr("gen_ai.system", s.provider),
      kvStr("gen_ai.request.model", s.model),
      kvInt("gen_ai.usage.input_tokens", s.token_usage.prompt_tokens),
      kvInt("gen_ai.usage.output_tokens", s.token_usage.completion_tokens),
      kvInt("gen_ai.usage.total_tokens", s.token_usage.total_tokens),
      kvDouble("gen_ai.usage.cost_usd", s.cost_usd),
      kvStr("gen_ai.prompt", s.input),
      kvStr("gen_ai.completion", s.output),
      kvStr("gitamesh.ground_truth", s.ground_truth),
      kvStr("gitamesh.agent.id", s.agent_id),
      kvStr("gitamesh.peer_agent.id", s.peer_agent_id),
      s.context.length > 0 ? kvAny("gitamesh.context", s.context) : null,
    ].filter((x): x is OtlpKeyValue => x !== null);

    for (const [k, v] of Object.entries(s.attributes)) {
      const converted = kvAny(`attr.${k}`, v);
      if (converted) attrs.push(converted);
    }

    return {
      traceId: otlpTraceId,
      spanId: spanIdMap.get(s.span_id)!,
      parentSpanId: parentHex,
      name: s.name,
      kind: s.span_kind === "llm" || s.span_kind === "network" ? 3 : 1,
      startTimeUnixNano: isoToUnixNano(s.started_at, trace.started_at),
      endTimeUnixNano: isoToUnixNano(endIso, s.started_at),
      attributes: attrs,
      events: s.metrics.map((m) => ({
        timeUnixNano: isoToUnixNano(m.evaluated_at, s.started_at),
        name: "catalyst.evaluation.metric",
        attributes: [
          kvStr("metric.name", m.name),
          kvDouble("metric.score", m.score),
          kvAny("metric.passed", m.passed),
          kvStr("metric.reasoning", m.reasoning),
        ].filter((x): x is OtlpKeyValue => x !== null),
      })),
      status:
        s.status === "error"
          ? { code: 2, ...(s.error ? { message: s.error } : {}) }
          : s.status === "ok"
            ? { code: 1 }
            : { code: 0 },
    };
  });

  return {
    resourceSpans: [
      {
        resource: { attributes: resourceAttrs },
        scopeSpans: [
          {
            scope: { name: "gitamesh.catalyst", version: "1.0.0" },
            spans: [rootOtlpSpan, ...childOtlpSpans],
          },
        ],
      },
    ],
  };
}

function inferSpanKind(attrMap: Map<string, unknown>, otlpKind: number | undefined): SpanKind {
  const explicit = strAttr(attrMap, "gitamesh.span.kind", "gen_ai.operation.name", "openinference.span.kind");
  if (explicit) {
    const lower = explicit.toLowerCase();
    if ((SPAN_KINDS as readonly string[]).includes(lower)) return lower as SpanKind;
    if (lower.includes("chat") || lower.includes("completion") || lower === "llm") return "llm";
    if (lower.includes("tool")) return "tool";
    if (lower.includes("retriev") || lower.includes("rerank")) return "retrieval";
    if (lower.includes("guard")) return "guardrail";
    if (lower.includes("agent")) return "agent";
  }
  if (strAttr(attrMap, "gen_ai.request.model", "gen_ai.system", "llm.model_name")) return "llm";
  if (otlpKind === 3) return "network";
  return "custom";
}

export function importOtlpJsonTraces(
  storage: StorageAdapter,
  payload: OtlpExportTraceServiceRequest,
  options?: { namespaceId?: string; repositoryId?: string | null },
): ImportOtlpResult {
  return storage.transaction(() => {
    const nowIso = storage.now();
    const groupedByTrace = new Map<
      string,
      { resourceAttrs: Map<string, unknown>; spans: OtlpSpan[] }
    >();

    for (const rs of payload.resourceSpans ?? []) {
      const resMap = attrsToMap(rs.resource?.attributes);
      for (const ss of rs.scopeSpans ?? []) {
        for (const sp of ss.spans ?? []) {
          if (!sp.traceId || !sp.spanId) continue;
          const key = sp.traceId.toLowerCase();
          let bucket = groupedByTrace.get(key);
          if (!bucket) {
            bucket = { resourceAttrs: resMap, spans: [] };
            groupedByTrace.set(key, bucket);
          }
          bucket.spans.push(sp);
        }
      }
    }

    let skippedDuplicates = 0;
    const importedTraces: AgentTrace[] = [];
    const importedSpans: TraceSpan[] = [];

    for (const [otlpTraceId, { resourceAttrs, spans: rawSpans }] of groupedByTrace.entries()) {
      const idemKey = `otlp:import:${options?.namespaceId ?? "auto"}:${otlpTraceId}`;
      const cachedTraceId = storage.lookupIdempotentResult<string>(idemKey);
      if (cachedTraceId && storage.getTrace(cachedTraceId)) {
        skippedDuplicates += 1;
        importedTraces.push(storage.getTrace(cachedTraceId)!);
        continue;
      }

      const ns =
        options?.namespaceId ??
        strAttr(resourceAttrs, "gitamesh.namespace_id") ??
        "default";
      const repoId =
        options?.repositoryId !== undefined
          ? options.repositoryId
          : strAttr(resourceAttrs, "gitamesh.repository_id");

      const spanByOtlpId = new Map<string, OtlpSpan>();
      for (const s of rawSpans) spanByOtlpId.set(s.spanId.toLowerCase(), s);

      // Identify synthetic trace_root span if present (exported by Gitamesh), else earliest root span
      const syntheticRoot = rawSpans.find((s) => {
        const m = attrsToMap(s.attributes);
        return strAttr(m, "gitamesh.span.role") === "trace_root";
      });

      const realOtlpSpans = syntheticRoot
        ? rawSpans.filter((s) => s !== syntheticRoot)
        : rawSpans;

      let minStartMs = Number.POSITIVE_INFINITY;
      let maxEndMs = 0;
      let minStartIso = nowIso;
      let maxEndIso = nowIso;

      for (const s of rawSpans) {
        const st = unixNanoToIso(s.startTimeUnixNano, nowIso);
        const et = unixNanoToIso(s.endTimeUnixNano, st.iso);
        if (st.ms < minStartMs) {
          minStartMs = st.ms;
          minStartIso = st.iso;
        }
        if (et.ms >= maxEndMs) {
          maxEndMs = et.ms;
          maxEndIso = et.iso;
        }
      }

      const rootRef = syntheticRoot ?? rawSpans[0]!;
      const rootMap = attrsToMap(rootRef.attributes);
      const traceId = storage.generateId("trace");

      // Map OTLP spanIds -> Gitamesh spanIds so parent_span_id hierarchy is preserved
      const newSpanIdByHex = new Map<string, string>();
      for (const s of realOtlpSpans) {
        newSpanIdByHex.set(s.spanId.toLowerCase(), storage.generateId("span"));
      }

      let sumPrompt = 0;
      let sumComp = 0;
      let sumTotal = 0;
      let sumCost = 0;
      let anyErrorSpan = false;
      let firstErrorMsg: string | null = null;

      for (const s of realOtlpSpans) {
        const sm = attrsToMap(s.attributes);
        const st = unixNanoToIso(s.startTimeUnixNano, minStartIso);
        const et = unixNanoToIso(s.endTimeUnixNano, st.iso);
        const durMs = Math.max(0, et.ms - st.ms);

        const pTok = Math.max(
          0,
          Math.round(numAttr(sm, "gen_ai.usage.input_tokens", "gen_ai.usage.prompt_tokens", "llm.token_count.prompt") ?? 0),
        );
        const cTok = Math.max(
          0,
          Math.round(numAttr(sm, "gen_ai.usage.output_tokens", "gen_ai.usage.completion_tokens", "llm.token_count.completion") ?? 0),
        );
        const tTok = Math.max(
          pTok + cTok,
          Math.round(numAttr(sm, "gen_ai.usage.total_tokens", "llm.token_count.total") ?? pTok + cTok),
        );
        const costUsd = Math.max(0, numAttr(sm, "gen_ai.usage.cost_usd", "llm.cost.total") ?? 0);

        sumPrompt += pTok;
        sumComp += cTok;
        sumTotal += tTok;
        sumCost += costUsd;

        const status: SpanStatus =
          s.status?.code === 2 ? "error" : s.status?.code === 0 ? "running" : "ok";
        if (status === "error") {
          anyErrorSpan = true;
          firstErrorMsg ??= s.status?.message ?? "OTLP span error";
        }

        const parentHex = s.parentSpanId?.toLowerCase();
        const mappedParent =
          parentHex && newSpanIdByHex.has(parentHex) ? newSpanIdByHex.get(parentHex)! : null;

        const customAttrs: Record<string, unknown> = { otlp_span_id: s.spanId };
        for (const [k, v] of sm.entries()) {
          if (k.startsWith("attr.")) customAttrs[k.slice(5)] = v;
        }

        const ctxRaw = sm.get("gitamesh.context");
        const context = Array.isArray(ctxRaw) ? ctxRaw.map(String) : [];

        const createdSpan: TraceSpan = {
          span_id: newSpanIdByHex.get(s.spanId.toLowerCase())!,
          trace_id: traceId,
          parent_span_id: mappedParent,
          agent_id: strAttr(sm, "gitamesh.agent.id") ?? strAttr(resourceAttrs, "gitamesh.agent_id"),
          peer_agent_id: strAttr(sm, "gitamesh.peer_agent.id"),
          span_kind: inferSpanKind(sm, s.kind),
          name: s.name || "otlp-span",
          status,
          started_at: st.iso,
          ended_at: et.iso,
          duration_ms: durMs,
          model: strAttr(sm, "gen_ai.request.model", "gen_ai.response.model", "llm.model_name"),
          provider: strAttr(sm, "gen_ai.system", "llm.provider"),
          token_usage: {
            prompt_tokens: pTok,
            completion_tokens: cTok,
            total_tokens: tTok,
          },
          cost_usd: Math.round(costUsd * 1_000_000) / 1_000_000,
          input: strAttr(sm, "gen_ai.prompt", "input.value"),
          output: strAttr(sm, "gen_ai.completion", "output.value"),
          ground_truth: strAttr(sm, "gitamesh.ground_truth"),
          context,
          metrics: [],
          error: status === "error" ? (s.status?.message ?? "OTLP span error") : null,
          attributes: customAttrs,
        };
        storage.saveSpan(createdSpan);
        importedSpans.push(createdSpan);
      }

      if (realOtlpSpans.length === 0) {
        sumPrompt = Math.max(0, Math.round(numAttr(rootMap, "gen_ai.usage.input_tokens") ?? 0));
        sumComp = Math.max(0, Math.round(numAttr(rootMap, "gen_ai.usage.output_tokens") ?? 0));
        sumTotal = Math.max(sumPrompt + sumComp, Math.round(numAttr(rootMap, "gen_ai.usage.total_tokens") ?? 0));
        sumCost = Math.max(0, numAttr(rootMap, "gen_ai.usage.cost_usd") ?? 0);
      }

      const traceStatus: TraceStatus =
        rootRef.status?.code === 2 || anyErrorSpan ? "failed" : "completed";
      const rootCtxRaw = rootMap.get("gitamesh.context");
      const rootContext = Array.isArray(rootCtxRaw) ? rootCtxRaw.map(String) : [];

      const createdTrace: AgentTrace = {
        trace_id: traceId,
        namespace_id: ns,
        repository_id: repoId ?? null,
        workflow_id: strAttr(resourceAttrs, "gitamesh.workflow_id"),
        task_id: strAttr(resourceAttrs, "gitamesh.task_id"),
        attempt_id: strAttr(resourceAttrs, "gitamesh.attempt_id"),
        agent_id: strAttr(resourceAttrs, "gitamesh.agent_id"),
        runtime: strAttr(resourceAttrs, "gitamesh.runtime", "service.name"),
        name: rootRef.name || `otlp-${otlpTraceId.slice(0, 8)}`,
        tracer_type: strAttr(resourceAttrs, "gitamesh.tracer_type") ?? "opentelemetry",
        status: traceStatus,
        started_at: minStartIso,
        ended_at: maxEndIso,
        duration_ms: Number.isFinite(minStartMs) ? Math.max(0, maxEndMs - minStartMs) : 0,
        input: strAttr(rootMap, "gen_ai.prompt", "input.value"),
        output: strAttr(rootMap, "gen_ai.completion", "output.value"),
        ground_truth: strAttr(rootMap, "gitamesh.ground_truth"),
        context: rootContext,
        token_usage: {
          prompt_tokens: sumPrompt,
          completion_tokens: sumComp,
          total_tokens: sumTotal,
        },
        total_cost_usd: Math.round(sumCost * 1_000_000) / 1_000_000,
        metrics: [],
        error: traceStatus === "failed" ? (rootRef.status?.message ?? firstErrorMsg ?? "OTLP trace failed") : null,
        metadata: {
          otlp_trace_id: otlpTraceId,
          service_name: strAttr(resourceAttrs, "service.name") ?? "unknown",
        },
      };

      storage.saveTrace(createdTrace);
      storage.recordIdempotentResult(idemKey, createdTrace.trace_id);
      storage.appendEvent({
        schema_version: 1,
        event_type: "catalyst.trace.imported_otlp",
        occurred_at: nowIso,
        namespace_id: createdTrace.namespace_id,
        repository_id: createdTrace.repository_id,
        workflow_id: createdTrace.workflow_id,
        task_id: createdTrace.task_id,
        attempt_id: createdTrace.attempt_id,
        agent_id: createdTrace.agent_id,
        workspace_session_id: null,
        correlation_id: otlpTraceId,
        causation_id: null,
        idempotency_key: idemKey,
        payload: {
          trace_id: createdTrace.trace_id,
          otlp_trace_id: otlpTraceId,
          span_count: realOtlpSpans.length,
        },
        metadata: {},
      });
      importedTraces.push(createdTrace);
    }

    return {
      imported_trace_count: importedTraces.length - skippedDuplicates,
      imported_span_count: importedSpans.length,
      skipped_duplicate_traces: skippedDuplicates,
      traces: importedTraces,
      spans: importedSpans,
    };
  });
}
