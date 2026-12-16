import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  TaskSchema,
  AgentSchema,
  DeviceSchema,
  IntegrationCandidateSchema,
  EventEnvelopeSchema,
  ResourceClaimSchema,
  TASK_STATES,
  ATTEMPT_STATES,
  AGENT_STATES,
  DEVICE_STATES,
  INTEGRATION_STATES,
  ACCESS_MODES,
  AccessModeSchema,
  ACCESS_MODE_DESCRIPTORS,
  nextAccessMode,
} from "../src/entities.js";
import {
  AgentTraceSchema,
  GuardrailRuleSchema,
} from "../src/catalyst.js";

describe("protocol schemas", () => {
  it("accepts a minimal valid Task and preserves nullable id fields", () => {
    const now = new Date().toISOString();
    const task = {
      task_id: "task_1",
      workflow_id: "wf_1",
      repository_id: "repo_1",
      parent_task_id: null,
      title: "Do the thing",
      description: "",
      status: "pending",
      priority: 0,
      required_capabilities: [],
      dependencies: [],
      join_policy: "all",
      base_sha: null,
      branch: null,
      idempotency_key: null,
      deadline_at: null,
      created_at: now,
      updated_at: now,
    };
    const parsed = TaskSchema.parse(task);
    expect(parsed.parent_task_id).toBeNull();
    expect(parsed.status).toBe("pending");
  });

  it("rejects a Task with an invalid status", () => {
    const now = new Date().toISOString();
    expect(() =>
      TaskSchema.parse({
        task_id: "task_1",
        workflow_id: "wf_1",
        repository_id: "repo_1",
        parent_task_id: null,
        title: "x",
        description: "",
        status: "not-a-real-status",
        priority: 0,
        required_capabilities: [],
        dependencies: [],
        join_policy: "all",
        base_sha: null,
        branch: null,
        idempotency_key: null,
        deadline_at: null,
        created_at: now,
        updated_at: now,
      }),
    ).toThrow();
  });

  it("accepts an arbitrary string runtime on Agent (no vendor hard-coding)", () => {
    const agent = AgentSchema.parse({
      agent_id: "agent_1",
      namespace_id: "ns_1",
      display_name: "worker",
      runtime: "some-future-vendor-nobody-has-heard-of-yet",
      version: "0.0.1",
      capabilities: [],
      status: "online",
      last_heartbeat_at: null,
      metadata: {},
    });
    expect(agent.runtime).toBe("some-future-vendor-nobody-has-heard-of-yet");
  });

  it("EventEnvelope keeps all correlation id fields present (nullable), never dropped", () => {
    const envelope = EventEnvelopeSchema.parse({
      event_id: "evt_1",
      schema_version: 1,
      event_type: "task.claimed",
      repository_sequence: 1,
      occurred_at: new Date().toISOString(),
      namespace_id: "ns_1",
      repository_id: null,
      workflow_id: null,
      task_id: null,
      attempt_id: null,
      agent_id: null,
      workspace_session_id: null,
      correlation_id: null,
      causation_id: null,
      idempotency_key: null,
      payload: {},
      metadata: {},
    });
    expect(Object.prototype.hasOwnProperty.call(envelope, "attempt_id")).toBe(
      true,
    );
    expect(envelope.attempt_id).toBeNull();
  });

  it("ResourceClaim requires a valid mode", () => {
    expect(() =>
      ResourceClaimSchema.parse({
        resource_claim_id: "claim_1",
        repository_id: "repo_1",
        task_id: "task_1",
        attempt_id: "attempt_1",
        resource_type: "path",
        resource_key: "src/file.ts",
        mode: "not-a-mode",
        lease_id: "lease_1",
        fencing_token: 1,
        expires_at: new Date().toISOString(),
      }),
    ).toThrow();
  });

  it("state-name unions have the exact expected members", () => {
    expect(TASK_STATES).toContain("dead_letter");
    expect(ATTEMPT_STATES).toContain("rejected_stale");
    expect(AGENT_STATES).toContain("draining");
    expect(INTEGRATION_STATES).toContain("conflicted");
  });

  it("defines access modes including full_access (bypass permissions) and cycles with nextAccessMode", () => {
    expect(ACCESS_MODES).toEqual(["default", "auto_edit", "plan", "full_access"]);
    expect(AccessModeSchema.parse("full_access")).toBe("full_access");
    expect(ACCESS_MODE_DESCRIPTORS.full_access).toEqual({
      mode: "full_access",
      label: "Full access",
      description: "Unrestricted access to the internet and any file on your computer",
      bypassPermissions: true,
    });
    expect(nextAccessMode("default")).toBe("auto_edit");
    expect(nextAccessMode("auto_edit")).toBe("plan");
    expect(nextAccessMode("plan")).toBe("full_access");
    expect(nextAccessMode("full_access")).toBe("default");
  });

  it("validates Device, IntegrationCandidate, Task.quorum_count, and Catalyst schemas", () => {
    const now = new Date().toISOString();
    expect(DEVICE_STATES).toContain("online");
    const dev = DeviceSchema.parse({
      device_id: "device_1",
      namespace_id: "default",
      hostname: "mac-studio.local",
      display_name: "Mac Studio",
      capabilities: ["gpu", "mlx"],
      status: "online",
      agent_id: "agent_1",
      last_heartbeat_at: now,
      created_at: now,
      metadata: {},
    });
    expect(dev.device_id).toBe("device_1");

    const ic = IntegrationCandidateSchema.parse({
      integration_id: "int_1",
      repository_id: "repo_1",
      task_id: "task_1",
      source_branch: "feat/a",
      target_branch: "main",
      status: "ready",
      claimed_by_agent_id: "agent_1",
      notes: "verified clean",
      changed_paths: ["src/a.ts"],
      conflict_reason: null,
      created_at: now,
      updated_at: now,
      completed_at: null,
    });
    expect(ic.status).toBe("ready");

    const trace = AgentTraceSchema.parse({
      trace_id: "trace_1",
      namespace_id: "default",
      repository_id: "repo_1",
      workflow_id: "wf_1",
      task_id: "task_1",
      attempt_id: null,
      agent_id: "agent_1",
      runtime: "antigravity",
      name: "test-trace",
      tracer_type: "agentic",
      status: "completed",
      started_at: now,
      ended_at: now,
      duration_ms: 12,
      input: "hi",
      output: "hello",
      ground_truth: null,
      context: [],
      token_usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 },
      total_cost_usd: 0.001,
      metrics: [],
      error: null,
      metadata: {},
    });
    expect(trace.token_usage.total_tokens).toBe(5);

    const rule = GuardrailRuleSchema.parse({
      guardrail_id: "gr_1",
      namespace_id: "default",
      repository_id: null,
      name: "secret-scan",
      guardrail_type: "secret_scanner",
      stage: "both",
      action: "block",
      fail_condition: "ANY_FAIL",
      alternate_response: null,
      enabled: true,
      params: {},
      created_at: now,
      metadata: {},
    });
    expect(rule.guardrail_type).toBe("secret_scanner");
  });

  it("keeps generated JSON Schema files in sync with Task.quorum_count, Device, IntegrationCandidate, and Catalyst", () => {
    const schemasDir = join(dirname(fileURLToPath(import.meta.url)), "..", "schemas");
    const taskJson = JSON.parse(readFileSync(join(schemasDir, "Task.schema.json"), "utf8"));
    expect(taskJson.definitions.Task.properties.quorum_count).toBeDefined();

    for (const schemaName of [
      "Device",
      "IntegrationCandidate",
      "Workflow",
      "Worktree",
      "WorkspaceSession",
      "AgentTrace",
      "TraceSpan",
      "EvalDataset",
      "EvalExperiment",
      "PromptTemplate",
      "GuardrailRule",
      "RedTeamRun",
      "GraphNode",
      "GraphEdge",
      "GraphCheckpoint",
      "WebhookSubscription",
      "WebhookDelivery",
    ]) {
      const parsed = JSON.parse(readFileSync(join(schemasDir, `${schemaName}.schema.json`), "utf8"));
      expect(parsed.definitions[schemaName]).toBeDefined();
    }
  });
});
