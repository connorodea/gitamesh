import {
  auditStorageIntegrity,
  exportRelayBundle,
  importRelayBundle,
  manageRelayPeers,
  saveRelayNodeConfig,
  syncRelayApprovals,
  syncRelayEvents,
  syncRelayFederation,
  syncRelayLocks,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 32: Cloud Relay Cross-Mesh Portable State Bundle Export & Import
 * (`exportRelayBundle`, `importRelayBundle`).
 */
export const cloudRelayBundleSnapshotScenario: Scenario = {
  name: "cloud-relay-bundle-snapshot",
  title: "Cloud Relay cross-mesh portable state bundle export and cross-tenant/cross-node import with dry-run preview",
  description:
    "Exercises exportRelayBundle and importRelayBundle across peers, federated memories, locks, replicated events, and Pushgate approvals.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    let tickMs = Date.parse("2026-11-10T11:02:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const itemCount = randInt(ctx.rng, 2, 3);

    saveRelayNodeConfig(
      ctx.storage,
      {
        node_id: "node_bn_src_us",
        display_name: "US Relay Bundle Source",
        role: "hub",
        region: "us-west",
        public_url: "https://relay-bn-src.gitamesh.dev",
        shared_secret: "bn_src_secret_key_for_hmac_signing_2026_secure",
      },
      { namespaceId: "ns-src" },
    );

    for (let i = 0; i < itemCount; i += 1) {
      manageRelayPeers(
        ctx.storage,
        {
          operation: "upsert",
          node_id: `node_bn_peer_${i + 1}`,
          display_name: `Bundle Peer #${i + 1}`,
          role: "edge",
          region: "eu-central",
          transport: "reverse-tunnel",
          status: "tunnel_active",
          capabilities: ["code", "bundle"],
        },
        { namespaceId: "ns-src" },
      );
    }

    syncRelayFederation(
      ctx.storage,
      {
        memories: [
          {
            memory_id: "mem_bn_1",
            source_node_id: "node_bn_peer_1",
            key: "bundle-arch",
            content: "Portable Relay state bundle v1",
            tags: ["relay", "bundle"],
          },
        ],
      },
      { namespaceId: "ns-src" },
    );

    syncRelayLocks(
      ctx.storage,
      {
        include_local_locks: false,
        locks: [
          {
            lock_id: "lock_bn_1",
            repository_id: "repo_bn_sim",
            paths: ["packages/core/**"],
            source_node_id: "node_bn_peer_1",
            region: "eu-central",
            agent_id: "agent_bn_1",
          },
        ],
      },
      { namespaceId: "ns-src" },
    );

    syncRelayEvents(
      ctx.storage,
      {
        include_local_events: false,
        events: [
          {
            event_id: "ev_bn_1",
            event_type: "task.completed",
            source_node_id: "node_bn_peer_1",
            region: "eu-central",
          },
        ],
      },
      { namespaceId: "ns-src" },
    );

    syncRelayApprovals(
      ctx.storage,
      {
        include_local_approvals: false,
        approvals: [
          {
            req_id: "req_bn_1",
            kind: "approval",
            status: "pending",
            title: "Bundle deploy gate",
            risk: "high",
            source_node_id: "node_bn_peer_1",
            region: "eu-central",
          },
        ],
      },
      { namespaceId: "ns-src" },
    );

    tickMs += 100;
    const exported = exportRelayBundle(ctx.storage, { namespaceId: "ns-src" });

    const exportOk =
      exported.format === "gitamesh-relay-bundle-v1" &&
      exported.counts.peers === itemCount &&
      exported.counts.federated_memories === 1 &&
      exported.counts.federated_locks === 1 &&
      exported.counts.replicated_events === 1 &&
      exported.counts.federated_approvals === 1;

    record({
      action: "exportRelayBundle",
      actorAgentId: "agent_bn_1",
      outcome: exportOk ? "ok" : "error",
      detail: `peers=${exported.counts.peers}, memories=${exported.counts.federated_memories}, locks=${exported.counts.federated_locks}`,
    });

    tickMs += 100;
    saveRelayNodeConfig(
      ctx.storage,
      {
        node_id: "node_bn_dst_eu",
        display_name: "EU Relay Bundle Destination",
        role: "hub",
        region: "eu-west",
      },
      { namespaceId: "ns-dst" },
    );

    const dryImported = importRelayBundle(
      ctx.storage,
      {
        bundle: exported,
        dry_run: true,
      },
      { namespaceId: "ns-dst" },
    );

    const appliedImported = importRelayBundle(
      ctx.storage,
      {
        bundle: exported,
        dry_run: false,
      },
      { namespaceId: "ns-dst" },
    );

    const importOk =
      dryImported.dry_run === true &&
      dryImported.totals_after.peers === 0 &&
      appliedImported.dry_run === false &&
      appliedImported.imported_counts.peers === itemCount &&
      appliedImported.totals_after.peers === itemCount &&
      appliedImported.totals_after.federated_memories === 1 &&
      appliedImported.totals_after.federated_locks === 1 &&
      appliedImported.totals_after.replicated_events === 1 &&
      appliedImported.totals_after.federated_approvals === 1;

    record({
      action: "importRelayBundle",
      actorAgentId: "agent_bn_1",
      outcome: importOk ? "ok" : "error",
      detail: `importedPeers=${appliedImported.imported_counts.peers}, afterPeers=${appliedImported.totals_after.peers}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = exportOk && importOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Exported and imported portable Relay bundle (${itemCount} peers, 1 memory, 1 lock, 1 event, 1 approval) across isolated namespaces with dry-run verification, 0 integrity violations.`
        : `exportOk=${exportOk}, importOk=${importOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
