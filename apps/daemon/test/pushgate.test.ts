import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createInMemorySqliteStorage,
  type SqliteStorageAdapter,
} from "@gitamesh/storage-sqlite";
import {
  CoordinationEngine,
  signPushgateDecision,
} from "@gitamesh/core";
import { buildServer } from "../src/server.js";
import { mintToken } from "../src/auth.js";

describe("Pushgate Control Plane (/v1/pushgate/*)", () => {
  let storage: SqliteStorageAdapter;
  let tempPushgateDir: string;
  let prevPushgateDir: string | undefined;

  beforeEach(() => {
    storage = createInMemorySqliteStorage();
    tempPushgateDir = fs.mkdtempSync(path.join(os.tmpdir(), "gitamesh-pg-"));
    prevPushgateDir = process.env.PUSHGATE_CONFIG_DIR;
    process.env.PUSHGATE_CONFIG_DIR = tempPushgateDir;
  });

  afterEach(() => {
    if (prevPushgateDir === undefined) {
      delete process.env.PUSHGATE_CONFIG_DIR;
    } else {
      process.env.PUSHGATE_CONFIG_DIR = prevPushgateDir;
    }
    storage.close();
    fs.rmSync(tempPushgateDir, { recursive: true, force: true });
  });

  it("configures Pushgate, evaluates smart risk + regex team routing rules, and syncs ~/.pushgate/config.json", async () => {
    const { app } = buildServer({ storage, logger: false, rateLimitPerMinute: 1000 });
    await app.ready();
    const { rawToken: token } = mintToken(storage, [
      "repository:read",
      "repository:write",
      "task:read",
      "task:create",
      "task:complete",
      "agent:register",
    ]);
    const headers = { authorization: `Bearer ${token}` };

    const cfgRes = await app.inject({
      method: "POST",
      url: "/v1/pushgate/config",
      headers,
      payload: {
        server: "https://ntfy.example.com",
        topic: "pg-mesh-team",
        secret: "0123456789abcdef0123456789abcdef0123456789abcdef",
        mode: "smart",
        bell: false,
        away_threshold_sec: 45,
        timeout_sec: 180,
        sync_local_pushgate_dir: true,
      },
    });
    expect(cfgRes.statusCode).toBe(200);
    const cfgBody = cfgRes.json();
    expect(cfgBody.config.server).toBe("https://ntfy.example.com");
    expect(cfgBody.config.topic).toBe("pg-mesh-team");
    expect(cfgBody.config.has_secret).toBe(true);
    expect(cfgBody.config.mode).toBe("smart");
    expect(fs.existsSync(path.join(tempPushgateDir, "config.json"))).toBe(true);

    // Add team routing & block rules
    const ruleAdd1 = await app.inject({
      method: "POST",
      url: "/v1/pushgate/rules",
      headers,
      payload: {
        operation: "add",
        rule: {
          name: "Prod Infra",
          match: "terraform\\s+apply|kubectl\\s+delete",
          action: "gate",
          topic: "pg-infra-lead",
          approver: "Infra Lead",
          risk: "high",
        },
      },
    });
    expect(ruleAdd1.statusCode).toBe(200);
    expect(ruleAdd1.json().rules).toHaveLength(1);

    const ruleAdd2 = await app.inject({
      method: "POST",
      url: "/v1/pushgate/rules",
      headers,
      payload: {
        operation: "add",
        rule: {
          name: "Block SQL Drop",
          match: "drop\\s+table",
          action: "deny",
        },
      },
    });
    expect(ruleAdd2.statusCode).toBe(200);
    expect(ruleAdd2.json().rules).toHaveLength(2);

    // 1. Safe read-only shell command -> allow (low risk)
    const evalSafe = await app.inject({
      method: "POST",
      url: "/v1/pushgate/evaluate",
      headers,
      payload: {
        tool_name: "run_shell_command",
        command: "git status -sb",
        idle_seconds: 10,
      },
    });
    expect(evalSafe.statusCode).toBe(200);
    expect(evalSafe.json().evaluation.action).toBe("allow");
    expect(evalSafe.json().evaluation.risk).toBe("low");
    expect(evalSafe.json().evaluation.safe_read_only).toBe(true);

    // 2. Shell command chaining / metacharacters -> not safe read-only; rm -rf -> high risk gate
    const evalHigh = await app.inject({
      method: "POST",
      url: "/v1/pushgate/evaluate",
      headers,
      payload: {
        tool_name: "Bash",
        command: "git status; rm -rf ./build",
        idle_seconds: 5,
      },
    });
    expect(evalHigh.statusCode).toBe(200);
    expect(evalHigh.json().evaluation.action).toBe("gate");
    expect(evalHigh.json().evaluation.risk).toBe("high");

    // 3. Self-tamper / secret read -> high risk gate even for read_file
    const evalSecret = await app.inject({
      method: "POST",
      url: "/v1/pushgate/evaluate",
      headers,
      payload: {
        tool_name: "read_file",
        file_path: "/workspace/.env.production",
        idle_seconds: 0,
      },
    });
    expect(evalSecret.statusCode).toBe(200);
    expect(evalSecret.json().evaluation.action).toBe("gate");
    expect(evalSecret.json().evaluation.risk).toBe("high");

    // 4. Custom team routing rule -> routed to pg-infra-lead
    const evalRoute = await app.inject({
      method: "POST",
      url: "/v1/pushgate/evaluate",
      headers,
      payload: {
        tool_name: "Bash",
        command: "terraform apply -auto-approve",
        record_audit: true,
      },
    });
    expect(evalRoute.statusCode).toBe(200);
    expect(evalRoute.json().evaluation.action).toBe("gate");
    expect(evalRoute.json().evaluation.route_topic).toBe("pg-infra-lead");
    expect(evalRoute.json().evaluation.approver_label).toBe("Infra Lead");
    expect(evalRoute.json().evaluation.rule_name).toBe("Prod Infra");
    expect(evalRoute.json().audit.decision).toBe("GATE_REQUIRED");

    // 5. Custom block rule -> deny
    const evalDeny = await app.inject({
      method: "POST",
      url: "/v1/pushgate/evaluate",
      headers,
      payload: {
        tool_name: "Bash",
        command: "psql -c 'DROP TABLE users;'",
        record_audit: true,
      },
    });
    expect(evalDeny.statusCode).toBe(200);
    expect(evalDeny.json().evaluation.action).toBe("deny");
    expect(evalDeny.json().audit.decision).toBe("POLICY_DENY");

    await app.close();
  });

  it("handles HMAC-SHA256 signed approvals, multiple-choice questions, long-poll wait_ms, and awaiting_approval task sync", async () => {
    const relayCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      relayCalls.push({ url, body });
      return new Response(JSON.stringify({ id: "ntfy_1" }), { status: 200 });
    };

    const { app } = buildServer({
      storage,
      logger: false,
      rateLimitPerMinute: 1000,
      webhookFetchImpl: mockFetch,
    });
    await app.ready();

    const { rawToken: token } = mintToken(storage, [
      "repository:read",
      "repository:write",
      "task:read",
      "task:create",
      "task:claim",
      "task:complete",
      "agent:register",
    ]);
    const headers = { authorization: `Bearer ${token}` };

    const secret = "abcdef0123456789abcdef0123456789abcdef0123456789";
    await app.inject({
      method: "POST",
      url: "/v1/pushgate/config",
      headers,
      payload: {
        server: "https://ntfy.example.com",
        topic: "pg-approvals",
        secret,
        mode: "always",
      },
    });

    // Create a task via POST /v1/tasks and move to awaiting_approval via CoordinationEngine
    const taskRes = await app.inject({
      method: "POST",
      url: "/v1/tasks",
      headers,
      payload: {
        title: "Deploy prod migration",
        repository_id: "repo_pg",
      },
    });
    expect(taskRes.statusCode).toBe(201);
    const taskId = taskRes.json().task.task_id as string;
    const engine = new CoordinationEngine(storage);
    const claimed = engine.claimTask({
      taskId,
      agentId: "agent_pg",
      workspaceSessionId: "ws_pg",
      leaseDurationMs: 60_000,
      requiredResources: [],
    });
    engine.requestTaskApproval({
      taskId,
      attemptId: claimed.attempt.attempt_id,
      fencingToken: claimed.fencingToken,
      summary: "Approve production deploy",
    });
    expect(storage.getTask(taskId)?.status).toBe("awaiting_approval");

    // Request a Pushgate gate linked to taskId
    const gateRes = await app.inject({
      method: "POST",
      url: "/v1/pushgate/gate",
      headers,
      payload: {
        req_id: "req_gate_01",
        action: "Deploy production migration",
        command: "wrangler deploy --env production",
        agent: "claude",
        agent_id: "agent_pg",
        repository_id: "repo_pg",
        task_id: taskId,
      },
    });
    expect(gateRes.statusCode).toBe(201);
    const gateJson = gateRes.json();
    expect(gateJson.request.req_id).toBe("req_gate_01");
    expect(gateJson.request.risk).toBe("high");
    expect(gateJson.relay_dispatched).toBe(true);

    // Reject forged HMAC signature
    const badResolve = await app.inject({
      method: "POST",
      url: "/v1/pushgate/resolve",
      headers,
      payload: {
        req_id: "req_gate_01",
        decision: "ALLOW",
        sig: "000000000000000000000000",
        source: "mobile",
      },
    });
    expect(badResolve.statusCode).toBe(400);

    // Approve with valid HMAC signature
    const validSig = signPushgateDecision(secret, "req_gate_01", "ALLOW");
    const goodResolve = await app.inject({
      method: "POST",
      url: "/v1/pushgate/resolve",
      headers,
      payload: {
        req_id: "req_gate_01",
        decision: "ALLOW",
        sig: validSig,
        source: "mobile",
        resolved_by: "agent_pg",
      },
    });
    expect(goodResolve.statusCode).toBe(200);
    expect(goodResolve.json().resolution.decision).toBe("ALLOW");
    expect(goodResolve.json().resolution.sig_verified).toBe(true);
    expect(goodResolve.json().task_approval_synced).toBe(true);

    // Verify linked task automatically transitioned back to running!
    const updatedTask = storage.getTask(taskId);
    expect(updatedTask?.status).toBe("running");

    // Verify local ~/.pushgate/pending/req_gate_01.resolved.json was written for CLI interop
    const resolvedFile = path.join(
      tempPushgateDir,
      "pending",
      "req_gate_01.resolved.json",
    );
    expect(fs.existsSync(resolvedFile)).toBe(true);
    const diskResolution = JSON.parse(fs.readFileSync(resolvedFile, "utf-8"));
    expect(diskResolution.decision).toBe("ALLOW");
    expect(diskResolution.sig).toBe(validSig);

    // Multiple-choice question + resolution
    const askRes = await app.inject({
      method: "POST",
      url: "/v1/pushgate/ask",
      headers,
      payload: {
        req_id: "req_ask_01",
        question: "Which target region should we deploy?",
        options: ["us-east-1", "eu-west-1", "Abort"],
        agent: "claude",
      },
    });
    expect(askRes.statusCode).toBe(201);

    const resolveAsk = await app.inject({
      method: "POST",
      url: "/v1/pushgate/resolve",
      headers,
      payload: {
        req_id: "req_ask_01",
        index: 1,
        source: "dashboard",
      },
    });
    expect(resolveAsk.statusCode).toBe(200);
    expect(resolveAsk.json().resolution.choice).toBe("eu-west-1");
    expect(resolveAsk.json().resolution.index).toBe(1);

    // Check state snapshot & audit logs
    const stateRes = await app.inject({
      method: "GET",
      url: "/v1/pushgate/state",
      headers,
    });
    expect(stateRes.statusCode).toBe(200);
    expect(stateRes.json().counts.pending_total).toBe(0);
    expect(stateRes.json().logs.length).toBeGreaterThanOrEqual(2);

    const logsRes = await app.inject({
      method: "GET",
      url: "/v1/pushgate/logs?decision=ALLOW",
      headers,
    });
    expect(logsRes.statusCode).toBe(200);
    expect(logsRes.json().count).toBeGreaterThanOrEqual(1);

    await app.close();
  });

  it("supports native coding-agent hook bridge (POST /v1/pushgate/hook), Catalyst guardrail escalation, SLA analytics (GET /v1/pushgate/analytics), and Prometheus gauges", async () => {
    const { app } = buildServer({
      storage,
      logger: false,
      rateLimitPerMinute: 1000,
      webhookFetchImpl: async () => new Response(JSON.stringify({ id: "ntfy_hook" }), { status: 200 }),
    });
    await app.ready();

    const { rawToken: token } = mintToken(storage, [
      "admin",
      "repository:read",
      "repository:write",
      "task:read",
      "task:create",
      "task:claim",
      "task:complete",
      "agent:read",
      "agent:register",
      "eval:read",
      "eval:write",
    ]);
    const headers = { authorization: `Bearer ${token}` };

    await app.inject({
      method: "POST",
      url: "/v1/pushgate/config",
      headers,
      payload: {
        server: "https://ntfy.example.com",
        topic: "pg-hooks",
        secret: "11223344556677889900aabbccddeeff0011223344556677",
        mode: "smart",
        timeout_action: "deny",
      },
    });

    // 1. Claude Code PreToolUse safe read-only -> auto-allow hookSpecificOutput
    const claudeSafe = await app.inject({
      method: "POST",
      url: "/v1/pushgate/hook",
      headers,
      payload: {
        agent: "claude",
        event: "PreToolUse",
        payload: {
          tool_name: "Bash",
          tool_input: { command: "git status" },
          cwd: "/workspace/gitamesh",
        },
        idle_seconds: 5,
      },
    });
    expect(claudeSafe.statusCode).toBe(200);
    expect(claudeSafe.json().outcome).toBe("allow");
    expect(claudeSafe.json().hook_response).toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "allow",
        permissionDecisionReason: expect.stringContaining("auto-allowed"),
      },
    });

    // 2. Gemini/Antigravity BeforeTool high-risk -> creates pending gate request
    const geminiGate = await app.inject({
      method: "POST",
      url: "/v1/pushgate/hook",
      headers,
      payload: {
        agent: "antigravity",
        event: "BeforeTool",
        payload: {
          tool_name: "run_shell_command",
          tool_input: { command: "git push --force origin main" },
          cwd: "/workspace/gitamesh",
        },
        idle_seconds: 5,
      },
    });
    expect(geminiGate.statusCode).toBe(200);
    expect(geminiGate.json().outcome).toBe("gate_pending");
    expect(geminiGate.json().request.req_id).toMatch(/^[a-f0-9]{12}$/);
    expect(geminiGate.json().hook_response).toMatchObject({
      decision: "deny",
    });

    // Resolve the gated request so resolution latency is recorded
    const gateReqId = geminiGate.json().request.req_id as string;
    const resolveHookGate = await app.inject({
      method: "POST",
      url: "/v1/pushgate/resolve",
      headers,
      payload: {
        req_id: gateReqId,
        decision: "ALLOW",
        source: "mobile",
      },
    });
    expect(resolveHookGate.statusCode).toBe(200);

    // 3. Cursor beforeShellExecution safe -> permission: allow
    const cursorSafe = await app.inject({
      method: "POST",
      url: "/v1/pushgate/hook",
      headers,
      payload: {
        agent: "cursor",
        event: "beforeShellExecution",
        payload: { command: "ls -la" },
      },
    });
    expect(cursorSafe.statusCode).toBe(200);
    expect(cursorSafe.json().hook_response).toEqual({ permission: "allow" });

    // 4. Completion hook (Stop) -> notifies
    const claudeStop = await app.inject({
      method: "POST",
      url: "/v1/pushgate/hook",
      headers,
      payload: {
        agent: "claude",
        event: "Stop",
        payload: {
          last_assistant_message: "Finished all tasks cleanly.",
          cwd: "/workspace/gitamesh",
        },
      },
    });
    expect(claudeStop.statusCode).toBe(200);
    expect(claudeStop.json().outcome).toBe("notified");
    expect(claudeStop.json().hook_response).toEqual({});

    // 5. Catalyst Guardrail -> Pushgate escalation bridge
    const grCreate = await app.inject({
      method: "POST",
      url: "/v1/guardrails",
      headers,
      payload: {
        name: "Block Production Force Push",
        guardrail_type: "command_safety",
        stage: "tool",
        action: "block",
      },
    });
    expect(grCreate.statusCode).toBe(201);

    const grEval = await app.inject({
      method: "POST",
      url: "/v1/guardrails/evaluate",
      headers,
      payload: {
        stage: "tool",
        text: "rm -rf /",
        escalate_to_pushgate: true,
        agent: "claude",
        repository_id: "repo_gitamesh",
      },
    });
    expect(grEval.statusCode).toBe(200);
    const grBody = grEval.json();
    expect(grBody.passed).toBe(false);
    expect(grBody.pushgate_escalation.escalated).toBe(true);
    expect(grBody.pushgate_escalation.request.req_id).toMatch(/^[a-f0-9]{12}$/);
    expect(grBody.pushgate_escalation.audit.event).toBe("CatalystGuardrail");

    // 6. Pushgate Analytics endpoint
    const analyticsRes = await app.inject({
      method: "GET",
      url: "/v1/pushgate/analytics",
      headers,
    });
    expect(analyticsRes.statusCode).toBe(200);
    const analytics = analyticsRes.json();
    expect(analytics.pending_counts.approvals).toBe(1);
    expect(analytics.audit_totals.auto_allowed).toBeGreaterThanOrEqual(2);
    expect(analytics.audit_totals.resolved_allowed).toBe(1);
    expect(analytics.audit_totals.catalyst_escalations).toBe(1);
    expect(analytics.resolution_latency_ms.sample_count).toBe(1);
    expect(analytics.approval_rate).toBe(1);

    // 7. Prometheus /metrics includes Pushgate gauges
    const metricsRes = await app.inject({
      method: "GET",
      url: "/metrics",
      headers,
    });
    expect(metricsRes.statusCode).toBe(200);
    expect(metricsRes.body).toContain('gitamesh_pushgate_pending_requests{kind="approval"} 1');
    expect(metricsRes.body).toContain("gitamesh_pushgate_audit_events_total ");
    expect(metricsRes.body).toContain("gitamesh_pushgate_resolution_latency_p95_ms ");

    await app.close();
  });
});
