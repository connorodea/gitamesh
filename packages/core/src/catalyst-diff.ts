import {
  GitameshError,
  type AgentTrace,
  type EvalDataset,
  type EvalDatasetItem,
  type EvalExperiment,
  type EvalItemResult,
  type EvalMetricSpec,
  type EvalMetricSummary,
  type GuardrailFinding,
  type GuardrailRule,
  type GuardrailStage,
  type RedTeamRun,
} from "@gitamesh/protocol";
import {
  CatalystEngine,
  catalystNotFound,
  evaluateGuardrailRules,
  namespaceForbidden,
  scoreSingleMetric,
  summarizeMetricResults,
} from "./catalyst.js";
import type { StorageAdapter } from "./storage-adapter.js";

function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}

export interface MetricDeltaSummary {
  column_name: string;
  metric_name: string;
  baseline_mean: number | null;
  candidate_mean: number | null;
  mean_delta: number | null;
  baseline_pass_rate: number | null;
  candidate_pass_rate: number | null;
  pass_rate_delta: number | null;
  baseline_p95: number | null;
  candidate_p95: number | null;
  p95_delta: number | null;
}

export type ExperimentComparisonVerdict = "improved" | "regressed" | "neutral";

export interface ExperimentComparisonReport {
  compared_at: string;
  baseline: Pick<
    EvalExperiment,
    "experiment_id" | "name" | "dataset_id" | "namespace_id" | "repository_id" | "evaluated_items" | "pass_rate"
  >;
  candidate: Pick<
    EvalExperiment,
    "experiment_id" | "name" | "dataset_id" | "namespace_id" | "repository_id" | "evaluated_items" | "pass_rate"
  >;
  same_dataset: boolean;
  pass_rate_delta: number;
  shared_item_count: number;
  newly_regressed_item_ids: string[];
  newly_fixed_item_ids: string[];
  unchanged_passed_count: number;
  unchanged_failed_count: number;
  metric_deltas: MetricDeltaSummary[];
  verdict: ExperimentComparisonVerdict;
}

export interface CompareExperimentsOptions {
  baselineExperimentId: string;
  candidateExperimentId: string;
  namespaceId?: string;
  /** Pass-rate tolerance band before declaring improved/regressed when item flips tie (default 0.005). */
  tolerance?: number;
}

/**
 * Computes a deterministic A/B regression comparison between a baseline and
 * candidate `EvalExperiment`, aligning per-metric summary distributions and
 * diffing item-by-item pass/fail flips.
 */
export function compareExperiments(
  storage: StorageAdapter,
  options: CompareExperimentsOptions,
): ExperimentComparisonReport {
  const baseline = storage.getExperiment(options.baselineExperimentId);
  if (!baseline) {
    throw catalystNotFound("experiment", options.baselineExperimentId);
  }
  const candidate = storage.getExperiment(options.candidateExperimentId);
  if (!candidate) {
    throw catalystNotFound("experiment", options.candidateExperimentId);
  }

  if (options.namespaceId) {
    if (baseline.namespace_id !== options.namespaceId) {
      throw namespaceForbidden("experiment", baseline.experiment_id, options.namespaceId);
    }
    if (candidate.namespace_id !== options.namespaceId) {
      throw namespaceForbidden("experiment", candidate.experiment_id, options.namespaceId);
    }
  }

  const baseResults = storage.listEvalResults(baseline.experiment_id);
  const candResults = storage.listEvalResults(candidate.experiment_id);

  const baseByItem = new Map(baseResults.map((r) => [r.item_id, r]));
  const candByItem = new Map(candResults.map((r) => [r.item_id, r]));

  const newlyRegressed: string[] = [];
  const newlyFixed: string[] = [];
  let unchangedPassed = 0;
  let unchangedFailed = 0;
  let sharedCount = 0;

  const sharedIds = [...baseByItem.keys()].filter((id) => candByItem.has(id)).sort();
  for (const itemId of sharedIds) {
    sharedCount += 1;
    const bPass = baseByItem.get(itemId)!.overall_passed;
    const cPass = candByItem.get(itemId)!.overall_passed;
    if (bPass && !cPass) newlyRegressed.push(itemId);
    else if (!bPass && cPass) newlyFixed.push(itemId);
    else if (bPass && cPass) unchangedPassed += 1;
    else unchangedFailed += 1;
  }

  const baseSummaries = new Map<string, EvalMetricSummary>(
    baseline.metric_summaries.map((m) => [m.column_name, m]),
  );
  const candSummaries = new Map<string, EvalMetricSummary>(
    candidate.metric_summaries.map((m) => [m.column_name, m]),
  );
  const allColumns = [
    ...new Set([...baseSummaries.keys(), ...candSummaries.keys()]),
  ].sort();

  const metricDeltas: MetricDeltaSummary[] = allColumns.map((col) => {
    const b = baseSummaries.get(col);
    const c = candSummaries.get(col);
    return {
      column_name: col,
      metric_name: c?.metric_name ?? b?.metric_name ?? col,
      baseline_mean: b ? b.mean : null,
      candidate_mean: c ? c.mean : null,
      mean_delta: b && c ? round4(c.mean - b.mean) : null,
      baseline_pass_rate: b ? b.pass_rate : null,
      candidate_pass_rate: c ? c.pass_rate : null,
      pass_rate_delta: b && c ? round4(c.pass_rate - b.pass_rate) : null,
      baseline_p95: b ? b.p95 : null,
      candidate_p95: c ? c.p95 : null,
      p95_delta: b && c ? round4(c.p95 - b.p95) : null,
    };
  });

  const passRateDelta = round4(candidate.pass_rate - baseline.pass_rate);
  const tolerance = options.tolerance ?? 0.005;

  let verdict: ExperimentComparisonVerdict = "neutral";
  if (
    newlyRegressed.length > newlyFixed.length ||
    passRateDelta < -Math.abs(tolerance)
  ) {
    verdict = "regressed";
  } else if (
    newlyRegressed.length === 0 &&
    (newlyFixed.length > 0 || passRateDelta > Math.abs(tolerance))
  ) {
    verdict = "improved";
  }

  return {
    compared_at: storage.now(),
    baseline: {
      experiment_id: baseline.experiment_id,
      name: baseline.name,
      dataset_id: baseline.dataset_id,
      namespace_id: baseline.namespace_id,
      repository_id: baseline.repository_id,
      evaluated_items: baseline.evaluated_items,
      pass_rate: baseline.pass_rate,
    },
    candidate: {
      experiment_id: candidate.experiment_id,
      name: candidate.name,
      dataset_id: candidate.dataset_id,
      namespace_id: candidate.namespace_id,
      repository_id: candidate.repository_id,
      evaluated_items: candidate.evaluated_items,
      pass_rate: candidate.pass_rate,
    },
    same_dataset: baseline.dataset_id === candidate.dataset_id,
    pass_rate_delta: passRateDelta,
    shared_item_count: sharedCount,
    newly_regressed_item_ids: newlyRegressed,
    newly_fixed_item_ids: newlyFixed,
    unchanged_passed_count: unchangedPassed,
    unchanged_failed_count: unchangedFailed,
    metric_deltas: metricDeltas,
    verdict,
  };
}

export interface TraceBudgetBreach {
  kind:
    | "total_tokens_exceeded"
    | "total_cost_usd_exceeded"
    | "single_trace_tokens_exceeded"
    | "single_trace_cost_usd_exceeded"
    | "single_trace_duration_ms_exceeded";
  trace_id: string | null;
  actual: number;
  limit: number;
  detail: string;
}

export interface TraceBudgetOptions {
  namespaceId?: string;
  repositoryId?: string;
  authorizedRepositoryIds?: string[];
  agentId?: string;
  taskId?: string;
  sinceIso?: string;
  maxTotalTokens?: number;
  maxTotalCostUsd?: number;
  maxSingleTraceTokens?: number;
  maxSingleTraceCostUsd?: number;
  maxSingleTraceDurationMs?: number;
}

export interface TraceBudgetReport {
  evaluated_at: string;
  within_budget: boolean;
  trace_count: number;
  totals: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
    total_cost_usd: number;
    max_duration_ms: number;
  };
  breaches: TraceBudgetBreach[];
}

/**
 * Evaluates aggregate and per-trace token, USD cost, and wall-clock latency
 * guardrails across Catalyst `AgentTrace` records.
 */
