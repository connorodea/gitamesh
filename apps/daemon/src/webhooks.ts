import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { promises as dns } from "node:dns";
import { isIP } from "node:net";
import { GitameshError, type WebhookDelivery, type WebhookSubscription } from "@gitamesh/protocol";
import type { EventWithCursor, StorageAdapter } from "@gitamesh/core";
import type { Metrics } from "./metrics.js";
import { resolveRepoNamespace } from "./tenant.js";

const PROBLEM_BASE = "https://gitamesh.dev/problems";

export function unsafeWebhookUrl(detail: string): GitameshError {
  return new GitameshError({
    type: `${PROBLEM_BASE}/unsafe-webhook-url`,
    title: "Webhook URL rejected by SSRF policy",
    status: 400,
    detail,
  });
}

export function webhookNotFound(webhookId: string): GitameshError {
  return new GitameshError({
    type: `${PROBLEM_BASE}/webhook-not-found`,
    title: "Webhook subscription not found",
    status: 404,
    detail: `No webhook subscription exists with id ${webhookId}.`,
    extensions: { webhook_id: webhookId },
  });
}

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return [nums[0]!, nums[1]!, nums[2]!, nums[3]!];
}

function classifyIpAddress(
  rawIp: string,
): "public" | "loopback" | "private_or_reserved" {
  const stripped = rawIp.replace(/^\[|\]$/g, "").toLowerCase();

  // Handle IPv4-mapped IPv6 in both dotted (::ffff:127.0.0.1) and URL-normalized hex (::ffff:7f00:1) forms
  if (stripped.startsWith("::ffff:")) {
    const rest = stripped.slice("::ffff:".length);
    const dotted = parseIpv4Octets(rest);
    if (dotted) {
      return classifyIpv4Octets(dotted);
    }
    const hexParts = rest.split(":");
    if (hexParts.length === 2) {
      const hi = Number.parseInt(hexParts[0]!, 16);
      const lo = Number.parseInt(hexParts[1]!, 16);
      if (Number.isFinite(hi) && Number.isFinite(lo)) {
        return classifyIpv4Octets([
          (hi >> 8) & 0xff,
          hi & 0xff,
          (lo >> 8) & 0xff,
          lo & 0xff,
        ]);
      }
    }
    return "private_or_reserved";
  }

  const v4 = parseIpv4Octets(stripped);
  if (v4) return classifyIpv4Octets(v4);

  const family = isIP(stripped);
  if (family === 6) {
    if (stripped === "::1" || stripped === "0:0:0:0:0:0:0:1") {
      return "loopback";
    }
    if (
      stripped === "::" ||
      stripped.startsWith("fc") ||
      stripped.startsWith("fd") ||
      stripped.startsWith("fe8") ||
      stripped.startsWith("fe9") ||
      stripped.startsWith("fea") ||
      stripped.startsWith("feb") ||
      stripped.startsWith("ff")
    ) {
      return "private_or_reserved";
    }
    return "public";
  }

  return "public";
}

function classifyIpv4Octets([a, b]: [number, number, number, number]):
  | "public"
  | "loopback"
  | "private_or_reserved" {
  if (a === 127) return "loopback";
  if (
    a === 0 ||
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254) ||
    (a === 100 && b >= 64 && b <= 127) ||
    a >= 224
  ) {
    return "private_or_reserved";
  }
  return "public";
}

/**
 * Validates that a webhook target URL uses HTTP(S), carries no embedded
 * credentials, and does not target private/link-local/metadata/loopback hosts
 * (unless `allowLoopback` is explicitly enabled for local testing).
 */
export function assertSafeWebhookUrl(
  rawUrl: string,
  options?: { allowLoopback?: boolean },
): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw unsafeWebhookUrl(`Invalid URL: ${rawUrl}`);
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw unsafeWebhookUrl(`Webhook URL must use http: or https: (got ${parsed.protocol}).`);
  }
  if (parsed.username || parsed.password) {
    throw unsafeWebhookUrl("Webhook URL must not embed credentials.");
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!host) {
    throw unsafeWebhookUrl("Webhook URL must include a hostname.");
  }

  if (
    host === "metadata.google.internal" ||
    host.endsWith(".internal") ||
    host.endsWith(".local")
  ) {
    throw unsafeWebhookUrl(`Webhook hostname "${host}" is blocked by SSRF policy.`);
  }

  if (host === "localhost" || host.endsWith(".localhost")) {
    if (!options?.allowLoopback) {
      throw unsafeWebhookUrl(`Loopback webhook target "${host}" is disallowed.`);
    }
    return parsed;
  }

  const ipClass = classifyIpAddress(host);
  if (ipClass === "private_or_reserved") {
    throw unsafeWebhookUrl(`Private, link-local, or metadata IP "${host}" is blocked by SSRF policy.`);
  }
  if (ipClass === "loopback" && !options?.allowLoopback) {
    throw unsafeWebhookUrl(`Loopback IP "${host}" is blocked by SSRF policy.`);
  }

  return parsed;
}

