import {
  auditStorageIntegrity,
  queryRelayEvents,
  saveRelayNodeConfig,
  syncRelayEvents,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 28: Cloud Relay Cross-Mesh Event Stream Replication & Audit Query
 * (`syncRelayEvents`, `queryRelayEvents`).
 */
export const cloudRelayEventReplicationScenario: Scenario = {
  name: "cloud-relay-event-replication",
  title: "Cloud Relay cross-mesh event stream replication, idempotent deduplication, and filtered audit queries",
  description:
    "Exercises cross-mesh event replication (syncRelayEvents), idempotent deduplication on re-sync, and filtered cross-mesh event queries (queryRelayEvents).",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    let tickMs = Date.parse("2026-11-10T10:30:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const remoteEventCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_ev_hub_us",
      display_name: "US Relay Event Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-ev.gitamesh.dev",
      shared_secret: "ev_hub_secret_key_for_hmac_signing_2026",
    });

    const remoteEvents = Array.from({ length: remoteEventCount }, (_, idx) => ({
      event_id: `ev_rem_${idx + 1}`,
      event_type: idx % 2 === 0 ? "task.completed" : "approval.resolved",
      source_node_id: idx % 2 === 0 ? "node_ev_edge_eu" : "node_ev_edge_ap",
      region: idx % 2 === 0 ? "eu-central" : "ap-northeast",
      agent_id: idx % 2 === 0 ? "agent_eu_1" : "agent_ap_1",
      repository_id: "repo_ev_sim",
      summary: `Remote event #${idx + 1} from federated mesh peer`,
      payload: { shard: idx + 1 },
    }));

    tickMs += 50;
    const firstSync = syncRelayEvents(ctx.storage, {
      include_local_events: true,
      events: remoteEvents,
      limit: 50,
    });

    tickMs += 50;
    const secondSync = syncRelayEvents(ctx.storage, {
      include_local_events: false,
      events: remoteEvents,
      limit: 50,
    });

    const syncOk =
      firstSync.imported_events_count >= remoteEventCount + 1 &&
      secondSync.imported_events_count === 0 &&
      secondSync.total_replicated_events === firstSync.total_replicated_events;

    record({
      action: "syncAndDeduplicateRelayEvents",
      actorAgentId: "agent_i_4d",
      outcome: syncOk ? "ok" : "error",
      detail: `remote=${remoteEventCount}, secondImported=${secondSync.imported_events_count}`,
    });

    const euQuery = queryRelayEvents(ctx.storage, {
      region: "eu-central",
      event_type_prefix: "task.",
    });
    const expectedEuCount = Math.ceil(remoteEventCount / 2);
    const queryOk =
      euQuery.total_matched === expectedEuCount &&
      euQuery.events.every(
        (e) => e.region === "eu-central" && e.event_type.startsWith("task."),
      );

    record({
      action: "queryRelayEventsByRegionAndPrefix",
      actorAgentId: "agent_i_4d",
      outcome: queryOk ? "ok" : "error",
      detail: `euMatched=${euQuery.total_matched}, expected=${expectedEuCount}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = syncOk && queryOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Synced ${remoteEventCount} remote peer event(s) + local events with idempotent deduplication (re-sync imported=${secondSync.imported_events_count}), matched ${euQuery.total_matched} EU task event(s), 0 integrity violations.`
        : `syncOk=${syncOk}, queryOk=${queryOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