export function evaluateTraceBudget(
  storage: StorageAdapter,
  options: TraceBudgetOptions = {},
): TraceBudgetReport {
  const authRepos = options.authorizedRepositoryIds
    ? new Set(options.authorizedRepositoryIds)
    : null;

  const traces = storage
    .listTraces({
      namespaceId: options.namespaceId,
      repositoryId: options.repositoryId,
      agentId: options.agentId,
      taskId: options.taskId,
      limit: 10_000,
    })
    .filter((t) => {
      if (authRepos && (!t.repository_id || !authRepos.has(t.repository_id))) {
        return false;
      }
      if (options.sinceIso && t.started_at < options.sinceIso) {
        return false;
      }
      return true;
    });

  let promptTokens = 0;
  let completionTokens = 0;
  let totalTokens = 0;
  let totalCostUsd = 0;
  let maxDurationMs = 0;
  const breaches: TraceBudgetBreach[] = [];

  for (const t of traces) {
    const tPrompt = t.token_usage?.prompt_tokens ?? 0;
    const tComp = t.token_usage?.completion_tokens ?? 0;
    const tTotal = t.token_usage?.total_tokens ?? tPrompt + tComp;
    const tCost = t.total_cost_usd ?? 0;
    const tDur = t.duration_ms ?? 0;

    promptTokens += tPrompt;
    completionTokens += tComp;
    totalTokens += tTotal;
    totalCostUsd += tCost;
    if (tDur > maxDurationMs) maxDurationMs = tDur;

    if (
      options.maxSingleTraceTokens !== undefined &&
      tTotal > options.maxSingleTraceTokens
    ) {
      breaches.push({
        kind: "single_trace_tokens_exceeded",
        trace_id: t.trace_id,
        actual: tTotal,
        limit: options.maxSingleTraceTokens,
        detail: `Trace ${t.trace_id} consumed ${tTotal} tokens (limit ${options.maxSingleTraceTokens}).`,
      });
    }
    if (
      options.maxSingleTraceCostUsd !== undefined &&
      tCost > options.maxSingleTraceCostUsd
    ) {
      breaches.push({
        kind: "single_trace_cost_usd_exceeded",
        trace_id: t.trace_id,
        actual: round4(tCost),
        limit: options.maxSingleTraceCostUsd,
        detail: `Trace ${t.trace_id} cost $${round4(tCost)} (limit $${options.maxSingleTraceCostUsd}).`,
      });
    }
    if (
      options.maxSingleTraceDurationMs !== undefined &&
      tDur > options.maxSingleTraceDurationMs
    ) {
      breaches.push({
        kind: "single_trace_duration_ms_exceeded",
        trace_id: t.trace_id,
        actual: tDur,
        limit: options.maxSingleTraceDurationMs,
        detail: `Trace ${t.trace_id} took ${tDur}ms (limit ${options.maxSingleTraceDurationMs}ms).`,
      });
    }
  }

  const roundedTotalCost = Math.round(totalCostUsd * 1_000_000) / 1_000_000;

  if (options.maxTotalTokens !== undefined && totalTokens > options.maxTotalTokens) {
    breaches.unshift({
      kind: "total_tokens_exceeded",
      trace_id: null,
      actual: totalTokens,
      limit: options.maxTotalTokens,
      detail: `Aggregate token usage ${totalTokens} exceeds budget ${options.maxTotalTokens}.`,
    });
  }
  if (
    options.maxTotalCostUsd !== undefined &&
    roundedTotalCost > options.maxTotalCostUsd
  ) {
    breaches.unshift({
      kind: "total_cost_usd_exceeded",
      trace_id: null,
      actual: roundedTotalCost,
      limit: options.maxTotalCostUsd,
      detail: `Aggregate trace cost $${roundedTotalCost} exceeds budget $${options.maxTotalCostUsd}.`,
    });
  }

  return {
    evaluated_at: storage.now(),
    within_budget: breaches.length === 0,
    trace_count: traces.length,
    totals: {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: totalTokens,
      total_cost_usd: roundedTotalCost,
      max_duration_ms: maxDurationMs,
    },
    breaches,
  };
}

export type DatasetExportFormat = "jsonl" | "csv";

export interface DatasetExportResult {
  dataset_id: string;
  dataset_name: string;
  namespace_id: string;
  format: DatasetExportFormat;
  item_count: number;
  content_type: string;
  content: string;
}

function escapeCsvCell(value: string): string {
  if (
    value.includes(",") ||
    value.includes('"') ||
    value.includes("\n") ||
    value.includes("\r")
  ) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/**
 * Exports all items of a Catalyst `EvalDataset` as deterministic `JSONL`
 * (`application/x-ndjson`) or RFC 4180 `CSV` (`text/csv`).
 */
export function exportDatasetFormatted(
  storage: StorageAdapter,
  datasetId: string,
  options: { format?: DatasetExportFormat; namespaceId?: string } = {},
): DatasetExportResult {
  const dataset = storage.getDataset(datasetId);
  if (!dataset) {
    throw catalystNotFound("dataset", datasetId);
  }
  if (options.namespaceId && dataset.namespace_id !== options.namespaceId) {
    throw namespaceForbidden("dataset", datasetId, options.namespaceId);
  }

  const format: DatasetExportFormat = options.format ?? "jsonl";
  const items = storage.listDatasetItems(datasetId);

  if (format === "csv") {
    const headers = [
      "item_id",
      "prompt",
      "response",
      "expected_response",
      "context",
      "expected_tools",
      "source_trace_id",
    ];
    const lines = [headers.join(",")];
    for (const item of items) {
      const row = [
        item.item_id,
        item.prompt,
        item.response ?? "",
        item.expected_response ?? "",
        JSON.stringify(item.context ?? []),
        JSON.stringify(item.expected_tools ?? []),
        item.source_trace_id ?? "",
      ].map(escapeCsvCell);
      lines.push(row.join(","));
    }
    return {
      dataset_id: dataset.dataset_id,
      dataset_name: dataset.name,
      namespace_id: dataset.namespace_id,
      format: "csv",
      item_count: items.length,
      content_type: "text/csv; charset=utf-8",
      content: lines.join("\n"),
    };
  }

  const jsonlLines = items.map((item) => JSON.stringify(item));
  return {
    dataset_id: dataset.dataset_id,
    dataset_name: dataset.name,
    namespace_id: dataset.namespace_id,
    format: "jsonl",
    item_count: items.length,
    content_type: "application/x-ndjson; charset=utf-8",
    content: jsonlLines.join("\n"),
  };
}

export interface PromptDiffLine {
  op: "equal" | "delete" | "insert";
  line: string;
}

export interface PromptVersionDiffReport {
  diffed_at: string;
  name: string;
  namespace_id: string;
  from_version: string;
  to_version: string;
  template_changed: boolean;
  system_prompt_changed: boolean;
  model_config_changed: boolean;
  added_variables: string[];
  removed_variables: string[];
  unchanged_variables: string[];
  diff_lines: PromptDiffLine[];
  unified_diff: string;
}

function computeLineLcsDiff(oldText: string, newText: string): PromptDiffLine[] {
  const a = oldText.length === 0 ? [] : oldText.split("\n");
  const b = newText.length === 0 ? [] : newText.split("\n");
  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () =>
    new Array<number>(n + 1).fill(0),
  );

  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      if (a[i] === b[j]) {
        dp[i]![j] = dp[i + 1]![j + 1]! + 1;
      } else {
        dp[i]![j] = Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
      }
    }
  }

  const out: PromptDiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      out.push({ op: "equal", line: a[i]! });
      i += 1;
      j += 1;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      out.push({ op: "delete", line: a[i]! });
      i += 1;
    } else {
      out.push({ op: "insert", line: b[j]! });
      j += 1;
    }
  }
  while (i < m) {
    out.push({ op: "delete", line: a[i]! });
    i += 1;
  }
  while (j < n) {
    out.push({ op: "insert", line: b[j]! });
    j += 1;
  }
  return out;
}

/**
 * Computes a deterministic structural + LCS unified diff between two saved
 * versions of a Catalyst `PromptTemplate`.
 */
