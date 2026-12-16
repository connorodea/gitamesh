import { Command } from "commander";
import { createClient } from "../context.js";
import type { CliDeps } from "../context.js";
import { printJson, printTable } from "../output.js";

export function registerPushgateCommands(program: Command, deps: CliDeps): void {
  const pushgate = program
    .command("pushgate")
    .description(
      "Pushgate human-in-the-loop lock-screen notifications, questions, smart risk policy, and HMAC-SHA256 tool approvals",
    );

  pushgate
    .command("status")
    .alias("state")
    .description("Inspect Pushgate control-plane configuration, pending gates, hooked agents, and recent audit trail")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--audit-limit <n>", "number of recent audit logs to include", "25")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        namespaceId?: string;
        auditLimit: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const state = (await client.getPushgateState({
          ...(options.namespaceId ? { namespaceId: options.namespaceId } : {}),
          auditLimit: Number.parseInt(options.auditLimit, 10) || 25,
        })) as {
          config: {
            server: string;
            topic: string;
            has_secret: boolean;
            mode: string;
            bell: boolean;
            away_threshold_sec: number;
            timeout_sec: number;
            timeout_action: string;
          };
          counts: {
            pending_total: number;
            pending_approvals: number;
            pending_questions: number;
            high_risk_pending: number;
            configured_rules: number;
            hooked_agents: number;
          };
          pending: Array<{
            req_id: string;
            kind: string;
            risk: string;
            agent: string;
            title: string;
          }>;
        };

        if (options.json) {
          printJson(deps.sink, state);
          return;
        }

        deps.sink.log(
          `Pushgate Control Plane: mode=${state.config.mode} topic=${state.config.topic} server=${state.config.server} bell=${state.config.bell ? "on" : "off"}`,
        );
        deps.sink.log(
          `Counts: pending=${state.counts.pending_total} (approvals=${state.counts.pending_approvals}, questions=${state.counts.pending_questions}, high_risk=${state.counts.high_risk_pending}), rules=${state.counts.configured_rules}, hooked_agents=${state.counts.hooked_agents}`,
        );
        if (state.pending.length > 0) {
          deps.sink.log("");
          printTable(
            deps.sink,
            ["req_id", "kind", "risk", "agent", "title"],
            state.pending.map((p) => [p.req_id, p.kind, p.risk, p.agent, p.title]),
          );
        }
      },
    );

  pushgate
    .command("config")
    .description("Update Pushgate relay server, private topic, HMAC secret, gate mode, or desktop bell")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--server <url>", "push relay server URL (e.g. https://ntfy.sh)")
    .option("--topic <topic>", "private ntfy topic")
    .option("--secret <hex>", "48-char hex HMAC secret")
    .option("--regen-secret", "regenerate random private topic and HMAC secret", false)
    .option("--auth-token <token>", "optional relay Bearer auth token")
    .option("--mode <mode>", "gate mode: always | smart | away | notify-only | off")
    .option("--bell <state>", "desktop banner & terminal bell: on | off")
    .option("--away-threshold-sec <sec>", "idle threshold in seconds for away/smart modes")
    .option("--timeout-sec <sec>", "mobile response timeout in seconds")
    .option("--timeout-action <action>", "timeout action: deny | fallback-terminal")
    .option("--sync-local <state>", "sync with local ~/.pushgate directory: true | false")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        namespaceId?: string;
        server?: string;
        topic?: string;
        secret?: string;
        regenSecret: boolean;
        authToken?: string;
        mode?: string;
        bell?: string;
        awayThresholdSec?: string;
        timeoutSec?: string;
        timeoutAction?: string;
        syncLocal?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const body: Record<string, unknown> = {
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.server ? { server: options.server } : {}),
          ...(options.topic ? { topic: options.topic } : {}),
          ...(options.secret ? { secret: options.secret } : {}),
          ...(options.regenSecret ? { regenerate_credentials: true } : {}),
          ...(options.authToken !== undefined ? { auth_token: options.authToken } : {}),
          ...(options.mode ? { mode: options.mode } : {}),
          ...(options.bell !== undefined
            ? { bell: options.bell === "on" || options.bell === "true" }
            : {}),
          ...(options.awayThresholdSec
            ? { away_threshold_sec: Number.parseInt(options.awayThresholdSec, 10) }
            : {}),
          ...(options.timeoutSec
            ? { timeout_sec: Number.parseInt(options.timeoutSec, 10) }
            : {}),
          ...(options.timeoutAction ? { timeout_action: options.timeoutAction } : {}),
          ...(options.syncLocal !== undefined
            ? { sync_local_pushgate_dir: options.syncLocal === "true" || options.syncLocal === "on" }
            : {}),
        };
        const result = (await client.configurePushgate(body)) as {
          config: { mode: string; topic: string; server: string; bell: boolean };
        };
        if (options.json) {
          printJson(deps.sink, result);
          return;
        }
        deps.sink.log(
          `Updated Pushgate config: mode=${result.config.mode} topic=${result.config.topic} server=${result.config.server} bell=${result.config.bell ? "on" : "off"}`,
        );
      },
    );

  pushgate
    .command("mode [mode]")
    .description("View or switch Pushgate mode: always | smart | away | notify-only | off")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (
        modeArg: string | undefined,
        options: { namespaceId?: string; json: boolean },
      ) => {
        const { client } = await createClient(deps);
        if (!modeArg) {
          const state = (await client.getPushgateState(
            options.namespaceId ? { namespaceId: options.namespaceId } : undefined,
          )) as { config: { mode: string } };
          if (options.json) {
            printJson(deps.sink, { mode: state.config.mode });
            return;
          }
          deps.sink.log(`Current Pushgate mode: ${state.config.mode}`);
          return;
        }
        const res = (await client.configurePushgate({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          mode: modeArg,
        })) as { config: { mode: string } };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(`Pushgate mode set to "${res.config.mode}".`);
      },
    );

  pushgate
    .command("bell [state]")
    .description("Toggle or set local desktop Notification Center banners + terminal bell (on | off)")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (
        stateArg: string | undefined,
        options: { namespaceId?: string; json: boolean },
      ) => {
        const { client } = await createClient(deps);
        let nextBell: boolean;
        if (stateArg === "on" || stateArg === "true") {
          nextBell = true;
        } else if (stateArg === "off" || stateArg === "false") {
          nextBell = false;
        } else {
          const cur = (await client.getPushgateState(
            options.namespaceId ? { namespaceId: options.namespaceId } : undefined,
          )) as { config: { bell: boolean } };
          nextBell = !cur.config.bell;
        }
        const res = (await client.configurePushgate({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          bell: nextBell,
        })) as { config: { bell: boolean } };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(`Pushgate desktop bell ${res.config.bell ? "enabled" : "disabled"}.`);
      },
    );

  pushgate
    .command("rule <operation>")
    .description("Manage custom regex policy and team routing rules (list | add | remove)")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--name <name>", "rule name")
    .option("--match <regex>", "case-insensitive regular expression")
    .option("--action <action>", "rule action: allow | gate | deny")
    .option("--topic <topic>", "optional team topic override for gate rules")
    .option("--approver <label>", "optional approver label")
    .option("--risk <tier>", "optional risk tier override: low | medium | high")
    .option("--index <n>", "rule index for remove")
    .option("--json", "machine-readable output", false)
    .action(
      async (
        operation: string,
        options: {
          namespaceId?: string;
          name?: string;
          match?: string;
          action?: string;
          topic?: string;
          approver?: string;
          risk?: string;
          index?: string;
          json: boolean;
        },
      ) => {
        const { client } = await createClient(deps);
        if (operation === "list") {
          const state = (await client.getPushgateState(
            options.namespaceId ? { namespaceId: options.namespaceId } : undefined,
          )) as {
            config: {
              rules: Array<{
                name: string;
                match: string;
                action: string;
                topic?: string;
                approver?: string;
              }>;
            };
          };
          if (options.json) {
            printJson(deps.sink, { rules: state.config.rules });
            return;
          }
          if (state.config.rules.length === 0) {
            deps.sink.log("No custom Pushgate rules configured.");
            return;
          }
          printTable(
            deps.sink,
            ["index", "name", "match", "action", "topic", "approver"],
            state.config.rules.map((r, i) => [
              String(i),
              r.name,
              r.match,
              r.action,
              r.topic ?? "-",
              r.approver ?? "-",
            ]),
          );
          return;
        }

        if (operation === "add") {
          const res = await client.managePushgateRules({
            ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
            operation: "add",
            rule: {
              name: options.name || options.match || "rule",
              match: options.match || ".*",
              action: options.action || "gate",
              ...(options.topic ? { topic: options.topic } : {}),
              ...(options.approver ? { approver: options.approver } : {}),
              ...(options.risk ? { risk: options.risk } : {}),
            },
          });
          if (options.json) {
            printJson(deps.sink, res);
            return;
          }
          deps.sink.log(`Added Pushgate rule "${options.name || options.match}".`);
          return;
        }

        if (operation === "remove" || operation === "rm") {
          const res = await client.managePushgateRules({
            ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
            operation: "remove",
            ...(options.index !== undefined
              ? { index: Number.parseInt(options.index, 10) }
              : {}),
            ...(options.name ? { name: options.name } : {}),
          });
          if (options.json) {
            printJson(deps.sink, res);
            return;
          }
          deps.sink.log("Removed Pushgate rule.");
          return;
        }
      },
    );

  pushgate
    .command("evaluate")
    .description("Evaluate Pushgate smart risk tier and policy/routing outcome for a tool call or command")
    .requiredOption("--tool <toolName>", "tool name (e.g. Bash, run_shell_command, write_file, read_file)")
    .option("--command <cmd>", "shell command string")
    .option("--file-path <path>", "target file path")
    .option("--agent <agent>", "agent identifier (gemini, claude, cursor, codex)", "gemini")
    .option("--project <name>", "project name override")
    .option("--idle-seconds <sec>", "override system HID idle seconds")
    .option("--record-audit", "append evaluation outcome to the Pushgate audit log", false)
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        tool: string;
        command?: string;
        filePath?: string;
        agent: string;
        project?: string;
        idleSeconds?: string;
        recordAudit: boolean;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const result = (await client.evaluatePushgatePolicy({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          tool_name: options.tool,
          ...(options.command ? { command: options.command } : {}),
          ...(options.filePath ? { file_path: options.filePath } : {}),
          agent: options.agent,
          ...(options.project ? { project_name: options.project } : {}),
          ...(options.idleSeconds !== undefined
            ? { idle_seconds: Number.parseFloat(options.idleSeconds) }
            : {}),
          record_audit: options.recordAudit,
        })) as {
          evaluation: {
            action: string;
            risk: string;
            safe_read_only: boolean;
            reason: string;
            route_topic: string | null;
          };
        };

        if (options.json) {
          printJson(deps.sink, result);
          return;
        }
        deps.sink.log(
          `Pushgate Evaluation: action=${result.evaluation.action} risk=${result.evaluation.risk} safe_read_only=${result.evaluation.safe_read_only} reason="${result.evaluation.reason}"${result.evaluation.route_topic ? ` route_topic=${result.evaluation.route_topic}` : ""}`,
        );
      },
    );

  pushgate
    .command("notify <title> [message]")
    .description("Send an instant mobile push notification and/or desktop banner via Pushgate")
    .option("--level <level>", "severity level: info | success | warning | error", "info")
    .option("--topic <topic>", "optional ntfy topic override")
    .option("--agent <agent>", "agent name", "gitamesh")
    .option("--project <project>", "project name")
    .option("--repository-id <id>", "optional repository ID")
    .option("--task-id <id>", "optional task ID")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (
        title: string,
        message: string | undefined,
        options: {
          level: string;
          topic?: string;
          agent: string;
          project?: string;
          repositoryId?: string;
          taskId?: string;
          namespaceId?: string;
          json: boolean;
        },
      ) => {
        const { client } = await createClient(deps);
        const result = (await client.sendPushgateNotification({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          title,
          message: message ?? "",
          level: options.level,
          ...(options.topic ? { topic_override: options.topic } : {}),
          agent: options.agent,
          ...(options.project ? { project: options.project } : {}),
          ...(options.repositoryId ? { repository_id: options.repositoryId } : {}),
          ...(options.taskId ? { task_id: options.taskId } : {}),
        })) as { topic: string; delivered: boolean };
        if (options.json) {
          printJson(deps.sink, result);
          return;
        }
        deps.sink.log(`Pushgate notification sent to ${result.topic}: "${title}"`);
      },
    );

  pushgate
    .command("gate <action>")
    .description("Request cryptographic mobile lock-screen or dashboard approval for a sensitive action")
    .option("--req-id <id>", "optional custom request ID")
    .option("--command <cmd>", "exact shell command or resource target")
    .option("--risk <tier>", "risk override: low | medium | high")
    .option("--topic <topic>", "optional team topic override")
    .option("--approver <label>", "optional approver label")
    .option("--agent <agent>", "agent name", "gitamesh")
    .option("--agent-id <id>", "optional Gitamesh agent ID")
    .option("--repository-id <id>", "optional repository ID")
    .option("--task-id <id>", "optional awaiting_approval task ID to sync on resolution")
    .option("--wait-ms <ms>", "optional bounded long-poll wait in milliseconds", "0")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (
        action: string,
        options: {
          reqId?: string;
          command?: string;
          risk?: string;
          topic?: string;
          approver?: string;
          agent: string;
          agentId?: string;
          repositoryId?: string;
          taskId?: string;
          waitMs: string;
          namespaceId?: string;
          json: boolean;
        },
      ) => {
        const { client } = await createClient(deps);
        const result = (await client.requestPushgateApproval({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.reqId ? { req_id: options.reqId } : {}),
          action,
          ...(options.command ? { command: options.command } : {}),
          ...(options.risk ? { risk: options.risk } : {}),
          ...(options.topic ? { topic_override: options.topic } : {}),
          ...(options.approver ? { approver_label: options.approver } : {}),
          agent: options.agent,
          ...(options.agentId ? { agent_id: options.agentId } : {}),
          ...(options.repositoryId ? { repository_id: options.repositoryId } : {}),
          ...(options.taskId ? { task_id: options.taskId } : {}),
          wait_ms: Number.parseInt(options.waitMs, 10) || 0,
        })) as {
          request: { req_id: string; status: string; risk: string; topic: string };
        };
        if (options.json) {
          printJson(deps.sink, result);
          return;
        }
        deps.sink.log(
          `Pushgate approval request ${result.request.req_id}: status=${result.request.status} risk=${result.request.risk} topic=${result.request.topic}`,
        );
      },
    );

  pushgate
    .command("ask <question>")
    .description("Send a multiple-choice or free-text question to the mobile lock screen and Pushgate dashboard")
    .option("--req-id <id>", "optional custom request ID")
    .option("--options <csv>", "comma-separated option labels", "Yes,No")
    .option("--title <title>", "optional notification headline")
    .option("--topic <topic>", "optional topic override")
    .option("--agent <agent>", "agent name", "gitamesh")
    .option("--repository-id <id>", "optional repository ID")
    .option("--task-id <id>", "optional task ID")
    .option("--wait-ms <ms>", "optional bounded long-poll wait in milliseconds", "0")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (
        question: string,
        options: {
          reqId?: string;
          options: string;
          title?: string;
          topic?: string;
          agent: string;
          repositoryId?: string;
          taskId?: string;
          waitMs: string;
          namespaceId?: string;
          json: boolean;
        },
      ) => {
        const { client } = await createClient(deps);
        const parsedOptions = options.options
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        const result = (await client.askPushgateQuestion({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.reqId ? { req_id: options.reqId } : {}),
          question,
          options: parsedOptions,
          ...(options.title ? { title: options.title } : {}),
          ...(options.topic ? { topic_override: options.topic } : {}),
          agent: options.agent,
          ...(options.repositoryId ? { repository_id: options.repositoryId } : {}),
          ...(options.taskId ? { task_id: options.taskId } : {}),
          wait_ms: Number.parseInt(options.waitMs, 10) || 0,
        })) as {
          request: { req_id: string; status: string; topic: string };
        };
        if (options.json) {
          printJson(deps.sink, result);
          return;
        }
        deps.sink.log(
          `Pushgate question ${result.request.req_id}: status=${result.request.status} topic=${result.request.topic}`,
        );
      },
    );

  pushgate
    .command("resolve <reqId>")
    .description("Cryptographically resolve a pending Pushgate approval or multiple-choice question")
    .option("--decision <decision>", "ALLOW or DENY for approval gates")
    .option("--index <n>", "option index for multiple-choice questions")
    .option("--free-text <text>", "custom free-text answer for questions")
    .option("--sig <hex>", "optional 24-char HMAC-SHA256 signature to verify")
    .option("--source <source>", "resolution source label", "cli")
    .option("--resolved-by <actor>", "resolver agent ID or username")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (
        reqId: string,
        options: {
          decision?: string;
          index?: string;
          freeText?: string;
          sig?: string;
          source: string;
          resolvedBy?: string;
          namespaceId?: string;
          json: boolean;
        },
      ) => {
        const { client } = await createClient(deps);
        const result = (await client.resolvePushgateRequest({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          req_id: reqId,
          ...(options.decision ? { decision: options.decision } : {}),
          ...(options.index !== undefined
            ? { index: Number.parseInt(options.index, 10) }
            : {}),
          ...(options.freeText ? { free_text: options.freeText } : {}),
          ...(options.sig ? { sig: options.sig } : {}),
          source: options.source,
          ...(options.resolvedBy ? { resolved_by: options.resolvedBy } : {}),
        })) as {
          resolution: { decision: string; choice?: string; source: string };
          task_approval_synced: boolean;
        };
        if (options.json) {
          printJson(deps.sink, result);
          return;
        }
        deps.sink.log(
          `Resolved Pushgate request ${reqId}: decision=${result.resolution.decision}${result.resolution.choice ? ` choice="${result.resolution.choice}"` : ""} source=${result.resolution.source} task_synced=${result.task_approval_synced}`,
        );
      },
    );

  pushgate
    .command("logs")
    .description("Query and filter the Pushgate human-in-the-loop decision audit trail")
    .option("-n, --limit <n>", "maximum entries to return", "25")
    .option("--agent <agent>", "filter by agent")
    .option("--project <project>", "filter by project")
    .option("--risk <tier>", "filter by risk tier: low | medium | high")
    .option("--decision <decision>", "filter by decision substring")
    .option("--query <text>", "free-text filter across all fields")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        limit: string;
        agent?: string;
        project?: string;
        risk?: string;
        decision?: string;
        query?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const result = (await client.listPushgateLogs({
          limit: Number.parseInt(options.limit, 10) || 25,
          ...(options.agent ? { agent: options.agent } : {}),
          ...(options.project ? { project: options.project } : {}),
          ...(options.risk ? { risk: options.risk } : {}),
          ...(options.decision ? { decision: options.decision } : {}),
          ...(options.query ? { query: options.query } : {}),
          ...(options.namespaceId ? { namespaceId: options.namespaceId } : {}),
        })) as {
          count: number;
          entries: Array<{
            timestamp: string;
            agent: string;
            project: string;
            tool: string;
            risk: string | null;
            decision: string;
            source: string;
          }>;
        };
        if (options.json) {
          printJson(deps.sink, result);
          return;
        }
        printTable(
          deps.sink,
          ["timestamp", "agent", "project", "tool", "risk", "decision", "source"],
          result.entries.map((e) => [
            e.timestamp,
            e.agent,
            e.project,
            e.tool,
            e.risk ?? "-",
            e.decision,
            e.source,
          ]),
        );
      },
    );

  pushgate
    .command("hook <agent> <event>")
    .description(
      "Invoke the native Pushgate coding-agent hook bridge (claude|gemini|antigravity|cursor|codex)",
    )
    .option("--payload <json>", "JSON hook payload object", "{}")
    .option("--idle-seconds <sec>", "optional system idle seconds override")
    .option("--no-create-request", "evaluate only without creating a pending gate request")
    .option("--wait-ms <ms>", "optional bounded long-poll wait in milliseconds", "0")
    .option("--agent-id <id>", "optional Gitamesh agent ID")
    .option("--repository-id <id>", "optional repository ID")
    .option("--task-id <id>", "optional task ID")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--raw-hook-response", "print only the agent-native hook_response JSON", false)
    .option("--json", "machine-readable output", false)
    .action(
      async (
        agent: string,
        event: string,
        options: {
          payload: string;
          idleSeconds?: string;
          createRequest: boolean;
          waitMs: string;
          agentId?: string;
          repositoryId?: string;
          taskId?: string;
          namespaceId?: string;
          rawHookResponse: boolean;
          json: boolean;
        },
      ) => {
        let parsedPayload: Record<string, unknown> = {};
        try {
          parsedPayload = JSON.parse(options.payload || "{}") as Record<string, unknown>;
        } catch (err) {
          throw new Error(
            `Invalid --payload JSON: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
        const { client } = await createClient(deps);
        const result = (await client.invokePushgateHook({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          agent,
          event,
          payload: parsedPayload,
          create_request_on_gate: options.createRequest,
          wait_ms: Number.parseInt(options.waitMs, 10) || 0,
          ...(options.idleSeconds !== undefined
            ? { idle_seconds: Number.parseFloat(options.idleSeconds) }
            : {}),
          ...(options.agentId ? { agent_id: options.agentId } : {}),
          ...(options.repositoryId ? { repository_id: options.repositoryId } : {}),
          ...(options.taskId ? { task_id: options.taskId } : {}),
        })) as {
          agent: string;
          event: string;
          outcome: string;
          request: { req_id: string } | null;
          hook_response: Record<string, unknown>;
        };
        if (options.rawHookResponse) {
          printJson(deps.sink, result.hook_response);
          return;
        }
        if (options.json) {
          printJson(deps.sink, result);
          return;
        }
        deps.sink.log(
          `Pushgate hook (${result.agent}/${result.event}): outcome=${result.outcome}${result.request ? ` req_id=${result.request.req_id}` : ""} response=${JSON.stringify(result.hook_response)}`,
        );
      },
    );

  pushgate
    .command("analytics")
    .description(
      "Inspect Pushgate operator response SLA latency percentiles, risk distribution, and approval rate",
    )
    .option("-n, --limit <n>", "max audit entries to analyze", "500")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        limit: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const result = (await client.getPushgateAnalytics({
          auditLimit: Number.parseInt(options.limit, 10) || 500,
          ...(options.namespaceId ? { namespaceId: options.namespaceId } : {}),
        })) as {
          mode: string;
          topic: string;
          pending_counts: {
            total: number;
            approvals: number;
            questions: number;
            high_risk: number;
          };
          audit_totals: {
            total_events: number;
            auto_allowed: number;
            gated: number;
            policy_denied: number;
            resolved_allowed: number;
            resolved_denied: number;
            catalyst_escalations: number;
          };
          resolution_latency_ms: {
            sample_count: number;
            p50_ms: number;
            p95_ms: number;
            mean_ms: number;
            max_ms: number;
          };
          approval_rate: number;
        };
        if (options.json) {
          printJson(deps.sink, result);
          return;
        }
        deps.sink.log(
          `Pushgate Analytics (mode=${result.mode}, topic=${result.topic}): pending=${result.pending_counts.total} (high_risk=${result.pending_counts.high_risk}), events=${result.audit_totals.total_events}, approval_rate=${(result.approval_rate * 100).toFixed(1)}%, p50=${result.resolution_latency_ms.p50_ms}ms, p95=${result.resolution_latency_ms.p95_ms}ms`,
        );
      },
    );
}