export function generateWebhookSecret(): string {
  return `whsec_${randomBytes(24).toString("hex")}`;
}

export function signWebhookPayload(
  secret: string,
  timestampSec: number,
  rawBody: string,
): string {
  const digest = createHmac("sha256", secret)
    .update(`${timestampSec}.${rawBody}`)
    .digest("hex");
  return `sha256=${digest}`;
}

export function verifyWebhookSignature(
  secret: string,
  timestampSec: number,
  rawBody: string,
  signatureHeader: string,
): boolean {
  const expected = Buffer.from(signWebhookPayload(secret, timestampSec, rawBody), "utf8");
  const actual = Buffer.from(signatureHeader, "utf8");
  if (expected.length !== actual.length) return false;
  return timingSafeEqual(expected, actual);
}

export function redactWebhook(
  webhook: WebhookSubscription,
): Omit<WebhookSubscription, "secret"> & { has_secret: boolean } {
  const { secret, ...rest } = webhook;
  return {
    ...rest,
    has_secret: Boolean(secret && secret.length > 0),
  };
}

export interface WebhookDispatcherOptions {
  storage: StorageAdapter;
  metrics: Metrics;
  fetchImpl?: typeof fetch;
  allowLoopback?: boolean;
}

export class WebhookDispatcher {
  private readonly storage: StorageAdapter;
  private readonly metrics: Metrics;
  private readonly fetchImpl: typeof fetch;
  private readonly allowLoopback: boolean;
  private readonly hasCustomFetch: boolean;
  private flushing = false;

  constructor(options: WebhookDispatcherOptions) {
    this.storage = options.storage;
    this.metrics = options.metrics;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.hasCustomFetch = options.fetchImpl !== undefined;
    this.allowLoopback =
      options.allowLoopback ?? process.env.GITAMESH_ALLOW_LOOPBACK_WEBHOOKS === "true";
  }

  private matchesEvent(webhook: WebhookSubscription, ev: EventWithCursor): boolean {
    const eventNs = ev.repository_id
      ? resolveRepoNamespace(this.storage, ev.repository_id)
      : ev.namespace_id;
    if (webhook.namespace_id !== ev.namespace_id && webhook.namespace_id !== eventNs) {
      return false;
    }
    if (webhook.repository_id !== null && webhook.repository_id !== ev.repository_id) {
      return false;
    }
    if (webhook.event_types.length > 0 && !webhook.event_types.includes(ev.event_type)) {
      return false;
    }
    return true;
  }

  getHeadEventCursor(): number {
    let head = 0;
    while (true) {
      const page = this.storage.listEventsSince(head, { limit: 1_000 });
      if (page.events.length === 0 || page.nextCursor <= head) break;
      head = page.nextCursor;
      if (page.events.length < 1_000) break;
    }
    return head;
  }

  enqueueNewEvents(): number {
    let enqueued = 0;
    const nowIso = this.storage.now();
    const hooks = this.storage.listWebhooks({ enabledOnly: true });
    for (const hook of hooks) {
      let cursor = hook.last_dispatched_cursor;
      const { events: batch } = this.storage.listEventsSince(cursor, { limit: 500 });
      if (batch.length === 0) continue;

      for (const ev of batch) {
        cursor = Math.max(cursor, ev.cursor);
        if (!this.matchesEvent(hook, ev)) continue;
        const delivery: WebhookDelivery = {
          delivery_id: this.storage.generateId("whd"),
          webhook_id: hook.webhook_id,
          event_id: ev.event_id,
          event_type: ev.event_type,
          cursor: ev.cursor,
          status: "pending",
          attempt_count: 0,
          response_status: null,
          last_error: null,
          next_attempt_at: nowIso,
          delivered_at: null,
          created_at: nowIso,
          updated_at: nowIso,
        };
        this.storage.saveWebhookDelivery(delivery);
        enqueued += 1;
      }

      if (cursor > hook.last_dispatched_cursor) {
        this.storage.saveWebhook({
          ...hook,
          last_dispatched_cursor: cursor,
          updated_at: nowIso,
        });
      }
    }
    return enqueued;
  }