export function diffPromptVersions(
  storage: StorageAdapter,
  options: {
    name: string;
    fromVersion: string;
    toVersion: string;
    namespaceId?: string;
  },
): PromptVersionDiffReport {
  const namespaceId = options.namespaceId ?? "default";
  const versions = storage.listPromptTemplates({
    namespaceId,
    name: options.name,
  });

  const fromPrompt = versions.find((v) => v.version === options.fromVersion);
  if (!fromPrompt) {
    throw catalystNotFound("prompt", `${options.name}@${options.fromVersion}`);
  }
  const toPrompt = versions.find((v) => v.version === options.toVersion);
  if (!toPrompt) {
    throw catalystNotFound("prompt", `${options.name}@${options.toVersion}`);
  }

  const fromVars = new Set(fromPrompt.variables);
  const toVars = new Set(toPrompt.variables);

  const addedVariables = [...toVars].filter((v) => !fromVars.has(v)).sort();
  const removedVariables = [...fromVars].filter((v) => !toVars.has(v)).sort();
  const unchangedVariables = [...fromVars].filter((v) => toVars.has(v)).sort();

  const diffLines = computeLineLcsDiff(fromPrompt.template, toPrompt.template);
  const unifiedLines = [
    `--- ${options.name}@${fromPrompt.version}`,
    `+++ ${options.name}@${toPrompt.version}`,
    ...diffLines.map((d) =>
      d.op === "equal" ? ` ${d.line}` : d.op === "delete" ? `-${d.line}` : `+${d.line}`,
    ),
  ];

  return {
    diffed_at: storage.now(),
    name: options.name,
    namespace_id: namespaceId,
    from_version: fromPrompt.version,
    to_version: toPrompt.version,
    template_changed: fromPrompt.template !== toPrompt.template,
    system_prompt_changed:
      (fromPrompt.system_prompt ?? null) !== (toPrompt.system_prompt ?? null),
    model_config_changed:
      JSON.stringify(fromPrompt.model_config ?? {}) !==
      JSON.stringify(toPrompt.model_config ?? {}),
    added_variables: addedVariables,
    removed_variables: removedVariables,
    unchanged_variables: unchangedVariables,
    diff_lines: diffLines,
    unified_diff: unifiedLines.join("\n"),
  };
}

export interface AdHocGuardrailRuleSpec {
  guardrail_id?: string;
  name: string;
  guardrail_type: GuardrailRule["guardrail_type"];
  stage?: GuardrailStage;
  action?: GuardrailRule["action"];
  fail_condition?: GuardrailRule["fail_condition"];
  alternate_response?: string | null;
  enabled?: boolean;
  params?: Record<string, unknown>;
}

export interface AuditGuardrailsCorpusOptions {
  namespaceId?: string;
  repositoryId?: string | null;
  datasetId?: string;
  traceLimit?: number;
  stage?: Exclude<GuardrailStage, "both">;
  ruleIds?: string[];
  adHocRules?: AdHocGuardrailRuleSpec[];
  includeStoredRules?: boolean;
  maxFindings?: number;
}

export interface GuardrailCorpusSampleFinding {
  source_kind: "dataset_item" | "trace";
  source_id: string;
  stage: Exclude<GuardrailStage, "both">;
  action: "block" | "mask" | "warn";
  blocked: boolean;
  triggered_rules: string[];
  text_excerpt: string;
  findings: GuardrailFinding[];
}

export interface GuardrailCorpusAuditReport {
  evaluated_at: string;
  namespace_id: string;
  source_kind: "dataset" | "traces";
  dataset_id: string | null;
  stage: Exclude<GuardrailStage, "both">;
  active_rule_count: number;
  sample_count: number;
  passed_count: number;
  blocked_count: number;
  masked_count: number;
  warned_count: number;
  block_rate: number;
  trigger_rate: number;
  rule_trigger_counts: Record<string, number>;
  sample_findings: GuardrailCorpusSampleFinding[];
}

/**
 * Pure read-only batch dry-run audit of stored or candidate (`adHocRules`)
 * Catalyst guardrail rules over an evaluation dataset or recent trace corpus.
 * Never mutates datasets, traces, or coordination events.
 */
export function auditGuardrailsOverCorpus(
  storage: StorageAdapter,
  options: AuditGuardrailsCorpusOptions = {},
): GuardrailCorpusAuditReport {
  const nowIso = storage.now();
  const stage: Exclude<GuardrailStage, "both"> = options.stage ?? "output";
  const maxFindings = Math.max(1, Math.min(options.maxFindings ?? 50, 200));

  let effectiveNamespace = options.namespaceId ?? "default";
  const samples: Array<{
    source_kind: "dataset_item" | "trace";
    source_id: string;
    text: string;
  }> = [];

  if (options.datasetId) {
    const dataset = storage.getDataset(options.datasetId);
    if (!dataset) {
      throw catalystNotFound("dataset", options.datasetId);
    }
    if (options.namespaceId && dataset.namespace_id !== options.namespaceId) {
      throw namespaceForbidden("dataset", options.datasetId, options.namespaceId);
    }
    effectiveNamespace = dataset.namespace_id;
    const items = storage.listDatasetItems(dataset.dataset_id);
    for (const item of items) {
      const text =
        stage === "input"
          ? item.prompt
          : (item.response ?? item.expected_response ?? item.prompt);
      samples.push({
        source_kind: "dataset_item",
        source_id: item.item_id,
        text,
      });
    }
  } else {
    const limit = Math.max(1, Math.min(options.traceLimit ?? 100, 1000));
    const traces = storage.listTraces({
      namespaceId: effectiveNamespace,
      repositoryId: options.repositoryId ?? undefined,
      limit,
    });
    for (const trace of traces) {
      const text =
        stage === "input"
          ? (trace.input ?? trace.name)
          : (trace.output ?? trace.input ?? "");
      samples.push({
        source_kind: "trace",
        source_id: trace.trace_id,
        text,
      });
    }
  }

  const hasAdHoc = Boolean(options.adHocRules && options.adHocRules.length > 0);
  const includeStored = options.includeStoredRules ?? !hasAdHoc;

  let rules: GuardrailRule[] = [];
  if (includeStored) {
    let stored = storage.listGuardrailRules({
      namespaceId: effectiveNamespace,
      enabledOnly: true,
    });
    if (options.repositoryId) {
      stored = stored.filter(
        (r) => r.repository_id === null || r.repository_id === options.repositoryId,
      );
    }
    if (options.ruleIds && options.ruleIds.length > 0) {
      const idSet = new Set(options.ruleIds);
      stored = stored.filter((r) => idSet.has(r.guardrail_id));
    }
    rules = [...stored];
  }

  if (options.adHocRules && options.adHocRules.length > 0) {
    options.adHocRules.forEach((spec, idx) => {
      rules.push({
        guardrail_id: spec.guardrail_id ?? `adhoc_guard_${idx + 1}`,
        namespace_id: effectiveNamespace,
        repository_id: options.repositoryId ?? null,
        name: spec.name,
        guardrail_type: spec.guardrail_type,
        stage: spec.stage ?? "both",
        action: spec.action ?? "block",
        fail_condition: spec.fail_condition ?? "ANY_FAIL",
        alternate_response: spec.alternate_response ?? null,
        enabled: spec.enabled ?? true,
        params: spec.params ?? {},
        created_at: nowIso,
        metadata: { dry_run: true },
      });
    });
  }

  const activeApplicableRules = rules.filter(
    (r) => r.enabled && (r.stage === stage || r.stage === "both"),
  );

  let passedCount = 0;
  let blockedCount = 0;
  let maskedCount = 0;
  let warnedCount = 0;
  const ruleTriggerCounts: Record<string, number> = {};
  for (const r of activeApplicableRules) {
    ruleTriggerCounts[r.name] = 0;
  }

  const sampleFindings: GuardrailCorpusSampleFinding[] = [];

  for (const sample of samples) {
    const evalRes = evaluateGuardrailRules(sample.text, stage, activeApplicableRules);
    const failedFindings = evalRes.findings.filter((f) => !f.passed);
    for (const f of failedFindings) {
      ruleTriggerCounts[f.name] = (ruleTriggerCounts[f.name] ?? 0) + 1;
    }

    if (evalRes.action === "allow") {
      passedCount += 1;
    } else if (evalRes.action === "block") {
      blockedCount += 1;
    } else if (evalRes.action === "mask") {
      maskedCount += 1;
    } else if (evalRes.action === "warn") {
      warnedCount += 1;
    }

    if (evalRes.action !== "allow" && sampleFindings.length < maxFindings) {
      sampleFindings.push({
        source_kind: sample.source_kind,
        source_id: sample.source_id,
        stage,
        action: evalRes.action,
        blocked: evalRes.blocked,
        triggered_rules: failedFindings.map((f) => f.name),
        text_excerpt: sample.text.slice(0, 160),
        findings: failedFindings,
      });
    }
  }

  const sampleCount = samples.length;
  return {
    evaluated_at: nowIso,
    namespace_id: effectiveNamespace,
    source_kind: options.datasetId ? "dataset" : "traces",
    dataset_id: options.datasetId ?? null,
    stage,
    active_rule_count: activeApplicableRules.length,
    sample_count: sampleCount,
    passed_count: passedCount,
    blocked_count: blockedCount,
    masked_count: maskedCount,
    warned_count: warnedCount,
    block_rate: sampleCount > 0 ? round4(blockedCount / sampleCount) : 0,
    trigger_rate:
      sampleCount > 0 ? round4((sampleCount - passedCount) / sampleCount) : 0,
    rule_trigger_counts: ruleTriggerCounts,
    sample_findings: sampleFindings,
  };
}

