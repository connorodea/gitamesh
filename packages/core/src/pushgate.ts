import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execSync, spawnSync } from "node:child_process";
import type {
  PushgateAnalytics,
  PushgateAuditEntry,
  PushgateConfig,
  PushgateHookAgent,
  PushgateHookEvent,
  PushgateMode,
  PushgateNotifyLevel,
  PushgateOption,
  PushgatePendingRequest,
  PushgatePolicyEvaluation,
  PushgatePolicyRule,
  PushgateResolution,
  PushgateRiskTier,
  PushgateRuleAction,
  PushgateTimeoutAction,
} from "@gitamesh/protocol";
import type { StorageAdapter } from "./storage-adapter.js";

// Strictly pure read-only OS & git inspection commands (no arbitrary script runners or mutating flags)
const SAFE_READ_ONLY_SHELL_RE =
  /^(?:\s*)(ls|pwd|whoami|date|uname|which|cat|head|tail|wc|stat|file|rg|grep|git\s+(?:status|diff|log|show|rev-parse)|git\s+branch(?:\s+(?:-a|-r|--all|--remotes|--list|--show-current|-v|-vv))?|node\s+-v|npm\s+-v)(?:\s+[^\r\n;&|`$<>()]*)?$/i;

// Reject any command chaining, subshells, redirections, or multiline newline injection
const SHELL_UNSAFE_METACHARS_RE = /[\r\n;&|`$<>()]/;

const SELF_TAMPER_OR_SECRET_RE =
  /(\.pushgate\b|\bpushgate\s+(mode|uninstall|setup|rule)\b|\.gemini\/settings\.json|\.claude\/settings\.json|\.cursor\/(hooks|mcp)\.json|\.codex\/config\.toml|\.git\/(hooks|config)|\.bashrc|\.zshrc|\.ssh\/|id_rsa|id_ed25519|(^|[\/\s"'])(\.env(\.[a-zA-Z0-9_-]+)?)(['"\s]|$)|\.pem\b|\.key\b|credentials\.json|secrets?\.(json|ya?ml|toml))/i;

const HIGH_RISK_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  {
    re: SELF_TAMPER_OR_SECRET_RE,
    reason: "Targets Pushgate/agent security config, credentials, or secrets",
  },
  {
    re: /\brm\s+(-[a-zA-Z]*r[a-zA-Z]*f|--recursive\b.*--force|-rf|-fr)\b/i,
    reason: "Recursive forced deletion (rm -rf)",
  },
  {
    re: /\bfind\b.*\s-(delete|exec|execdir|ok)\b/i,
    reason: "Destructive or arbitrary-exec find command",
  },
  { re: /\bsudo\b/i, reason: "Privileged execution (sudo)" },
  {
    re: /\bgit\s+push\b.*(--force|-f\b|\bmain\b|\bmaster\b|\bprod)/i,
    reason: "Force or protected-branch git push",
  },
  {
    re: /\bgit\s+reset\s+--hard\b|\bgit\s+clean\s+-[a-zA-Z]*f|\bgit\s+branch\s+-D\b/i,
    reason: "Destructive git reset/clean/branch-delete",
  },
  {
    re: /\b(drop\s+(table|database|schema)|truncate\s+table|delete\s+from\s+\w+\s*;)/i,
    reason: "Destructive SQL statement",
  },
  {
    re: /\b(terraform\s+(destroy|apply)|kubectl\s+(delete|apply)|helm\s+(uninstall|upgrade)|wrangler\s+deploy|flyctl\s+deploy|vercel\s+--prod)\b/i,
    reason: "Infrastructure / production deployment action",
  },
  {
    re: /\b(npm\s+publish|cargo\s+publish|twine\s+upload|gh\s+release\s+create)\b/i,
    reason: "Public package or release publish",
  },
  {
    re: /\b(chmod\s+777|chown\s+-R|mkfs|dd\s+if=|kill\s+-9)\b/i,
    reason: "High-impact system/filesystem operation",
  },
  {
    re: /\b(curl|wget)\b.*\|\s*(sh|bash|zsh|python|node)\b/i,
    reason: "Remote script pipe execution",
  },
];

const SHELL_TOOLS = new Set([
  "run_shell_command",
  "Bash",
  "shell",
  "execute_command",
  "beforeShellExecution",
]);

const READ_TOOLS = new Set([
  "read_file",
  "Read",
  "Glob",
  "Grep",
  "LS",
  "list_dir",
  "search_files",
]);

const SAFE_REQ_ID_RE = /^[a-zA-Z0-9_-]{6,64}$/;

export interface InternalPushgateConfig {
  namespace_id: string;
  server: string;
  topic: string;
  secret: string;
  auth_token?: string;
  mode: PushgateMode;
  bell: boolean;
  away_threshold_sec: number;
  timeout_sec: number;
  timeout_action: PushgateTimeoutAction;
  gated_tools: string;
  agents: string[];
  actor: string;
  rules: PushgatePolicyRule[];
  sync_local_pushgate_dir: boolean;
  local_config_path: string | null;
  updated_at: string;
}

function safeUsername(): string {
  try {
    return os.userInfo().username || "developer";
  } catch {
    return process.env.USER || "developer";
  }
}

export function resolveDefaultPushgateDir(explicitDir?: string | null): string | null {
  if (explicitDir !== undefined) return explicitDir;
  if (process.env.PUSHGATE_CONFIG_DIR) {
    return process.env.PUSHGATE_CONFIG_DIR;
  }
  if (process.env.VITEST) {
    return null;
  }
  return path.join(os.homedir(), ".pushgate");
}