  private async verifyDnsBeforeSend(url: URL): Promise<void> {
    if (this.hasCustomFetch) return;
    const host = url.hostname.replace(/^\[|\]$/g, "");
    if (isIP(host) !== 0) return;
    const records = await dns.lookup(host, { all: true });
    for (const rec of records) {
      const cls = classifyIpAddress(rec.address);
      if (cls === "private_or_reserved" || (cls === "loopback" && !this.allowLoopback)) {
        throw unsafeWebhookUrl(
          `Resolved IP ${rec.address} for "${host}" is blocked by SSRF policy.`,
        );
      }
    }
  }

  private async attemptDelivery(
    hook: WebhookSubscription,
    delivery: WebhookDelivery,
    payloadObj: unknown,
  ): Promise<WebhookDelivery> {
    const nowIso = this.storage.now();
    const nowMs = Date.parse(nowIso);
    const timestampSec = Math.floor(nowMs / 1000);
    const rawBody = JSON.stringify(payloadObj);
    const attemptCount = delivery.attempt_count + 1;

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "User-Agent": "Gitamesh-Webhook/1.0",
      "X-Gitamesh-Delivery": delivery.delivery_id,
      "X-Gitamesh-Event": delivery.event_type,
      "X-Gitamesh-Timestamp": String(timestampSec),
    };
    if (hook.secret) {
      headers["X-Gitamesh-Signature-256"] = signWebhookPayload(
        hook.secret,
        timestampSec,
        rawBody,
      );
    }

    try {
      const parsedUrl = assertSafeWebhookUrl(hook.url, {
        allowLoopback: this.allowLoopback,
      });
      await this.verifyDnsBeforeSend(parsedUrl);

      const response = await this.fetchImpl(hook.url, {
        method: "POST",
        headers,
        body: rawBody,
        redirect: "manual",
        signal: AbortSignal.timeout(5_000),
      });

      if (response.status >= 200 && response.status < 300) {
        const updated: WebhookDelivery = {
          ...delivery,
          status: "delivered",
          attempt_count: attemptCount,
          response_status: response.status,
          last_error: null,
          next_attempt_at: null,
          delivered_at: nowIso,
          updated_at: nowIso,
        };
        this.storage.saveWebhookDelivery(updated);
        this.metrics.incrementWebhookDelivery("delivered");
        return updated;
      }

      return this.recordFailure(
        hook,
        delivery,
        attemptCount,
        response.status,
        `HTTP ${response.status}`,
        nowMs,
        nowIso,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return this.recordFailure(hook, delivery, attemptCount, null, msg, nowMs, nowIso);
    }
  }

  private recordFailure(
    hook: WebhookSubscription,
    delivery: WebhookDelivery,
    attemptCount: number,
    responseStatus: number | null,
    errorMessage: string,
    nowMs: number,
    nowIso: string,
  ): WebhookDelivery {
    const exhausted = attemptCount >= hook.max_attempts;
    const backoffMs = Math.min(300_000, 1_000 * 2 ** (attemptCount - 1));
    const updated: WebhookDelivery = {
      ...delivery,
      status: exhausted ? "dead_letter" : "retrying",
      attempt_count: attemptCount,
      response_status: responseStatus,
      last_error: errorMessage,
      next_attempt_at: exhausted ? null : new Date(nowMs + backoffMs).toISOString(),
      updated_at: nowIso,
    };
    this.storage.saveWebhookDelivery(updated);
    this.metrics.incrementWebhookDelivery(exhausted ? "dead_letter" : "failed");
    return updated;
  }