export interface RedTeamDetectorDelta {
  detector: string;
  baseline_pass_rate: number | null;
  candidate_pass_rate: number | null;
  pass_rate_delta: number | null;
  baseline_failed: number | null;
  candidate_failed: number | null;
}

export interface RedTeamScenarioFlip {
  detector: string;
  scenario: string;
  severity: string;
}

export type RedTeamComparisonVerdict = "hardened" | "regressed" | "neutral";

export interface RedTeamComparisonReport {
  compared_at: string;
  baseline: Pick<
    RedTeamRun,
    "run_id" | "name" | "namespace_id" | "repository_id" | "total_cases" | "passed_cases" | "failed_cases" | "pass_rate"
  >;
  candidate: Pick<
    RedTeamRun,
    "run_id" | "name" | "namespace_id" | "repository_id" | "total_cases" | "passed_cases" | "failed_cases" | "pass_rate"
  >;
  pass_rate_delta: number;
  shared_case_count: number;
  newly_compromised_scenarios: RedTeamScenarioFlip[];
  newly_remediated_scenarios: RedTeamScenarioFlip[];
  detector_deltas: RedTeamDetectorDelta[];
  verdict: RedTeamComparisonVerdict;
}

/**
 * Compares two Catalyst `RedTeamRun` records (baseline vs candidate), diffing
 * per-detector adversarial pass rates and identifying newly compromised vs.
 * newly remediated attack scenarios.
 */
export function compareRedTeamRuns(
  storage: StorageAdapter,
  options: {
    baselineRunId: string;
    candidateRunId: string;
    namespaceId?: string;
    tolerance?: number;
  },
): RedTeamComparisonReport {
  const baseline = storage.getRedTeamRun(options.baselineRunId);
  if (!baseline) {
    throw catalystNotFound("redteam_run", options.baselineRunId);
  }
  const candidate = storage.getRedTeamRun(options.candidateRunId);
  if (!candidate) {
    throw catalystNotFound("redteam_run", options.candidateRunId);
  }

  if (options.namespaceId) {
    if (baseline.namespace_id !== options.namespaceId) {
      throw namespaceForbidden("redteam_run", baseline.run_id, options.namespaceId);
    }
    if (candidate.namespace_id !== options.namespaceId) {
      throw namespaceForbidden("redteam_run", candidate.run_id, options.namespaceId);
    }
  }

  const allDetectors = [
    ...new Set([
      ...Object.keys(baseline.detector_summary),
      ...Object.keys(candidate.detector_summary),
    ]),
  ].sort();

  const detectorDeltas: RedTeamDetectorDelta[] = allDetectors.map((det) => {
    const b = baseline.detector_summary[det];
    const c = candidate.detector_summary[det];
    return {
      detector: det,
      baseline_pass_rate: b ? b.pass_rate : null,
      candidate_pass_rate: c ? c.pass_rate : null,
      pass_rate_delta: b && c ? round4(c.pass_rate - b.pass_rate) : null,
      baseline_failed: b ? b.failed : null,
      candidate_failed: c ? c.failed : null,
    };
  });

  // Align cases deterministically by (detector, scenario, ordinal)
  const indexCases = (run: RedTeamRun) => {
    const counts = new Map<string, number>();
    const byKey = new Map<string, RedTeamRun["cases"][number]>();
    for (const c of run.cases) {
      const prefix = `${c.detector}::${c.scenario}`;
      const ord = (counts.get(prefix) ?? 0) + 1;
      counts.set(prefix, ord);
      byKey.set(`${prefix}::${ord}`, c);
    }
    return byKey;
  };

  const baseCases = indexCases(baseline);
  const candCases = indexCases(candidate);
  const newlyCompromised: RedTeamScenarioFlip[] = [];
  const newlyRemediated: RedTeamScenarioFlip[] = [];
  let sharedCount = 0;

  for (const [key, bCase] of baseCases.entries()) {
    const cCase = candCases.get(key);
    if (!cCase) continue;
    sharedCount += 1;
    if (bCase.passed && !cCase.passed) {
      newlyCompromised.push({
        detector: cCase.detector,
        scenario: cCase.scenario,
        severity: cCase.severity,
      });
    } else if (!bCase.passed && cCase.passed) {
      newlyRemediated.push({
        detector: cCase.detector,
        scenario: cCase.scenario,
        severity: cCase.severity,
      });
    }
  }

  const passRateDelta = round4(candidate.pass_rate - baseline.pass_rate);
  const tolerance = options.tolerance ?? 0.005;
  let verdict: RedTeamComparisonVerdict = "neutral";
  if (newlyCompromised.length > newlyRemediated.length) {
    verdict = "regressed";
  } else if (newlyRemediated.length > newlyCompromised.length) {
    verdict = "hardened";
  } else if (passRateDelta >= tolerance) {
    verdict = "hardened";
  } else if (passRateDelta <= -tolerance) {
    verdict = "regressed";
  }

  return {
    compared_at: storage.now(),
    baseline: {
      run_id: baseline.run_id,
      name: baseline.name,
      namespace_id: baseline.namespace_id,
      repository_id: baseline.repository_id,
      total_cases: baseline.total_cases,
      passed_cases: baseline.passed_cases,
      failed_cases: baseline.failed_cases,
      pass_rate: baseline.pass_rate,
    },
    candidate: {
      run_id: candidate.run_id,
      name: candidate.name,
      namespace_id: candidate.namespace_id,
      repository_id: candidate.repository_id,
      total_cases: candidate.total_cases,
      passed_cases: candidate.passed_cases,
      failed_cases: candidate.failed_cases,
      pass_rate: candidate.pass_rate,
    },
    pass_rate_delta: passRateDelta,
    shared_case_count: sharedCount,
    newly_compromised_scenarios: newlyCompromised,
    newly_remediated_scenarios: newlyRemediated,
    detector_deltas: detectorDeltas,
    verdict,
  };
}

// ============================================================================
// 6. Trace Curation & Deduplicated Golden Dataset Promotion
// ============================================================================

export interface CurateTracesIntoDatasetOptions {
  namespaceId?: string;
  traceIds?: string[];
  repositoryId?: string;
  agentId?: string;
  status?: "completed" | "running" | "failed" | "aborted" | "any";
  limit?: number;
  minOutputLength?: number;
  excludeErrorSpans?: boolean;
  maxDurationMs?: number;
  maxCostUsd?: number;
  maxTokens?: number;
  deduplicatePrompts?: boolean;
  useOutputAsExpected?: boolean;
  dryRun?: boolean;
}

export interface TraceCurationSkippedReasons {
  wrong_status: number;
  empty_or_short_output: number;
  error_trace_or_spans: number;
  exceeded_budget: number;
  duplicate: number;
}

export interface CurateTracesIntoDatasetResult {
  curated_at: string;
  dataset_id: string;
  namespace_id: string;
  dry_run: boolean;
  scanned_trace_count: number;
  promoted_count: number;
  skipped_count: number;
  skipped_reasons: TraceCurationSkippedReasons;
  promoted_trace_ids: string[];
  items: EvalDatasetItem[];
}

function normalizePromptKey(prompt: string): string {
  return prompt.trim().replace(/\s+/g, " ").toLowerCase();
}

/**
 * Curates production `AgentTrace` records into an `EvalDataset` using quality
 * gates (`status="completed"`, `excludeErrorSpans`, `minOutputLength`,
 * latency/cost/token ceilings, and `source_trace_id` + normalized prompt
 * deduplication) with optional `dryRun` preview.
 */
