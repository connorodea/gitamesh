import { claimRaceScenario } from "./claim-race.js";
import { resourceClaimRaceScenario } from "./resource-claim-race.js";
import { duplicateClaimIdempotencyScenario } from "./duplicate-claim-idempotency.js";
import { workerCrashRequeueScenario } from "./worker-crash-requeue.js";
import { staleFencingTokenRejectionScenario } from "./stale-fencing-token-rejection.js";
import { snapshotStalenessGapScenario } from "./snapshot-staleness-gap.js";
import { cancellationCascadeScenario } from "./cancellation-cascade.js";
import { fanInJoinPolicyScenario } from "./fan-in-join-policy.js";
import { integrationCandidatesSkippedScenario } from "./integration-candidates-skipped.js";
import { pathTraversalSymlinkScenario } from "./path-traversal-symlink.js";
import { retryIdempotencyCompleteFailScenario } from "./retry-idempotency-complete-fail.js";
import { redisOutageEquivalentSkippedScenario } from "./redis-outage-equivalent-skipped.js";
import { subtaskOrchestrationAndGraphReplayScenario } from "./subtask-orchestration-and-graph-replay.js";
import { approvalGateLifecycleScenario } from "./approval-gate-lifecycle.js";
import { blueprintAndFleetSchedulerReplayScenario } from "./blueprint-and-fleet-scheduler-replay.js";
import { lockProbeAndTaskRequeueRecoveryScenario } from "./lock-probe-and-task-requeue-recovery.js";
import { integrationMergePlannerAndWorkflowCloneScenario } from "./integration-merge-planner-and-workflow-clone.js";
import { blueprintExportStaleSweepAndHandoffTrailScenario } from "./blueprint-export-stale-sweep-and-handoff-trail.js";
import { workflowReconcilerPulseMulticastAndPromptSweepScenario } from "./workflow-reconciler-pulse-multicast-and-prompt-sweep.js";
import { lockTransferImpactAnomaliesAndBottlenecksScenario } from "./lock-transfer-impact-anomalies-and-bottlenecks.js";
import { pushgateApprovalsAndSmartPolicyScenario } from "./pushgate-approvals-and-smart-policy.js";
import { cloudRelayFederatedAgentMeshScenario } from "./cloud-relay-federated-agent-mesh.js";
import { cloudRelaySshAndLoopmemSyncScenario } from "./cloud-relay-ssh-and-loopmem-sync.js";
import { cloudRelayTracesAndRoutingScenario } from "./cloud-relay-traces-and-routing.js";
import { cloudRelayBroadcastAndGcScenario } from "./cloud-relay-broadcast-and-gc.js";
import { cloudRelayTopologyAndDoctorScenario } from "./cloud-relay-topology-and-doctor.js";
import { cloudRelayTaskDelegationScenario } from "./cloud-relay-task-delegation.js";
import { cloudRelayEventReplicationScenario } from "./cloud-relay-event-replication.js";
import { cloudRelayLockFederationScenario } from "./cloud-relay-lock-federation.js";
import { cloudRelayMeshDigestScenario } from "./cloud-relay-mesh-digest.js";
import { cloudRelayApprovalFederationScenario } from "./cloud-relay-approval-federation.js";
import { cloudRelayBundleSnapshotScenario } from "./cloud-relay-bundle-snapshot.js";
import { cloudRelayFleetReadinessScenario } from "./cloud-relay-fleet-readiness.js";
import { cloudRelayTaskHandoffScenario } from "./cloud-relay-task-handoff.js";
import { cloudRelayNodeFailoverScenario } from "./cloud-relay-node-failover.js";
import { cloudRelayPolicyFederationScenario } from "./cloud-relay-policy-federation.js";
import { cloudRelayEvalFederationScenario } from "./cloud-relay-eval-federation.js";
import { cloudRelayRedteamFederationScenario } from "./cloud-relay-redteam-federation.js";
import { cloudRelayWebhookFederationScenario } from "./cloud-relay-webhook-federation.js";
import { cloudRelayBlueprintFederationScenario } from "./cloud-relay-blueprint-federation.js";
import { cloudRelayScorecardFederationScenario } from "./cloud-relay-scorecard-federation.js";
import { cloudRelayIntegrationFederationScenario } from "./cloud-relay-integration-federation.js";
import { cloudRelayDeviceFederationScenario } from "./cloud-relay-device-federation.js";
import { cloudRelayWorkspaceSessionFederationScenario } from "./cloud-relay-workspace-session-federation.js";
import { cloudRelayResourceClaimFederationScenario } from "./cloud-relay-resource-claim-federation.js";
import { cloudRelayAgentPresenceFederationScenario } from "./cloud-relay-agent-presence-federation.js";
import { cloudRelayCheckpointFederationScenario } from "./cloud-relay-checkpoint-federation.js";
import { cloudRelayAnomalyFederationScenario } from "./cloud-relay-anomaly-federation.js";
import { cloudRelayBudgetFederationScenario } from "./cloud-relay-budget-federation.js";
import { cloudRelayBottleneckFederationScenario } from "./cloud-relay-bottleneck-federation.js";
import { cloudRelayDependencyAuditFederationScenario } from "./cloud-relay-dependency-audit-federation.js";
import { cloudRelayIntegrityAuditFederationScenario } from "./cloud-relay-integrity-audit-federation.js";
import { cloudRelayPushgateAnalyticsFederationScenario } from "./cloud-relay-pushgate-analytics-federation.js";
import { cloudRelayOverdueTaskFederationScenario } from "./cloud-relay-overdue-task-federation.js";
import { cloudRelaySubtaskTreeFederationScenario } from "./cloud-relay-subtask-tree-federation.js";
import { cloudRelayTaskImpactFederationScenario } from "./cloud-relay-task-impact-federation.js";
import { cloudRelayAgentDigestFederationScenario } from "./cloud-relay-agent-digest-federation.js";
import { cloudRelayConversationFederationScenario } from "./cloud-relay-conversation-federation.js";
import { cloudRelayPromptSweepFederationScenario } from "./cloud-relay-prompt-sweep-federation.js";
import { cloudRelayDatasetSplitFederationScenario } from "./cloud-relay-dataset-split-federation.js";
import { cloudRelayTraceCurationFederationScenario } from "./cloud-relay-trace-curation-federation.js";
import { cloudRelayGuardrailAuditFederationScenario } from "./cloud-relay-guardrail-audit-federation.js";
import { cloudRelaySyntheticJobFederationScenario } from "./cloud-relay-synthetic-job-federation.js";
import { cloudRelayOtlpBatchFederationScenario } from "./cloud-relay-otlp-batch-federation.js";
import { cloudRelayExperimentDiffFederationScenario } from "./cloud-relay-experiment-diff-federation.js";
import { cloudRelayRedteamDiffFederationScenario } from "./cloud-relay-redteam-diff-federation.js";
import { cloudRelayPromptDiffFederationScenario } from "./cloud-relay-prompt-diff-federation.js";
import { cloudRelayDatasetExportFederationScenario } from "./cloud-relay-dataset-export-federation.js";
import { cloudRelayTraceEvaluationFederationScenario } from "./cloud-relay-trace-evaluation-federation.js";
import { cloudRelaySyntheticAugmentationFederationScenario } from "./cloud-relay-synthetic-augmentation-federation.js";
import { cloudRelayExecutionGraphFederationScenario } from "./cloud-relay-execution-graph-federation.js";
import { cloudRelayTraceTimelineFederationScenario } from "./cloud-relay-trace-timeline-federation.js";
import { cloudRelayTraceCostFederationScenario } from "./cloud-relay-trace-cost-federation.js";
import { cloudRelayGuardrailVerdictFederationScenario } from "./cloud-relay-guardrail-verdict-federation.js";
import { cloudRelayPromptCompilationFederationScenario } from "./cloud-relay-prompt-compilation-federation.js";
import { cloudRelayRedteamMatrixFederationScenario } from "./cloud-relay-redteam-matrix-federation.js";
import { cloudRelayBenchmarkFederationScenario } from "./cloud-relay-benchmark-federation.js";
import { cloudRelayStorageCompactionFederationScenario } from "./cloud-relay-storage-compaction-federation.js";
import { cloudRelayWorkflowReconciliationFederationScenario } from "./cloud-relay-workflow-reconciliation-federation.js";
import { cloudRelayFleetSweepFederationScenario } from "./cloud-relay-fleet-sweep-federation.js";
import { cloudRelayMulticastFederationScenario } from "./cloud-relay-multicast-federation.js";
import { cloudRelayLockTransferFederationScenario } from "./cloud-relay-lock-transfer-federation.js";
import { cloudRelayTaskRequeueFederationScenario } from "./cloud-relay-task-requeue-federation.js";
import { cloudRelayWebhookRedriveFederationScenario } from "./cloud-relay-webhook-redrive-federation.js";
import type { Scenario } from "./types.js";

