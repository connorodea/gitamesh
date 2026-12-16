import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CURRENT_SCHEMA_VERSION } from "@gitamesh/core";
import { PostgresStorageAdapter } from "../src/index.js";

describe("PostgresStorageAdapter (pglite): Webhooks & Delivery Ledger", () => {
  let storage: PostgresStorageAdapter;

  beforeEach(() => {
    storage = new PostgresStorageAdapter({ pglite: true });
  });

  afterEach(() => {
    storage.close();
  });

  it("applies migration v7 and round-trips webhook subscriptions, deliveries, and cascade delete", () => {
    const migrations = storage.listSchemaMigrations();
    expect(migrations).toHaveLength(CURRENT_SCHEMA_VERSION);
    expect(migrations[migrations.length - 1]!.version).toBe(CURRENT_SCHEMA_VERSION);

    const now = storage.now();
    storage.saveWebhook({
      webhook_id: "wh_pg_1",
      namespace_id: "tenant-pg",
      repository_id: "repo_pg",
      url: "https://hooks.example.com/gitamesh",
      secret: "whsec_supersecret123",
      event_types: ["task.created", "task.completed"],
      enabled: true,
      description: "PG webhook test",
      max_attempts: 3,
      last_dispatched_cursor: 12,
      created_at: now,
      updated_at: now,
    });

    const fetched = storage.getWebhook("wh_pg_1");
    expect(fetched).toMatchObject({
      webhook_id: "wh_pg_1",
      namespace_id: "tenant-pg",
      secret: "whsec_supersecret123",
      event_types: ["task.created", "task.completed"],
      enabled: true,
      last_dispatched_cursor: 12,
    });
    expect(storage.listWebhooks({ namespaceId: "tenant-pg", enabledOnly: true })).toHaveLength(1);

    storage.saveWebhookDelivery({
      delivery_id: "whd_pg_1",
      webhook_id: "wh_pg_1",
      event_id: "evt_1",
      event_type: "task.created",
      cursor: 13,
      status: "delivered",
      attempt_count: 1,
      response_status: 200,
      last_error: null,
      next_attempt_at: null,
      delivered_at: now,
      created_at: now,
      updated_at: now,
    });

    expect(storage.listWebhookDeliveries({ webhookId: "wh_pg_1" })).toHaveLength(1);
    expect(storage.deleteWebhook("wh_pg_1")).toBe(true);
    expect(storage.getWebhook("wh_pg_1")).toBeUndefined();
    expect(storage.listWebhookDeliveries({ webhookId: "wh_pg_1" })).toHaveLength(0);
  });
});