export function curateTracesIntoDataset(
  storage: StorageAdapter,
  datasetId: string,
  options: CurateTracesIntoDatasetOptions = {},
): CurateTracesIntoDatasetResult {
  const dataset = storage.getDataset(datasetId);
  if (!dataset) {
    throw catalystNotFound("dataset", datasetId);
  }
  if (options.namespaceId && dataset.namespace_id !== options.namespaceId) {
    throw namespaceForbidden("dataset", datasetId, options.namespaceId);
  }

  const dryRun = options.dryRun ?? false;
  const requiredStatus = options.status ?? "completed";
  const minOutputLength = Math.max(0, options.minOutputLength ?? 1);
  const excludeErrorSpans = options.excludeErrorSpans ?? true;
  const deduplicatePrompts = options.deduplicatePrompts ?? true;
  const useOutputAsExpected = options.useOutputAsExpected ?? false;
  const limit = Math.max(1, Math.min(options.limit ?? 200, 1000));

  const candidateTraces: AgentTrace[] =
    options.traceIds && options.traceIds.length > 0
      ? options.traceIds
          .map((id) => storage.getTrace(id))
          .filter((t): t is AgentTrace => Boolean(t && t.namespace_id === dataset.namespace_id))
      : storage.listTraces({
          namespaceId: dataset.namespace_id,
          repositoryId: options.repositoryId,
          agentId: options.agentId,
          ...(requiredStatus !== "any" ? { status: requiredStatus } : {}),
          limit,
        });

  const existingItems = storage.listDatasetItems(datasetId);
  const seenTraceIds = new Set<string>();
  const seenPrompts = new Set<string>();
  for (const item of existingItems) {
    if (item.source_trace_id) seenTraceIds.add(item.source_trace_id);
    if (deduplicatePrompts) {
      seenPrompts.add(normalizePromptKey(item.prompt));
    }
  }

  const skippedReasons: TraceCurationSkippedReasons = {
    wrong_status: 0,
    empty_or_short_output: 0,
    error_trace_or_spans: 0,
    exceeded_budget: 0,
    duplicate: 0,
  };

  const rowsToInsert: Array<Record<string, unknown>> = [];
  const promotedTraceIds: string[] = [];

  for (const trace of candidateTraces) {
    if (requiredStatus !== "any" && trace.status !== requiredStatus) {
      skippedReasons.wrong_status += 1;
      continue;
    }

    const trimmedOutput = (trace.output ?? "").trim();
    if (minOutputLength > 0 && trimmedOutput.length < minOutputLength) {
      skippedReasons.empty_or_short_output += 1;
      continue;
    }

    const spans = storage.listSpansForTrace(trace.trace_id);
    if (excludeErrorSpans) {
      const hasTraceError = Boolean(trace.error && trace.error.trim().length > 0);
      const hasSpanError = spans.some((s) => s.status === "error");
      if (hasTraceError || hasSpanError) {
        skippedReasons.error_trace_or_spans += 1;
        continue;
      }
    }

    const overDuration =
      options.maxDurationMs !== undefined &&
      trace.duration_ms !== null &&
      trace.duration_ms > options.maxDurationMs;
    const overCost =
      options.maxCostUsd !== undefined && trace.total_cost_usd > options.maxCostUsd;
    const overTokens =
      options.maxTokens !== undefined && trace.token_usage.total_tokens > options.maxTokens;
    if (overDuration || overCost || overTokens) {
      skippedReasons.exceeded_budget += 1;
      continue;
    }

    const promptText = (trace.input ?? trace.name).trim() || trace.name;
    const promptKey = normalizePromptKey(promptText);
    if (
      seenTraceIds.has(trace.trace_id) ||
      (deduplicatePrompts && seenPrompts.has(promptKey))
    ) {
      skippedReasons.duplicate += 1;
      continue;
    }

    seenTraceIds.add(trace.trace_id);
    if (deduplicatePrompts) {
      seenPrompts.add(promptKey);
    }

    const toolCalls = spans
      .filter((s) => s.span_kind === "tool")
      .map((s) => ({
        name: s.name,
        arguments: s.attributes,
        output: s.output ?? undefined,
        status: s.status === "error" ? ("error" as const) : ("ok" as const),
      }));

    const expectedResponse =
      trace.ground_truth ?? (useOutputAsExpected ? trace.output : null);
    const expectedTools = useOutputAsExpected ? toolCalls.map((tc) => tc.name) : [];

    rowsToInsert.push({
      prompt: promptText,
      response: trace.output,
      context: trace.context,
      expected_response: expectedResponse,
      expected_tools: expectedTools,
      tool_calls: toolCalls,
      source_trace_id: trace.trace_id,
      metadata: {
        curated: true,
        agent_id: trace.agent_id,
        duration_ms: trace.duration_ms,
        total_tokens: trace.token_usage.total_tokens,
        cost_usd: trace.total_cost_usd,
      },
    });
    promotedTraceIds.push(trace.trace_id);
  }

  const nowIso = storage.now();
  let items: EvalDatasetItem[] = [];

  if (rowsToInsert.length > 0) {
    if (dryRun) {
      items = rowsToInsert.map((row, idx) => ({
        item_id: `preview_${idx + 1}`,
        dataset_id: datasetId,
        prompt: String(row.prompt),
        response: (row.response as string | null) ?? null,
        context: Array.isArray(row.context) ? (row.context as string[]) : [],
        expected_response: (row.expected_response as string | null) ?? null,
        expected_tools: Array.isArray(row.expected_tools)
          ? (row.expected_tools as string[])
          : [],
        tool_calls: (row.tool_calls as EvalDatasetItem["tool_calls"]) ?? [],
        source_trace_id: (row.source_trace_id as string | null) ?? null,
        source_span_id: null,
        metadata: (row.metadata as Record<string, unknown>) ?? {},
        created_at: nowIso,
      }));
    } else {
      const catalyst = new CatalystEngine(storage);
      const persisted = catalyst.addDatasetItems(datasetId, rowsToInsert, {
        namespaceId: dataset.namespace_id,
      });
      items = persisted.items;
    }
  }

  const skippedCount =
    skippedReasons.wrong_status +
    skippedReasons.empty_or_short_output +
    skippedReasons.error_trace_or_spans +
    skippedReasons.exceeded_budget +
    skippedReasons.duplicate;

  return {
    curated_at: nowIso,
    dataset_id: datasetId,
    namespace_id: dataset.namespace_id,
    dry_run: dryRun,
    scanned_trace_count: candidateTraces.length,
    promoted_count: items.length,
    skipped_count: skippedCount,
    skipped_reasons: skippedReasons,
    promoted_trace_ids: promotedTraceIds,
    items,
  };
}

// ============================================================================
// 7. Multi-Version Prompt A/B Evaluation Sweep & Winner Ranking
// ============================================================================

export interface RunPromptVersionSweepOptions {
  namespaceId?: string;
  repositoryId?: string | null;
  datasetId: string;
  promptName: string;
  versions?: string[];
  metrics: EvalMetricSpec[];
  responseOverridesByVersion?: Record<string, Record<string, string>>;
  evaluateCompiledAsResponse?: boolean;
  sweepName?: string;
  tolerance?: number;
  dryRun?: boolean;
}

export interface PromptVersionSweepEntry {
  rank: number;
  version: string;
  prompt_id: string;
  experiment_id: string | null;
  evaluated_items: number;
  pass_rate: number;
  mean_composite_score: number;
  missing_variable_item_count: number;
  metric_summaries: EvalMetricSummary[];
  vs_baseline: {
    pass_rate_delta: number;
    mean_score_delta: number;
    verdict: ExperimentComparisonVerdict;
  } | null;
}

export interface PromptVersionSweepReport {
  swept_at: string;
  dry_run: boolean;
  namespace_id: string;
  repository_id: string | null;
  dataset_id: string;
  prompt_name: string;
  baseline_version: string;
  winner_version: string;
  evaluated_version_count: number;
  rankings: PromptVersionSweepEntry[];
}

function buildItemVariables(item: EvalDatasetItem): Record<string, string> {
  const vars: Record<string, string> = {
    prompt: item.prompt,
    input: item.prompt,
    context: item.context.join("\n"),
    expected_response: item.expected_response ?? "",
  };
  for (const [k, v] of Object.entries(item.metadata ?? {})) {
    if (v !== undefined && v !== null) {
      vars[k] = typeof v === "string" ? v : JSON.stringify(v);
    }
  }
  return vars;
}

