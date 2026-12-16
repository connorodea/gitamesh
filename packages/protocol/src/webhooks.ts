import { z } from "zod";

/**
 * Signed outbound webhook subscriptions & durable delivery ledger.
 *
 * `secret` is stored inside durable storage so the daemon can compute
 * `X-Gitamesh-Signature-256: sha256=<HMAC-SHA256>` headers, and is stripped
 * from public GET/LIST responses (`has_secret: true` is exposed instead).
 */

export const WEBHOOK_DELIVERY_STATUSES = [
  "pending",
  "delivered",
  "retrying",
  "dead_letter",
] as const;
export type WebhookDeliveryStatus = (typeof WEBHOOK_DELIVERY_STATUSES)[number];
export const WebhookDeliveryStatusSchema = z.enum(WEBHOOK_DELIVERY_STATUSES);

export const WebhookSubscriptionSchema = z.object({
  webhook_id: z.string(),
  namespace_id: z.string(),
  repository_id: z.string().nullable(),
  url: z.string().url(),
  secret: z.string().optional(),
  has_secret: z.boolean().optional(),
  /** Empty array matches all event types in the authorized namespace/repository. */
  event_types: z.array(z.string()),
  enabled: z.boolean(),
  description: z.string(),
  max_attempts: z.number().int().min(1).max(10),
  last_dispatched_cursor: z.number().int().nonnegative(),
  created_at: z.string().datetime(),
  updated_at: z.string().datetime(),
});
export type WebhookSubscription = z.infer<typeof WebhookSubscriptionSchema>;

export const WebhookDeliverySchema = z.object({
  delivery_id: z.string(),
  webhook_id: z.string(),
  event_id: z.string(),
  event_type: z.string(),
  cursor: z.number().int().nonnegative(),
  status: WebhookDeliveryStatusSchema,
  attempt_count: z.number().int().nonnegative(),
  response_status: z.number().int().nullable(),
  last_error: z.string().nullable(),
  next_attempt_at: z.string().datetime().nullable(),
  delivered_at: z.string().datetime().nullable(),
  created_at: z.string().datetime(),
  updated_at: z.string().datetime(),
});
export type WebhookDelivery = z.infer<typeof WebhookDeliverySchema>;