export type { Scenario, ScenarioContext, ScenarioResult, TimelineEntry, ScenarioStatus } from "./types.js";

/**
 * Every scenario, in a fixed, stable order (registration order is part
 * of the report's determinism contract — the runner iterates this array
 * in order, never `Object.keys`/`Map` iteration derived from anything
 * environment-dependent).
 */
export const ALL_SCENARIOS: Scenario[] = [
  claimRaceScenario,
  resourceClaimRaceScenario,
  duplicateClaimIdempotencyScenario,
  workerCrashRequeueScenario,
  staleFencingTokenRejectionScenario,
  snapshotStalenessGapScenario,
  cancellationCascadeScenario,
  fanInJoinPolicyScenario,
  integrationCandidatesSkippedScenario,
  pathTraversalSymlinkScenario,
  retryIdempotencyCompleteFailScenario,
  redisOutageEquivalentSkippedScenario,
  subtaskOrchestrationAndGraphReplayScenario,
  approvalGateLifecycleScenario,
  blueprintAndFleetSchedulerReplayScenario,
  lockProbeAndTaskRequeueRecoveryScenario,
  integrationMergePlannerAndWorkflowCloneScenario,
  blueprintExportStaleSweepAndHandoffTrailScenario,
  workflowReconcilerPulseMulticastAndPromptSweepScenario,
  lockTransferImpactAnomaliesAndBottlenecksScenario,
  pushgateApprovalsAndSmartPolicyScenario,
  cloudRelayFederatedAgentMeshScenario,
  cloudRelaySshAndLoopmemSyncScenario,
  cloudRelayTracesAndRoutingScenario,
  cloudRelayBroadcastAndGcScenario,
  cloudRelayTopologyAndDoctorScenario,
  cloudRelayTaskDelegationScenario,
  cloudRelayEventReplicationScenario,
  cloudRelayLockFederationScenario,
  cloudRelayMeshDigestScenario,
  cloudRelayApprovalFederationScenario,
  cloudRelayBundleSnapshotScenario,
  cloudRelayFleetReadinessScenario,
  cloudRelayTaskHandoffScenario,
  cloudRelayNodeFailoverScenario,
  cloudRelayPolicyFederationScenario,
  cloudRelayEvalFederationScenario,
  cloudRelayRedteamFederationScenario,
  cloudRelayWebhookFederationScenario,
  cloudRelayBlueprintFederationScenario,
  cloudRelayScorecardFederationScenario,
  cloudRelayIntegrationFederationScenario,
  cloudRelayDeviceFederationScenario,
  cloudRelayWorkspaceSessionFederationScenario,
  cloudRelayResourceClaimFederationScenario,
  cloudRelayAgentPresenceFederationScenario,
  cloudRelayCheckpointFederationScenario,
  cloudRelayAnomalyFederationScenario,
  cloudRelayBudgetFederationScenario,
  cloudRelayBottleneckFederationScenario,
  cloudRelayDependencyAuditFederationScenario,
  cloudRelayIntegrityAuditFederationScenario,
  cloudRelayPushgateAnalyticsFederationScenario,
  cloudRelayOverdueTaskFederationScenario,
  cloudRelaySubtaskTreeFederationScenario,
  cloudRelayTaskImpactFederationScenario,
  cloudRelayAgentDigestFederationScenario,
  cloudRelayConversationFederationScenario,
  cloudRelayPromptSweepFederationScenario,
  cloudRelayDatasetSplitFederationScenario,
  cloudRelayTraceCurationFederationScenario,
  cloudRelayGuardrailAuditFederationScenario,
  cloudRelaySyntheticJobFederationScenario,
  cloudRelayOtlpBatchFederationScenario,
  cloudRelayExperimentDiffFederationScenario,
  cloudRelayRedteamDiffFederationScenario,
  cloudRelayPromptDiffFederationScenario,
  cloudRelayDatasetExportFederationScenario,
  cloudRelayTraceEvaluationFederationScenario,
  cloudRelaySyntheticAugmentationFederationScenario,
  cloudRelayExecutionGraphFederationScenario,
  cloudRelayTraceTimelineFederationScenario,
  cloudRelayTraceCostFederationScenario,
  cloudRelayGuardrailVerdictFederationScenario,
  cloudRelayPromptCompilationFederationScenario,
  cloudRelayRedteamMatrixFederationScenario,
  cloudRelayBenchmarkFederationScenario,
  cloudRelayStorageCompactionFederationScenario,
  cloudRelayWorkflowReconciliationFederationScenario,
  cloudRelayFleetSweepFederationScenario,
  cloudRelayMulticastFederationScenario,
  cloudRelayLockTransferFederationScenario,
  cloudRelayTaskRequeueFederationScenario,
  cloudRelayWebhookRedriveFederationScenario,
];

export function findScenario(name: string): Scenario | undefined {
  return ALL_SCENARIOS.find((s) => s.name === name);
}