export function normalizePushgateServerUrl(raw?: string): string {
  const trimmed = String(raw || "").trim() || "https://ntfy.sh";
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  const parsed = new URL(withScheme);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Unsupported relay protocol: ${parsed.protocol}`);
  }
  return parsed.toString().replace(/\/$/, "");
}

export function generatePushgateCredentials(): { topic: string; secret: string } {
  const randomId = crypto.randomBytes(8).toString("hex");
  const secret = crypto.randomBytes(24).toString("hex");
  return {
    topic: `pg-${randomId}`,
    secret,
  };
}

export function signPushgateDecision(
  secret: string,
  reqId: string,
  token: string,
): string {
  return crypto
    .createHmac("sha256", secret)
    .update(`${reqId}:${token}`)
    .digest("hex")
    .slice(0, 24);
}

export function verifyPushgateSignature(
  actual: string | undefined | null,
  expected: string | undefined | null,
): boolean {
  if (typeof actual !== "string" || typeof expected !== "string") return false;
  const a = Buffer.from(actual, "utf-8");
  const b = Buffer.from(expected, "utf-8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function truncatePushgateText(str: string | undefined | null, maxLen: number): string {
  if (!str) return "";
  const chars = Array.from(String(str));
  return chars.length > maxLen ? `${chars.slice(0, maxLen - 1).join("")}…` : chars.join("");
}

function agentDisplayName(agent: string): string {
  switch (agent) {
    case "claude":
    case "claude-code":
      return "Claude Code";
    case "cursor":
      return "Cursor";
    case "codex":
      return "Codex CLI";
    case "antigravity":
    case "agy":
      return "Antigravity";
    case "gitamesh":
      return "Gitamesh";
    default:
      return "Gemini CLI";
  }
}

export function formatPushgateToolSummary(
  agent: string,
  toolName: string,
  toolInput: unknown = {},
  cwdOverride = "",
): { projectName: string; title: string; body: string } {
  const label = agentDisplayName(agent);
  const inputObj =
    toolInput && typeof toolInput === "object"
      ? (toolInput as Record<string, unknown>)
      : {};
  const projectDir =
    cwdOverride ||
    process.env.GEMINI_PROJECT_DIR ||
    process.env.GEMINI_CWD ||
    process.env.CLAUDE_PROJECT_DIR ||
    process.cwd();
  const projectName = path.basename(projectDir) || "workspace";

  if (
    toolName === "run_shell_command" ||
    toolName === "Bash" ||
    toolName === "beforeShellExecution" ||
    toolName === "shell"
  ) {
    const cmd =
      typeof inputObj.command === "string"
        ? inputObj.command
        : typeof toolInput === "string"
          ? toolInput
          : JSON.stringify(toolInput);
    const dir =
      typeof inputObj.dir_path === "string" && inputObj.dir_path
        ? ` (in ${inputObj.dir_path})`
        : "";
    return {
      projectName,
      title: `${label} needs approval [${projectName}]`,
      body: `Shell${dir}:\n${truncatePushgateText(cmd, 280)}`,
    };
  }

  if (toolName === "write_file" || toolName === "Write") {
    const filePath =
      (typeof inputObj.file_path === "string" && inputObj.file_path) ||
      (typeof inputObj.path === "string" && inputObj.path) ||
      "unknown file";
    const lines = String(inputObj.content ?? "").split("\n").length;
    return {
      projectName,
      title: `${label} write file [${projectName}]`,
      body: `Write ${filePath} (${lines} lines)`,
    };
  }

  if (
    toolName === "replace" ||
    toolName === "Edit" ||
    toolName === "MultiEdit" ||
    toolName.includes("edit") ||
    toolName.includes("replace")
  ) {
    const filePath =
      (typeof inputObj.file_path === "string" && inputObj.file_path) ||
      (typeof inputObj.path === "string" && inputObj.path) ||
      "unknown file";
    const editsArr = Array.isArray(inputObj.edits)
      ? (inputObj.edits as Array<Record<string, unknown>>)
      : null;
    const editPreview = editsArr
      ? `(${editsArr.length} hunks) ${String(editsArr[0]?.new_string ?? "")}`
      : String(inputObj.instruction ?? inputObj.new_string ?? "");
    return {
      projectName,
      title: `${label} edit file [${projectName}]`,
      body: `Modify ${filePath}\n${truncatePushgateText(editPreview, 180)}`,
    };
  }

  return {
    projectName,
    title: `${label} tool call [${projectName}]`,
    body: `${toolName}: ${truncatePushgateText(JSON.stringify(toolInput), 240)}`,
  };
}

export function classifyPushgateToolRisk(
  toolName: string,
  toolInput: unknown = {},
): { risk: PushgateRiskTier; safeReadOnly: boolean; reason: string } {
  const inputObj =
    toolInput && typeof toolInput === "object"
      ? (toolInput as Record<string, unknown>)
      : {};
  const commandStr =
    (typeof inputObj.command === "string" && inputObj.command) ||
    (typeof inputObj.cmd === "string" && inputObj.cmd) ||
    (typeof toolInput === "string" ? toolInput : "");

  const filePath =
    (typeof inputObj.file_path === "string" && inputObj.file_path) ||
    (typeof inputObj.path === "string" && inputObj.path) ||
    (typeof inputObj.target_file === "string" && inputObj.target_file) ||
    "";

  if (
    (filePath && SELF_TAMPER_OR_SECRET_RE.test(filePath)) ||
    (commandStr && SELF_TAMPER_OR_SECRET_RE.test(commandStr))
  ) {
    return {
      risk: "high",
      safeReadOnly: false,
      reason: "Targets Pushgate/agent security config, credentials, or secrets",
    };
  }

  if (READ_TOOLS.has(toolName)) {
    return {
      risk: "low",
      safeReadOnly: true,
      reason: "Read-only inspection tool",
    };
  }

  if (commandStr) {
    for (const item of HIGH_RISK_PATTERNS) {
      if (item.re.test(commandStr)) {
        return {
          risk: "high",
          safeReadOnly: false,
          reason: item.reason,
        };
      }
    }

    if (
      SHELL_TOOLS.has(toolName) &&
      !SHELL_UNSAFE_METACHARS_RE.test(commandStr) &&
      SAFE_READ_ONLY_SHELL_RE.test(commandStr)
    ) {
      return {
        risk: "low",
        safeReadOnly: true,
        reason: "Read-only shell command",
      };
    }
  }

  return {
    risk: "medium",
    safeReadOnly: false,
    reason: "Standard mutating or external tool call",
  };
}

export function getPushgateSystemIdleSeconds(): number {
  if (process.env.PUSHGATE_IDLE_SECONDS !== undefined) {
    const override = Number(process.env.PUSHGATE_IDLE_SECONDS);
    return Number.isNaN(override) ? 3600 : override;
  }

  if (process.env.VITEST) {
    return 0;
  }

  const platform = os.platform();
  try {
    if (platform === "darwin") {
      const out = execSync(
        "ioreg -c IOHIDSystem | awk '/HIDIdleTime/ {print int($NF/1000000000); exit}'",
        {
          encoding: "utf-8",
          timeout: 1500,
          stdio: ["ignore", "pipe", "ignore"],
        },
      ).trim();
      const secs = Number.parseInt(out, 10);
      return Number.isNaN(secs) ? 3600 : secs;
    }

    if (platform === "linux") {
      const out = execSync("xprintidle", {
        encoding: "utf-8",
        timeout: 1500,
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
      const ms = Number.parseInt(out, 10);
      return Number.isNaN(ms) ? 3600 : Math.floor(ms / 1000);
    }
  } catch {
    // Fallback: treat as away so security gates still trigger
  }
  return 3600;
}

export function evaluatePushgatePolicy(
  config: Pick<
    InternalPushgateConfig,
    "topic" | "mode" | "away_threshold_sec" | "rules"
  >,
  input: {
    toolName: string;
    toolInput?: unknown;
    projectName?: string;
    cwd?: string;
    agent?: string;
    idleSecs?: number;
  },
): PushgatePolicyEvaluation {
  const agent = input.agent || "gemini";
  const summary = formatPushgateToolSummary(
    agent,
    input.toolName,
    input.toolInput ?? {},
    input.cwd || "",
  );
  const projectName = input.projectName || summary.projectName;
  const idleSecs =
    typeof input.idleSecs === "number" && Number.isFinite(input.idleSecs)
      ? input.idleSecs
      : getPushgateSystemIdleSeconds();

  const riskInfo = classifyPushgateToolRisk(input.toolName, input.toolInput);

  if (
    !config ||
    !config.topic ||
    config.mode === "off" ||
    config.mode === "notify-only"
  ) {
    return {
      action: "pass",
      risk: riskInfo.risk,
      safe_read_only: riskInfo.safeReadOnly,
      reason: "Gate inactive in current mode",
      route_topic: null,
      approver_label: null,
      rule_name: null,
      idle_seconds: idleSecs,
      summary: {
        project_name: projectName,
        title: summary.title,
        body: summary.body,
      },
    };
  }

  const inputObj =
    input.toolInput && typeof input.toolInput === "object"
      ? (input.toolInput as Record<string, unknown>)
      : {};
  const haystack = `${projectName} ${input.toolName} ${String(inputObj.command ?? "")} ${String(inputObj.file_path ?? inputObj.path ?? "")} ${JSON.stringify(input.toolInput ?? {})}`;

  if (Array.isArray(config.rules)) {
    for (const rule of config.rules) {
      if (!rule?.match) continue;
      try {
        const re = new RegExp(rule.match, "i");
        if (re.test(haystack)) {
          if (rule.action === "allow") {
            return {
              action: "allow",
              risk: riskInfo.risk,
              safe_read_only: riskInfo.safeReadOnly,
              reason:
                rule.reason ||
                `Auto-allowed by policy rule "${rule.name || rule.match}"`,
              route_topic: null,
              approver_label: null,
              rule_name: rule.name || rule.match,
              idle_seconds: idleSecs,
              summary: {
                project_name: projectName,
                title: summary.title,
                body: summary.body,
              },
            };
          }
          if (rule.action === "deny") {
            return {
              action: "deny",
              risk: "high",
              safe_read_only: false,
              reason:
                rule.reason ||
                `Blocked by policy rule "${rule.name || rule.match}"`,
              route_topic: null,
              approver_label: null,
              rule_name: rule.name || rule.match,
              idle_seconds: idleSecs,
              summary: {
                project_name: projectName,
                title: summary.title,
                body: summary.body,
              },
            };
          }
          return {
            action: "gate",
            risk: rule.risk || riskInfo.risk,
            safe_read_only: riskInfo.safeReadOnly,
            reason: rule.reason || riskInfo.reason,
            route_topic: rule.topic || config.topic,
            approver_label: rule.approver || null,
            rule_name: rule.name || rule.match,
            idle_seconds: idleSecs,
            summary: {
              project_name: projectName,
              title: summary.title,
              body: summary.body,
            },
          };
        }
      } catch {
        // Ignore invalid user regex
      }
    }
  }

  const awayThreshold = config.away_threshold_sec ?? 60;
  const isAway = idleSecs >= awayThreshold;

  if (config.mode === "smart") {
    if (riskInfo.safeReadOnly && riskInfo.risk === "low") {
      return {
        action: "allow",
        risk: "low",
        safe_read_only: true,
        reason: riskInfo.reason,
        route_topic: null,
        approver_label: null,
        rule_name: null,
        idle_seconds: idleSecs,
        summary: {
          project_name: projectName,
          title: summary.title,
          body: summary.body,
        },
      };
    }
    if (riskInfo.risk === "high") {
      return {
        action: "gate",
        risk: "high",
        safe_read_only: false,
        reason: riskInfo.reason,
        route_topic: config.topic,
        approver_label: null,
        rule_name: null,
        idle_seconds: idleSecs,
        summary: {
          project_name: projectName,
          title: summary.title,
          body: summary.body,
        },
      };
    }
    if (!isAway) {
      return {
        action: "pass",
        risk: "medium",
        safe_read_only: false,
        reason: `User active (${idleSecs}s idle) and medium risk`,
        route_topic: null,
        approver_label: null,
        rule_name: null,
        idle_seconds: idleSecs,
        summary: {
          project_name: projectName,
          title: summary.title,
          body: summary.body,
        },
      };
    }
    return {
      action: "gate",
      risk: "medium",
      safe_read_only: false,
      reason: riskInfo.reason,
      route_topic: config.topic,
      approver_label: null,
      rule_name: null,
      idle_seconds: idleSecs,
      summary: {
        project_name: projectName,
        title: summary.title,
        body: summary.body,
      },
    };
  }

  if (config.mode === "away") {
    if (!isAway) {
      return {
        action: "pass",
        risk: riskInfo.risk,
        safe_read_only: riskInfo.safeReadOnly,
        reason: `User active (${idleSecs}s idle)`,
        route_topic: null,
        approver_label: null,
        rule_name: null,
        idle_seconds: idleSecs,
        summary: {
          project_name: projectName,
          title: summary.title,
          body: summary.body,
        },
      };
    }
    return {
      action: "gate",
      risk: riskInfo.risk,
      safe_read_only: riskInfo.safeReadOnly,
      reason: riskInfo.reason,
      route_topic: config.topic,
      approver_label: null,
      rule_name: null,
      idle_seconds: idleSecs,
      summary: {
        project_name: projectName,
        title: summary.title,
        body: summary.body,
      },
    };
  }

  return {
    action: "gate",
    risk: riskInfo.risk,
    safe_read_only: riskInfo.safeReadOnly,
    reason: riskInfo.reason,
    route_topic: config.topic,
    approver_label: null,
    rule_name: null,
    idle_seconds: idleSecs,
    summary: {
      project_name: projectName,
      title: summary.title,
      body: summary.body,
    },
  };
}

export function ringPushgateDesktopAlert(input: {
  title: string;
  message: string;
  sound?: boolean;
}): boolean {
  if (
    process.env.PUSHGATE_DISABLE_DESKTOP_EXEC === "1" ||
    process.env.VITEST
  ) {
    return true;
  }

  const cleanTitle = String(input.title || "Pushgate")
    .replace(/[\r\n\t]+/g, " ")
    .trim()
    .slice(0, 100);
  const cleanMsg = String(input.message || "")
    .replace(/[\r\n\t]+/g, " ")
    .trim()
    .slice(0, 220);
  const sound = input.sound ?? true;

  const platform = os.platform();
  try {
    if (platform === "darwin") {
      const soundClause = sound ? ' sound name "Glass"' : "";
      const script = `on run argv\ndisplay notification (item 2 of argv) with title (item 1 of argv)${soundClause}\nend run`;
      spawnSync("osascript", ["-e", script, cleanTitle, cleanMsg], {
        timeout: 2500,
        stdio: "ignore",
      });
      return true;
    }

    if (platform === "linux") {
      spawnSync("notify-send", [cleanTitle, cleanMsg], {
        timeout: 2500,
        stdio: "ignore",
      });
      return true;
    }
  } catch {
    // Best effort desktop banner
  }
  return false;
}

export interface PushgateAgentIntegrationStatus {
  installed: boolean;
  has_gate: boolean;
  has_complete: boolean;
  has_mcp: boolean;
  path: string;
}

/**
 * Strictly read-only inspection of coding-agent Pushgate hook/MCP configs.
 */
export function checkPushgateAgentIntegrations(
  homeDir = os.homedir(),
): Record<string, PushgateAgentIntegrationStatus> {
  const geminiPath = path.join(
    process.env.PUSHGATE_GEMINI_DIR || path.join(homeDir, ".gemini"),
    "settings.json",
  );
  const claudePath = path.join(
    process.env.PUSHGATE_CLAUDE_DIR || path.join(homeDir, ".claude"),
    "settings.json",
  );
  const cursorPath = path.join(
    process.env.PUSHGATE_CURSOR_DIR || path.join(homeDir, ".cursor"),
    "hooks.json",
  );
  const cursorMcpPath = path.join(
    process.env.PUSHGATE_CURSOR_DIR || path.join(homeDir, ".cursor"),
    "mcp.json",
  );
  const codexPath = path.join(
    process.env.PUSHGATE_CODEX_DIR || path.join(homeDir, ".codex"),
    "config.toml",
  );

  const checkGemini = (): PushgateAgentIntegrationStatus => {
    if (!fs.existsSync(geminiPath)) {
      return {
        installed: false,
        has_gate: false,
        has_complete: false,
        has_mcp: false,
        path: geminiPath,
      };
    }
    try {
      const settings = JSON.parse(fs.readFileSync(geminiPath, "utf-8"));
      const hasGate = Boolean(
        settings.hooks?.BeforeTool?.some((g: { hooks?: Array<{ name?: string }> }) =>
          g.hooks?.some((h) => h.name === "pushgate-gate"),
        ),
      );
      const hasComplete = Boolean(
        settings.hooks?.AfterAgent?.some((g: { hooks?: Array<{ name?: string }> }) =>
          g.hooks?.some((h) => h.name === "pushgate-complete"),
        ),
      );
      const hasMcp = Boolean(settings.mcpServers?.pushgate);
      return {
        installed: hasGate && hasComplete,
        has_gate: hasGate,
        has_complete: hasComplete,
        has_mcp: hasMcp,
        path: geminiPath,
      };
    } catch {
      return {
        installed: false,
        has_gate: false,
        has_complete: false,
        has_mcp: false,
        path: geminiPath,
      };
    }
  };

  const checkClaude = (): PushgateAgentIntegrationStatus => {
    if (!fs.existsSync(claudePath)) {
      return {
        installed: false,
        has_gate: false,
        has_complete: false,
        has_mcp: false,
        path: claudePath,
      };
    }
    try {
      const settings = JSON.parse(fs.readFileSync(claudePath, "utf-8"));
      const hasGate = Boolean(
        settings.hooks?.PreToolUse?.some((g: { hooks?: Array<{ command?: string }> }) =>
          g.hooks?.some((h) => h.command?.includes("claude-pre-tool")),
        ),
      );
      const hasComplete = Boolean(
        settings.hooks?.Stop?.some((g: { hooks?: Array<{ command?: string }> }) =>
          g.hooks?.some((h) => h.command?.includes("claude-stop")),
        ),
      );
      return {
        installed: hasGate && hasComplete,
        has_gate: hasGate,
        has_complete: hasComplete,
        has_mcp: false,
        path: claudePath,
      };
    } catch {
      return {
        installed: false,
        has_gate: false,
        has_complete: false,
        has_mcp: false,
        path: claudePath,
      };
    }
  };

  const checkCursor = (): PushgateAgentIntegrationStatus => {
    if (!fs.existsSync(cursorPath)) {
      return {
        installed: false,
        has_gate: false,
        has_complete: false,
        has_mcp: false,
        path: cursorPath,
      };
    }
    try {
      const hooksFile = JSON.parse(fs.readFileSync(cursorPath, "utf-8"));
      const hasGate = Boolean(
        hooksFile.hooks?.beforeShellExecution?.some((h: { command?: string }) =>
          h.command?.includes("cursor-before-shell"),
        ),
      );
      const hasComplete = Boolean(
        hooksFile.hooks?.stop?.some((h: { command?: string }) =>
          h.command?.includes("cursor-stop"),
        ),
      );
      let hasMcp = false;
      if (fs.existsSync(cursorMcpPath)) {
        try {
          const mcpFile = JSON.parse(fs.readFileSync(cursorMcpPath, "utf-8"));
          hasMcp = Boolean(mcpFile.mcpServers?.pushgate);
        } catch {
          hasMcp = false;
        }
      }
      return {
        installed: hasGate && hasComplete,
        has_gate: hasGate,
        has_complete: hasComplete,
        has_mcp: hasMcp,
        path: cursorPath,
      };
    } catch {
      return {
        installed: false,
        has_gate: false,
        has_complete: false,
        has_mcp: false,
        path: cursorPath,
      };
    }
  };

  const checkCodex = (): PushgateAgentIntegrationStatus => {
    if (!fs.existsSync(codexPath)) {
      return {
        installed: false,
        has_gate: false,
        has_complete: false,
        has_mcp: false,
        path: codexPath,
      };
    }
    try {
      const raw = fs.readFileSync(codexPath, "utf-8");
      const hasComplete = raw.includes("codex-notify");
      const hasMcp = raw.includes("[mcp_servers.pushgate]");
      return {
        installed: hasComplete || hasMcp,
        has_gate: false,
        has_complete: hasComplete,
        has_mcp: hasMcp,
        path: codexPath,
      };
    } catch {
      return {
        installed: false,
        has_gate: false,
        has_complete: false,
        has_mcp: false,
        path: codexPath,
      };
    }
  };

  return {
    gemini: checkGemini(),
    claude: checkClaude(),
    cursor: checkCursor(),
    codex: checkCodex(),
  };
}

function atomicWriteFileSync(
  targetPath: string,
  content: string,
  mode = 0o600,
): void {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpPath = `${targetPath}.tmp.${process.pid}.${crypto.randomBytes(4).toString("hex")}`;
  fs.writeFileSync(tmpPath, content, { mode });
  fs.chmodSync(tmpPath, mode);
  fs.renameSync(tmpPath, targetPath);
}

function readLocalPushgateFileConfig(
  configDir: string | null,
): Record<string, unknown> | null {
  if (!configDir) return null;
  const cfgPath = path.join(configDir, "config.json");
  if (!fs.existsSync(cfgPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(cfgPath, "utf-8")) as Record<
      string,
      unknown
    >;
  } catch {
    return null;
  }
}

function writeLocalPushgateFileConfig(
  configDir: string | null,
  cfg: InternalPushgateConfig,
): void {
  if (!configDir || !cfg.sync_local_pushgate_dir) return;
  try {
    const cfgPath = path.join(configDir, "config.json");
    const existing = readLocalPushgateFileConfig(configDir) ?? {};
    const diskObj = {
      ...existing,
      server: cfg.server,
      topic: cfg.topic,
      secret: cfg.secret,
      ...(cfg.auth_token ? { authToken: cfg.auth_token } : {}),
      mode: cfg.mode,
      bell: cfg.bell,
      awayThresholdSec: cfg.away_threshold_sec,
      timeoutSec: cfg.timeout_sec,
      timeoutAction: cfg.timeout_action,
      gatedTools: cfg.gated_tools,
      agents: cfg.agents,
      actor: cfg.actor,
      rules: cfg.rules,
    };
    atomicWriteFileSync(cfgPath, `${JSON.stringify(diskObj, null, 2)}\n`, 0o600);
  } catch {
    // Best-effort sync to ~/.pushgate/config.json
  }
}

export function sanitizePushgateConfigForClient(
  cfg: InternalPushgateConfig,
): PushgateConfig {
  return {
    namespace_id: cfg.namespace_id,
    server: cfg.server,
    topic: cfg.topic,
    has_secret: Boolean(cfg.secret && cfg.secret.length >= 16),
    has_auth_token: Boolean(cfg.auth_token),
    mode: cfg.mode,
    bell: cfg.bell,
    away_threshold_sec: cfg.away_threshold_sec,
    timeout_sec: cfg.timeout_sec,
    timeout_action: cfg.timeout_action,
    gated_tools: cfg.gated_tools,
    agents: cfg.agents,
    actor: cfg.actor,
    rules: cfg.rules,
    sync_local_pushgate_dir: cfg.sync_local_pushgate_dir,
    local_config_path: cfg.local_config_path,
    updated_at: cfg.updated_at,
  };
}

export function getPushgateInternalConfig(
  storage: StorageAdapter,
  namespaceId = "default",
  opts?: { configDir?: string | null },
): InternalPushgateConfig {
  const configDir = resolveDefaultPushgateDir(opts?.configDir);
  const localCfg =
    namespaceId === "default" ? readLocalPushgateFileConfig(configDir) : null;

  const events = storage
    .listAllEvents()
    .filter(
      (e) =>
        e.namespace_id === namespaceId &&
        e.event_type === "pushgate.config_updated",
    );

  const latestEvent = events.length > 0 ? events[events.length - 1] : null;
  const saved = (latestEvent?.payload ?? {}) as Partial<InternalPushgateConfig>;

  const creds =
    saved.topic && saved.secret
      ? { topic: saved.topic, secret: saved.secret }
      : typeof localCfg?.topic === "string" &&
          localCfg.topic &&
          typeof localCfg?.secret === "string" &&
          localCfg.secret
        ? { topic: localCfg.topic, secret: localCfg.secret }
        : generatePushgateCredentials();

  const rulesRaw = Array.isArray(saved.rules)
    ? saved.rules
    : Array.isArray(localCfg?.rules)
      ? (localCfg.rules as PushgatePolicyRule[])
      : [];

  const syncLocal =
    typeof saved.sync_local_pushgate_dir === "boolean"
      ? saved.sync_local_pushgate_dir
      : Boolean(configDir && namespaceId === "default");

  return {
    namespace_id: namespaceId,
    server: normalizePushgateServerUrl(
      saved.server ||
        (typeof localCfg?.server === "string" ? localCfg.server : undefined) ||
        "https://ntfy.sh",
    ),
    topic: creds.topic,
    secret: creds.secret,
    auth_token:
      saved.auth_token ??
      (typeof localCfg?.authToken === "string" ? localCfg.authToken : undefined),
    mode:
      (saved.mode as PushgateMode | undefined) ||
      (typeof localCfg?.mode === "string"
        ? (localCfg.mode as PushgateMode)
        : "smart"),
    bell:
      typeof saved.bell === "boolean"
        ? saved.bell
        : Boolean(localCfg?.bell ?? false),
    away_threshold_sec:
      typeof saved.away_threshold_sec === "number"
        ? saved.away_threshold_sec
        : typeof localCfg?.awayThresholdSec === "number"
          ? localCfg.awayThresholdSec
          : 60,
    timeout_sec:
      typeof saved.timeout_sec === "number"
        ? saved.timeout_sec
        : typeof localCfg?.timeoutSec === "number"
          ? localCfg.timeoutSec
          : 300,
    timeout_action:
      (saved.timeout_action as PushgateTimeoutAction | undefined) ||
      (typeof localCfg?.timeoutAction === "string"
        ? (localCfg.timeoutAction as PushgateTimeoutAction)
        : "deny"),
    gated_tools:
      saved.gated_tools ||
      (typeof localCfg?.gatedTools === "string"
        ? localCfg.gatedTools
        : "run_shell_command|write_file|replace|Bash|Write|Edit|MultiEdit|mcp__.*"),
    agents: Array.isArray(saved.agents)
      ? saved.agents
      : Array.isArray(localCfg?.agents)
        ? (localCfg.agents as string[])
        : ["gemini", "claude", "cursor", "codex"],
    actor:
      saved.actor ||
      (typeof localCfg?.actor === "string" ? localCfg.actor : safeUsername()),
    rules: rulesRaw.map((r) => ({
      name: String(r.name || r.match || "rule"),
      match: String(r.match || ".*"),
      action: (r.action || "gate") as PushgateRuleAction,
      ...(r.topic ? { topic: String(r.topic) } : {}),
      ...(r.approver ? { approver: String(r.approver) } : {}),
      ...(r.risk ? { risk: r.risk } : {}),
      ...(r.reason ? { reason: String(r.reason) } : {}),
    })),
    sync_local_pushgate_dir: syncLocal,
    local_config_path:
      syncLocal && configDir ? path.join(configDir, "config.json") : null,
    updated_at: latestEvent?.occurred_at ?? storage.now(),
  };
}

export function getPushgateConfig(
  storage: StorageAdapter,
  namespaceId = "default",
  opts?: { configDir?: string | null },
): PushgateConfig {
  return sanitizePushgateConfigForClient(
    getPushgateInternalConfig(storage, namespaceId, opts),
  );
}

export interface SavePushgateConfigInput {
  server?: string;
  topic?: string;
  secret?: string;
  regenerate_credentials?: boolean;
  auth_token?: string | null;
  mode?: PushgateMode;
  bell?: boolean;
  away_threshold_sec?: number;
  timeout_sec?: number;
  timeout_action?: PushgateTimeoutAction;
  gated_tools?: string;
  agents?: string[];
  actor?: string;
  rules?: PushgatePolicyRule[];
  sync_local_pushgate_dir?: boolean;
}

export function savePushgateConfig(
  storage: StorageAdapter,
  patch: SavePushgateConfigInput,
  opts?: { namespaceId?: string; configDir?: string | null },
): PushgateConfig {
  const namespaceId = opts?.namespaceId || "default";
  const configDir = resolveDefaultPushgateDir(opts?.configDir);
  return storage.transaction(() => {
    const current = getPushgateInternalConfig(storage, namespaceId, {
      configDir,
    });
    const now = storage.now();
    const regen = patch.regenerate_credentials
      ? generatePushgateCredentials()
      : null;

    const nextSync =
      typeof patch.sync_local_pushgate_dir === "boolean"
        ? patch.sync_local_pushgate_dir
        : current.sync_local_pushgate_dir;

    const merged: InternalPushgateConfig = {
      ...current,
      server: patch.server
        ? normalizePushgateServerUrl(patch.server)
        : current.server,
      topic: regen
        ? regen.topic
        : patch.topic !== undefined
          ? patch.topic.trim()
          : current.topic,
      secret: regen
        ? regen.secret
        : patch.secret !== undefined && patch.secret.trim()
          ? patch.secret.trim()
          : current.secret,
      auth_token:
        patch.auth_token === null
          ? undefined
          : patch.auth_token !== undefined
            ? patch.auth_token
            : current.auth_token,
      mode: patch.mode ?? current.mode,
      bell: typeof patch.bell === "boolean" ? patch.bell : current.bell,
      away_threshold_sec:
        typeof patch.away_threshold_sec === "number"
          ? Math.max(5, Math.floor(patch.away_threshold_sec))
          : current.away_threshold_sec,
      timeout_sec:
        typeof patch.timeout_sec === "number"
          ? Math.max(1, Math.floor(patch.timeout_sec))
          : current.timeout_sec,
      timeout_action: patch.timeout_action ?? current.timeout_action,
      gated_tools: patch.gated_tools ?? current.gated_tools,
      agents: patch.agents ?? current.agents,
      actor: patch.actor ?? current.actor,
      rules: patch.rules ?? current.rules,
      sync_local_pushgate_dir: nextSync,
      local_config_path:
        nextSync && configDir ? path.join(configDir, "config.json") : null,
      updated_at: now,
    };

    storage.appendEvent({
      schema_version: 1,
      event_type: "pushgate.config_updated",
      occurred_at: now,
      namespace_id: namespaceId,
      repository_id: null,
      workflow_id: null,
      task_id: null,
      attempt_id: null,
      agent_id: null,
      workspace_session_id: null,
      correlation_id: null,
      causation_id: null,
      idempotency_key: null,
      payload: merged as unknown as Record<string, unknown>,
      metadata: {},
    });

    if (merged.sync_local_pushgate_dir && configDir) {
      writeLocalPushgateFileConfig(configDir, merged);
    }

    return sanitizePushgateConfigForClient(merged);
  });
}

export interface ManagePushgateRulesInput {
  operation: "add" | "remove" | "replace";
  rule?: PushgatePolicyRule;
  index?: number;
  name?: string;
  rules?: PushgatePolicyRule[];
}

export function managePushgateRules(
  storage: StorageAdapter,
  input: ManagePushgateRulesInput,
  opts?: { namespaceId?: string; configDir?: string | null },
): { config: PushgateConfig; rules: PushgatePolicyRule[] } {
  const namespaceId = opts?.namespaceId || "default";
  const current = getPushgateInternalConfig(storage, namespaceId, opts);
  let nextRules = [...current.rules];

  if (input.operation === "add") {
    if (!input.rule?.match || !input.rule?.action) {
      throw new Error("Rule match regex and action are required for operation=add.");
    }
    // Validate regex
    new RegExp(input.rule.match, "i");
    nextRules.push({
      name: input.rule.name || input.rule.match,
      match: input.rule.match,
      action: input.rule.action,
      ...(input.rule.topic ? { topic: input.rule.topic } : {}),
      ...(input.rule.approver ? { approver: input.rule.approver } : {}),
      ...(input.rule.risk ? { risk: input.rule.risk } : {}),
      ...(input.rule.reason ? { reason: input.rule.reason } : {}),
    });
  } else if (input.operation === "remove") {
    if (typeof input.index === "number") {
      if (input.index < 0 || input.index >= nextRules.length) {
        throw new Error(`Rule index ${input.index} out of range (0..${Math.max(0, nextRules.length - 1)}).`);
      }
      nextRules.splice(input.index, 1);
    } else if (input.name) {
      nextRules = nextRules.filter((r) => r.name !== input.name);
    } else {
      throw new Error("Provide index or name for operation=remove.");
    }
  } else if (input.operation === "replace") {
    for (const r of input.rules ?? []) {
      new RegExp(r.match, "i");
    }
    nextRules = [...(input.rules ?? [])];
  }

  const config = savePushgateConfig(
    storage,
    { rules: nextRules },
    { namespaceId, configDir: opts?.configDir },
  );
  return { config, rules: config.rules };
}

export interface AppendPushgateAuditInput {
  event: string;
  agent?: string;
  agent_id?: string | null;
  project?: string;
  repository_id?: string | null;
  task_id?: string | null;
  tool?: string;
  command?: string | null;
  risk?: PushgateRiskTier | null;
  decision: string;
  source?: string;
  routed_topic?: string | null;
  latency_ms?: number | null;
  session_id?: string | null;
  req_id?: string | null;
}

export function appendPushgateAuditEntry(
  storage: StorageAdapter,
  entry: AppendPushgateAuditInput,
  opts?: { namespaceId?: string; configDir?: string | null },
): PushgateAuditEntry {
  const namespaceId = opts?.namespaceId || "default";
  const configDir = resolveDefaultPushgateDir(opts?.configDir);
  const cfg = getPushgateInternalConfig(storage, namespaceId, { configDir });
  const now = storage.now();
  const audit: PushgateAuditEntry = {
    audit_id: storage.generateId("pgaudit"),
    namespace_id: namespaceId,
    timestamp: now,
    actor: cfg.actor || safeUsername(),
    event: entry.event,
    agent: entry.agent || "gitamesh",
    agent_id: entry.agent_id ?? null,
    project: entry.project || path.basename(process.cwd()) || "workspace",
    repository_id: entry.repository_id ?? null,
    task_id: entry.task_id ?? null,
    tool: entry.tool || entry.event,
    command: entry.command ?? null,
    risk: entry.risk ?? null,
    decision: entry.decision,
    source: entry.source || "gitamesh",
    routed_topic: entry.routed_topic ?? null,
    latency_ms: entry.latency_ms ?? null,
    session_id: entry.session_id ?? null,
    req_id: entry.req_id ?? null,
  };

  storage.appendEvent({
    schema_version: 1,
    event_type: "pushgate.audit_logged",
    occurred_at: now,
    namespace_id: namespaceId,
    repository_id: audit.repository_id ?? null,
    workflow_id: null,
    task_id: audit.task_id ?? null,
    attempt_id: null,
    agent_id: audit.agent_id ?? null,
    workspace_session_id: null,
    correlation_id: audit.req_id ?? null,
    causation_id: null,
    idempotency_key: null,
    payload: audit as unknown as Record<string, unknown>,
    metadata: {},
  });

  if (cfg.sync_local_pushgate_dir && configDir) {
    try {
      fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
      const logPath = path.join(configDir, "audit.jsonl");
      const line = `${JSON.stringify({
        timestamp: audit.timestamp,
        actor: audit.actor,
        event: audit.event,
        agent: audit.agent,
        project: audit.project,
        tool: audit.tool,
        command: audit.command,
        risk: audit.risk,
        decision: audit.decision,
        source: audit.source,
        routedTopic: audit.routed_topic ?? undefined,
        latencyMs: audit.latency_ms ?? undefined,
        sessionId: audit.session_id ?? undefined,
        reqId: audit.req_id ?? undefined,
      })}\n`;
      fs.appendFileSync(logPath, line, { mode: 0o600 });
    } catch {
      // Never fail over local file audit logging
    }
  }

  return audit;
}

export interface ListPushgateAuditFilter {
  limit?: number;
  agent?: string;
  project?: string;
  repositoryId?: string;
  taskId?: string;
  risk?: PushgateRiskTier;
  decision?: string;
  query?: string;
}

export function listPushgateAuditEntries(
  storage: StorageAdapter,
  filter?: ListPushgateAuditFilter,
  opts?: { namespaceId?: string; configDir?: string | null },
): PushgateAuditEntry[] {
  const namespaceId = opts?.namespaceId || "default";
  const configDir = resolveDefaultPushgateDir(opts?.configDir);
  const cfg = getPushgateInternalConfig(storage, namespaceId, { configDir });
  const limit = Math.max(1, Math.min(500, filter?.limit ?? 60));

  const seenKeys = new Set<string>();
  const combined: PushgateAuditEntry[] = [];

  const events = storage
    .listAllEvents()
    .filter(
      (e) =>
        e.namespace_id === namespaceId &&
        e.event_type === "pushgate.audit_logged",
    );

  for (const ev of events) {
    const payload = ev.payload as unknown as PushgateAuditEntry;
    if (!payload?.timestamp) continue;
    const key = `${payload.req_id || ""}:${payload.timestamp}:${payload.event}:${payload.decision}`;
    seenKeys.add(key);
    combined.push(payload);
  }

  if (cfg.sync_local_pushgate_dir && configDir && namespaceId === "default") {
    const logPath = path.join(configDir, "audit.jsonl");
    if (fs.existsSync(logPath)) {
      try {
        const lines = fs
          .readFileSync(logPath, "utf-8")
          .trim()
          .split("\n")
          .filter(Boolean)
          .slice(-200);
        lines.forEach((line, idx) => {
          try {
            const raw = JSON.parse(line) as Record<string, unknown>;
            const timestamp = String(raw.timestamp || "");
            const event = String(raw.event || "Audit");
            const decision = String(raw.decision || event);
            const reqId = typeof raw.reqId === "string" ? raw.reqId : null;
            const key = `${reqId || ""}:${timestamp}:${event}:${decision}`;
            if (seenKeys.has(key)) return;
            seenKeys.add(key);
            combined.push({
              audit_id: `local_audit_${idx}`,
              namespace_id: namespaceId,
              timestamp,
              actor: String(raw.actor || cfg.actor),
              event,
              agent: String(raw.agent || "gemini"),
              agent_id: null,
              project: String(raw.project || "workspace"),
              repository_id: null,
              task_id: null,
              tool: String(raw.tool || event),
              command: typeof raw.command === "string" ? raw.command : null,
              risk:
                raw.risk === "low" || raw.risk === "medium" || raw.risk === "high"
                  ? raw.risk
                  : null,
              decision,
              source: String(raw.source || "mobile"),
              routed_topic:
                typeof raw.routedTopic === "string" ? raw.routedTopic : null,
              latency_ms:
                typeof raw.latencyMs === "number" ? raw.latencyMs : null,
              session_id:
                typeof raw.sessionId === "string" ? raw.sessionId : null,
              req_id: reqId,
            });
          } catch {
            // Skip malformed JSONL line
          }
        });
      } catch {
        // Ignore read error
      }
    }
  }

  const queryLower = filter?.query?.trim().toLowerCase() || "";
  const filtered = combined.filter((item) => {
    if (filter?.agent && item.agent !== filter.agent) return false;
    if (filter?.project && item.project !== filter.project) return false;
    if (filter?.repositoryId && item.repository_id !== filter.repositoryId) {
      return false;
    }
    if (filter?.taskId && item.task_id !== filter.taskId) return false;
    if (filter?.risk && item.risk !== filter.risk) return false;
    if (
      filter?.decision &&
      !item.decision.toLowerCase().includes(filter.decision.toLowerCase())
    ) {
      return false;
    }
    if (
      queryLower &&
      !JSON.stringify(item).toLowerCase().includes(queryLower)
    ) {
      return false;
    }
    return true;
  });

  filtered.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  return filtered.slice(0, limit);
}

function levelToNtfyMeta(level: PushgateNotifyLevel = "info"): {
  tags: string[];
  priority: number;
} {
  switch (level) {
    case "success":
      return { tags: ["white_check_mark", "sparkles"], priority: 3 };
    case "warning":
      return { tags: ["warning"], priority: 4 };
    case "error":
      return { tags: ["rotating_light", "x"], priority: 5 };
    default:
      return { tags: ["bell", "robot"], priority: 3 };
  }
}

export interface SendPushgateNotificationInput {
  title: string;
  message: string;
  level?: PushgateNotifyLevel;
  tags?: string[];
  priority?: number;
  topic_override?: string;
  agent?: string;
  agent_id?: string | null;
  project?: string;
  repository_id?: string | null;
  task_id?: string | null;
  dispatch_relay?: boolean;
}

export async function sendPushgateNotification(
  storage: StorageAdapter,
  input: SendPushgateNotificationInput,
  opts?: {
    namespaceId?: string;
    configDir?: string | null;
    fetchImpl?: typeof fetch;
  },
): Promise<{
  delivered: boolean;
  relay_dispatched: boolean;
  desktop_bell_rung: boolean;
  topic: string;
  server: string;
  audit: PushgateAuditEntry;
  relay_error: string | null;
}> {
  const namespaceId = opts?.namespaceId || "default";
  const cfg = getPushgateInternalConfig(storage, namespaceId, {
    configDir: opts?.configDir,
  });
  const meta = levelToNtfyMeta(input.level ?? "info");
  const targetTopic = input.topic_override || cfg.topic;

  let desktopBellRung = false;
  if (cfg.bell) {
    desktopBellRung = ringPushgateDesktopAlert({
      title: input.title,
      message: input.message,
    });
  }

  let relayDispatched = false;
  let relayError: string | null = null;
  const shouldDispatch =
    input.dispatch_relay ?? Boolean(opts?.fetchImpl || !process.env.VITEST);

  if (shouldDispatch && targetTopic && cfg.server) {
    try {
      const fetchFn = opts?.fetchImpl ?? fetch;
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      if (cfg.auth_token) {
        headers.Authorization = `Bearer ${cfg.auth_token}`;
      }
      const res = await fetchFn(cfg.server.replace(/\/$/, ""), {
        method: "POST",
        headers,
        body: JSON.stringify({
          topic: targetTopic,
          title: input.title,
          message: input.message,
          priority: input.priority ?? meta.priority,
          tags: input.tags ?? meta.tags,
        }),
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) {
        relayError = `Push server returned HTTP ${res.status}`;
      } else {
        relayDispatched = true;
      }
    } catch (err) {
      relayError = err instanceof Error ? err.message : String(err);
    }
  }

  const audit = appendPushgateAuditEntry(
    storage,
    {
      event: "GitameshNotify",
      agent: input.agent || "gitamesh",
      agent_id: input.agent_id ?? null,
      project: input.project || path.basename(process.cwd()) || "workspace",
      repository_id: input.repository_id ?? null,
      task_id: input.task_id ?? null,
      tool: "pushgate_notify",
      command: truncatePushgateText(`${input.title}: ${input.message}`, 160),
      decision: relayError ? "RELAY_WARN" : "SENT",
      source: "gitamesh",
      routed_topic: targetTopic !== cfg.topic ? targetTopic : null,
    },
    { namespaceId, configDir: opts?.configDir },
  );

  return {
    delivered: relayDispatched || desktopBellRung || !shouldDispatch,
    relay_dispatched: relayDispatched,
    desktop_bell_rung: desktopBellRung,
    topic: targetTopic,
    server: cfg.server,
    audit,
    relay_error: relayError,
  };
}

function saveLocalPendingRequestFile(
  configDir: string | null,
  req: PushgatePendingRequest,
): void {
  if (!configDir || !SAFE_REQ_ID_RE.test(req.req_id)) return;
  try {
    const file = path.join(configDir, "pending", `${req.req_id}.json`);
    const diskFormat = {
      reqId: req.req_id,
      kind: req.kind,
      title: req.title,
      body: req.body,
      agent: req.agent,
      project: req.project,
      tool: req.tool,
      risk: req.risk,
      topic: req.topic,
      approverLabel: req.approver_label,
      replyUrl: req.reply_url,
      options: req.options,
      createdAt: req.created_at,
      expiresAt: req.expires_at,
    };
    atomicWriteFileSync(file, JSON.stringify(diskFormat, null, 2), 0o600);
  } catch {
    // Best-effort sync with ~/.pushgate/pending
  }
}

export interface CreatePushgateApprovalInput {
  req_id?: string;
  title?: string;
  action: string;
  command?: string | null;
  tool_name?: string;
  tool_input?: unknown;
  agent?: string;
  agent_id?: string | null;
  project?: string;
  repository_id?: string | null;
  task_id?: string | null;
  approval_id?: string | null;
  risk?: PushgateRiskTier;
  topic_override?: string;
  approver_label?: string | null;
  timeout_sec?: number;
  dispatch_relay?: boolean;
}

export async function createPushgateApprovalRequest(
  storage: StorageAdapter,
  input: CreatePushgateApprovalInput,
  opts?: {
    namespaceId?: string;
    configDir?: string | null;
    fetchImpl?: typeof fetch;
  },
): Promise<{
  request: PushgatePendingRequest;
  relay_dispatched: boolean;
  relay_error: string | null;
}> {
  const namespaceId = opts?.namespaceId || "default";
  const configDir = resolveDefaultPushgateDir(opts?.configDir);
  const cfg = getPushgateInternalConfig(storage, namespaceId, { configDir });

  const reqId =
    input.req_id && SAFE_REQ_ID_RE.test(input.req_id)
      ? input.req_id
      : crypto.randomBytes(6).toString("hex");
  const baseUrl = cfg.server.replace(/\/$/, "");
  const targetTopic = input.topic_override || cfg.topic || "pg-unconfigured";
  const replyTopic = `${targetTopic}-ack-${reqId}`;
  const replyUrl = `${baseUrl}/${encodeURIComponent(replyTopic)}`;

  const toolName = input.tool_name || "run_shell_command";
  const inferred = classifyPushgateToolRisk(toolName, {
    command: input.command || input.action,
    ...(input.tool_input && typeof input.tool_input === "object"
      ? (input.tool_input as Record<string, unknown>)
      : {}),
  });
  const risk: PushgateRiskTier = input.risk || inferred.risk;

  const project =
    input.project || path.basename(process.cwd()) || "workspace";
  const title =
    input.title ||
    `${agentDisplayName(input.agent || "gitamesh")} approval needed [${project}]${risk === "high" ? " [HIGH RISK]" : ""}`;
  const body = input.command
    ? `${input.action}\n\n${input.command}`
    : input.action;

  const approveSig = signPushgateDecision(cfg.secret, reqId, "ALLOW");
  const denySig = signPushgateDecision(cfg.secret, reqId, "DENY");

  const nowIso = storage.now();
  const timeoutMs = (input.timeout_sec ?? cfg.timeout_sec ?? 300) * 1000;
  const expiresAt = Date.parse(nowIso) + timeoutMs + 5000;

  const options: PushgateOption[] = [
    { index: 0, label: "Approve", decision: "ALLOW", sig: approveSig },
    { index: 1, label: "Deny", decision: "DENY", sig: denySig },
  ];

  const request: PushgatePendingRequest = {
    req_id: reqId,
    namespace_id: namespaceId,
    kind: "approval",
    title,
    body,
    agent: input.agent || "gitamesh",
    agent_id: input.agent_id ?? null,
    repository_id: input.repository_id ?? null,
    task_id: input.task_id ?? null,
    approval_id: input.approval_id ?? null,
    project,
    tool: toolName,
    command: input.command ?? input.action,
    risk,
    topic: targetTopic,
    approver_label: input.approver_label ?? null,
    reply_url: replyUrl,
    status: "pending",
    options,
    resolution: null,
    created_at: nowIso,
    expires_at: expiresAt,
  };

  storage.appendEvent({
    schema_version: 1,
    event_type: "pushgate.request_created",
    occurred_at: nowIso,
    namespace_id: namespaceId,
    repository_id: request.repository_id ?? null,
    workflow_id: null,
    task_id: request.task_id ?? null,
    attempt_id: null,
    agent_id: request.agent_id ?? null,
    workspace_session_id: null,
    correlation_id: reqId,
    causation_id: null,
    idempotency_key: null,
    payload: request as unknown as Record<string, unknown>,
    metadata: {},
  });

  if (cfg.sync_local_pushgate_dir && configDir) {
    saveLocalPendingRequestFile(configDir, request);
  }

  if (cfg.bell) {
    ringPushgateDesktopAlert({ title, message: body });
  }

  let relayDispatched = false;
  let relayError: string | null = null;
  const shouldDispatch =
    input.dispatch_relay ?? Boolean(opts?.fetchImpl || !process.env.VITEST);

  if (shouldDispatch && targetTopic && cfg.server) {
    try {
      const fetchFn = opts?.fetchImpl ?? fetch;
      const actionHeaders = cfg.auth_token
        ? { Authorization: `Bearer ${cfg.auth_token}` }
        : undefined;
      const pushPayload = {
        topic: targetTopic,
        title,
        message: body,
        priority: risk === "high" ? 5 : 4,
        tags: risk === "high" ? ["rotating_light", "lock"] : ["lock", "robot"],
        actions: [
          {
            action: "http",
            label: "Approve",
            url: replyUrl,
            method: "POST",
            body: JSON.stringify({
              decision: "ALLOW",
              sig: approveSig,
              source: "mobile",
            }),
            clear: true,
            ...(actionHeaders ? { headers: actionHeaders } : {}),
          },
          {
            action: "http",
            label: "Deny",
            url: replyUrl,
            method: "POST",
            body: JSON.stringify({
              decision: "DENY",
              sig: denySig,
              source: "mobile",
            }),
            clear: true,
            ...(actionHeaders ? { headers: actionHeaders } : {}),
          },
        ],
      };

      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      if (cfg.auth_token) {
        headers.Authorization = `Bearer ${cfg.auth_token}`;
      }
      const res = await fetchFn(baseUrl, {
        method: "POST",
        headers,
        body: JSON.stringify(pushPayload),
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) {
        relayError = `Failed to publish gate push: HTTP ${res.status}`;
      } else {
        relayDispatched = true;
      }
    } catch (err) {
      relayError = err instanceof Error ? err.message : String(err);
    }
  }

  return {
    request,
    relay_dispatched: relayDispatched,
    relay_error: relayError,
  };
}

export interface CreatePushgateQuestionInput {
  req_id?: string;
  title?: string;
  question: string;
  options?: string[];
  agent?: string;
  agent_id?: string | null;
  project?: string;
  repository_id?: string | null;
  task_id?: string | null;
  topic_override?: string;
  timeout_sec?: number;
  dispatch_relay?: boolean;
}

export async function createPushgateQuestionRequest(
  storage: StorageAdapter,
  input: CreatePushgateQuestionInput,
  opts?: {
    namespaceId?: string;
    configDir?: string | null;
    fetchImpl?: typeof fetch;
  },
): Promise<{
  request: PushgatePendingRequest;
  relay_dispatched: boolean;
  relay_error: string | null;
}> {
  const namespaceId = opts?.namespaceId || "default";
  const configDir = resolveDefaultPushgateDir(opts?.configDir);
  const cfg = getPushgateInternalConfig(storage, namespaceId, { configDir });

  const rawOptions =
    Array.isArray(input.options) && input.options.length > 0
      ? input.options
      : ["Yes", "No"];
  const filtered = rawOptions.map((o) => String(o).trim()).filter(Boolean);
  const cleanOptions = filtered.length > 0 ? filtered : ["Yes", "No"];

  const reqId =
    input.req_id && SAFE_REQ_ID_RE.test(input.req_id)
      ? input.req_id
      : crypto.randomBytes(6).toString("hex");
  const baseUrl = cfg.server.replace(/\/$/, "");
  const targetTopic = input.topic_override || cfg.topic || "pg-unconfigured";
  const replyTopic = `${targetTopic}-ack-${reqId}`;
  const replyUrl = `${baseUrl}/${encodeURIComponent(replyTopic)}`;

  const signedOptions: PushgateOption[] = cleanOptions.map((label, index) => ({
    index,
    label,
    decision: `CHOICE_${index}`,
    sig: signPushgateDecision(cfg.secret, reqId, `CHOICE:${index}`),
  }));

  const project =
    input.project || path.basename(process.cwd()) || "workspace";
  const title = input.title || `Agent question [${project}]`;
  const nowIso = storage.now();
  const timeoutMs = (input.timeout_sec ?? cfg.timeout_sec ?? 300) * 1000;
  const expiresAt = Date.parse(nowIso) + timeoutMs + 5000;

  const request: PushgatePendingRequest = {
    req_id: reqId,
    namespace_id: namespaceId,
    kind: "question",
    title,
    body: input.question,
    agent: input.agent || "mcp",
    agent_id: input.agent_id ?? null,
    repository_id: input.repository_id ?? null,
    task_id: input.task_id ?? null,
    approval_id: null,
    project,
    tool: "ask",
    command: input.question,
    risk: "medium",
    topic: targetTopic,
    approver_label: null,
    reply_url: replyUrl,
    status: "pending",
    options: signedOptions,
    resolution: null,
    created_at: nowIso,
    expires_at: expiresAt,
  };

  storage.appendEvent({
    schema_version: 1,
    event_type: "pushgate.request_created",
    occurred_at: nowIso,
    namespace_id: namespaceId,
    repository_id: request.repository_id ?? null,
    workflow_id: null,
    task_id: request.task_id ?? null,
    attempt_id: null,
    agent_id: request.agent_id ?? null,
    workspace_session_id: null,
    correlation_id: reqId,
    causation_id: null,
    idempotency_key: null,
    payload: request as unknown as Record<string, unknown>,
    metadata: {},
  });

  if (cfg.sync_local_pushgate_dir && configDir) {
    saveLocalPendingRequestFile(configDir, request);
  }

  if (cfg.bell) {
    ringPushgateDesktopAlert({ title, message: input.question });
  }

  let relayDispatched = false;
  let relayError: string | null = null;
  const shouldDispatch =
    input.dispatch_relay ?? Boolean(opts?.fetchImpl || !process.env.VITEST);

  if (shouldDispatch && targetTopic && cfg.server) {
    try {
      const fetchFn = opts?.fetchImpl ?? fetch;
      const actionHeaders = cfg.auth_token
        ? { Authorization: `Bearer ${cfg.auth_token}` }
        : undefined;
      const lockScreenButtons = signedOptions.slice(0, 3).map((opt) => ({
        action: "http",
        label: Array.from(opt.label).slice(0, 28).join(""),
        url: replyUrl,
        method: "POST",
        body: JSON.stringify({
          index: opt.index,
          sig: opt.sig,
          source: "mobile",
        }),
        clear: true,
        ...(actionHeaders ? { headers: actionHeaders } : {}),
      }));
      const extraHint =
        signedOptions.length > 3
          ? `\n(More options in Dashboard: ${signedOptions
              .slice(3)
              .map((o) => o.label)
              .join(", ")})`
          : "";
      const pushPayload = {
        topic: targetTopic,
        title,
        message: `${input.question}${extraHint}`,
        priority: 5,
        tags: ["question", "robot"],
        actions: lockScreenButtons,
      };
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      if (cfg.auth_token) {
        headers.Authorization = `Bearer ${cfg.auth_token}`;
      }
      const res = await fetchFn(baseUrl, {
        method: "POST",
        headers,
        body: JSON.stringify(pushPayload),
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) {
        relayError = `Failed to publish question push: HTTP ${res.status}`;
      } else {
        relayDispatched = true;
      }
    } catch (err) {
      relayError = err instanceof Error ? err.message : String(err);
    }
  }

  return {
    request,
    relay_dispatched: relayDispatched,
    relay_error: relayError,
  };
}

export function listPushgatePendingRequests(
  storage: StorageAdapter,
  filter?: {
    includeResolved?: boolean;
    kind?: "approval" | "question";
    repositoryId?: string;
    taskId?: string;
  },
  opts?: { namespaceId?: string; configDir?: string | null },
): PushgatePendingRequest[] {
  const namespaceId = opts?.namespaceId || "default";
  const configDir = resolveDefaultPushgateDir(opts?.configDir);
  const cfg = getPushgateInternalConfig(storage, namespaceId, { configDir });
  const nowMs = Date.parse(storage.now());

  const byId = new Map<string, PushgatePendingRequest>();

  const events = storage
    .listAllEvents()
    .filter(
      (e) =>
        e.namespace_id === namespaceId &&
        (e.event_type === "pushgate.request_created" ||
          e.event_type === "pushgate.request_resolved"),
    );

  for (const ev of events) {
    if (ev.event_type === "pushgate.request_created") {
      const req = ev.payload as unknown as PushgatePendingRequest;
      if (req?.req_id) {
        byId.set(req.req_id, { ...req });
      }
    } else if (ev.event_type === "pushgate.request_resolved") {
      const payload = ev.payload as {
        req_id?: string;
        resolution?: PushgateResolution;
      };
      if (payload?.req_id && byId.has(payload.req_id)) {
        const existing = byId.get(payload.req_id)!;
        byId.set(payload.req_id, {
          ...existing,
          status: "resolved",
          resolution: payload.resolution ?? existing.resolution ?? null,
        });
      }
    }
  }

  if (cfg.sync_local_pushgate_dir && configDir && namespaceId === "default") {
    const pendingDir = path.join(configDir, "pending");
    if (fs.existsSync(pendingDir)) {
      try {
        const files = fs
          .readdirSync(pendingDir)
          .filter(
            (f) => f.endsWith(".json") && !f.endsWith(".resolved.json"),
          );
        for (const file of files) {
          try {
            const raw = JSON.parse(
              fs.readFileSync(path.join(pendingDir, file), "utf-8"),
            ) as Record<string, unknown>;
            const reqId = String(raw.reqId || "");
            if (!reqId || byId.has(reqId)) continue;
            const optionsRaw = Array.isArray(raw.options)
              ? (raw.options as Array<Record<string, unknown>>)
              : [];
            byId.set(reqId, {
              req_id: reqId,
              namespace_id: namespaceId,
              kind: raw.kind === "question" ? "question" : "approval",
              title: String(raw.title || "Approval needed"),
              body: String(raw.body || ""),
              agent: String(raw.agent || "gemini"),
              agent_id: null,
              repository_id: null,
              task_id: null,
              approval_id: null,
              project: String(raw.project || "workspace"),
              tool: String(raw.tool || "tool"),
              command: String(raw.body || ""),
              risk:
                raw.risk === "low" ||
                raw.risk === "medium" ||
                raw.risk === "high"
                  ? raw.risk
                  : "medium",
              topic: String(raw.topic || cfg.topic),
              approver_label:
                typeof raw.approverLabel === "string"
                  ? raw.approverLabel
                  : null,
              reply_url:
                typeof raw.replyUrl === "string" ? raw.replyUrl : null,
              status: "pending",
              options: optionsRaw.map((o, idx) => ({
                index: typeof o.index === "number" ? o.index : idx,
                label: String(o.label || `Option ${idx}`),
                decision: String(o.decision || `CHOICE_${idx}`),
                sig: typeof o.sig === "string" ? o.sig : undefined,
              })),
              resolution: null,
              created_at: String(raw.createdAt || storage.now()),
              expires_at:
                typeof raw.expiresAt === "number"
                  ? raw.expiresAt
                  : nowMs + 300_000,
            });
          } catch {
            // Skip unreadable file
          }
        }
      } catch {
        // Ignore directory read failure
      }
    }
  }

  const out: PushgatePendingRequest[] = [];
  for (const req of byId.values()) {
    const status =
      req.status === "pending" && req.expires_at <= nowMs
        ? "expired"
        : req.status;
    const normalized: PushgatePendingRequest = { ...req, status };
    if (!filter?.includeResolved && status !== "pending") continue;
    if (filter?.kind && normalized.kind !== filter.kind) continue;
    if (
      filter?.repositoryId &&
      normalized.repository_id !== filter.repositoryId
    ) {
      continue;
    }
    if (filter?.taskId && normalized.task_id !== filter.taskId) continue;
    out.push(normalized);
  }

  out.sort((a, b) => a.created_at.localeCompare(b.created_at));
  return out;
}

export interface ResolvePushgateRequestInput {
  req_id: string;
  decision?: "ALLOW" | "DENY" | string;
  index?: number;
  free_text?: string;
  sig?: string;
  source?: string;
  resolved_by?: string | null;
}

export async function resolvePushgateRequest(
  storage: StorageAdapter,
  input: ResolvePushgateRequestInput,
  opts?: {
    namespaceId?: string;
    configDir?: string | null;
    fetchImpl?: typeof fetch;
  },
): Promise<{
  request: PushgatePendingRequest;
  resolution: PushgateResolution;
  audit: PushgateAuditEntry;
}> {
  const namespaceId = opts?.namespaceId || "default";
  const configDir = resolveDefaultPushgateDir(opts?.configDir);
  const cfg = getPushgateInternalConfig(storage, namespaceId, { configDir });

  const allRequests = listPushgatePendingRequests(
    storage,
    { includeResolved: true },
    { namespaceId, configDir },
  );
  const target = allRequests.find((r) => r.req_id === input.req_id);
  if (!target) {
    throw new Error(`Pushgate request "${input.req_id}" not found.`);
  }
  if (target.status === "resolved" && target.resolution) {
    throw new Error(`Pushgate request "${input.req_id}" is already resolved.`);
  }

  const nowIso = storage.now();
  const source = input.source || "gitamesh";
  let resolution: PushgateResolution;
  let localPayload: Record<string, unknown>;

  if (target.kind === "approval") {
    const decision =
      input.decision === "ALLOW" || input.decision === "DENY"
        ? input.decision
        : "DENY";
    const expectedSig = signPushgateDecision(
      cfg.secret,
      target.req_id,
      decision,
    );
    if (input.sig && !verifyPushgateSignature(input.sig, expectedSig)) {
      throw new Error("Invalid HMAC-SHA256 signature for Pushgate approval decision.");
    }
    resolution = {
      decision,
      source,
      resolved_by: input.resolved_by ?? cfg.actor,
      resolved_at: nowIso,
      sig_verified: true,
    };
    localPayload = {
      decision,
      sig: expectedSig,
      source,
    };
  } else {
    if (typeof input.free_text === "string" && input.free_text.trim()) {
      const freeText = input.free_text.trim();
      const expectedSig = signPushgateDecision(
        cfg.secret,
        target.req_id,
        "FREETEXT",
      );
      if (input.sig && !verifyPushgateSignature(input.sig, expectedSig)) {
        throw new Error("Invalid HMAC-SHA256 signature for Pushgate free-text response.");
      }
      resolution = {
        decision: "ANSWERED",
        choice: freeText,
        index: -1,
        free_text: freeText,
        source,
        resolved_by: input.resolved_by ?? cfg.actor,
        resolved_at: nowIso,
        sig_verified: true,
      };
      localPayload = {
        freeText,
        sig: expectedSig,
        source,
      };
    } else {
      const idx =
        typeof input.index === "number"
          ? input.index
          : target.options.findIndex(
              (o) =>
                o.decision === input.decision ||
                o.label.toLowerCase() === String(input.decision || "").toLowerCase(),
            );
      const opt = target.options[idx];
      if (!opt) {
        throw new Error(
          `Invalid option index or choice for Pushgate question "${target.req_id}".`,
        );
      }
      const expectedSig =
        opt.sig ||
        signPushgateDecision(cfg.secret, target.req_id, `CHOICE:${opt.index}`);
      if (input.sig && !verifyPushgateSignature(input.sig, expectedSig)) {
        throw new Error("Invalid HMAC-SHA256 signature for Pushgate option choice.");
      }
      resolution = {
        decision: "ANSWERED",
        choice: opt.label,
        index: opt.index,
        source,
        resolved_by: input.resolved_by ?? cfg.actor,
        resolved_at: nowIso,
        sig_verified: true,
      };
      localPayload = {
        index: opt.index,
        sig: expectedSig,
        source,
      };
    }
  }

  storage.appendEvent({
    schema_version: 1,
    event_type: "pushgate.request_resolved",
    occurred_at: nowIso,
    namespace_id: namespaceId,
    repository_id: target.repository_id ?? null,
    workflow_id: null,
    task_id: target.task_id ?? null,
    attempt_id: null,
    agent_id: target.agent_id ?? null,
    workspace_session_id: null,
    correlation_id: target.req_id,
    causation_id: null,
    idempotency_key: null,
    payload: {
      req_id: target.req_id,
      resolution,
    },
    metadata: {},
  });

  if (
    cfg.sync_local_pushgate_dir &&
    configDir &&
    SAFE_REQ_ID_RE.test(target.req_id)
  ) {
    try {
      const resolvedFile = path.join(
        configDir,
        "pending",
        `${target.req_id}.resolved.json`,
      );
      atomicWriteFileSync(resolvedFile, JSON.stringify(localPayload), 0o600);
    } catch {
      // Ignore file write errors
    }
  }

  if (target.reply_url && (opts?.fetchImpl || !process.env.VITEST)) {
    const fetchFn = opts?.fetchImpl ?? fetch;
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (cfg.auth_token) {
      headers.Authorization = `Bearer ${cfg.auth_token}`;
    }
    await fetchFn(target.reply_url, {
      method: "POST",
      headers,
      body: JSON.stringify(localPayload),
      signal: AbortSignal.timeout(2500),
    }).catch(() => {});
  }

  const latencyMs = Math.max(
    0,
    Date.parse(nowIso) - Date.parse(target.created_at),
  );
  const audit = appendPushgateAuditEntry(
    storage,
    {
      event: target.kind === "approval" ? "GateResolved" : "AskResolved",
      agent: target.agent,
      agent_id: target.agent_id ?? null,
      project: target.project,
      repository_id: target.repository_id ?? null,
      task_id: target.task_id ?? null,
      tool: target.tool,
      command: truncatePushgateText(target.command || target.body, 160),
      risk: target.risk,
      decision:
        target.kind === "approval"
          ? resolution.decision
          : `ANSWER:${resolution.choice}`,
      source: resolution.source,
      routed_topic: target.topic !== cfg.topic ? target.topic : null,
      latency_ms: latencyMs,
      req_id: target.req_id,
    },
    { namespaceId, configDir },
  );

  const updatedRequest: PushgatePendingRequest = {
    ...target,
    status: "resolved",
    resolution,
  };

  return {
    request: updatedRequest,
    resolution,
    audit,
  };
}

export interface PushgateStateSnapshot {
  generated_at: string;
  config: PushgateConfig;
  agents: Record<string, PushgateAgentIntegrationStatus>;
  pending: PushgatePendingRequest[];
  logs: PushgateAuditEntry[];
  counts: {
    pending_total: number;
    pending_approvals: number;
    pending_questions: number;
    high_risk_pending: number;
    configured_rules: number;
    hooked_agents: number;
    recent_logs: number;
  };
}

export function getPushgateStateSnapshot(
  storage: StorageAdapter,
  opts?: {
    namespaceId?: string;
    configDir?: string | null;
    auditLimit?: number;
    homeDir?: string;
  },
): PushgateStateSnapshot {
  const namespaceId = opts?.namespaceId || "default";
  const config = getPushgateConfig(storage, namespaceId, {
    configDir: opts?.configDir,
  });
  const agents = checkPushgateAgentIntegrations(opts?.homeDir);
  const pending = listPushgatePendingRequests(storage, undefined, {
    namespaceId,
    configDir: opts?.configDir,
  }).map((req) => ({
    ...req,
    options: req.options.map((o) => ({
      index: o.index,
      label: o.label,
      decision: o.decision,
    })),
  }));
  const logs = listPushgateAuditEntries(
    storage,
    { limit: opts?.auditLimit ?? 60 },
    { namespaceId, configDir: opts?.configDir },
  );

  return {
    generated_at: storage.now(),
    config,
    agents,
    pending,
    logs,
    counts: {
      pending_total: pending.length,
      pending_approvals: pending.filter((p) => p.kind === "approval").length,
      pending_questions: pending.filter((p) => p.kind === "question").length,
      high_risk_pending: pending.filter((p) => p.risk === "high").length,
      configured_rules: config.rules.length,
      hooked_agents: Object.values(agents).filter((a) => a.installed).length,
      recent_logs: logs.length,
    },
  };
}

export type PushgateHookOutcome =
  | "allow"
  | "pass"
  | "deny"
  | "gate_pending"
  | "notified";

export function formatPushgateHookResponse(input: {
  agent: PushgateHookAgent;
  event: PushgateHookEvent;
  outcome: PushgateHookOutcome;
  reason: string;
  timeoutAction?: PushgateTimeoutAction;
}): Record<string, unknown> {
  const { agent, event, outcome, reason } = input;
  const timeoutAction = input.timeoutAction ?? "deny";

  if (
    event === "Stop" ||
    event === "AfterAgent" ||
    event === "stop" ||
    event === "notify"
  ) {
    return {};
  }

  if (agent === "claude") {
    if (outcome === "allow") {
      return {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "allow",
          permissionDecisionReason: reason,
        },
      };
    }
    if (outcome === "pass") {
      return {};
    }
    if (outcome === "gate_pending" && timeoutAction === "fallback-terminal") {
      return {};
    }
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: reason,
      },
    };
  }

  if (agent === "gemini" || agent === "antigravity") {
    if (outcome === "allow") {
      return {
        decision: "allow",
        systemMessage: reason,
      };
    }
    if (outcome === "pass") {
      return {};
    }
    if (outcome === "gate_pending" && timeoutAction === "fallback-terminal") {
      return {};
    }
    return {
      decision: "deny",
      reason,
      systemMessage: reason,
    };
  }

  if (agent === "cursor") {
    if (outcome === "allow" || outcome === "pass") {
      return { permission: "allow" };
    }
    if (outcome === "gate_pending" && timeoutAction === "fallback-terminal") {
      return {
        permission: "ask",
        user_message: reason,
      };
    }
    return {
      permission: "deny",
      user_message: reason,
      agent_message: reason,
    };
  }

  return {};
}

export interface HandlePushgateAgentHookInput {
  agent: PushgateHookAgent;
  event: PushgateHookEvent;
  payload?: Record<string, unknown>;
  agent_id?: string | null;
  repository_id?: string | null;
  task_id?: string | null;
  idle_seconds?: number;
  create_request_on_gate?: boolean;
  dispatch_relay?: boolean;
}

export interface HandlePushgateAgentHookResult {
  agent: PushgateHookAgent;
  event: PushgateHookEvent;
  outcome: PushgateHookOutcome;
  evaluation: PushgatePolicyEvaluation | null;
  request: PushgatePendingRequest | null;
  audit: PushgateAuditEntry | null;
  hook_response: Record<string, unknown>;
}

export async function handlePushgateAgentHook(
  storage: StorageAdapter,
  input: HandlePushgateAgentHookInput,
  opts?: {
    namespaceId?: string;
    configDir?: string | null;
    fetchImpl?: typeof fetch;
  },
): Promise<HandlePushgateAgentHookResult> {
  const namespaceId = opts?.namespaceId || "default";
  const cfg = getPushgateInternalConfig(storage, namespaceId, {
    configDir: opts?.configDir,
  });
  const payload = input.payload ?? {};
  const cwd =
    typeof payload.cwd === "string" && payload.cwd.trim()
      ? payload.cwd.trim()
      : process.cwd();
  const projectName =
    typeof payload.project_name === "string" && payload.project_name.trim()
      ? payload.project_name.trim()
      : path.basename(cwd) || "workspace";

  const isCompletionEvent =
    input.event === "Stop" ||
    input.event === "AfterAgent" ||
    input.event === "stop" ||
    input.event === "notify";

  if (isCompletionEvent) {
    if (input.agent === "claude" && payload.stop_hook_active === true) {
      return {
        agent: input.agent,
        event: input.event,
        outcome: "pass",
        evaluation: null,
        request: null,
        audit: null,
        hook_response: {},
      };
    }
    if (cfg.mode === "off") {
      return {
        agent: input.agent,
        event: input.event,
        outcome: "pass",
        evaluation: null,
        request: null,
        audit: null,
        hook_response: {},
      };
    }

    const rawSummary =
      (typeof payload.last_assistant_message === "string" &&
        payload.last_assistant_message) ||
      (typeof payload.transcript_summary === "string" &&
        payload.transcript_summary) ||
      (typeof payload.prompt_response === "string" && payload.prompt_response) ||
      (typeof payload["last-assistant-message"] === "string" &&
        (payload["last-assistant-message"] as string)) ||
      (typeof payload.message === "string" && payload.message) ||
      `Agent turn completed (${input.agent} / ${input.event}).`;

    const notified = await sendPushgateNotification(
      storage,
      {
        title: `✅ ${input.agent.toUpperCase()} Completed (${projectName})`,
        message: truncatePushgateText(rawSummary, 240),
        level: "success",
        agent: input.agent,
        agent_id: input.agent_id ?? null,
        project: projectName,
        repository_id: input.repository_id ?? null,
        task_id: input.task_id ?? null,
        dispatch_relay: input.dispatch_relay ?? false,
      },
      {
        namespaceId,
        configDir: opts?.configDir,
        fetchImpl: opts?.fetchImpl,
      },
    );

    return {
      agent: input.agent,
      event: input.event,
      outcome: "notified",
      evaluation: null,
      request: null,
      audit: notified.audit,
      hook_response: {},
    };
  }

  // Pre-tool execution hook
  let toolName = "Bash";
  let toolInput: unknown = payload;
  if (input.agent === "cursor" && input.event === "beforeShellExecution") {
    toolName = "beforeShellExecution";
    toolInput = {
      command: typeof payload.command === "string" ? payload.command : "",
    };
  } else if (input.agent === "cursor" && input.event === "beforeMcpExecution") {
    toolName = String(payload.tool_name || payload.server || "MCP");
    toolInput = payload.tool_input ?? payload.arguments ?? payload;
  } else {
    toolName = String(payload.tool_name || payload.tool || "Bash");
    toolInput =
      payload.tool_input !== undefined
        ? payload.tool_input
        : typeof payload.command === "string"
          ? { command: payload.command }
          : payload;
  }

  const evaluation = evaluatePushgatePolicy(cfg, {
    toolName,
    toolInput,
    projectName,
    cwd,
    agent: input.agent,
    idleSecs: input.idle_seconds,
  });

  const cmdPreview = truncatePushgateText(
    typeof (toolInput as Record<string, unknown>)?.command === "string"
      ? String((toolInput as Record<string, unknown>).command)
      : evaluation.summary.body,
    160,
  );

  if (evaluation.action === "allow") {
    const reason = `Pushgate auto-allowed safe read-only ${toolName} (${evaluation.reason})`;
    const audit = appendPushgateAuditEntry(
      storage,
      {
        event: input.event,
        agent: input.agent,
        agent_id: input.agent_id ?? null,
        project: evaluation.summary.project_name,
        repository_id: input.repository_id ?? null,
        task_id: input.task_id ?? null,
        tool: toolName,
        command: cmdPreview,
        risk: evaluation.risk,
        decision: "AUTO_ALLOW",
        source: evaluation.rule_name
          ? `rule:${evaluation.rule_name}`
          : "smart-policy",
        routed_topic: evaluation.route_topic,
        latency_ms: 0,
        session_id:
          typeof payload.session_id === "string" ? payload.session_id : null,
      },
      { namespaceId, configDir: opts?.configDir },
    );
    return {
      agent: input.agent,
      event: input.event,
      outcome: "allow",
      evaluation,
      request: null,
      audit,
      hook_response: formatPushgateHookResponse({
        agent: input.agent,
        event: input.event,
        outcome: "allow",
        reason,
        timeoutAction: cfg.timeout_action,
      }),
    };
  }

  if (evaluation.action === "pass") {
    const reason = `Pushgate passed (${evaluation.reason})`;
    const audit = appendPushgateAuditEntry(
      storage,
      {
        event: input.event,
        agent: input.agent,
        agent_id: input.agent_id ?? null,
        project: evaluation.summary.project_name,
        repository_id: input.repository_id ?? null,
        task_id: input.task_id ?? null,
        tool: toolName,
        command: cmdPreview,
        risk: evaluation.risk,
        decision: "PASS",
        source: evaluation.rule_name
          ? `rule:${evaluation.rule_name}`
          : "smart-policy",
        routed_topic: evaluation.route_topic,
        latency_ms: 0,
        session_id:
          typeof payload.session_id === "string" ? payload.session_id : null,
      },
      { namespaceId, configDir: opts?.configDir },
    );
    return {
      agent: input.agent,
      event: input.event,
      outcome: "pass",
      evaluation,
      request: null,
      audit,
      hook_response: formatPushgateHookResponse({
        agent: input.agent,
        event: input.event,
        outcome: "pass",
        reason,
        timeoutAction: cfg.timeout_action,
      }),
    };
  }

  if (evaluation.action === "deny") {
    const reason = `Blocked by Pushgate policy${evaluation.rule_name ? ` (${evaluation.rule_name})` : ""}: ${evaluation.reason}`;
    const audit = appendPushgateAuditEntry(
      storage,
      {
        event: input.event,
        agent: input.agent,
        agent_id: input.agent_id ?? null,
        project: evaluation.summary.project_name,
        repository_id: input.repository_id ?? null,
        task_id: input.task_id ?? null,
        tool: toolName,
        command: cmdPreview,
        risk: evaluation.risk,
        decision: "POLICY_DENY",
        source: evaluation.rule_name
          ? `rule:${evaluation.rule_name}`
          : "smart-policy",
        routed_topic: evaluation.route_topic,
        latency_ms: 0,
        session_id:
          typeof payload.session_id === "string" ? payload.session_id : null,
      },
      { namespaceId, configDir: opts?.configDir },
    );
    return {
      agent: input.agent,
      event: input.event,
      outcome: "deny",
      evaluation,
      request: null,
      audit,
      hook_response: formatPushgateHookResponse({
        agent: input.agent,
        event: input.event,
        outcome: "deny",
        reason,
        timeoutAction: cfg.timeout_action,
      }),
    };
  }

  // evaluation.action === "gate"
  let createdRequest: PushgatePendingRequest | null = null;
  if (input.create_request_on_gate !== false) {
    const created = await createPushgateApprovalRequest(
      storage,
      {
        title: evaluation.summary.title,
        action: evaluation.summary.body,
        command: cmdPreview,
        tool_name: toolName,
        tool_input: toolInput,
        agent: input.agent,
        agent_id: input.agent_id ?? null,
        project: evaluation.summary.project_name,
        repository_id: input.repository_id ?? null,
        task_id: input.task_id ?? null,
        risk: evaluation.risk,
        topic_override: evaluation.route_topic ?? undefined,
        approver_label: evaluation.approver_label,
        dispatch_relay: input.dispatch_relay ?? false,
      },
      {
        namespaceId,
        configDir: opts?.configDir,
        fetchImpl: opts?.fetchImpl,
      },
    );
    createdRequest = created.request;
  }

  const reason = createdRequest
    ? `Pushgate approval required (${createdRequest.req_id}, risk=${evaluation.risk}): ${evaluation.reason}`
    : `Pushgate approval required (risk=${evaluation.risk}): ${evaluation.reason}`;

  const audit = appendPushgateAuditEntry(
    storage,
    {
      event: input.event,
      agent: input.agent,
      agent_id: input.agent_id ?? null,
      project: evaluation.summary.project_name,
      repository_id: input.repository_id ?? null,
      task_id: input.task_id ?? null,
      tool: toolName,
      command: cmdPreview,
      risk: evaluation.risk,
      decision: "GATE_REQUIRED",
      source: evaluation.rule_name
        ? `rule:${evaluation.rule_name}`
        : "smart-policy",
      routed_topic: evaluation.route_topic,
      latency_ms: 0,
      session_id:
        typeof payload.session_id === "string" ? payload.session_id : null,
      req_id: createdRequest?.req_id ?? null,
    },
    { namespaceId, configDir: opts?.configDir },
  );

  return {
    agent: input.agent,
    event: input.event,
    outcome: "gate_pending",
    evaluation,
    request: createdRequest,
    audit,
    hook_response: formatPushgateHookResponse({
      agent: input.agent,
      event: input.event,
      outcome: "gate_pending",
      reason,
      timeoutAction: cfg.timeout_action,
    }),
  };
}

export function computePushgateAnalytics(
  storage: StorageAdapter,
  opts?: {
    namespaceId?: string;
    configDir?: string | null;
    auditLimit?: number;
  },
): PushgateAnalytics {
  const namespaceId = opts?.namespaceId || "default";
  const config = getPushgateConfig(storage, namespaceId, {
    configDir: opts?.configDir,
  });
  const pending = listPushgatePendingRequests(storage, undefined, {
    namespaceId,
    configDir: opts?.configDir,
  });
  const logs = listPushgateAuditEntries(
    storage,
    { limit: opts?.auditLimit ?? 500 },
    { namespaceId, configDir: opts?.configDir },
  );

  let autoAllowed = 0;
  let passed = 0;
  let gated = 0;
  let policyDenied = 0;
  let resolvedAllowed = 0;
  let resolvedDenied = 0;
  let questionsAnswered = 0;
  let notificationsSent = 0;
  let catalystEscalations = 0;

  const byRisk: Record<string, number> = { low: 0, medium: 0, high: 0 };
  const byAgent: Record<string, number> = {};
  const resolutionLatencies: number[] = [];

  for (const entry of logs) {
    if (entry.risk && byRisk[entry.risk] !== undefined) {
      byRisk[entry.risk] = (byRisk[entry.risk] ?? 0) + 1;
    }
    const agentKey = entry.agent || "unknown";
    byAgent[agentKey] = (byAgent[agentKey] ?? 0) + 1;

    if (entry.decision === "AUTO_ALLOW") autoAllowed++;
    else if (entry.decision === "PASS") passed++;
    else if (entry.decision === "GATE_REQUIRED" || entry.decision === "ESCALATED") gated++;
    else if (entry.decision === "POLICY_DENY") policyDenied++;
    else if (entry.decision === "ALLOW") resolvedAllowed++;
    else if (entry.decision === "DENY") resolvedDenied++;
    else if (entry.decision.startsWith("ANSWER:")) questionsAnswered++;
    else if (entry.decision.startsWith("NOTIFY:")) notificationsSent++;

    if (entry.event === "CatalystGuardrail") {
      catalystEscalations++;
    }

    if (
      (entry.event === "GateResolved" || entry.event === "AskResolved") &&
      typeof entry.latency_ms === "number" &&
      entry.latency_ms >= 0
    ) {
      resolutionLatencies.push(entry.latency_ms);
    }
  }

  resolutionLatencies.sort((a, b) => a - b);
  const sampleCount = resolutionLatencies.length;
  const percentile = (p: number): number => {
    if (sampleCount === 0) return 0;
    const idx = Math.min(
      sampleCount - 1,
      Math.max(0, Math.ceil((p / 100) * sampleCount) - 1),
    );
    return resolutionLatencies[idx] ?? 0;
  };
  const meanMs =
    sampleCount > 0
      ? Math.round(
          resolutionLatencies.reduce((acc, v) => acc + v, 0) / sampleCount,
        )
      : 0;
  const maxMs =
    sampleCount > 0 ? (resolutionLatencies[sampleCount - 1] ?? 0) : 0;

  const totalResolvedApprovals = resolvedAllowed + resolvedDenied;
  const approvalRate =
    totalResolvedApprovals > 0
      ? Number((resolvedAllowed / totalResolvedApprovals).toFixed(4))
      : 1;

  return {
    generated_at: storage.now(),
    namespace_id: namespaceId,
    mode: config.mode,
    topic: config.topic,
    pending_counts: {
      total: pending.length,
      approvals: pending.filter((p) => p.kind === "approval").length,
      questions: pending.filter((p) => p.kind === "question").length,
      high_risk: pending.filter((p) => p.risk === "high").length,
    },
    audit_totals: {
      total_events: logs.length,
      auto_allowed: autoAllowed,
      passed,
      gated,
      policy_denied: policyDenied,
      resolved_allowed: resolvedAllowed,
      resolved_denied: resolvedDenied,
      questions_answered: questionsAnswered,
      notifications_sent: notificationsSent,
      catalyst_escalations: catalystEscalations,
    },
    by_risk: byRisk,
    by_agent: byAgent,
    resolution_latency_ms: {
      sample_count: sampleCount,
      p50_ms: percentile(50),
      p95_ms: percentile(95),
      mean_ms: meanMs,
      max_ms: maxMs,
    },
    approval_rate: approvalRate,
  };
}
