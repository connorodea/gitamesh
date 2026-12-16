import {
  appendPushgateAuditEntry,
  auditStorageIntegrity,
  classifyPushgateToolRisk,
  evaluatePushgatePolicy,
  getPushgateConfig,
  getPushgateStateSnapshot,
  managePushgateRules,
  savePushgateConfig,
  signPushgateDecision,
  verifyPushgateSignature,
} from "@gitamesh/core";
import { randInt } from "../prng.js";
import { makeTimeline } from "./types.js";
import type { Scenario, ScenarioContext, ScenarioResult } from "./types.js";

/**
 * Scenario 21: Pushgate human-in-the-loop lock-screen control plane, smart
 * risk classification (low / medium / high), regex team routing rules,
 * HMAC-SHA256 decision signing & timing-safe verification, and durable
 * audit-trail logging.
 */
export const pushgateApprovalsAndSmartPolicyScenario: Scenario = {
  name: "pushgate-approvals-and-smart-policy",
  title: "Pushgate smart risk policy, regex routing rules & HMAC-SHA256 signed approvals",
  description:
    "Exercises Pushgate smart mode tool risk classification (low/medium/high), custom regex policy rules with team topic routing, constant-time HMAC-SHA256 signature verification, and durable Pushgate audit logging.",
  run(ctx: ScenarioContext): ScenarioResult {
    const { entries, record } = makeTimeline();
    const repositoryId = "repo_sim_wave21";
    let tickMs = Date.parse("2026-11-10T07:30:00.000Z");
    ctx.storage.now = () => new Date(tickMs).toISOString();

    const awayThresholdSec = randInt(ctx.rng, 45, 90);
    const simulatedIdleAtDesk = randInt(ctx.rng, 1, 20);
    const simulatedIdleAway = awayThresholdSec + randInt(ctx.rng, 30, 120);
    const secret = `pg_sim_secret_${randInt(ctx.rng, 10000, 99999)}`;

    // 1. Configure Pushgate in smart mode with isolated storage-only config (configDir: null)
    const savedCfg = savePushgateConfig(
      ctx.storage,
      {
        mode: "smart",
        server: "https://ntfy.sh",
        topic: "pg-sim-fleet",
        secret,
        away_threshold_sec: awayThresholdSec,
        bell: false,
        sync_local_pushgate_dir: false,
      },
      { configDir: null },
    );

    const ruleOut = managePushgateRules(
      ctx.storage,
      {
        operation: "add",
        rule: {
          name: "terraform-prod-gate",
          match: "terraform\\s+apply",
          action: "gate",
          topic: "pg-infra-oncall",
          approver: "infra-lead",
          risk: "high",
          reason: "Production Terraform apply requires infra-oncall lock-screen approval",
        },
      },
      { configDir: null },
    );
    const cfgOk =
      savedCfg.mode === "smart" &&
      savedCfg.topic === "pg-sim-fleet" &&
      ruleOut.rules.length === 1 &&
      ruleOut.rules[0]!.topic === "pg-infra-oncall";
    record({
      action: "configurePushgateAndRules",
      actorAgentId: "sim-w21-operator",
      outcome: cfgOk ? "ok" : "error",
      detail: `mode=${savedCfg.mode}, awayThreshold=${awayThresholdSec}s, rules=${ruleOut.rules.length}`,
    });

    // 2. Evaluate low-risk read-only tool, medium-risk write at desk vs away, high-risk shell, and custom regex route
    const lowEval = evaluatePushgatePolicy(ruleOut.config, {
      toolName: "Read",
      toolInput: { file_path: "packages/core/src/pushgate.ts" },
      idleSecs: simulatedIdleAway,
    });
    const medDeskEval = evaluatePushgatePolicy(ruleOut.config, {
      toolName: "Write",
      toolInput: { file_path: "packages/core/src/feature.ts" },
      idleSecs: simulatedIdleAtDesk,
    });
    const medAwayEval = evaluatePushgatePolicy(ruleOut.config, {
      toolName: "Write",
      toolInput: { file_path: "packages/core/src/feature.ts" },
      idleSecs: simulatedIdleAway,
    });
    const highShellEval = evaluatePushgatePolicy(ruleOut.config, {
      toolName: "Bash",
      toolInput: { command: "git push --force origin main" },
      idleSecs: simulatedIdleAtDesk,
    });
    const routedTfEval = evaluatePushgatePolicy(ruleOut.config, {
      toolName: "Bash",
      toolInput: { command: "terraform apply -auto-approve" },
      idleSecs: simulatedIdleAtDesk,
    });

    const riskClass = classifyPushgateToolRisk("Bash", { command: "rm -rf /tmp/build" });
    const policyOk =
      lowEval.action === "allow" &&
      lowEval.risk === "low" &&
      medDeskEval.action === "pass" &&
      medDeskEval.risk === "medium" &&
      medAwayEval.action === "gate" &&
      medAwayEval.risk === "medium" &&
      highShellEval.action === "gate" &&
      highShellEval.risk === "high" &&
      routedTfEval.action === "gate" &&
      routedTfEval.route_topic === "pg-infra-oncall" &&
      routedTfEval.approver_label === "infra-lead" &&
      riskClass.risk === "high";
    record({
      action: "evaluatePushgatePolicy",
      actorAgentId: "sim-w21-agy",
      outcome: policyOk ? "ok" : "error",
      detail: `low=${lowEval.action}, medDesk=${medDeskEval.action}, medAway=${medAwayEval.action}, high=${highShellEval.action}, routed=${routedTfEval.route_topic}`,
    });

    // 3. Verify 24-char HMAC-SHA256 signing & constant-time verification + tamper rejection
    const reqId = `reqsim${randInt(ctx.rng, 1000, 9999)}`;
    const allowSig = signPushgateDecision(secret, reqId, "ALLOW");
    const denySig = signPushgateDecision(secret, reqId, "DENY");
    const hmacOk =
      allowSig.length === 24 &&
      verifyPushgateSignature(allowSig, allowSig) &&
      !verifyPushgateSignature(denySig, allowSig) &&
      !verifyPushgateSignature("000000000000000000000000", allowSig);
    record({
      action: "verifyPushgateHmacSignature",
      actorAgentId: "sim-w21-claude",
      outcome: hmacOk ? "ok" : "error",
      detail: `reqId=${reqId}, sigLen=${allowSig.length}, verified=${hmacOk}`,
    });

    // 4. Append durable Pushgate audit entry and inspect snapshot
    tickMs += 1_000;
    appendPushgateAuditEntry(
      ctx.storage,
      {
        event: "GateResolved",
        agent: "antigravity",
        agent_id: "sim-w21-agy",
        project: "gitamesh",
        repository_id: repositoryId,
        tool: "Bash",
        command: "terraform apply -auto-approve",
        risk: "high",
        decision: "ALLOW",
        source: "mobile",
        routed_topic: "pg-infra-oncall",
        latency_ms: 420,
        req_id: reqId,
      },
      { configDir: null },
    );

    const snap = getPushgateStateSnapshot(ctx.storage, {
      configDir: null,
      homeDir: "/nonexistent-sim-home",
    });
    const currentCfg = getPushgateConfig(ctx.storage, "default", { configDir: null });
    const snapOk =
      currentCfg.mode === "smart" &&
      snap.counts.configured_rules === 1 &&
      snap.counts.recent_logs === 1 &&
      snap.logs[0]!.req_id === reqId &&
      snap.logs[0]!.routed_topic === "pg-infra-oncall";
    record({
      action: "getPushgateStateSnapshot",
      actorAgentId: "sim-w21-operator",
      outcome: snapOk ? "ok" : "error",
      detail: `rules=${snap.counts.configured_rules}, logs=${snap.counts.recent_logs}`,
    });

    const integrity = auditStorageIntegrity(ctx.storage);
    const allPassed = cfgOk && policyOk && hmacOk && snapOk && integrity.healthy;

    return {
      name: this.name,
      title: this.title,
      status: allPassed ? "pass" : "fail",
      reason: allPassed
        ? `Evaluated Pushgate smart policy across low/medium/high risk tiers (awayThreshold=${awayThresholdSec}s), routed terraform apply to pg-infra-oncall, verified 24-char HMAC-SHA256 signatures, and recorded durable audit log with 0 integrity violations.`
        : `Wave 21 Pushgate scenario failed (cfg=${cfgOk}, policy=${policyOk}, hmac=${hmacOk}, snap=${snapOk}, integrity=${integrity.healthy}).`,
      timeline: entries,
    };
  },
};
