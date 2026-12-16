import {
  auditStorageIntegrity,
  listRelayFederatedResourceClaims,
  saveRelayNodeConfig,
  syncRelayResourceClaims,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 45: Cloud Relay Cross-Mesh Resource Claim & Lease Fencing Federation
 * (`syncRelayResourceClaims`, `listRelayFederatedResourceClaims`).
 */
export const cloudRelayResourceClaimFederationScenario: Scenario = {
  name: "cloud-relay-resource-claim-federation",
  title: "Cloud Relay cross-mesh resource claim & lease fencing federation",
  description:
    "Exercises syncRelayResourceClaims and listRelayFederatedResourceClaims across multi-region peer nodes with resource_type/mode filtering and monotonic fencing token aggregation.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const tickMs = Date.parse("2026-11-10T12:41:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const claimCount = randInt(ctx.rng, 2, 4);

    saveRelayNodeConfig(ctx.storage, {
      node_id: "node_rc_hub_us",
      display_name: "US Relay Resource Claim Hub",
      role: "hub",
      region: "us-west",
      public_url: "https://relay-rc.gitamesh.dev",
      shared_secret: "rc_hub_secret_key_for_hmac_signing_2026_secure",
    });

    const claimsIn = Array.from({ length: claimCount }, (_, idx) => ({
      resource_claim_id: `rclaim_fed_${idx + 1}`,
      repository_id: "repo_gitamesh",
      task_id: `task_fed_${idx + 1}`,
      attempt_id: `att_fed_${idx + 1}`,
      resource_type: "path",
      resource_key: `packages/mod_${idx + 1}/**`,
      mode: "exclusive",
      lease_id: `lease_fed_${idx + 1}`,
      fencing_token: (idx + 1) * 10,
      source_node_id: "node_rc_edge_eu",
      region: "eu-central",
    }));

    const syncOut = syncRelayResourceClaims(ctx.storage, {
      include_local_claims: false,
      resource_claims: claimsIn,
    });

    const listedEu = listRelayFederatedResourceClaims(ctx.storage, {
      region: "eu-central",
      resourceType: "path",
      mode: "exclusive",
    });

    const rcOk =
      syncOut.imported_claims_count === claimCount &&
      syncOut.total_claims_count === claimCount &&
      syncOut.exclusive_or_write_claims_count === claimCount &&
      syncOut.max_fencing_token === claimCount * 10 &&
      listedEu.length === claimCount;

    record({
      action: "syncRelayResourceClaims",
      actorAgentId: "agent_eu_1",
      outcome: rcOk ? "ok" : "error",
      detail: `claims=${syncOut.total_claims_count}, maxFencing=${syncOut.max_fencing_token}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allOk = rcOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allOk ? "pass" : "fail",
      reason: allOk
        ? `Federated ${claimCount} resource claim(s) across Cloud Relay nodes (max_fencing_token=${syncOut.max_fencing_token}), 0 integrity violations.`
        : `rcOk=${rcOk}, healthy=${integrity.healthy}`,
      timeline: entries,
    };
  },
};
