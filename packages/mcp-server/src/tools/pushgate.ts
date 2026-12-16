import { z } from "zod";
import type { DaemonClient } from "../internal-client.js";

function failFromDaemon(
  res: Extract<Awaited<ReturnType<DaemonClient["getPushgateState"]>>, { ok: false }>,
) {
  if (res.unreachable) {
    return {
      ok: false,
      error: "daemon_unreachable",
      detail: res.detail,
    };
  }
  return {
    ok: false,
    error: "daemon_error",
    status: res.status,
    problem: res.problem,
  };
}

export const PushgateStatusInputSchema = z.object({
  workspaceDir: z
    .string()
    .optional()
    .describe("Optional workspace path to inspect .gemini / .claude / .cursor / .codex hook integration."),
  auditLimit: z
    .number()
    .int()
    .positive()
    .max(500)
    .optional()
    .describe("Max recent Pushgate audit entries to include (default 25)."),
});

export async function handlePushgateStatus(
  input: z.infer<typeof PushgateStatusInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.getPushgateState({
    ...(input.workspaceDir ? { workspace_dir: input.workspaceDir } : {}),
    ...(input.auditLimit !== undefined ? { audit_limit: input.auditLimit } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  const evalObj =
    typeof res.data.evaluation === "object" && res.data.evaluation !== null
      ? (res.data.evaluation as Record<string, unknown>)
      : {};
  return { ok: true, ...evalObj, ...res.data };
}

export const PushgateConfigureInputSchema = z.object({
  mode: z
    .enum(["smart", "always", "away", "off"])
    .optional()
    .describe("Pushgate approval mode: smart (default), always, away, or off."),
  server: z.string().url().optional().describe("ntfy server URL (default https://ntfy.sh)."),
  topic: z.string().min(1).optional().describe("ntfy topic name for push notifications."),
  secret: z
    .string()
    .min(1)
    .optional()
    .describe("HMAC-SHA256 signing secret for lock-screen approval links."),
  rotateSecret: z
    .boolean()
    .optional()
    .describe("Rotate the HMAC-SHA256 signing secret to a fresh random value."),
  idleThresholdSeconds: z
    .number()
    .int()
    .min(5)
    .max(86400)
    .optional()
    .describe("System idle threshold in seconds before away/smart mode considers the user away."),
  timeoutSeconds: z
    .number()
    .int()
    .min(10)
    .max(86400)
    .optional()
    .describe("Approval timeout in seconds."),
  timeoutAction: z
    .enum(["deny", "allow", "fallback"])
    .optional()
    .describe("Fallback action if an approval request times out."),
  desktopBell: z
    .boolean()
    .optional()
    .describe("Enable/disable native desktop alert + sound chime."),
  sound: z.string().min(1).optional().describe("macOS system sound name (e.g. Glass, Ping, Purr)."),
  notifyLevel: z
    .enum(["all", "important", "errors"])
    .optional()
    .describe("Push notification verbosity level."),
  routes: z
    .record(z.string(), z.string())
    .optional()
    .describe("Regex pattern -> ntfy topic team routing rules."),
  ruleAction: z
    .enum(["add", "remove", "clear"])
    .optional()
    .describe("Optional policy rule mutation action (add, remove, or clear)."),
  ruleActionDecision: z
    .enum(["allow", "gate", "deny"])
    .optional()
    .describe("When ruleAction='add', the rule decision: allow, gate, or deny."),
  ruleTool: z
    .string()
    .optional()
    .describe("When ruleAction='add', tool name or '*' wildcard."),
  rulePattern: z
    .string()
    .optional()
    .describe("When ruleAction='add', regex pattern matched against command/file/input."),
  ruleIndex: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe("When ruleAction='remove', 0-based index of the rule to remove."),
  ruleId: z
    .string()
    .optional()
    .describe("When ruleAction='remove', rule id to remove."),
});

export async function handlePushgateConfigure(
  input: z.infer<typeof PushgateConfigureInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  let configResult: Record<string, unknown> | undefined;
  const hasConfigPatch =
    input.mode !== undefined ||
    input.server !== undefined ||
    input.topic !== undefined ||
    input.secret !== undefined ||
    input.rotateSecret !== undefined ||
    input.idleThresholdSeconds !== undefined ||
    input.timeoutSeconds !== undefined ||
    input.timeoutAction !== undefined ||
    input.desktopBell !== undefined ||
    input.sound !== undefined ||
    input.notifyLevel !== undefined ||
    input.routes !== undefined;

  if (hasConfigPatch || !input.ruleAction) {
    const res = await client.configurePushgate({
      ...(input.mode !== undefined ? { mode: input.mode } : {}),
      ...(input.server !== undefined ? { server: input.server } : {}),
      ...(input.topic !== undefined ? { topic: input.topic } : {}),
      ...(input.secret !== undefined ? { secret: input.secret } : {}),
      ...(input.rotateSecret !== undefined
        ? { regenerate_credentials: input.rotateSecret }
        : {}),
      ...(input.idleThresholdSeconds !== undefined
        ? { away_threshold_sec: input.idleThresholdSeconds }
        : {}),
      ...(input.timeoutSeconds !== undefined ? { timeout_sec: input.timeoutSeconds } : {}),
      ...(input.timeoutAction !== undefined ? { timeout_action: input.timeoutAction } : {}),
      ...(input.desktopBell !== undefined ? { bell: input.desktopBell } : {}),
    });
    if (!res.ok) return failFromDaemon(res);
    configResult = res.data;
  }

  if (input.ruleAction) {
    const operation = input.ruleAction === "clear" ? "replace" : input.ruleAction;
    const ruleRes = await client.managePushgateRules({
      operation,
      ...(operation === "add" && input.rulePattern && input.ruleActionDecision
        ? {
            rule: {
              name: input.ruleId ?? input.rulePattern,
              match: input.rulePattern,
              action: input.ruleActionDecision,
            },
          }
        : {}),
      ...(operation === "replace" ? { rules: [] } : {}),
      ...(input.ruleIndex !== undefined ? { index: input.ruleIndex } : {}),
      ...(input.ruleId !== undefined ? { name: input.ruleId } : {}),
    });
    if (!ruleRes.ok) return failFromDaemon(ruleRes);
    configResult = ruleRes.data;
  }

  return { ok: true, ...(configResult ?? {}) };
}

export const PushgateEvaluateInputSchema = z.object({
  toolName: z.string().min(1).describe("Tool name (e.g. Bash, Write, Edit, mcp__deploy)."),
  toolInput: z
    .record(z.string(), z.unknown())
    .optional()
    .describe("Structured tool input object (e.g. { command: 'git push --force' })."),
  idleSeconds: z
    .number()
    .nonnegative()
    .optional()
    .describe("Optional override for user system idle seconds."),
});

export async function handlePushgateEvaluate(
  input: z.infer<typeof PushgateEvaluateInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.evaluatePushgatePolicy({
    tool_name: input.toolName,
    ...(input.toolInput !== undefined ? { tool_input: input.toolInput } : {}),
    ...(input.idleSeconds !== undefined ? { idle_seconds: input.idleSeconds } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  const evalObj =
    typeof res.data.evaluation === "object" && res.data.evaluation !== null
      ? (res.data.evaluation as Record<string, unknown>)
      : {};
  return {
    ok: true,
    ...evalObj,
    ...(typeof evalObj.action === "string" ? { decision: evalObj.action } : {}),
    ...res.data,
  };
}

export const PushgateNotifyInputSchema = z.object({
  message: z.string().min(1).describe("Push notification body to send to the user's phone / desktop."),
  title: z.string().optional().describe("Notification title (default: 'Agent Update')."),
  priority: z
    .enum(["min", "low", "default", "high", "urgent"])
    .optional()
    .describe("Notification urgency priority."),
  agentId: z.string().optional().describe("Agent ID sending the notification."),
  taskId: z.string().optional().describe("Associated Gitamesh task ID."),
  deliverNtfy: z
    .boolean()
    .optional()
    .describe("Whether to publish over HTTP to the configured ntfy server."),
});

export async function handlePushgateNotify(
  input: z.infer<typeof PushgateNotifyInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const priorityMap: Record<string, number> = {
    min: 1,
    low: 2,
    default: 3,
    high: 4,
    urgent: 5,
  };
  const res = await client.sendPushgateNotification({
    title: input.title ?? "Agent Update",
    message: input.message,
    ...(input.priority !== undefined ? { priority: priorityMap[input.priority] ?? 3 } : {}),
    ...(input.agentId !== undefined ? { agent_id: input.agentId } : {}),
    ...(input.taskId !== undefined ? { task_id: input.taskId } : {}),
    ...(input.deliverNtfy !== undefined ? { dispatch_relay: input.deliverNtfy } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const PushgateAskInputSchema = z.object({
  question: z
    .string()
    .min(1)
    .describe("Question to send to the human operator's phone lock screen / dashboard."),
  options: z
    .array(z.string().min(1))
    .max(3)
    .optional()
    .describe("Up to 3 tap-to-answer multiple-choice options."),
  context: z.string().optional().describe("Brief context explaining why input is needed."),
  agentId: z.string().optional().describe("Agent ID asking the question."),
  taskId: z.string().optional().describe("Associated Gitamesh task ID."),
  timeoutSeconds: z
    .number()
    .int()
    .min(5)
    .max(3600)
    .optional()
    .describe("Timeout in seconds."),
  waitMs: z
    .number()
    .int()
    .min(0)
    .max(600000)
    .optional()
    .describe("Optional bounded long-poll duration in ms to wait for human response."),
  deliverNtfy: z
    .boolean()
    .optional()
    .describe("Whether to publish over HTTP to the configured ntfy server."),
});

export async function handlePushgateAsk(
  input: z.infer<typeof PushgateAskInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.askPushgateQuestion({
    question: input.question,
    ...(input.context !== undefined ? { title: input.context } : {}),
    ...(input.options !== undefined ? { options: input.options } : {}),
    ...(input.agentId !== undefined ? { agent_id: input.agentId } : {}),
    ...(input.taskId !== undefined ? { task_id: input.taskId } : {}),
    ...(input.timeoutSeconds !== undefined ? { timeout_sec: input.timeoutSeconds } : {}),
    ...(input.waitMs !== undefined ? { wait_ms: input.waitMs } : {}),
    ...(input.deliverNtfy !== undefined ? { dispatch_relay: input.deliverNtfy } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const PushgateGateInputSchema = z.object({
  action: z
    .string()
    .min(1)
    .describe("Description of the action or command requiring human approval."),
  reason: z.string().optional().describe("Why this action is needed and any associated risks."),
  risk: z
    .enum(["low", "medium", "high"])
    .optional()
    .describe("Explicit risk level override (otherwise classified automatically)."),
  toolName: z.string().optional().describe("Tool name (default: ManualGate)."),
  toolInput: z
    .record(z.string(), z.unknown())
    .optional()
    .describe("Structured tool input object."),
  agentId: z.string().optional().describe("Agent ID requesting approval."),
  taskId: z
    .string()
    .optional()
    .describe("Optional Gitamesh task ID (synced with awaiting_approval task state on resolve)."),
  timeoutSeconds: z
    .number()
    .int()
    .min(5)
    .max(3600)
    .optional()
    .describe("Approval timeout in seconds."),
  waitMs: z
    .number()
    .int()
    .min(0)
    .max(600000)
    .optional()
    .describe("Optional bounded long-poll duration in ms to wait for human decision."),
  deliverNtfy: z
    .boolean()
    .optional()
    .describe("Whether to publish over HTTP to the configured ntfy server."),
});

export async function handlePushgateGate(
  input: z.infer<typeof PushgateGateInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.requestPushgateApproval({
    action: input.action,
    ...(input.reason !== undefined ? { title: input.reason } : {}),
    ...(input.risk !== undefined ? { risk: input.risk } : {}),
    ...(input.toolName !== undefined ? { tool_name: input.toolName } : {}),
    ...(input.toolInput !== undefined ? { tool_input: input.toolInput } : {}),
    ...(input.agentId !== undefined ? { agent_id: input.agentId } : {}),
    ...(input.taskId !== undefined ? { task_id: input.taskId } : {}),
    ...(input.timeoutSeconds !== undefined ? { timeout_sec: input.timeoutSeconds } : {}),
    ...(input.waitMs !== undefined ? { wait_ms: input.waitMs } : {}),
    ...(input.deliverNtfy !== undefined ? { dispatch_relay: input.deliverNtfy } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const PushgateResolveInputSchema = z.object({
  requestId: z.string().min(1).describe("Pending Pushgate request ID (req_...)."),
  decision: z
    .string()
    .min(1)
    .describe("Resolution decision: 'ALLOW', 'DENY', 'allow', 'deny', 'CHOICE_0', or option label."),
  customResponse: z
    .string()
    .optional()
    .describe("Free-text answer or rejection reason."),
  signature: z
    .string()
    .optional()
    .describe("Optional 24-character HMAC-SHA256 signature from lock-screen action button."),
  resolvedBy: z
    .string()
    .optional()
    .describe("Who resolved the request (e.g. dashboard, ntfy, agent_id)."),
});

export async function handlePushgateResolve(
  input: z.infer<typeof PushgateResolveInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const normalizedDecision =
    input.decision.toLowerCase() === "allow"
      ? "ALLOW"
      : input.decision.toLowerCase() === "deny"
        ? "DENY"
        : input.decision;
  const res = await client.resolvePushgateRequest({
    req_id: input.requestId,
    decision: normalizedDecision,
    ...(input.customResponse !== undefined ? { free_text: input.customResponse } : {}),
    ...(input.signature !== undefined ? { sig: input.signature } : {}),
    ...(input.resolvedBy !== undefined ? { resolved_by: input.resolvedBy } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const PushgateHookInputSchema = z.object({
  agent: z
    .enum(["claude", "gemini", "antigravity", "cursor", "codex"])
    .describe("Coding agent format: claude, gemini, antigravity, cursor, or codex."),
  event: z
    .enum([
      "PreToolUse",
      "BeforeTool",
      "beforeShellExecution",
      "beforeMcpExecution",
      "Stop",
      "AfterAgent",
      "stop",
      "notify",
    ])
    .describe("Native agent hook event name."),
  payload: z
    .record(z.string(), z.unknown())
    .optional()
    .describe("Raw hook JSON payload object from the coding agent."),
  idleSeconds: z
    .number()
    .nonnegative()
    .optional()
    .describe("Optional override for user system idle seconds."),
  createRequestOnGate: z
    .boolean()
    .optional()
    .describe("Whether to create a pending Pushgate approval request when outcome is gate (default true)."),
  waitMs: z
    .number()
    .int()
    .min(0)
    .max(120000)
    .optional()
    .describe("Optional bounded long-poll wait in ms for operator resolution."),
});

export async function handlePushgateHook(
  input: z.infer<typeof PushgateHookInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.invokePushgateHook({
    agent: input.agent,
    event: input.event,
    payload: input.payload ?? {},
    ...(input.idleSeconds !== undefined ? { idle_seconds: input.idleSeconds } : {}),
    ...(input.createRequestOnGate !== undefined
      ? { create_request_on_gate: input.createRequestOnGate }
      : {}),
    ...(input.waitMs !== undefined ? { wait_ms: input.waitMs } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}

export const PushgateAnalyticsInputSchema = z.object({
  namespaceId: z.string().optional().describe("Optional tenant namespace ID."),
  auditLimit: z
    .number()
    .int()
    .min(1)
    .max(2000)
    .optional()
    .describe("Maximum recent audit entries to analyze (default 500)."),
});

export async function handlePushgateAnalytics(
  input: z.infer<typeof PushgateAnalyticsInputSchema>,
  client: DaemonClient,
): Promise<Record<string, unknown>> {
  const res = await client.getPushgateAnalytics({
    ...(input.namespaceId ? { namespaceId: input.namespaceId } : {}),
    ...(input.auditLimit !== undefined ? { auditLimit: input.auditLimit } : {}),
  });
  if (!res.ok) return failFromDaemon(res);
  return { ok: true, ...res.data };
}