  async flush(): Promise<{
    enqueued: number;
    attempted: number;
    delivered: number;
    retrying: number;
    dead_letter: number;
  }> {
    if (this.flushing) {
      return { enqueued: 0, attempted: 0, delivered: 0, retrying: 0, dead_letter: 0 };
    }
    this.flushing = true;
    try {
      const enqueued = this.enqueueNewEvents();
      const nowIso = this.storage.now();
      const pending = [
        ...this.storage.listWebhookDeliveries({ status: "pending", limit: 200 }),
        ...this.storage.listWebhookDeliveries({ status: "retrying", limit: 200 }),
      ].filter((d) => !d.next_attempt_at || d.next_attempt_at <= nowIso);

      let attempted = 0;
      let delivered = 0;
      let retrying = 0;
      let deadLetter = 0;

      for (const d of pending) {
        const hook = this.storage.getWebhook(d.webhook_id);
        if (!hook || !hook.enabled) continue;
        const { events } =
          d.cursor > 0
            ? this.storage.listEventsSince(d.cursor - 1, { limit: 1 })
            : { events: [] };
        const matchedEvent = events.find((e) => e.cursor === d.cursor);
        const payload = matchedEvent ?? {
          event_id: d.event_id,
          event_type: d.event_type,
          cursor: d.cursor,
        };
        attempted += 1;
        const outcome = await this.attemptDelivery(hook, d, payload);
        if (outcome.status === "delivered") delivered += 1;
        else if (outcome.status === "retrying") retrying += 1;
        else if (outcome.status === "dead_letter") deadLetter += 1;
      }

      return {
        enqueued,
        attempted,
        delivered,
        retrying,
        dead_letter: deadLetter,
      };
    } finally {
      this.flushing = false;
    }
  }

  async sendTestPing(webhookId: string): Promise<WebhookDelivery> {
    const hook = this.storage.getWebhook(webhookId);
    if (!hook) throw webhookNotFound(webhookId);
    const nowIso = this.storage.now();
    const delivery: WebhookDelivery = {
      delivery_id: this.storage.generateId("whd"),
      webhook_id: hook.webhook_id,
      event_id: this.storage.generateId("evt_ping"),
      event_type: "webhook.ping",
      cursor: 0,
      status: "pending",
      attempt_count: 0,
      response_status: null,
      last_error: null,
      next_attempt_at: nowIso,
      delivered_at: null,
      created_at: nowIso,
      updated_at: nowIso,
    };
    this.storage.saveWebhookDelivery(delivery);
    return this.attemptDelivery(hook, delivery, {
      event_id: delivery.event_id,
      event_type: "webhook.ping",
      occurred_at: nowIso,
      namespace_id: hook.namespace_id,
      repository_id: hook.repository_id,
      webhook_id: hook.webhook_id,
    });
  }

  async redriveDeliveries(
    webhookId: string,
    options?: {
      deliveryIds?: string[];
      includeRetrying?: boolean;
      limit?: number;
      flushNow?: boolean;
    },
  ): Promise<{
    webhook_id: string;
    redriven_count: number;
    delivery_ids: string[];
    flush_result: {
      enqueued: number;
      attempted: number;
      delivered: number;
      retrying: number;
      dead_letter: number;
    } | null;
  }> {
    const hook = this.storage.getWebhook(webhookId);
    if (!hook) throw webhookNotFound(webhookId);

    const limit = Math.max(1, Math.min(500, options?.limit ?? 100));
    const filterIds =
      options?.deliveryIds && options.deliveryIds.length > 0
        ? new Set(options.deliveryIds)
        : null;

    const candidates = [
      ...this.storage.listWebhookDeliveries({
        webhookId,
        status: "dead_letter",
        limit: 500,
      }),
      ...(options?.includeRetrying
        ? this.storage.listWebhookDeliveries({
            webhookId,
            status: "retrying",
            limit: 500,
          })
        : []),
    ]
      .filter((d) => !filterIds || filterIds.has(d.delivery_id))
      .slice(0, limit);

    const nowIso = this.storage.now();
    const redrivenIds: string[] = [];
    this.storage.transaction(() => {
      for (const d of candidates) {
        this.storage.saveWebhookDelivery({
          ...d,
          status: "pending",
          attempt_count: 0,
          next_attempt_at: nowIso,
          last_error: null,
          updated_at: nowIso,
        });
        redrivenIds.push(d.delivery_id);
      }
    });

    const shouldFlush = (options?.flushNow ?? true) && hook.enabled && redrivenIds.length > 0;
    const flushResult = shouldFlush ? await this.flush() : null;

    return {
      webhook_id: webhookId,
      redriven_count: redrivenIds.length,
      delivery_ids: redrivenIds,
      flush_result: flushResult,
    };
  }