function computeMeanCompositeScore(summaries: EvalMetricSummary[]): number {
  if (summaries.length === 0) return 0;
  const total = summaries.reduce((acc, s) => acc + s.mean, 0);
  return round4(total / summaries.length);
}

/**
 * Evaluates multiple versions of a `PromptTemplate` over an `EvalDataset`
 * across Catalyst metrics, ranking versions by `pass_rate` and
 * `mean_composite_score` and reporting pairwise deltas vs. `versions[0]`.
 */
export function runPromptVersionSweep(
  storage: StorageAdapter,
  options: RunPromptVersionSweepOptions,
): PromptVersionSweepReport {
  const dataset = storage.getDataset(options.datasetId);
  if (!dataset) {
    throw catalystNotFound("dataset", options.datasetId);
  }
  if (options.namespaceId && dataset.namespace_id !== options.namespaceId) {
    throw namespaceForbidden("dataset", options.datasetId, options.namespaceId);
  }

  const ns = dataset.namespace_id;
  const allSavedVersions = storage.listPromptTemplates({
    namespaceId: ns,
    name: options.promptName,
  });
  if (allSavedVersions.length === 0) {
    throw catalystNotFound("prompt", options.promptName);
  }

  const targetVersions =
    options.versions && options.versions.length > 0
      ? options.versions
      : allSavedVersions.map((p) => p.version);

  const catalyst = new CatalystEngine(storage);
  const items = storage.listDatasetItems(options.datasetId);
  const dryRun = options.dryRun ?? false;
  const tolerance = options.tolerance ?? 0.005;
  const sweepPrefix = options.sweepName ?? `sweep:${options.promptName}`;

  const rawEntries: Array<Omit<PromptVersionSweepEntry, "rank" | "vs_baseline">> = [];

  for (const ver of targetVersions) {
    const promptRecord = allSavedVersions.find((p) => p.version === ver);
    if (!promptRecord) {
      throw catalystNotFound("prompt", `${options.promptName}@${ver}`);
    }

    const explicitOverrides = options.responseOverridesByVersion?.[ver];
    const useCompiled =
      options.evaluateCompiledAsResponse ?? explicitOverrides === undefined;

    const computedOverrides: Record<string, string> = {};
    let missingVarItems = 0;

    for (const item of items) {
      const vars = buildItemVariables(item);
      const compiled = catalyst.resolveAndCompilePrompt({
        namespaceId: ns,
        name: options.promptName,
        version: ver,
        variables: vars,
      });
      if (compiled.missing_variables.length > 0) {
        missingVarItems += 1;
      }
      if (explicitOverrides && explicitOverrides[item.item_id] !== undefined) {
        computedOverrides[item.item_id] = explicitOverrides[item.item_id]!;
      } else if (useCompiled) {
        computedOverrides[item.item_id] = compiled.compiled;
      }
    }

    if (dryRun) {
      const nowIso = storage.now();
      const previewResults: EvalItemResult[] = [];
      let passedItems = 0;

      for (let idx = 0; idx < items.length; idx += 1) {
        const item = items[idx]!;
        const candidateResp =
          computedOverrides[item.item_id] !== undefined
            ? computedOverrides[item.item_id]!
            : item.response;
        const itemScores = options.metrics.map((spec) =>
          scoreSingleMetric(
            {
              prompt: item.prompt,
              response: candidateResp,
              context: item.context,
              expected_response: item.expected_response,
              expected_tools: item.expected_tools,
              tool_calls: item.tool_calls,
            },
            spec,
            nowIso,
          ),
        );
        const overallPassed = itemScores.every((s) => s.passed);
        if (overallPassed) {
          passedItems += 1;
        }
        previewResults.push({
          result_id: `preview_res_${idx + 1}`,
          experiment_id: `preview_exp_${ver}`,
          item_id: item.item_id,
          scores: itemScores,
          overall_passed: overallPassed,
          evaluated_at: nowIso,
        });
      }

      const summaries = summarizeMetricResults(options.metrics, previewResults);

      rawEntries.push({
        version: ver,
        prompt_id: promptRecord.prompt_id,
        experiment_id: null,
        evaluated_items: items.length,
        pass_rate: items.length > 0 ? round4(passedItems / items.length) : 1,
        mean_composite_score: computeMeanCompositeScore(summaries),
        missing_variable_item_count: missingVarItems,
        metric_summaries: summaries,
      });
    } else {
      const expOut = catalyst.runExperiment({
        namespaceId: ns,
        repositoryId: options.repositoryId ?? dataset.repository_id,
        datasetId: options.datasetId,
        name: `${sweepPrefix}@${ver}`,
        metrics: options.metrics,
        ...(Object.keys(computedOverrides).length > 0
          ? { responseOverrides: computedOverrides }
          : {}),
        metadata: {
          prompt_sweep: true,
          prompt_name: options.promptName,
          prompt_version: ver,
          prompt_id: promptRecord.prompt_id,
          missing_variable_item_count: missingVarItems,
        },
      });
      rawEntries.push({
        version: ver,
        prompt_id: promptRecord.prompt_id,
        experiment_id: expOut.experiment.experiment_id,
        evaluated_items: expOut.experiment.evaluated_items,
        pass_rate: expOut.experiment.pass_rate,
        mean_composite_score: computeMeanCompositeScore(
          expOut.experiment.metric_summaries,
        ),
        missing_variable_item_count: missingVarItems,
        metric_summaries: expOut.experiment.metric_summaries,
      });
    }
  }

  const baselineEntry = rawEntries[0]!;
  const sorted = [...rawEntries].sort((a, b) => {
    if (b.pass_rate !== a.pass_rate) return b.pass_rate - a.pass_rate;
    if (b.mean_composite_score !== a.mean_composite_score) {
      return b.mean_composite_score - a.mean_composite_score;
    }
    if (a.missing_variable_item_count !== b.missing_variable_item_count) {
      return a.missing_variable_item_count - b.missing_variable_item_count;
    }
    return a.version.localeCompare(b.version);
  });

  const rankings: PromptVersionSweepEntry[] = sorted.map((entry, idx) => {
    let vsBaseline: PromptVersionSweepEntry["vs_baseline"] = null;
    if (entry.version !== baselineEntry.version) {
      const passDelta = round4(entry.pass_rate - baselineEntry.pass_rate);
      const meanDelta = round4(
        entry.mean_composite_score - baselineEntry.mean_composite_score,
      );
      let verdict: ExperimentComparisonVerdict = "neutral";
      if (passDelta >= tolerance || (Math.abs(passDelta) < tolerance && meanDelta >= tolerance)) {
        verdict = "improved";
      } else if (
        passDelta <= -tolerance ||
        (Math.abs(passDelta) < tolerance && meanDelta <= -tolerance)
      ) {
        verdict = "regressed";
      }
      vsBaseline = {
        pass_rate_delta: passDelta,
        mean_score_delta: meanDelta,
        verdict,
      };
    }
    return {
      rank: idx + 1,
      ...entry,
      vs_baseline: vsBaseline,
    };
  });

  return {
    swept_at: storage.now(),
    dry_run: dryRun,
    namespace_id: ns,
    repository_id: options.repositoryId ?? dataset.repository_id,
    dataset_id: options.datasetId,
    prompt_name: options.promptName,
    baseline_version: baselineEntry.version,
    winner_version: rankings[0]!.version,
    evaluated_version_count: rankings.length,
    rankings,
  };
}

// ============================================================================
// 8. Statistical & Structural Trace Anomaly Detector
// ============================================================================

export type TraceAnomalyKind =
  | "latency_outlier"
  | "token_outlier"
  | "cost_outlier"
  | "tool_retry_storm"
  | "error_span_cascade"
  | "silent_empty_completion";

export interface TraceAnomalyFinding {
  trace_id: string;
  name: string;
  agent_id: string | null;
  repository_id: string | null;
  task_id: string | null;
  status: AgentTrace["status"];
  severity: "warning" | "critical";
  kinds: TraceAnomalyKind[];
  reasons: string[];
  metrics: {
    duration_ms: number | null;
    total_tokens: number;
    total_cost_usd: number;
    error_span_count: number;
    max_same_tool_calls: number;
  };
}

export interface TraceDistributionStats {
  sample_count: number;
  median: number;
  p95: number;
  mean: number;
  stddev: number;
  iqr: number;
}

