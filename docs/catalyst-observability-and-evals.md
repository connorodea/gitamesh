# Gitamesh Catalyst: Agentic Tracing, Evaluations, Guardrails & Red-Teaming

Gitamesh includes a built-in, self-hosted agent observability, evaluation, prompt-registry, guardrail, and red-teaming subsystem inspired by [RagaAI Catalyst](https://github.com/raga-ai-hub/RagaAI-Catalyst) (Apache-2.0) and implemented natively in TypeScript across `@gitamesh/protocol`, `@gitamesh/core`, `@gitamesh/storage-sqlite`, `@gitamesh/storage-postgres`, `apps/daemon`, `@gitamesh/sdk`, `@gitamesh/cli`, and `@gitamesh/mcp-server`.

All entities (`AgentTrace`, `EvalDataset`, `EvalExperiment`, `PromptTemplate`, `GuardrailRule`, `RedTeamRun`) enforce **`namespace_id` tenant isolation** and work offline/locally with zero external API keys required.

---

## 1. Agentic Tracing, Timeline & Multi-Agent Execution Graph

Every live agent execution dispatched through `AgentRunner` (`gitamesh steer`, `gitamesh agent exec`, `gitamesh task run`, `POST /v1/agents/:id/execute`) is **automatically traced** with input/output guardrails, duration, token estimates, and status.

### CLI Usage
```bash
# Start & complete a custom trace with nested LLM/tool/handoff spans
gitamesh trace start --name "audit-pr-171" --agent-id agent_5_9 --input "Verify FFmpeg 7.1.5 gate"
gitamesh trace span <traceId> --kind tool --name "modal_gate" --duration-ms 4200 --output "1897 passed"
gitamesh trace span <traceId> --kind handoff --agent-id agent_5_9 --peer-agent-id agent_2_6 --name "report_gate"
gitamesh trace end <traceId> --status completed --output "Gate green on FFmpeg 7.1.5"

# Inspect waterfall timeline + multi-agent execution graph
gitamesh trace list
gitamesh trace show <traceId>

# Evaluate a trace or span directly
gitamesh trace eval <traceId> --metric faithfulness:gte=0.7 --metric trajectory_efficiency:gte=0.8
```

### TypeScript SDK (`GitameshTracer`)
```ts
import { GitameshClient, GitameshTracer } from "@gitamesh/sdk";

const client = new GitameshClient({ baseUrl: "http://127.0.0.1:8787", token: process.env.GITAMESH_TOKEN });
const tracer = new GitameshTracer({ client, agentId: "agent_1_3", runtime: "antigravity" });

const { result, traceId } = await tracer.withTrace("solve-task", { input: "Fix auth header" }, async () => {
  const hits = await tracer.traceTool("grep_repo", { input: "Authorization" }, async () => searchRepo());
  return tracer.traceLlm("draft_patch", { model: "gemini-4", provider: "google", input: hits }, async () => generateFix(hits));
});
```

---

## 2. Dataset Management & Synthetic Data Generation

Supports JSON items, RFC 4180 CSV import with custom `schema_mapping` (`Query -> prompt`, `Expected -> expected_response`), trace-to-dataset ingestion, and synthetic generation (`qa`, `multi_hop`, `edge_case`, `tool_use`, `adversarial`):

```bash
gitamesh dataset create --name "rag-bench" --from-csv ./qa.csv --map Query=prompt --map Expected=expected_response
gitamesh dataset from-traces <datasetId> --agent-id agent_5_9 --limit 25
gitamesh dataset synthesize <datasetId> --file README.md --strategy multi_hop --count 10
gitamesh dataset show <datasetId>
```

---

## 3. Evaluation & Experiments Engine (15 Built-In Metrics)

Built-in evaluators (`gitamesh eval metrics`):
- **RAG**: `faithfulness`, `hallucination`, `answer_relevancy`, `context_precision`, `context_recall`
- **Agentic**: `tool_call_accuracy`, `trajectory_efficiency`
- **Quality & Deterministic**: `exact_match`, `f1_overlap`, `completeness`, `json_validity`, `regex_match`
- **Safety & SLA Budgets**: `toxicity_safety`, `pii_leakage` (SSN, Luhn credit card, email, phone, AWS/GitHub/JWT/Gitamesh tokens), `latency_cost_budget`

```bash
# Stateless one-shot score
gitamesh eval score \
  --prompt "Which port does Gitamesh use?" \
  --response "Gitamesh listens on 127.0.0.1:8787." \
  --context "Default daemon port is 8787 on loopback 127.0.0.1." \
  --metric faithfulness:gte=0.75 \
  --metric hallucination:lte=0.25 \
  --metric pii_leakage:eq=0

# Dataset experiment + incremental append_metrics on newly added items
gitamesh eval run --dataset-id <datasetId> --name "v1-eval" --metric faithfulness:gte=0.7 --metric completeness:gte=0.6
gitamesh eval append <experimentId> --metric pii_leakage:eq=0
gitamesh eval show <experimentId>
```

---

## 4. Prompt Registry, Guardrails & Red-Teaming

```bash
# Versioned Prompt Registry
gitamesh prompt save --name "code-review" --system "Review {{repo}}" --template "Diff: {{diff}}"
gitamesh prompt compile code-review --var repo=video-studio --var diff="+12 -3"

# Runtime Guardrails (automatically enforced on AgentRunner input/output!)
gitamesh guardrail create --name "Mask PII" --type pii_detector --stage output --action mask
gitamesh guardrail create --name "Block Injections" --type prompt_injection --stage input --action block
gitamesh guardrail check --stage output --text "Reach me at user@example.com"

# Adversarial Red-Teaming Suite (8 built-in detectors + dataset export)
gitamesh redteam detectors
gitamesh redteam run --name "pre-release-audit" --description "Gitamesh coordinator" --export-dataset "redteam-regression"
```

---

## 5. MCP Tools (`@gitamesh/mcp-server`)

All 18 Catalyst tools are exposed automatically to Antigravity (`agy`), Claude Code, and Codex over `gitamesh-mcp`:
- Tracing: `gitamesh_start_trace`, `gitamesh_end_trace`, `gitamesh_record_span`, `gitamesh_get_trace`, `gitamesh_list_traces`, `gitamesh_evaluate_trace`
- Datasets: `gitamesh_create_dataset`, `gitamesh_add_dataset_items`, `gitamesh_generate_synthetic_data`, `gitamesh_list_datasets`
- Evaluations: `gitamesh_list_eval_metrics`, `gitamesh_score_output`, `gitamesh_run_evaluation`, `gitamesh_get_evaluation`
- Prompts, Guardrails & Red-Teaming: `gitamesh_save_prompt`, `gitamesh_compile_prompt`, `gitamesh_create_guardrail`, `gitamesh_check_guardrails`, `gitamesh_run_redteam`
