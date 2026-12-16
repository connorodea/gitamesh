import { z } from "zod";

/**
 * Pushgate human-in-the-loop push notifications, lock-screen questions,
 * smart risk classification, team routing rules, and HMAC-SHA256 signed
 * tool approvals (integrated from https://github.com/connorodea/pushgate, MIT).
 */

export const PUSHGATE_MODES = [
  "always",
  "smart",
  "away",
  "notify-only",
  "off",
] as const;
export type PushgateMode = (typeof PUSHGATE_MODES)[number];
export const PushgateModeSchema = z.enum(PUSHGATE_MODES);

export const PUSHGATE_RISK_TIERS = ["low", "medium", "high"] as const;
export type PushgateRiskTier = (typeof PUSHGATE_RISK_TIERS)[number];
export const PushgateRiskTierSchema = z.enum(PUSHGATE_RISK_TIERS);

export const PUSHGATE_RULE_ACTIONS = ["allow", "gate", "deny"] as const;
export type PushgateRuleAction = (typeof PUSHGATE_RULE_ACTIONS)[number];
export const PushgateRuleActionSchema = z.enum(PUSHGATE_RULE_ACTIONS);

export const PUSHGATE_TIMEOUT_ACTIONS = ["deny", "fallback-terminal"] as const;
export type PushgateTimeoutAction = (typeof PUSHGATE_TIMEOUT_ACTIONS)[number];
export const PushgateTimeoutActionSchema = z.enum(PUSHGATE_TIMEOUT_ACTIONS);

export const PUSHGATE_NOTIFY_LEVELS = [
  "info",
  "success",
  "warning",
  "error",
] as const;
export type PushgateNotifyLevel = (typeof PUSHGATE_NOTIFY_LEVELS)[number];
export const PushgateNotifyLevelSchema = z.enum(PUSHGATE_NOTIFY_LEVELS);

export const PUSHGATE_SUPPORTED_AGENTS = [
  "gemini",
  "claude",
  "cursor",
  "codex",
] as const;
export type PushgateSupportedAgent = (typeof PUSHGATE_SUPPORTED_AGENTS)[number];
export const PushgateSupportedAgentSchema = z.enum(PUSHGATE_SUPPORTED_AGENTS);

export const PUSHGATE_HOOK_AGENTS = [
  "claude",
  "gemini",
  "antigravity",
  "cursor",
  "codex",
] as const;
export type PushgateHookAgent = (typeof PUSHGATE_HOOK_AGENTS)[number];
export const PushgateHookAgentSchema = z.enum(PUSHGATE_HOOK_AGENTS);

export const PUSHGATE_HOOK_EVENTS = [
  "PreToolUse",
  "BeforeTool",
  "beforeShellExecution",
  "beforeMcpExecution",
  "Stop",
  "AfterAgent",
  "stop",
  "notify",
] as const;
export type PushgateHookEvent = (typeof PUSHGATE_HOOK_EVENTS)[number];
export const PushgateHookEventSchema = z.enum(PUSHGATE_HOOK_EVENTS);

export const PushgatePolicyRuleSchema = z.object({
  name: z.string().min(1),
  match: z.string().min(1),
  action: PushgateRuleActionSchema,
  topic: z.string().optional(),
  approver: z.string().optional(),
  risk: PushgateRiskTierSchema.optional(),
  reason: z.string().optional(),
});
export type PushgatePolicyRule = z.infer<typeof PushgatePolicyRuleSchema>;

export const PushgateConfigSchema = z.object({
  namespace_id: z.string(),
  server: z.string(),
  topic: z.string(),
  has_secret: z.boolean(),
  has_auth_token: z.boolean(),
  mode: PushgateModeSchema,
  bell: z.boolean(),
  away_threshold_sec: z.number().int().min(5),
  timeout_sec: z.number().int().min(1),
  timeout_action: PushgateTimeoutActionSchema,
  gated_tools: z.string(),
  agents: z.array(z.string()),
  actor: z.string(),
  rules: z.array(PushgatePolicyRuleSchema),
  sync_local_pushgate_dir: z.boolean(),
  local_config_path: z.string().nullable(),
  updated_at: z.string(),
});
export type PushgateConfig = z.infer<typeof PushgateConfigSchema>;

export const PushgateOptionSchema = z.object({
  index: z.number().int().nonnegative(),
  label: z.string(),
  decision: z.string(),
  sig: z.string().optional(),
});
export type PushgateOption = z.infer<typeof PushgateOptionSchema>;