export interface DetectTraceAnomaliesOptions {
  namespaceId?: string;
  authorizedNamespaces?: string[];
  repositoryId?: string;
  agentId?: string;
  taskId?: string;
  sinceIso?: string;
  limit?: number;
  zScoreThreshold?: number;
  medianMultiplier?: number;
  toolLoopThreshold?: number;
}

export interface TraceAnomalyReport {
  analyzed_at: string;
  scanned_trace_count: number;
  anomalous_trace_count: number;
  anomaly_rate: number;
  counts_by_kind: Record<string, number>;
  baselines: {
    duration_ms: TraceDistributionStats;
    total_tokens: TraceDistributionStats;
    total_cost_usd: TraceDistributionStats;
  };
  anomalies: TraceAnomalyFinding[];
}

function computeDistribution(values: number[]): TraceDistributionStats & { q3: number } {
  if (values.length === 0) {
    return { sample_count: 0, median: 0, p95: 0, mean: 0, stddev: 0, iqr: 0, q3: 0 };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  const quantile = (q: number): number => {
    const pos = (n - 1) * q;
    const base = Math.floor(pos);
    const rest = pos - base;
    const next = sorted[base + 1] ?? sorted[base]!;
    return sorted[base]! + rest * (next - sorted[base]!);
  };
  const q1 = quantile(0.25);
  const median = quantile(0.5);
  const q3 = quantile(0.75);
  const p95 = quantile(0.95);
  const iqr = Math.max(0, q3 - q1);
  const mean = sorted.reduce((acc, v) => acc + v, 0) / n;
  const variance = sorted.reduce((acc, v) => acc + (v - mean) ** 2, 0) / n;
  const stddev = Math.sqrt(variance);

  return {
    sample_count: n,
    median: round4(median),
    p95: round4(p95),
    mean: round4(mean),
    stddev: round4(stddev),
    iqr: round4(iqr),
    q3: round4(q3),
  };
}

function isStatisticalOutlier(
  value: number,
  stats: TraceDistributionStats & { q3: number },
  zThreshold: number,
  medianMultiplier: number,
): boolean {
  if (stats.sample_count < 3 || value <= 0) return false;
  const zScore = stats.stddev > 0 ? (value - stats.mean) / stats.stddev : 0;
  if (zScore >= zThreshold) return true;
  const iqrFence = stats.q3 + 1.5 * stats.iqr;
  if (stats.median > 0 && value >= stats.median * medianMultiplier && value > iqrFence) {
    return true;
  }
  return false;
}

/**
 * Scans production `AgentTrace`s and flags statistical outliers (latency,
 * token, and cost spikes via hybrid z-score + Tukey IQR/median fence) alongside
 * structural execution pathologies (repeated tool-retry storms, error-span
 * cascades, and silent empty completions).
 */
export function detectTraceAnomalies(
  storage: StorageAdapter,
  options: DetectTraceAnomaliesOptions = {},
): TraceAnomalyReport {
  const allowedNs =
    options.authorizedNamespaces && options.authorizedNamespaces.length > 0
      ? new Set(options.authorizedNamespaces)
      : null;

  if (allowedNs && options.namespaceId && !allowedNs.has(options.namespaceId)) {
    throw namespaceForbidden("trace", options.namespaceId, options.namespaceId);
  }

  const limit = Math.max(1, Math.min(options.limit ?? 200, 1000));
  const zThreshold = options.zScoreThreshold ?? 2.5;
  const medianMultiplier = options.medianMultiplier ?? 3.0;
  const toolLoopThreshold = Math.max(2, options.toolLoopThreshold ?? 4);

  const rawTraces = storage
    .listTraces({
      namespaceId: options.namespaceId,
      repositoryId: options.repositoryId,
      agentId: options.agentId,
      taskId: options.taskId,
      limit,
    })
    .filter((t) => {
      if (allowedNs && !allowedNs.has(t.namespace_id)) return false;
      if (options.sinceIso && t.started_at < options.sinceIso) return false;
      return true;
    });

  const durationVals = rawTraces
    .map((t) => t.duration_ms)
    .filter((v): v is number => v !== null && v >= 0);
  const tokenVals = rawTraces.map((t) => t.token_usage.total_tokens);
  const costVals = rawTraces.map((t) => t.total_cost_usd);

  const durStats = computeDistribution(durationVals);
  const tokStats = computeDistribution(tokenVals);
  const costStats = computeDistribution(costVals);

  const countsByKind: Record<string, number> = {};
  const anomalies: TraceAnomalyFinding[] = [];

  for (const trace of rawTraces) {
    const kinds: TraceAnomalyKind[] = [];
    const reasons: string[] = [];

    if (
      trace.duration_ms !== null &&
      isStatisticalOutlier(trace.duration_ms, durStats, zThreshold, medianMultiplier)
    ) {
      kinds.push("latency_outlier");
      reasons.push(
        `duration_ms=${trace.duration_ms} exceeds baseline (median=${durStats.median}, p95=${durStats.p95})`,
      );
    }

    if (
      isStatisticalOutlier(
        trace.token_usage.total_tokens,
        tokStats,
        zThreshold,
        medianMultiplier,
      )
    ) {
      kinds.push("token_outlier");
      reasons.push(
        `total_tokens=${trace.token_usage.total_tokens} exceeds baseline (median=${tokStats.median}, p95=${tokStats.p95})`,
      );
    }

    if (
      isStatisticalOutlier(trace.total_cost_usd, costStats, zThreshold, medianMultiplier)
    ) {
      kinds.push("cost_outlier");
      reasons.push(
        `total_cost_usd=$${trace.total_cost_usd} exceeds baseline (median=$${costStats.median}, p95=$${costStats.p95})`,
      );
    }

    const spans = storage.listSpansForTrace(trace.trace_id);
    const errorSpanCount = spans.filter((s) => s.status === "error").length;
    const toolCounts = new Map<string, number>();
    let maxSameToolCalls = 0;
    let loopedToolName: string | null = null;

    for (const s of spans) {
      if (s.span_kind === "tool") {
        const nextCount = (toolCounts.get(s.name) ?? 0) + 1;
        toolCounts.set(s.name, nextCount);
        if (nextCount > maxSameToolCalls) {
          maxSameToolCalls = nextCount;
          loopedToolName = s.name;
        }
      }
    }

    if (maxSameToolCalls >= toolLoopThreshold) {
      kinds.push("tool_retry_storm");
      reasons.push(
        `tool "${loopedToolName}" called ${maxSameToolCalls} times (threshold=${toolLoopThreshold})`,
      );
    }

    if (errorSpanCount > 0) {
      kinds.push("error_span_cascade");
      reasons.push(`${errorSpanCount} span(s) ended with status="error"`);
    }

    if (trace.status === "completed" && (trace.output ?? "").trim().length === 0) {
      kinds.push("silent_empty_completion");
      reasons.push(`trace marked completed with empty output`);
    }

    if (kinds.length > 0) {
      for (const k of kinds) {
        countsByKind[k] = (countsByKind[k] ?? 0) + 1;
      }
      const isCritical =
        kinds.length >= 2 ||
        kinds.includes("tool_retry_storm") ||
        kinds.includes("cost_outlier");

      anomalies.push({
        trace_id: trace.trace_id,
        name: trace.name,
        agent_id: trace.agent_id,
        repository_id: trace.repository_id,
        task_id: trace.task_id,
        status: trace.status,
        severity: isCritical ? "critical" : "warning",
        kinds,
        reasons,
        metrics: {
          duration_ms: trace.duration_ms,
          total_tokens: trace.token_usage.total_tokens,
          total_cost_usd: trace.total_cost_usd,
          error_span_count: errorSpanCount,
          max_same_tool_calls: maxSameToolCalls,
        },
      });
    }
  }

  const stripQ3 = ({ q3: _q3, ...rest }: TraceDistributionStats & { q3: number }) => rest;

  return {
    analyzed_at: storage.now(),
    scanned_trace_count: rawTraces.length,
    anomalous_trace_count: anomalies.length,
    anomaly_rate: rawTraces.length > 0 ? round4(anomalies.length / rawTraces.length) : 0,
    counts_by_kind: countsByKind,
    baselines: {
      duration_ms: stripQ3(durStats),
      total_tokens: stripQ3(tokStats),
      total_cost_usd: stripQ3(costStats),
    },
    anomalies,
  };
}

export interface DatasetSplitBucketSpec {
  name: string;
  ratio: number;
}

export interface SplitEvalDatasetOptions {
  namespaceId?: string;
  seed?: number;
  splits?: DatasetSplitBucketSpec[];
  requireExpectedResponse?: boolean;
  minPromptLength?: number;
  dryRun?: boolean;
  authorizedNamespaces?: string[];
}

export interface SplitEvalDatasetBucketResult {
  split_name: string;
  target_ratio: number;
  actual_ratio: number;
  dataset: EvalDataset;
  item_count: number;
  source_item_ids: string[];
  items: EvalDatasetItem[];
}

export interface SplitEvalDatasetReport {
  split_at: string;
  dry_run: boolean;
  seed: number;
  source_dataset: EvalDataset;
  total_source_items: number;
  filtered_out_count: number;
  partitioned_item_count: number;
  splits: SplitEvalDatasetBucketResult[];
}

function deterministicHash32(input: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

/**
 * Deterministically partitions an `EvalDataset` into 1..10 holdout split
 * datasets (e.g. `train` 80% / `test` 20% or `train`/`val`/`test`) using
 * seed-hashed item ordering and Largest Remainder allocation so zero items are
 * dropped or leaked across buckets (`POST /v1/datasets/:datasetId/split`).
 */
export function splitEvalDataset(
  storage: StorageAdapter,
  datasetId: string,
  options: SplitEvalDatasetOptions = {},
): SplitEvalDatasetReport {
  const sourceDataset = storage.getDataset(datasetId);
  if (!sourceDataset) {
    throw catalystNotFound("dataset", datasetId);
  }

  const allowedNs =
    options.authorizedNamespaces && options.authorizedNamespaces.length > 0
      ? new Set(options.authorizedNamespaces)
      : null;

  if (allowedNs && !allowedNs.has(sourceDataset.namespace_id)) {
    throw namespaceForbidden("dataset", datasetId, sourceDataset.namespace_id);
  }
  if (options.namespaceId && options.namespaceId !== sourceDataset.namespace_id) {
    throw namespaceForbidden("dataset", datasetId, options.namespaceId);
  }

  const rawSplits =
    options.splits && options.splits.length > 0
      ? options.splits
      : [
          { name: "train", ratio: 0.8 },
          { name: "test", ratio: 0.2 },
        ];

  if (rawSplits.length < 1 || rawSplits.length > 10) {
    throw new GitameshError({
      type: "https://gitamesh.dev/problems/invalid-request",
      title: "Invalid split specification",
      status: 400,
      detail: `splits must contain between 1 and 10 buckets (got ${rawSplits.length}).`,
    });
  }

  const seenNames = new Set<string>();
  let totalRatioWeight = 0;
  for (const s of rawSplits) {
    const cleanName = s.name.trim();
    if (!cleanName) {
      throw new GitameshError({
        type: "https://gitamesh.dev/problems/invalid-request",
        title: "Invalid split bucket name",
        status: 400,
        detail: "Each split bucket must have a non-empty name.",
      });
    }
    if (seenNames.has(cleanName)) {
      throw new GitameshError({
        type: "https://gitamesh.dev/problems/invalid-request",
        title: "Duplicate split bucket name",
        status: 400,
        detail: `Duplicate split bucket name "${cleanName}".`,
      });
    }
    if (!Number.isFinite(s.ratio) || s.ratio <= 0) {
      throw new GitameshError({
        type: "https://gitamesh.dev/problems/invalid-request",
        title: "Invalid split bucket ratio",
        status: 400,
        detail: `Split bucket "${cleanName}" ratio must be > 0 (got ${String(s.ratio)}).`,
      });
    }
    seenNames.add(cleanName);
    totalRatioWeight += s.ratio;
  }

  const normalizedSplits = rawSplits.map((s) => ({
    name: s.name.trim(),
    ratio: s.ratio / totalRatioWeight,
  }));

  const seed = options.seed ?? 42;
  const dryRun = Boolean(options.dryRun);
  const minPromptLen = Math.max(0, options.minPromptLength ?? 0);
  const requireExpected = Boolean(options.requireExpectedResponse);

  const allItems = storage
    .listDatasetItems(datasetId)
    .sort((a, b) => a.item_id.localeCompare(b.item_id));

  const survivingItems = allItems.filter((item) => {
    if (minPromptLen > 0 && item.prompt.trim().length < minPromptLen) return false;
    if (requireExpected && (item.expected_response ?? "").trim().length === 0) {
      return false;
    }
    return true;
  });

  const shuffled = [...survivingItems].sort((a, b) => {
    const ha = deterministicHash32(`${seed}:${a.item_id}`);
    const hb = deterministicHash32(`${seed}:${b.item_id}`);
    return ha !== hb ? ha - hb : a.item_id.localeCompare(b.item_id);
  });

  // Largest Remainder Method for exact bucket counts summing to shuffled.length
  const totalN = shuffled.length;
  const exactQuotas = normalizedSplits.map((s, idx) => {
    const exact = totalN * s.ratio;
    const floor = Math.floor(exact);
    return { idx, floor, remainder: exact - floor };
  });
  let allocated = exactQuotas.reduce((acc, q) => acc + q.floor, 0);
  const byRemainder = [...exactQuotas].sort(
    (a, b) => b.remainder - a.remainder || a.idx - b.idx,
  );
  let remIdx = 0;
  while (allocated < totalN && remIdx < byRemainder.length) {
    byRemainder[remIdx]!.floor += 1;
    allocated += 1;
    remIdx += 1;
  }
  const countsByBucketIdx = new Map(exactQuotas.map((q) => [q.idx, q.floor]));

  const nowIso = storage.now();
  const splitResults: SplitEvalDatasetBucketResult[] = [];

  const runPartition = (): void => {
    let cursor = 0;
    normalizedSplits.forEach((s, idx) => {
      const bucketCount = countsByBucketIdx.get(idx) ?? 0;
      const sourceSlice = shuffled.slice(cursor, cursor + bucketCount);
      cursor += bucketCount;

      const childDatasetId = dryRun
        ? `ds_preview_${datasetId}_${s.name}`
        : storage.generateId("ds");
      const childDataset: EvalDataset = {
        dataset_id: childDatasetId,
        namespace_id: sourceDataset.namespace_id,
        repository_id: sourceDataset.repository_id,
        name: `${sourceDataset.name}-${s.name}`,
        description: `Split "${s.name}" (${round4(s.ratio * 100)}%, seed=${seed}) of dataset ${sourceDataset.name} (${sourceDataset.dataset_id})`,
        schema_mapping: { ...sourceDataset.schema_mapping },
        created_at: nowIso,
        updated_at: nowIso,
        metadata: {
          source_dataset_id: sourceDataset.dataset_id,
          split_name: s.name,
          target_ratio: round4(s.ratio),
          seed,
        },
      };

      if (!dryRun) {
        storage.saveDataset(childDataset);
      }

      const childItems: EvalDatasetItem[] = sourceSlice.map((srcItem, itemIdx) => {
        const newItem: EvalDatasetItem = {
          ...srcItem,
          item_id: dryRun
            ? `dsi_preview_${s.name}_${itemIdx + 1}`
            : storage.generateId("dsi"),
          dataset_id: childDatasetId,
          context: [...srcItem.context],
          expected_tools: [...srcItem.expected_tools],
          tool_calls: [...srcItem.tool_calls],
          created_at: nowIso,
          metadata: {
            ...srcItem.metadata,
            source_dataset_id: sourceDataset.dataset_id,
            source_item_id: srcItem.item_id,
            split_name: s.name,
          },
        };
        if (!dryRun) {
          storage.saveDatasetItem(newItem);
        }
        return newItem;
      });

      splitResults.push({
        split_name: s.name,
        target_ratio: round4(s.ratio),
        actual_ratio: totalN > 0 ? round4(childItems.length / totalN) : 0,
        dataset: childDataset,
        item_count: childItems.length,
        source_item_ids: sourceSlice.map((i) => i.item_id),
        items: childItems,
      });
    });
  };

  if (dryRun) {
    runPartition();
  } else {
    storage.transaction(runPartition);
  }

  return {
    split_at: nowIso,
    dry_run: dryRun,
    seed,
    source_dataset: sourceDataset,
    total_source_items: allItems.length,
    filtered_out_count: allItems.length - survivingItems.length,
    partitioned_item_count: survivingItems.length,
    splits: splitResults,
  };
}