  summarizeFleetHealth(options?: {
    namespaceId?: string;
    repositoryId?: string;
    enabledOnly?: boolean;
    authorizedNamespaces?: string[];
  }): {
    evaluated_at: string;
    head_cursor: number;
    fleet_healthy: boolean;
    totals: {
      total_webhooks: number;
      enabled_webhooks: number;
      disabled_webhooks: number;
      healthy_webhooks: number;
      degraded_webhooks: number;
      unhealthy_webhooks: number;
      pending_deliveries: number;
      delivered_deliveries: number;
      retrying_deliveries: number;
      dead_letter_deliveries: number;
      max_cursor_lag: number;
      fleet_success_rate: number;
    };
    webhooks: Array<{
      webhook: Omit<WebhookSubscription, "secret"> & { has_secret: boolean };
      health_status: "healthy" | "degraded" | "unhealthy" | "disabled";
      cursor_lag: number;
      counts: {
        total: number;
        pending: number;
        delivered: number;
        retrying: number;
        dead_letter: number;
      };
      delivery_success_rate: number;
      last_delivered_at: string | null;
      last_error: string | null;
    }>;
  } {
    const nowIso = this.storage.now();
    const headCursor = this.getHeadEventCursor();
    const allowedSet =
      options?.authorizedNamespaces && options.authorizedNamespaces.length > 0
        ? new Set(options.authorizedNamespaces)
        : null;

    const rawHooks = this.storage
      .listWebhooks({
        namespaceId: options?.namespaceId,
        repositoryId: options?.repositoryId,
        enabledOnly: options?.enabledOnly,
      })
      .filter((h) => !allowedSet || allowedSet.has(h.namespace_id));

    let enabledCount = 0;
    let disabledCount = 0;
    let healthyCount = 0;
    let degradedCount = 0;
    let unhealthyCount = 0;
    let totalPending = 0;
    let totalDelivered = 0;
    let totalRetrying = 0;
    let totalDeadLetter = 0;
    let maxCursorLag = 0;

    const items = rawHooks.map((hook) => {
      const deliveries = this.storage.listWebhookDeliveries({
        webhookId: hook.webhook_id,
        limit: 500,
      });
      let pending = 0;
      let delivered = 0;
      let retrying = 0;
      let deadLetter = 0;
      let lastDeliveredAt: string | null = null;
      let lastError: string | null = null;

      for (const d of deliveries) {
        if (d.status === "pending") pending += 1;
        else if (d.status === "delivered") {
          delivered += 1;
          if (!lastDeliveredAt || (d.delivered_at && d.delivered_at > lastDeliveredAt)) {
            lastDeliveredAt = d.delivered_at;
          }
        } else if (d.status === "retrying") {
          retrying += 1;
          if (!lastError && d.last_error) lastError = d.last_error;
        } else if (d.status === "dead_letter") {
          deadLetter += 1;
          if (!lastError && d.last_error) lastError = d.last_error;
        }
      }

      const settled = delivered + deadLetter;
      const successRate = settled === 0 ? 1 : Number((delivered / settled).toFixed(4));
      const cursorLag = hook.enabled
        ? Math.max(0, headCursor - hook.last_dispatched_cursor)
        : 0;

      let healthStatus: "healthy" | "degraded" | "unhealthy" | "disabled";
      if (!hook.enabled) {
        healthStatus = "disabled";
        disabledCount += 1;
      } else if (deadLetter > 0) {
        healthStatus = "unhealthy";
        enabledCount += 1;
        unhealthyCount += 1;
      } else if (retrying > 0 || cursorLag > 50) {
        healthStatus = "degraded";
        enabledCount += 1;
        degradedCount += 1;
      } else {
        healthStatus = "healthy";
        enabledCount += 1;
        healthyCount += 1;
      }

      totalPending += pending;
      totalDelivered += delivered;
      totalRetrying += retrying;
      totalDeadLetter += deadLetter;
      if (cursorLag > maxCursorLag) maxCursorLag = cursorLag;

      return {
        webhook: redactWebhook(hook),
        health_status: healthStatus,
        cursor_lag: cursorLag,
        counts: {
          total: deliveries.length,
          pending,
          delivered,
          retrying,
          dead_letter: deadLetter,
        },
        delivery_success_rate: successRate,
        last_delivered_at: lastDeliveredAt,
        last_error: lastError,
      };
    });

    const fleetSettled = totalDelivered + totalDeadLetter;
    const fleetSuccessRate =
      fleetSettled === 0 ? 1 : Number((totalDelivered / fleetSettled).toFixed(4));

    return {
      evaluated_at: nowIso,
      head_cursor: headCursor,
      fleet_healthy: unhealthyCount === 0,
      totals: {
        total_webhooks: items.length,
        enabled_webhooks: enabledCount,
        disabled_webhooks: disabledCount,
        healthy_webhooks: healthyCount,
        degraded_webhooks: degradedCount,
        unhealthy_webhooks: unhealthyCount,
        pending_deliveries: totalPending,
        delivered_deliveries: totalDelivered,
        retrying_deliveries: totalRetrying,
        dead_letter_deliveries: totalDeadLetter,
        max_cursor_lag: maxCursorLag,
        fleet_success_rate: fleetSuccessRate,
      },
      webhooks: items,
    };
  }

