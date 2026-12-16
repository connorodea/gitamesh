import { Command } from "commander";

import { resolveBody } from "../body.js";
import { createClient } from "../context.js";
import type { CliDeps } from "../context.js";
import { CliError, printJson, printWarnings } from "../output.js";

interface MessageRecord {
  message_id: string;
  from: string;
  to: string;
  repository_id: string | null;
  task_id: string | null;
  body: string;
  created_at: string;
  acked_by: Array<{ agent_id: string; acked_at: string }>;
}

export function registerMsgCommands(program: Command, deps: CliDeps): void {
  const msg = program
    .command("msg")
    .description("Messages between agents: send, list, ack (append-only, never deleted)");

  msg
    .command("send")
    .description("Send a message to one agent or to all agents")
    .requiredOption("--from <agentId>", "sending agent id")
    .requiredOption("--to <agentId|all>", 'receiving agent id, or "all"')
    .requiredOption("--body <text|@file|->", "message text, @path to read a file, or - for stdin")
    .option("--repository-id <id>", "repository this message is about")
    .option("--task-id <id>", "task this message is about")
    .option("--conversation-id <id>", "conversation thread id")
    .option("--reply-to <messageId>", "explicit parent message id this message replies to")
    .option("--source-ref <ref>", "optional stable external source reference")
    .option("--execute", "dispatch message body as a live prompt on recipient CLI runtime(s)", false)
    .option("--cwd <dir>", "working directory when --execute is enabled")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        from: string;
        to: string;
        body: string;
        repositoryId?: string;
        taskId?: string;
        conversationId?: string;
        replyTo?: string;
        sourceRef?: string;
        execute: boolean;
        cwd?: string;
        json: boolean;
      }) => {
        const body = await resolveBody(options.body, deps);
        const { client } = await createClient(deps);
        const result = (await client.sendMessage({
          from: options.from,
          to: options.to,
          body,
          repository_id: options.repositoryId ?? null,
          task_id: options.taskId ?? null,
          ...(options.conversationId ? { conversation_id: options.conversationId } : {}),
          ...(options.replyTo ? { reply_to_id: options.replyTo } : {}),
          ...(options.sourceRef ? { source_ref: options.sourceRef } : {}),
          ...(options.execute ? { execute: true } : {}),
          ...(options.cwd ? { cwd: options.cwd } : {}),
        })) as { message?: MessageRecord };
        printWarnings(deps.sink, result);
        if (options.json) {
          printJson(deps.sink, result);
        } else {
          deps.sink.log(`Message ${result.message?.message_id ?? "unknown"} sent to ${options.to}.`);
        }
      },
    );

  msg
    .command("multicast")
    .description(
      "Atomically multicast a threaded message to peer agents matching --to-agent, --runtime, and/or --capability (POST /v1/messages/multicast)",
    )
    .requiredOption("--from <agentId>", "sending agent id or display_name")
    .requiredOption("--body <text|@file|->", "message text, @path to read a file, or - for stdin")
    .option(
      "--to-agent <agentId>",
      "explicit recipient agent id or display_name (repeatable)",
      (v: string, prev: string[]) => [...prev, v],
      [] as string[],
    )
    .option("--runtime <runtime>", "filter recipients by runtime (e.g. claude-code, antigravity)")
    .option(
      "--capability <cap>",
      "require capability on recipient agents (repeatable)",
      (v: string, prev: string[]) => [...prev, v],
      [] as string[],
    )
    .option("--online-only", "only target online agents")
    .option("--include-offline", "include registered/stale/offline agents even for runtime/capability cohorts", false)
    .option("--repository-id <id>", "repository context")
    .option("--task-id <id>", "task context")
    .option("--conversation-id <id>", "shared conversation thread id (auto-generated if omitted)")
    .option("--reply-to <messageId>", "optional parent message id")
    .option("--dry-run", "preview matched recipients without sending messages", false)
    .option("--execute", "dispatch message body as a live prompt on recipient CLI runtime(s)", false)
    .option("--cwd <dir>", "working directory when --execute is enabled")
    .option("--idempotency-key <key>", "Idempotency-Key header")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        from: string;
        body: string;
        toAgent: string[];
        runtime?: string;
        capability: string[];
        onlineOnly?: boolean;
        includeOffline: boolean;
        repositoryId?: string;
        taskId?: string;
        conversationId?: string;
        replyTo?: string;
        dryRun: boolean;
        execute: boolean;
        cwd?: string;
        idempotencyKey?: string;
        json: boolean;
      }) => {
        if (
          options.toAgent.length === 0 &&
          !options.runtime &&
          options.capability.length === 0
        ) {
          throw new CliError(
            "provide at least one selector: --to-agent, --runtime, or --capability",
          );
        }
        const body = await resolveBody(options.body, deps);
        const { client } = await createClient(deps);
        const onlineOnlyFlag = options.includeOffline
          ? false
          : options.onlineOnly !== undefined
            ? options.onlineOnly
            : undefined;
        const result = (await client.multicastMessage(
          {
            from: options.from,
            body,
            ...(options.toAgent.length > 0 ? { agent_ids: options.toAgent } : {}),
            ...(options.runtime ? { runtime: options.runtime } : {}),
            ...(options.capability.length > 0 ? { capabilities: options.capability } : {}),
            ...(onlineOnlyFlag !== undefined ? { online_only: onlineOnlyFlag } : {}),
            repository_id: options.repositoryId ?? null,
            task_id: options.taskId ?? null,
            ...(options.conversationId ? { conversation_id: options.conversationId } : {}),
            ...(options.replyTo ? { reply_to_id: options.replyTo } : {}),
            ...(options.dryRun ? { dry_run: true } : {}),
            ...(options.execute ? { execute: true } : {}),
            ...(options.cwd ? { cwd: options.cwd } : {}),
          },
          options.idempotencyKey,
        )) as {
          dry_run: boolean;
          conversation_id: string;
          matched_count: number;
          recipient_agent_ids: string[];
        };
        printWarnings(deps.sink, result);
        if (options.json) {
          printJson(deps.sink, result);
          return;
        }
        deps.sink.log(
          `${result.dry_run ? "[DRY RUN] " : ""}Multicast (${result.conversation_id}) matched ${result.matched_count} recipient(s): ${result.recipient_agent_ids.join(", ") || "(none)"}`,
        );
      },
    );

  msg
    .command("list")
    .description("List messages, oldest first")
    .option("--to <agentId>", 'messages for this agent (includes messages to "all")')
    .option("--from <agentId>", "messages this agent sent")
    .option("--unread", "only messages --to has not acked (needs --to)", false)
    .option("--since <iso>", "only messages created after this ISO-8601 time")
    .option("--repository-id <id>", "filter by repository id")
    .option("--task-id <id>", "filter by task id")
    .option("--limit <n>", "only display the most recent N messages", (v) => Number.parseInt(v, 10))
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        to?: string;
        from?: string;
        unread: boolean;
        since?: string;
        repositoryId?: string;
        taskId?: string;
        limit?: number;
        json: boolean;
      }) => {
        if (options.unread && !options.to) {
          throw new CliError("--unread needs --to <agentId>: unread is per agent");
        }
        const { client } = await createClient(deps);
        const result = (await client.listMessages({
          to: options.to,
          from: options.from,
          unread: options.unread ? "true" : undefined,
          since: options.since,
          repositoryId: options.repositoryId,
          taskId: options.taskId,
        })) as { messages?: MessageRecord[] };
        const allMessages = result.messages ?? [];
        const messages =
          typeof options.limit === "number" && Number.isFinite(options.limit) && options.limit > 0
            ? allMessages.slice(-options.limit)
            : allMessages;
        if (options.json) {
          printJson(deps.sink, messages);
          return;
        }
        if (messages.length === 0) {
          deps.sink.log("(none)");
          return;
        }
        for (const message of messages) {
          const task = message.task_id ? `  task=${message.task_id}` : "";
          const acks = message.acked_by.map((ack) => ack.agent_id).join(", ") || "nobody";
          deps.sink.log(
            `${message.message_id}  ${message.created_at}  ${message.from} -> ${message.to}${task}  acked by: ${acks}`,
          );
          for (const line of message.body.split("\n")) deps.sink.log(`    ${line}`);
        }
      },
    );

  msg
    .command("ack [messageId]")
    .description("Mark a message (or --all unread messages) as read by an agent")
    .requiredOption("--agent-id <id>", "agent that read the message(s)")
    .option("--all", "acknowledge all unread messages addressed to --agent-id or 'all'", false)
    .option("--repository-id <id>", "optional repository filter when using --all")
    .option("--task-id <id>", "optional task filter when using --all")
    .option("--json", "machine-readable output", false)
    .action(
      async (
        messageId: string | undefined,
        options: {
          agentId: string;
          all: boolean;
          repositoryId?: string;
          taskId?: string;
          json: boolean;
        },
      ) => {
        if (options.all && messageId) {
          throw new CliError("pass either <messageId> or --all, not both");
        }
        if (!options.all && !messageId) {
          throw new CliError("specify <messageId> or pass --all");
        }
        const { client } = await createClient(deps);
        if (options.all) {
          const result = (await client.ackAllMessages({
            agent_id: options.agentId,
            ...(options.repositoryId ? { repository_id: options.repositoryId } : {}),
            ...(options.taskId ? { task_id: options.taskId } : {}),
          })) as { acked_count?: number; message_ids?: string[] };
          if (options.json) {
            printJson(deps.sink, result);
          } else {
            deps.sink.log(
              `Acked ${result.acked_count ?? 0} unread message(s) for ${options.agentId}.`,
            );
          }
          return;
        }
        const result = (await client.ackMessage(messageId!, { agent_id: options.agentId })) as {
          already_acked?: boolean;
        };
        if (options.json) {
          printJson(deps.sink, result);
        } else {
          deps.sink.log(
            result.already_acked
              ? `Message ${messageId} was already acked by ${options.agentId}.`
              : `Message ${messageId} acked by ${options.agentId}.`,
          );
        }
      },
    );

  msg
    .command("redact <messageId>")
    .description("Redact a message body and update property-graph tombstones (admin scope)")
    .option("--reason <reason>", "redaction reason")
    .option("--json", "machine-readable output", false)
    .action(async (messageId: string, options: { reason?: string; json: boolean }) => {
      const { client } = await createClient(deps);
      const result = await client.redactMessage(
        messageId,
        options.reason ? { reason: options.reason } : {},
      );
      if (options.json) {
        printJson(deps.sink, result);
      } else {
        deps.sink.log(`Message ${messageId} redacted.`);
      }
    });

  msg
    .command("thread <conversationOrRootMessageId>")
    .description("Reconstruct a conversation thread chronologically and by reply-tree")
    .option("--repository-id <id>", "optional repository filter")
    .option("--json", "machine-readable output", false)
    .action(
      async (
        conversationId: string,
        options: { repositoryId?: string; json: boolean },
      ) => {
        const { client } = await createClient(deps);
        const result = (await client.getConversationThread(conversationId, {
          repositoryId: options.repositoryId,
        })) as {
          conversation_id: string;
          message_count: number;
          participants: string[];
          messages: Array<MessageRecord & { reply_to_id?: string | null }>;
        };
        if (options.json) {
          printJson(deps.sink, result);
          return;
        }
        deps.sink.log(
          `Thread ${result.conversation_id} (${result.message_count} message(s), participants: ${result.participants.join(", ")}):`,
        );
        for (const m of result.messages) {
          const replyTag = m.reply_to_id ? ` (reply->${m.reply_to_id})` : "";
          deps.sink.log(`  ${m.message_id}  ${m.created_at}  ${m.from} -> ${m.to}${replyTag}`);
          for (const line of m.body.split("\n")) deps.sink.log(`      ${line}`);
        }
      },
    );
}