export const PushgateResolutionSchema = z.object({
  decision: z.string(),
  choice: z.string().optional(),
  index: z.number().int().optional(),
  free_text: z.string().optional(),
  source: z.string(),
  resolved_by: z.string().nullable().optional(),
  resolved_at: z.string(),
  sig_verified: z.boolean(),
});
export type PushgateResolution = z.infer<typeof PushgateResolutionSchema>;

export const PushgatePendingRequestSchema = z.object({
  req_id: z.string(),
  namespace_id: z.string(),
  kind: z.enum(["approval", "question"]),
  title: z.string(),
  body: z.string(),
  agent: z.string(),
  agent_id: z.string().nullable().optional(),
  repository_id: z.string().nullable().optional(),
  task_id: z.string().nullable().optional(),
  approval_id: z.string().nullable().optional(),
  project: z.string(),
  tool: z.string(),
  command: z.string().nullable().optional(),
  risk: PushgateRiskTierSchema,
  topic: z.string(),
  approver_label: z.string().nullable(),
  reply_url: z.string().nullable().optional(),
  status: z.enum(["pending", "resolved", "expired"]),
  options: z.array(PushgateOptionSchema),
  resolution: PushgateResolutionSchema.nullable().optional(),
  created_at: z.string(),
  expires_at: z.number().int(),
});
export type PushgatePendingRequest = z.infer<typeof PushgatePendingRequestSchema>;

export const PushgateAuditEntrySchema = z.object({
  audit_id: z.string(),
  namespace_id: z.string(),
  timestamp: z.string(),
  actor: z.string(),
  event: z.string(),
  agent: z.string(),
  agent_id: z.string().nullable().optional(),
  project: z.string(),
  repository_id: z.string().nullable().optional(),
  task_id: z.string().nullable().optional(),
  tool: z.string(),
  command: z.string().nullable().optional(),
  risk: PushgateRiskTierSchema.nullable().optional(),
  decision: z.string(),
  source: z.string(),
  routed_topic: z.string().nullable().optional(),
  latency_ms: z.number().int().nonnegative().nullable().optional(),
  session_id: z.string().nullable().optional(),
  req_id: z.string().nullable().optional(),
});
export type PushgateAuditEntry = z.infer<typeof PushgateAuditEntrySchema>;

export const PushgatePolicyEvaluationSchema = z.object({
  action: z.enum(["pass", "allow", "deny", "gate"]),
  risk: PushgateRiskTierSchema,
  safe_read_only: z.boolean(),
  reason: z.string(),
  route_topic: z.string().nullable(),
  approver_label: z.string().nullable(),
  rule_name: z.string().nullable(),
  idle_seconds: z.number(),
  summary: z.object({
    project_name: z.string(),
    title: z.string(),
    body: z.string(),
  }),
});
export type PushgatePolicyEvaluation = z.infer<typeof PushgatePolicyEvaluationSchema>;

export const PushgateAnalyticsSchema = z.object({
  generated_at: z.string(),
  namespace_id: z.string(),
  mode: PushgateModeSchema,
  topic: z.string(),
  pending_counts: z.object({
    total: z.number().int().nonnegative(),
    approvals: z.number().int().nonnegative(),
    questions: z.number().int().nonnegative(),
    high_risk: z.number().int().nonnegative(),
  }),
  audit_totals: z.object({
    total_events: z.number().int().nonnegative(),
    auto_allowed: z.number().int().nonnegative(),
    passed: z.number().int().nonnegative(),
    gated: z.number().int().nonnegative(),
    policy_denied: z.number().int().nonnegative(),
    resolved_allowed: z.number().int().nonnegative(),
    resolved_denied: z.number().int().nonnegative(),
    questions_answered: z.number().int().nonnegative(),
    notifications_sent: z.number().int().nonnegative(),
    catalyst_escalations: z.number().int().nonnegative(),
  }),
  by_risk: z.record(z.string(), z.number().int().nonnegative()),
  by_agent: z.record(z.string(), z.number().int().nonnegative()),
  resolution_latency_ms: z.object({
    sample_count: z.number().int().nonnegative(),
    p50_ms: z.number().nonnegative(),
    p95_ms: z.number().nonnegative(),
    mean_ms: z.number().nonnegative(),
    max_ms: z.number().nonnegative(),
  }),
  approval_rate: z.number().min(0).max(1),
});
export type PushgateAnalytics = z.infer<typeof PushgateAnalyticsSchema>;