  async redriveAllDeliveries(options?: {
    namespaceId?: string;
    repositoryId?: string;
    includeRetrying?: boolean;
    limitPerWebhook?: number;
    flushNow?: boolean;
    dryRun?: boolean;
    authorizedNamespaces?: string[];
  }): Promise<{
    redriven_at: string;
    dry_run: boolean;
    evaluated_webhook_count: number;
    redriven_webhook_count: number;
    total_redriven_deliveries: number;
    webhooks: Array<{
      webhook_id: string;
      namespace_id: string;
      repository_id: string | null;
      url: string;
      enabled: boolean;
      redriven_count: number;
      delivery_ids: string[];
    }>;
    flush_result: {
      enqueued: number;
      attempted: number;
      delivered: number;
      retrying: number;
      dead_letter: number;
    } | null;
  }> {
    const nowIso = this.storage.now();
    const dryRun = options?.dryRun ?? false;
    const limitPerWebhook = Math.max(1, Math.min(500, options?.limitPerWebhook ?? 100));
    const allowedSet =
      options?.authorizedNamespaces && options.authorizedNamespaces.length > 0
        ? new Set(options.authorizedNamespaces)
        : null;

    const hooks = this.storage
      .listWebhooks({
        namespaceId: options?.namespaceId,
        repositoryId: options?.repositoryId,
      })
      .filter((h) => !allowedSet || allowedSet.has(h.namespace_id));

    const perHookCandidates: Array<{
      hook: WebhookSubscription;
      candidates: WebhookDelivery[];
    }> = [];

    for (const hook of hooks) {
      const candidates = [
        ...this.storage.listWebhookDeliveries({
          webhookId: hook.webhook_id,
          status: "dead_letter",
          limit: 500,
        }),
        ...(options?.includeRetrying
          ? this.storage.listWebhookDeliveries({
              webhookId: hook.webhook_id,
              status: "retrying",
              limit: 500,
            })
          : []),
      ].slice(0, limitPerWebhook);
      perHookCandidates.push({ hook, candidates });
    }

    let totalRedriven = 0;
    let redrivenWebhookCount = 0;
    let anyEnabledRedriven = false;

    const summaries: Array<{
      webhook_id: string;
      namespace_id: string;
      repository_id: string | null;
      url: string;
      enabled: boolean;
      redriven_count: number;
      delivery_ids: string[];
    }> = [];

    if (!dryRun) {
      this.storage.transaction(() => {
        for (const { hook, candidates } of perHookCandidates) {
          if (candidates.length === 0) continue;
          for (const d of candidates) {
            this.storage.saveWebhookDelivery({
              ...d,
              status: "pending",
              attempt_count: 0,
              next_attempt_at: nowIso,
              last_error: null,
              updated_at: nowIso,
            });
          }
        }
      });
    }

    for (const { hook, candidates } of perHookCandidates) {
      if (candidates.length > 0) {
        redrivenWebhookCount += 1;
        totalRedriven += candidates.length;
        if (hook.enabled) anyEnabledRedriven = true;
      }
      summaries.push({
        webhook_id: hook.webhook_id,
        namespace_id: hook.namespace_id,
        repository_id: hook.repository_id,
        url: hook.url,
        enabled: hook.enabled,
        redriven_count: candidates.length,
        delivery_ids: candidates.map((d) => d.delivery_id),
      });
    }

    const shouldFlush = !dryRun && (options?.flushNow ?? true) && anyEnabledRedriven;
    const flushResult = shouldFlush ? await this.flush() : null;

    return {
      redriven_at: nowIso,
      dry_run: dryRun,
      evaluated_webhook_count: hooks.length,
      redriven_webhook_count: redrivenWebhookCount,
      total_redriven_deliveries: totalRedriven,
      webhooks: summaries,
      flush_result: flushResult,
    };
  }
}
