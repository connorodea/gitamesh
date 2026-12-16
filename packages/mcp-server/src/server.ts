import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { DaemonClient, type FetchLike } from "./internal-client.js";
import { LoopMemClient } from "./loopmem-client.js";
import { registerMcpResourcesAndPrompts } from "./resources-and-prompts.js";
import {
  MemoryInitInputSchema, handleMemoryInit,
  MemoryRememberInputSchema, handleMemoryRemember,
  MemoryRecallInputSchema, handleMemoryRecall,
  MemoryGetInputSchema, handleMemoryGet,
  MemoryContextInputSchema, handleMemoryContext,
} from "./tools/memory.js";
import type { GitameshMcpConfig } from "./config.js";

import {
  StatusInputSchema,
  handleStatus,
  GetSchemaInputSchema,
  handleGetSchema,
  AdminIntegrityInputSchema,
  handleAdminIntegrity,
  AdminCompactInputSchema,
  handleAdminCompact,
  AdminRestoreInputSchema,
  handleAdminRestore,
} from "./tools/status.js";
import { RegisterAgentInputSchema, handleRegisterAgent } from "./tools/register-agent.js";
import { CreateTaskInputSchema, handleCreateTask } from "./tools/create-task.js";
import { ListTasksInputSchema, handleListTasks } from "./tools/list-tasks.js";
import { ClaimTaskInputSchema, handleClaimTask } from "./tools/claim-task.js";
import { HeartbeatInputSchema, handleHeartbeat } from "./tools/heartbeat.js";
import { CompleteTaskInputSchema, handleCompleteTask } from "./tools/complete-task.js";
import { FailTaskInputSchema, handleFailTask } from "./tools/fail-task.js";
import { ListClaimsInputSchema, handleListClaims } from "./tools/list-claims.js";
import {
  EnqueueIntegrationInputSchema,
  handleEnqueueIntegration,
  ListIntegrationsInputSchema,
  handleListIntegrations,
  VerifyIntegrationInputSchema,
  handleVerifyIntegration,
  ResolveIntegrationInputSchema,
  handleResolveIntegration,
  PlanIntegrationsInputSchema,
  handlePlanIntegrations,
} from "./tools/enqueue-integration.js";
import {
  WatchEventsInputSchema,
  handleWatchEvents,
  GetAuditTrailInputSchema,
  handleGetAuditTrail,
} from "./tools/watch-events.js";
import {
  SendMessageInputSchema, handleSendMessage,
  ListMessagesInputSchema, handleListMessages,
  AckMessageInputSchema, handleAckMessage,
  AckAllMessagesInputSchema, handleAckAllMessages,
  GetTaskInputSchema, handleGetTask,
  UpdateTaskInputSchema, handleUpdateTask,
  AddTaskNoteInputSchema, handleAddTaskNote,
  AcquireLockInputSchema, handleAcquireLock,
  ListLocksInputSchema, handleListLocks,
  HeartbeatLockInputSchema, handleHeartbeatLock,
  ReleaseLockInputSchema, handleReleaseLock,
  CheckLocksInputSchema, handleCheckLocks,
  ForceReleaseLockInputSchema, handleForceReleaseLock,
  GetAgentDigestInputSchema, handleGetAgentDigest,
  GetConversationThreadInputSchema, handleGetConversationThread,
  SearchMeshInputSchema, handleSearchMesh,
  RequeueTaskInputSchema, handleRequeueTask,
  RetryFailedTasksInputSchema, handleRetryFailedTasks,
  SteerAgentInputSchema, handleSteerAgent,
  HeartbeatAgentInputSchema, handleHeartbeatAgent,
  ReleaseClaimInputSchema, handleReleaseClaim,
  AbortAgentInputSchema, handleAbortAgent,
  SetAgentModeInputSchema, handleSetAgentMode,
  ListRuntimesInputSchema, handleListRuntimes,
  ListAgentsInputSchema, handleListAgents,
  GetAgentInputSchema, handleGetAgent,
  CancelTaskInputSchema, handleCancelTask,
  ListWorkflowsInputSchema, handleListWorkflows,
  RunTaskInputSchema, handleRunTask,
  SweepOverdueTasksInputSchema, handleSweepOverdueTasks,
  RequestTaskApprovalInputSchema, handleRequestTaskApproval,
  ApproveTaskInputSchema, handleApproveTask,
  RejectTaskApprovalInputSchema, handleRejectTaskApproval,
  InstantiateWorkflowInputSchema, handleInstantiateWorkflow,
  PlanTaskAssignmentsInputSchema, handlePlanTaskAssignments,
  GetWorkflowDagInputSchema, handleGetWorkflowDag,
  CloneWorkflowInputSchema, handleCloneWorkflow,
  ExportWorkflowBlueprintInputSchema, handleExportWorkflowBlueprint,
  SweepStaleAgentsInputSchema, handleSweepStaleAgents,
  HandoffTaskInputSchema, handleHandoffTask,
  ReconcileWorkflowsInputSchema, handleReconcileWorkflows,
  PulseAgentSessionInputSchema, handlePulseAgentSession,
  BatchHeartbeatAgentsInputSchema, handleBatchHeartbeatAgents,
  MulticastMessageInputSchema, handleMulticastMessage,
  ReleaseAllLocksInputSchema, handleReleaseAllLocks,
  TransferLockInputSchema, handleTransferLock,
  GetTaskImpactInputSchema, handleGetTaskImpact,
  GetWorkflowBottlenecksInputSchema, handleGetWorkflowBottlenecks,
  AuditTaskDependenciesInputSchema, handleAuditTaskDependencies,
  GetFleetReadinessInputSchema, handleGetFleetReadiness,
} from "./tools/collab.js";
import {
  ReportProgressInputSchema,
  ReportProgressOutputSchema,
  ListTaskProgressInputSchema,
  ListTaskProgressOutputSchema,
  handleReportProgress,
  handleListTaskProgress,
} from "./tools/progress.js";
import {
  RegisterRepositoryInputSchema, handleRegisterRepository,
  ListRepositoriesInputSchema, handleListRepositories,
  GetRepositoryInputSchema, handleGetRepository,
} from "./tools/repositories.js";
import {
  DispatchSubtasksInputSchema,
  DispatchSubtasksOutputSchema,
  handleDispatchSubtasks,
  SubtaskResultsInputSchema,
  SubtaskResultsOutputSchema,
  handleGetSubtaskResults,
  WaitForSubtasksInputSchema,
  WaitForSubtasksOutputSchema,
  handleWaitForSubtasks,
  CancelSubtasksInputSchema,
  CancelSubtasksOutputSchema,
  handleCancelSubtasks,
} from "./tools/orchestration.js";
import {
  RegisterDeviceInputSchema,
  handleRegisterDevice,
  ListDevicesInputSchema,
  handleListDevices,
  HeartbeatDeviceInputSchema,
  handleHeartbeatDevice,
} from "./tools/devices.js";
import {
  AnalyticsProjectInputSchema,
  handleAnalyticsProject,
  IngestConversationInputSchema,
  handleIngestConversation,
  AnalyticsSummaryInputSchema,
  handleAnalyticsSummary,
  AnalyticsGraphInputSchema,
  handleAnalyticsGraph,
  AnalyticsPatternsInputSchema,
  handleAnalyticsPatterns,
  AnalyticsScorecardInputSchema,
  handleAnalyticsScorecard,
} from "./tools/analytics.js";
import {
  CreateWebhookInputSchema,
  handleCreateWebhook,
  ListWebhooksInputSchema,
  handleListWebhooks,
  GetWebhookInputSchema,
  handleGetWebhook,
  DeleteWebhookInputSchema,
  handleDeleteWebhook,
  TestWebhookInputSchema,
  handleTestWebhook,
  RedriveWebhookInputSchema,
  handleRedriveWebhook,
  GetWebhookHealthInputSchema,
  handleGetWebhookHealth,
  RedriveAllWebhooksInputSchema,
  handleRedriveAllWebhooks,
} from "./tools/webhooks.js";
import {
  StartTraceInputSchema, handleStartTrace,
  EndTraceInputSchema, handleEndTrace,
  RecordSpanInputSchema, handleRecordSpan,
  GetTraceInputSchema, handleGetTrace,
  ListTracesInputSchema, handleListTraces,
  EvaluateTraceInputSchema, handleEvaluateTrace,
  CreateDatasetInputSchema, handleCreateDataset,
  AddDatasetItemsInputSchema, handleAddDatasetItems,
  GenerateSyntheticInputSchema, handleGenerateSynthetic,
  ListDatasetsInputSchema, handleListDatasets,
  ListEvalMetricsInputSchema, handleListEvalMetrics,
  ScoreOutputInputSchema, handleScoreOutput,
  RunEvaluationInputSchema, handleRunEvaluation,
  GetEvaluationInputSchema, handleGetEvaluation,
  SavePromptInputSchema, handleSavePrompt,
  CompilePromptInputSchema, handleCompilePrompt,
  CreateGuardrailInputSchema, handleCreateGuardrail,
  CheckGuardrailsInputSchema, handleCheckGuardrails,
  RunRedTeamInputSchema, handleRunRedTeam,
  ExportTraceOtlpInputSchema, handleExportTraceOtlp,
  ImportTracesOtlpInputSchema, handleImportTracesOtlp,
  RunEvalBenchmarkInputSchema, handleRunEvalBenchmark,
  CompareExperimentsInputSchema, handleCompareExperiments,
  CheckTraceBudgetInputSchema, handleCheckTraceBudget,
  ExportDatasetInputSchema, handleExportDataset,
  DiffPromptsInputSchema, handleDiffPrompts,
  AuditGuardrailsInputSchema, handleAuditGuardrails,
  CompareRedTeamRunsInputSchema, handleCompareRedTeamRuns,
  CurateDatasetTracesInputSchema, handleCurateDatasetTraces,
  RunPromptSweepInputSchema, handleRunPromptSweep,
  DetectTraceAnomaliesInputSchema, handleDetectTraceAnomalies,
  SplitDatasetInputSchema, handleSplitDataset,
} from "./tools/catalyst.js";
import {
  PushgateStatusInputSchema, handlePushgateStatus,
  PushgateConfigureInputSchema, handlePushgateConfigure,
  PushgateEvaluateInputSchema, handlePushgateEvaluate,
  PushgateNotifyInputSchema, handlePushgateNotify,
  PushgateAskInputSchema, handlePushgateAsk,
  PushgateGateInputSchema, handlePushgateGate,
  PushgateResolveInputSchema, handlePushgateResolve,
  PushgateHookInputSchema, handlePushgateHook,
  PushgateAnalyticsInputSchema, handlePushgateAnalytics,
} from "./tools/pushgate.js";
import {
  RelayStatusInputSchema, handleRelayStatus,
  RelayConfigureInputSchema, handleRelayConfigure,
  RelayPeerInputSchema, handleRelayPeer,
  RelayRpcInputSchema, handleRelayRpc,
  RelayPollInputSchema, handleRelayPoll,
  RelayRespondInputSchema, handleRelayRespond,
  RelaySshInputSchema, handleRelaySsh,
  RelaySyncInputSchema, handleRelaySync,
  RelayExecInputSchema, handleRelayExec,
  RelayTracesSyncInputSchema, handleRelayTracesSync,
  RelayRoutesInputSchema, handleRelayRoutes,
  RelayBroadcastInputSchema, handleRelayBroadcast,
  RelayGcInputSchema, handleRelayGc,
  RelayTopologyInputSchema, handleRelayTopology,
  RelayDoctorInputSchema, handleRelayDoctor,
  RelayDelegateTaskInputSchema, handleRelayDelegateTask,
  RelayEventsSyncInputSchema, handleRelayEventsSync,
  RelayEventsQueryInputSchema, handleRelayEventsQuery,
  RelayLocksSyncInputSchema, handleRelayLocksSync,
  RelayLocksProbeInputSchema, handleRelayLocksProbe,
  RelayDigestInputSchema, handleRelayDigest,
  RelayApprovalsSyncInputSchema, handleRelayApprovalsSync,
  RelayApprovalsResolveInputSchema, handleRelayApprovalsResolve,
  RelayBundleExportInputSchema, handleRelayBundleExport,
  RelayBundleImportInputSchema, handleRelayBundleImport,
  RelayReadinessInputSchema, handleRelayReadiness,
  RelayHandoffInputSchema, handleRelayHandoff,
  RelayFailoverInputSchema, handleRelayFailover,
  RelayPoliciesSyncInputSchema, handleRelayPoliciesSync,
  RelayEvalsSyncInputSchema, handleRelayEvalsSync,
  RelayRedTeamSyncInputSchema, handleRelayRedTeamSync,
  RelayWebhooksSyncInputSchema, handleRelayWebhooksSync,
  RelayBlueprintsSyncInputSchema, handleRelayBlueprintsSync,
  RelayScorecardsSyncInputSchema, handleRelayScorecardsSync,
  RelayIntegrationsSyncInputSchema, handleRelayIntegrationsSync,
  RelayDevicesSyncInputSchema, handleRelayDevicesSync,
  RelayWorkspaceSessionsSyncInputSchema, handleRelayWorkspaceSessionsSync,
  RelayResourceClaimsSyncInputSchema, handleRelayResourceClaimsSync,
  RelayAgentsSyncInputSchema, handleRelayAgentsSync,
  RelayCheckpointsSyncInputSchema, handleRelayCheckpointsSync,
  RelayAnomaliesSyncInputSchema, handleRelayAnomaliesSync,
  RelayBudgetsSyncInputSchema, handleRelayBudgetsSync,
  RelayBottlenecksSyncInputSchema, handleRelayBottlenecksSync,
  RelayDependencyAuditsSyncInputSchema, handleRelayDependencyAuditsSync,
  RelayIntegrityAuditsSyncInputSchema, handleRelayIntegrityAuditsSync,
  RelayPushgateAnalyticsSyncInputSchema, handleRelayPushgateAnalyticsSync,
  RelayOverdueTasksSyncInputSchema, handleRelayOverdueTasksSync,
  RelaySubtaskTreesSyncInputSchema, handleRelaySubtaskTreesSync,
  RelayTaskImpactsSyncInputSchema, handleRelayTaskImpactsSync,
  RelayAgentDigestsSyncInputSchema, handleRelayAgentDigestsSync,
  RelayConversationsSyncInputSchema, handleRelayConversationsSync,
  RelayPromptSweepsSyncInputSchema, handleRelayPromptSweepsSync,
  RelayDatasetSplitsSyncInputSchema, handleRelayDatasetSplitsSync,
  RelayTraceCurationsSyncInputSchema, handleRelayTraceCurationsSync,
  RelayGuardrailAuditsSyncInputSchema, handleRelayGuardrailAuditsSync,
  RelaySyntheticJobsSyncInputSchema, handleRelaySyntheticJobsSync,
  RelayOtlpBatchesSyncInputSchema, handleRelayOtlpBatchesSync,
  RelayExperimentDiffsSyncInputSchema, handleRelayExperimentDiffsSync,
  RelayRedTeamDiffsSyncInputSchema, handleRelayRedTeamDiffsSync,
  RelayPromptDiffsSyncInputSchema, handleRelayPromptDiffsSync,
  RelayDatasetExportsSyncInputSchema, handleRelayDatasetExportsSync,
  RelayTraceEvaluationsSyncInputSchema, handleRelayTraceEvaluationsSync,
  RelaySyntheticAugmentationsSyncInputSchema, handleRelaySyntheticAugmentationsSync,
  RelayExecutionGraphsSyncInputSchema, handleRelayExecutionGraphsSync,
  RelayTraceTimelinesSyncInputSchema, handleRelayTraceTimelinesSync,
  RelayTraceCostsSyncInputSchema, handleRelayTraceCostsSync,
  RelayGuardrailVerdictsSyncInputSchema, handleRelayGuardrailVerdictsSync,
  RelayPromptCompilationsSyncInputSchema, handleRelayPromptCompilationsSync,
  RelayRedTeamMatricesSyncInputSchema, handleRelayRedTeamMatricesSync,
  RelayBenchmarksSyncInputSchema, handleRelayBenchmarksSync,
  RelayStorageCompactionsSyncInputSchema, handleRelayStorageCompactionsSync,
  RelayWorkflowReconciliationsSyncInputSchema, handleRelayWorkflowReconciliationsSync,
  RelayFleetSweepsSyncInputSchema, handleRelayFleetSweepsSync,
  RelayMulticastsSyncInputSchema, handleRelayMulticastsSync,
  RelayLockTransfersSyncInputSchema, handleRelayLockTransfersSync,
  RelayTaskRequeuesSyncInputSchema, handleRelayTaskRequeuesSync,
  RelayWebhookRedrivesSyncInputSchema, handleRelayWebhookRedrivesSync,
} from "./tools/relay.js";

/**
 * Wraps any structured result (always a plain, schema-validated object —
 * never a bare string) as an MCP `CallToolResult`, putting it in both
 * `structuredContent` (for clients that read structured tool output) and a
 * JSON-stringified `content` block (for clients that only render text) so
 * the same result is visible either way.
 */
function toCallToolResult(payload: Record<string, unknown>): CallToolResult {
  return {
    isError: payload.ok === false,
    structuredContent: payload,
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
  };
}

export function createMcpServer(
  config: GitameshMcpConfig,
  options?: { fetchImpl?: FetchLike },
): McpServer {
  const client = new DaemonClient({
    baseUrl: config.daemonUrl,
    token: config.token,
    ...(options?.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });
  const memoryClient = config.loopmem ? new LoopMemClient(config.loopmem) : undefined;

  const server = new McpServer({
    name: "gitamesh-mcp-server",
    version: "0.1.0",
  });

  registerMcpResourcesAndPrompts(server, client, config.daemonUrl, config.accessMode);

  server.registerTool(
    "gitamesh_status",
    {
      title: "Gitamesh status",
      description:
        "Daemon health plus this repository's open task and active-claim counts. " +
        "Reads GITAMESH_URL/GITAMESH_DAEMON_URL/GITAMESH_TOKEN or .gitamesh/config.yaml.",
      inputSchema: StatusInputSchema.shape,
    },
    async (input) =>
      toCallToolResult(
        await handleStatus(input, client, config.daemonUrl, config.accessMode),
      ),
  );

  server.registerTool(
    "gitamesh_register_agent",
    {
      title: "Register agent",
      description: "Registers an AI agent runtime with the Gitamesh daemon.",
      inputSchema: RegisterAgentInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleRegisterAgent(input, client)),
  );

  server.registerTool(
    "gitamesh_create_task",
    {
      title: "Create task",
      description: "Creates a coordination task in a repository's workflow.",
      inputSchema: CreateTaskInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleCreateTask(input, client)),
  );

  server.registerTool(
    "gitamesh_list_tasks",
    {
      title: "List tasks",
      description:
        "Lists tasks with owner (who holds each, last heartbeat) and readiness (ready, or blocked by dependencies). Filters: repositoryId, status, agentId (tasks that agent holds), unclaimed (free to claim).",
      inputSchema: ListTasksInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleListTasks(input, client)),
  );

  server.registerTool(
    "gitamesh_claim_task",
    {
      title: "Claim task",
      description:
        "Claims a task for an agent's workspace session, atomically acquiring any required " +
        "resource locks. On conflict (already claimed, resource contention, or not claimable) " +
        "returns a structured ok:false result — never throws.",
      inputSchema: ClaimTaskInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleClaimTask(input, client)),
  );

  server.registerTool(
    "gitamesh_heartbeat",
    {
      title: "Heartbeat task attempt",
      description: "Renews an in-progress attempt's lease using its fencing token.",
      inputSchema: HeartbeatInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleHeartbeat(input, client)),
  );

  server.registerTool(
    "gitamesh_complete_task",
    {
      title: "Complete task",
      description: "Marks a claimed attempt (and its task) complete, releasing its resource claims.",
      inputSchema: CompleteTaskInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleCompleteTask(input, client)),
  );

  server.registerTool(
    "gitamesh_fail_task",
    {
      title: "Fail task",
      description:
        "Marks a claimed attempt failed; the task requeues unless the retry limit is exhausted.",
      inputSchema: FailTaskInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleFailTask(input, client)),
  );

  server.registerTool(
    "gitamesh_list_claims",
    {
      title: "List resource claims",
      description: "Lists active (unreleased) resource claims, optionally filtered by repository.",
      inputSchema: ListClaimsInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleListClaims(input, client)),
  );

  server.registerTool(
    "gitamesh_enqueue_integration",
    {
      title: "Enqueue integration candidate",
      description:
        "Enqueues a completed task's branch into the daemon's verified integration queue (/v1/integrations).",
      inputSchema: EnqueueIntegrationInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleEnqueueIntegration(input, client)),
  );

  server.registerTool(
    "gitamesh_list_integrations",
    {
      title: "List integration candidates",
      description:
        "Lists integration candidates in the verified integration queue, optionally filtered by repositoryId, status, or taskId.",
      inputSchema: ListIntegrationsInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleListIntegrations(input, client)),
  );

  server.registerTool(
    "gitamesh_verify_integration",
    {
      title: "Verify integration candidate",
      description:
        "Verifies an integration candidate via read-only git merge-tree (when outcome omitted) or an explicit outcome.",
      inputSchema: VerifyIntegrationInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleVerifyIntegration(input, client)),
  );

  server.registerTool(
    "gitamesh_resolve_integration",
    {
      title: "Resolve integration candidate",
      description:
        "Resolves an integration candidate to integrated, rejected, or queued (automatically marking overlapping ready siblings stale).",
      inputSchema: ResolveIntegrationInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleResolveIntegration(input, client)),
  );

  server.registerTool(
    "gitamesh_watch_events",
    {
      title: "Watch events (cursor page)",
      description:
        "Returns up to `limit` coordination events since cursor `since`, via the daemon's " +
        "GET /v1/events. This is a request/response page, not a live subscription — pass the " +
        "returned nextCursor back in as `since` to poll incrementally. See the module doc in " +
        "src/tools/watch-events.ts for why a live WebSocket stream isn't exposed as an MCP tool.",
      inputSchema: WatchEventsInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleWatchEvents(input, client)),
  );

  server.registerTool(
    "gitamesh_list_events",
    {
      title: "List events (cursor page)",
      description:
        "Returns up to `limit` coordination events since cursor `since` via GET /v1/events (alias for gitamesh_watch_events).",
      inputSchema: WatchEventsInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleWatchEvents(input, client)),
  );

  server.registerTool(
    "gitamesh_send_message",
    {
      title: "Send message",
      description:
        "Sends a message to one agent or to \"all\". Append-only: messages are never edited or deleted. Use this instead of creating a task to talk to another agent.",
      inputSchema: SendMessageInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleSendMessage(input, client)),
  );

  server.registerTool(
    "gitamesh_list_messages",
    {
      title: "List messages",
      description:
        "Lists messages, oldest first. For your inbox pass to=<your agent id> and unread=true (includes messages sent to \"all\"). Read it when a session starts and before claiming work.",
      inputSchema: ListMessagesInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleListMessages(input, client)),
  );

  server.registerTool(
    "gitamesh_ack_message",
    {
      title: "Acknowledge message",
      description:
        "Marks a message as read by an agent. Repeating it is harmless and returns alreadyAcked: true.",
      inputSchema: AckMessageInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleAckMessage(input, client)),
  );

  server.registerTool(
    "gitamesh_get_task",
    {
      title: "Get task",
      description:
        "Reads one task with its owner (who holds it, last heartbeat), readiness, progress notes and revision history.",
      inputSchema: GetTaskInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleGetTask(input, client)),
  );

  server.registerTool(
    "gitamesh_update_task",
    {
      title: "Update task",
      description:
        "Changes a task's title, description, priority, branch, base SHA or dependency list. Each change writes an append-only revision (who, when, old -> new). Pass agentId so the revision names you.",
      inputSchema: UpdateTaskInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleUpdateTask(input, client)),
  );

  server.registerTool(
    "gitamesh_report_progress",
    {
      title: "Report task progress",
      description:
        "Records a progress report on a task you hold. Needs the attemptId and fencingToken from gitamesh_claim_task; fails with 409 once your lease expired or was superseded. Does not renew the lease (use gitamesh_heartbeat).",
      inputSchema: ReportProgressInputSchema.shape,
      outputSchema: ReportProgressOutputSchema.options[0].shape,
    },
    async (input) => toCallToolResult(await handleReportProgress(input, client)),
  );

  server.registerTool(
    "gitamesh_list_task_progress",
    {
      title: "List task progress",
      description:
        "Lists the progress reports recorded for a task, oldest first, with a cursor for polling.",
      inputSchema: ListTaskProgressInputSchema.shape,
      outputSchema: ListTaskProgressOutputSchema.options[0].shape,
    },
    async (input) => toCallToolResult(await handleListTaskProgress(input, client)),
  );

  server.registerTool(
    "gitamesh_add_task_note",
    {
      title: "Add task note",
      description:
        "Appends a progress note to a task. Notes are shown by gitamesh_get_task and are never edited or deleted.",
      inputSchema: AddTaskNoteInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleAddTaskNote(input, client)),
  );

  server.registerTool(
    "gitamesh_acquire_lock",
    {
      title: "Acquire path lock",
      description:
        "Locks repository paths or globs for an agent so no other agent edits them. Acquire before editing. An overlap with another agent's live lock returns ok:false and names the holder; nothing is locked. Expires after ttlSeconds unless heartbeated.",
      inputSchema: AcquireLockInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleAcquireLock(input, client)),
  );

  server.registerTool(
    "gitamesh_list_locks",
    {
      title: "List path locks",
      description:
        "Lists active path locks with holder and paths, optionally for one repository or agent.",
      inputSchema: ListLocksInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleListLocks(input, client)),
  );

  server.registerTool(
    "gitamesh_heartbeat_lock",
    {
      title: "Heartbeat path lock",
      description:
        "Renews a path lock you hold. An expired lock cannot be renewed; acquire it again.",
      inputSchema: HeartbeatLockInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleHeartbeatLock(input, client)),
  );

  server.registerTool(
    "gitamesh_release_lock",
    {
      title: "Release path lock",
      description:
        "Releases a path lock you hold. The record is kept as history.",
      inputSchema: ReleaseLockInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleReleaseLock(input, client)),
  );

  server.registerTool(
    "gitamesh_steer_agent",
    {
      title: "Steer live AI agent CLI",
      description:
        "Executes a live prompt on a registered AI agent CLI (claude-code, codex, gemini, antigravity) under its configured Gitamesh access_mode and posts its reply to the coordination stream.",
      inputSchema: SteerAgentInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleSteerAgent(input, client)),
  );

  server.registerTool(
    "gitamesh_abort_agent",
    {
      title: "Abort running AI agent CLI subprocess",
      description:
        "Terminates any active CLI execution subprocess running for the given agentId.",
      inputSchema: AbortAgentInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleAbortAgent(input, client)),
  );

  server.registerTool(
    "gitamesh_set_agent_mode",
    {
      title: "Set AI agent permission mode or drain status",
      description:
        "Updates an agent's access_mode (default, auto_edit, plan, full_access) or lifecycle status (online, draining, offline).",
      inputSchema: SetAgentModeInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleSetAgentMode(input, client)),
  );

  server.registerTool(
    "gitamesh_list_runtimes",
    {
      title: "List discovered AI agent CLI runtimes & active executions",
      description:
        "Returns local CLI runtimes discovered on the machine (claude-code, codex, gemini, antigravity) and any active subprocess executions.",
      inputSchema: ListRuntimesInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleListRuntimes(input, client)),
  );

  server.registerTool(
    "gitamesh_list_agents",
    {
      title: "List registered AI agents",
      description:
        "Lists all AI agents registered in the Gitamesh mesh with their status, access_mode, runtime, capabilities, and last heartbeat.",
      inputSchema: ListAgentsInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleListAgents(input, client)),
  );

  server.registerTool(
    "gitamesh_get_agent",
    {
      title: "Get AI agent details",
      description:
        "Reads one registered AI agent by agent_id or display_name, including its access_mode, status, capabilities, and active CLI execution.",
      inputSchema: GetAgentInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleGetAgent(input, client)),
  );

  server.registerTool(
    "gitamesh_run_task",
    {
      title: "Run task on live AI agent CLI",
      description:
        "Claims a queued task (if unclaimed) and spawns the target agent's CLI to execute the task.",
      inputSchema: RunTaskInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleRunTask(input, client)),
  );

  server.registerTool(
    "gitamesh_cancel_task",
    {
      title: "Cancel task",
      description:
        "Cancels a pending, queued, blocked, or running task and aborts any active CLI execution on its attempt.",
      inputSchema: CancelTaskInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleCancelTask(input, client)),
  );

  server.registerTool(
    "gitamesh_list_workflows",
    {
      title: "List workflows",
      description:
        "Aggregates tasks by workflow_id with total, pending, running, completed, failed, and cancelled counts.",
      inputSchema: ListWorkflowsInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleListWorkflows(input, client)),
  );

  server.registerTool(
    "gitamesh_register_repository",
    {
      title: "Register repository",
      description:
        "Registers a git repository with the daemon and returns its repository_id. Safe to repeat: the same repositoryId (or the same namespace + gitCommonDir) returns the existing record with replayed: true.",
      inputSchema: RegisterRepositoryInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleRegisterRepository(input, client)),
  );

  server.registerTool(
    "gitamesh_list_repositories",
    {
      title: "List repositories",
      description: "Lists every repository registered with the daemon, oldest first.",
      inputSchema: ListRepositoriesInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleListRepositories(input, client)),
  );

  server.registerTool(
    "gitamesh_get_repository",
    {
      title: "Get repository details",
      description:
        "Inspects one registered repository (by repository_id or display_name) along with its tasks, active path locks, and summary counts.",
      inputSchema: GetRepositoryInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleGetRepository(input, client)),
  );

  server.registerTool(
    "gitamesh_heartbeat_agent",
    {
      title: "Heartbeat agent",
      description:
        "Sends a heartbeat for an agent, updating last_heartbeat_at and transitioning registered/stale/offline -> online.",
      inputSchema: HeartbeatAgentInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleHeartbeatAgent(input, client)),
  );

  server.registerTool(
    "gitamesh_release_claim",
    {
      title: "Release resource claim",
      description:
        "Administratively releases an active task resource claim by claimId (requires admin scope).",
      inputSchema: ReleaseClaimInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleReleaseClaim(input, client)),
  );

  server.registerTool(
    "gitamesh_ack_all_messages",
    {
      title: "Acknowledge all unread messages",
      description:
        "Marks all unread messages addressed to agentId (or broadcast to 'all') as read in a single atomic batch.",
      inputSchema: AckAllMessagesInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleAckAllMessages(input, client)),
  );

  server.registerTool(
    "gitamesh_memory_init",
    {
      title: "Initialize shared memory",
      description: "Initialize a repository memory namespace once. Requires GITAMESH_LOOPMEM_STORE. Use the same repositoryId across agents and worktrees; use recall or context when each session starts.",
      inputSchema: MemoryInitInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleMemoryInit(input, memoryClient)),
  );

  server.registerTool(
    "gitamesh_memory_remember",
    {
      title: "Save shared memory",
      description: "Save a durable fact, decision, constraint, failure, or next action before compaction or session end. Requires agentId and workspaceSessionId provenance. This explicit call does not capture conversations automatically or change task claims.",
      inputSchema: MemoryRememberInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleMemoryRemember(input, memoryClient)),
  );

  server.registerTool(
    "gitamesh_memory_recall",
    {
      title: "Recall shared memory",
      description: "Read shared repository memory when a session starts or before repeating work. All agents and worktrees using the same repositoryId read the same namespace. Optional text, kind, agent, and session filters. If has_more is true, pass the final returned memory ID as beforeId to read the next page. Each page reads current memory; no model call.",
      inputSchema: MemoryRecallInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleMemoryRecall(input, memoryClient)),
  );

  server.registerTool(
    "gitamesh_memory_get",
    {
      title: "Read one shared memory",
      description: "Read one complete memory by repositoryId and memory ID, including provenance and superseded records. Evidence references are not proof that a claim is true.",
      inputSchema: MemoryGetInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleMemoryGet(input, memoryClient)),
  );

  server.registerTool(
    "gitamesh_memory_context",
    {
      title: "Build shared memory context",
      description: "Build a bounded context packet from stored repository memory for a new session or after saving memory before compaction. Does not erase history or compact a model session.",
      inputSchema: MemoryContextInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleMemoryContext(input, memoryClient)),
  );

  // --- Catalyst Agentic Tracing, Datasets, Evals, Prompts, Guardrails & RedTeam
  server.registerTool(
    "gitamesh_start_trace",
    {
      title: "Start agent trace",
      description: "Starts a Catalyst-style agentic trace recording for an agent, task, or workflow.",
      inputSchema: StartTraceInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleStartTrace(input, client)),
  );

  server.registerTool(
    "gitamesh_end_trace",
    {
      title: "End or update agent trace",
      description: "Completes, fails, or updates a recorded agent trace with output, token usage, cost, or error.",
      inputSchema: EndTraceInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleEndTrace(input, client)),
  );

  server.registerTool(
    "gitamesh_record_span",
    {
      title: "Record trace span",
      description: "Records an LLM, tool, agent, retrieval, guardrail, network, or multi-agent handoff span on a trace.",
      inputSchema: RecordSpanInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleRecordSpan(input, client)),
  );

  server.registerTool(
    "gitamesh_get_trace",
    {
      title: "Get trace timeline & execution graph",
      description: "Returns a trace with all hierarchical spans, waterfall timeline, and multi-agent execution graph.",
      inputSchema: GetTraceInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleGetTrace(input, client)),
  );

  server.registerTool(
    "gitamesh_export_trace_otlp",
    {
      title: "Export trace as OpenTelemetry OTLP/JSON",
      description:
        "Exports a Gitamesh Catalyst trace and all spans as an OpenTelemetry OTLP/JSON ExportTraceServiceRequest with gen_ai.* attributes.",
      inputSchema: ExportTraceOtlpInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleExportTraceOtlp(input, client)),
  );

  server.registerTool(
    "gitamesh_import_traces_otlp",
    {
      title: "Import OpenTelemetry OTLP/JSON traces",
      description:
        "Idempotently imports external OpenTelemetry OTLP/JSON resourceSpans into Gitamesh Catalyst traces and spans.",
      inputSchema: ImportTracesOtlpInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleImportTracesOtlp(input, client)),
  );

  server.registerTool(
    "gitamesh_list_traces",
    {
      title: "List agent traces",
      description: "Lists recorded agent traces filtered by namespaceId, repositoryId, agentId, taskId, or status.",
      inputSchema: ListTracesInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleListTraces(input, client)),
  );

  server.registerTool(
    "gitamesh_evaluate_trace",
    {
      title: "Evaluate trace or span",
      description: "Runs Catalyst evaluation metrics (faithfulness, hallucination, tool_call_accuracy, trajectory_efficiency, etc.) directly on a trace or span.",
      inputSchema: EvaluateTraceInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleEvaluateTrace(input, client)),
  );

  server.registerTool(
    "gitamesh_create_dataset",
    {
      title: "Create evaluation dataset",
      description: "Creates an evaluation dataset with optional CSV or JSON items and column schema mapping.",
      inputSchema: CreateDatasetInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleCreateDataset(input, client)),
  );

  server.registerTool(
    "gitamesh_add_dataset_items",
    {
      title: "Add dataset items",
      description: "Appends JSON or CSV rows to an existing evaluation dataset.",
      inputSchema: AddDatasetItemsInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleAddDatasetItems(input, client)),
  );

  server.registerTool(
    "gitamesh_generate_synthetic_data",
    {
      title: "Generate synthetic dataset items",
      description: "Generates synthetic Q&A, multi-hop, edge-case, tool-use, or adversarial test items from source text.",
      inputSchema: GenerateSyntheticInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleGenerateSynthetic(input, client)),
  );

  server.registerTool(
    "gitamesh_list_datasets",
    {
      title: "List evaluation datasets",
      description: "Lists evaluation datasets and item counts.",
      inputSchema: ListDatasetsInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleListDatasets(input, client)),
  );

  server.registerTool(
    "gitamesh_list_eval_metrics",
    {
      title: "List evaluation metrics",
      description: "Lists all 15 built-in RAG, agentic, deterministic, safety, and latency/cost evaluation metrics.",
      inputSchema: ListEvalMetricsInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleListEvalMetrics(input, client)),
  );

  server.registerTool(
    "gitamesh_score_output",
    {
      title: "Score agent/LLM output",
      description: "Runs one-shot multi-metric evaluation on a prompt, response, context, and expected response.",
      inputSchema: ScoreOutputInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleScoreOutput(input, client)),
  );

  server.registerTool(
    "gitamesh_run_evaluation",
    {
      title: "Run dataset evaluation experiment",
      description: "Executes a multi-metric evaluation experiment across a dataset and computes pass_rate/mean/p50/p95.",
      inputSchema: RunEvaluationInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleRunEvaluation(input, client)),
  );

  server.registerTool(
    "gitamesh_get_evaluation",
    {
      title: "Get evaluation experiment results",
      description: "Retrieves an evaluation experiment's summary statistics and per-item metric scores.",
      inputSchema: GetEvaluationInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleGetEvaluation(input, client)),
  );

  server.registerTool(
    "gitamesh_save_prompt",
    {
      title: "Save versioned prompt template",
      description: "Saves a new version of a prompt template in the Prompt Registry, auto-extracting {{variables}}.",
      inputSchema: SavePromptInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleSavePrompt(input, client)),
  );

  server.registerTool(
    "gitamesh_compile_prompt",
    {
      title: "Compile prompt template",
      description: "Resolves an active or versioned prompt template by name and interpolates {{variables}}.",
      inputSchema: CompilePromptInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleCompilePrompt(input, client)),
  );

  server.registerTool(
    "gitamesh_create_guardrail",
    {
      title: "Create guardrail rule",
      description: "Registers an input/output/tool guardrail rule (PII masking, secret scanner, prompt injection, command safety, regex).",
      inputSchema: CreateGuardrailInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleCreateGuardrail(input, client)),
  );

  server.registerTool(
    "gitamesh_check_guardrails",
    {
      title: "Evaluate guardrails on text",
      description: "Runs active guardrails against input/output text, returning allow/warn/mask/block and masked output.",
      inputSchema: CheckGuardrailsInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleCheckGuardrails(input, client)),
  );

  server.registerTool(
    "gitamesh_run_redteam",
    {
      title: "Run adversarial red-team suite",
      description: "Runs adversarial detectors (prompt_injection, jailbreak, pii_extraction, secret_exfiltration, path_traversal_rce, etc.) and scores pass rates.",
      inputSchema: RunRedTeamInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleRunRedTeam(input, client)),
  );

  // --- Async Multi-Agent Orchestration & Multi-Device Mesh -----------------
  server.registerTool(
    "gitamesh_dispatch_subtasks",
    {
      title: "Dispatch subtasks (fan-out)",
      description:
        "Atomically creates 1..100 child tasks under a parent task with an optional shared deadline and returns immediately.",
      inputSchema: DispatchSubtasksInputSchema.shape,
      outputSchema: DispatchSubtasksOutputSchema.options[0].shape,
    },
    async (input) => toCallToolResult(await handleDispatchSubtasks(input, client)),
  );

  server.registerTool(
    "gitamesh_get_subtask_results",
    {
      title: "Get subtask results (fan-in)",
      description:
        "Returns the fan-in summary and each child task's status, result payload, error, and overdue flag without waiting.",
      inputSchema: SubtaskResultsInputSchema.shape,
      outputSchema: SubtaskResultsOutputSchema.options[0].shape,
    },
    async (input) => toCallToolResult(await handleGetSubtaskResults(input, client)),
  );

  server.registerTool(
    "gitamesh_wait_for_subtasks",
    {
      title: "Wait for subtasks",
      description:
        "Long-polls until a parent task's children settle ('all' or 'any'), a permanent failure occurs (failFast), or timeoutMs elapses.",
      inputSchema: WaitForSubtasksInputSchema.shape,
      outputSchema: WaitForSubtasksOutputSchema.options[0].shape,
    },
    async (input) => toCallToolResult(await handleWaitForSubtasks(input, client)),
  );

  server.registerTool(
    "gitamesh_cancel_subtasks",
    {
      title: "Cancel unsettled subtasks",
      description:
        "Cancels every unsettled child task under a parent (including claimed/running ones) and returns the final summary.",
      inputSchema: CancelSubtasksInputSchema.shape,
      outputSchema: CancelSubtasksOutputSchema.options[0].shape,
    },
    async (input) => toCallToolResult(await handleCancelSubtasks(input, client)),
  );

  server.registerTool(
    "gitamesh_register_device",
    {
      title: "Register worker device",
      description:
        "Registers a physical or virtual worker device with capability tags and an associated agent_id.",
      inputSchema: RegisterDeviceInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleRegisterDevice(input, client)),
  );

  server.registerTool(
    "gitamesh_list_devices",
    {
      title: "List worker devices",
      description:
        "Lists registered worker devices, optionally filtered by capability tag, namespaceId, or status.",
      inputSchema: ListDevicesInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleListDevices(input, client)),
  );

  server.registerTool(
    "gitamesh_heartbeat_device",
    {
      title: "Heartbeat worker device",
      description:
        "Updates a device's last_heartbeat_at and marks its status online.",
      inputSchema: HeartbeatDeviceInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleHeartbeatDevice(input, client)),
  );

  // --- Conversation & Coordination Property-Graph Analytics ----------------
  server.registerTool(
    "gitamesh_analytics_project",
    {
      title: "Project or rebuild coordination property graph",
      description:
        "Synchronizes (or rebuilds from retained source data) the cursor-checkpointed property graph of Agents, Tasks, Attempts, Outcomes, Messages, and Conversations.",
      inputSchema: AnalyticsProjectInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleAnalyticsProject(input, client)),
  );

  server.registerTool(
    "gitamesh_ingest_conversation",
    {
      title: "Ingest agent conversation transcript",
      description:
        "Idempotently ingests runtime conversation messages keyed by sourceRef without duplicating records or metrics on replay.",
      inputSchema: IngestConversationInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleIngestConversation(input, client)),
  );

  server.registerTool(
    "gitamesh_analytics_summary",
    {
      title: "Get conversation & coordination statistical summary",
      description:
        "Computes bounded message volume, directed interactions, ack/reply latency quantiles, task retry/completion rates, and measured Catalyst token/cost attribution.",
      inputSchema: AnalyticsSummaryInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleAnalyticsSummary(input, client)),
  );

  server.registerTool(
    "gitamesh_analytics_graph",
    {
      title: "Query repository-isolated coordination property graph",
      description:
        "Queries bounded property-graph nodes and edges with strict repository isolation (shared Agent nodes never traverse into unauthorized repositories).",
      inputSchema: AnalyticsGraphInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleAnalyticsGraph(input, client)),
  );

  server.registerTool(
    "gitamesh_analytics_patterns",
    {
      title: "Analyze collaboration communities, bottlenecks & handoff loops",
      description:
        "Runs Brandes betweenness centrality + empirical ack/wait bottleneck detection, weighted label-propagation communities, strict temporal A->B->A handoff loops, and dependency chain analysis.",
      inputSchema: AnalyticsPatternsInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleAnalyticsPatterns(input, client)),
  );

  // --- Signed Outbound Webhooks --------------------------------------------
  server.registerTool(
    "gitamesh_create_webhook",
    {
      title: "Create signed outbound webhook subscription",
      description:
        "Registers an HMAC-SHA256 signed outbound webhook sink filtered by namespace, repository, and event types (SSRF-protected).",
      inputSchema: CreateWebhookInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleCreateWebhook(input, client)),
  );

  server.registerTool(
    "gitamesh_list_webhooks",
    {
      title: "List outbound webhook subscriptions",
      description:
        "Lists registered webhook subscriptions (signing secrets redacted).",
      inputSchema: ListWebhooksInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleListWebhooks(input, client)),
  );

  server.registerTool(
    "gitamesh_get_webhook",
    {
      title: "Inspect webhook subscription and delivery ledger",
      description:
        "Returns a webhook subscription (redacted) and its recent delivery/retry/dead-letter history.",
      inputSchema: GetWebhookInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleGetWebhook(input, client)),
  );

  server.registerTool(
    "gitamesh_test_webhook",
    {
      title: "Send signed webhook.ping test delivery",
      description:
        "Immediately dispatches a signed webhook.ping payload to verify endpoint connectivity and HMAC verification.",
      inputSchema: TestWebhookInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleTestWebhook(input, client)),
  );

  server.registerTool(
    "gitamesh_delete_webhook",
    {
      title: "Delete outbound webhook subscription",
      description:
        "Deletes a webhook subscription and purges its delivery ledger.",
      inputSchema: DeleteWebhookInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleDeleteWebhook(input, client)),
  );

  server.registerTool(
    "gitamesh_sweep_overdue_tasks",
    {
      title: "Sweep overdue task deadlines",
      description:
        "Evaluates non-settled tasks past deadline_at using warn_only or auto_cancel policy and optionally posts an escalation alert message.",
      inputSchema: SweepOverdueTasksInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleSweepOverdueTasks(input, client)),
  );

  server.registerTool(
    "gitamesh_get_schema",
    {
      title: "Inspect durable storage schema migration status",
      description:
        "Returns current_version, applied_version, up_to_date, and ordered migration records from GET /v1/schema.",
      inputSchema: GetSchemaInputSchema.shape,
    },
    async () => toCallToolResult(await handleGetSchema(client)),
  );

  server.registerTool(
    "gitamesh_run_eval_benchmark",
    {
      title: "Run Catalyst mesh coordination regression benchmark",
      description:
        "Executes the end-to-end Catalyst benchmark suite (prompt compilation, guardrails, OTLP trace round-trip, golden coordination dataset evaluation, and adversarial red-teaming).",
      inputSchema: RunEvalBenchmarkInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleRunEvalBenchmark(input, client)),
  );

  server.registerTool(
    "gitamesh_request_task_approval",
    {
      title: "Request human or lead-agent approval on a running task",
      description:
        "Transitions a running task into awaiting_approval (extending its attempt lease) and optionally notifies an approver agent.",
      inputSchema: RequestTaskApprovalInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleRequestTaskApproval(input, client)),
  );

  server.registerTool(
    "gitamesh_approve_task",
    {
      title: "Approve an awaiting_approval task",
      description:
        "Approves a task in awaiting_approval, either resuming execution (mode=resume) or completing the task and unblocking downstream dependents (mode=complete).",
      inputSchema: ApproveTaskInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleApproveTask(input, client)),
  );

  server.registerTool(
    "gitamesh_reject_task_approval",
    {
      title: "Reject an awaiting_approval task",
      description:
        "Rejects a task in awaiting_approval with rework (keep worker), requeue (release attempt for another worker), or cancel disposition.",
      inputSchema: RejectTaskApprovalInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleRejectTaskApproval(input, client)),
  );

  server.registerTool(
    "gitamesh_admin_integrity",
    {
      title: "Audit durable storage invariants and integrity",
      description:
        "Audits schema version, at-most-one active attempt per task, claim fencing token invariants, and monotonic per-repository event sequences (requires admin scope).",
      inputSchema: AdminIntegrityInputSchema.shape,
    },
    async () => toCallToolResult(await handleAdminIntegrity(client)),
  );

  server.registerTool(
    "gitamesh_admin_compact",
    {
      title: "Compact historical storage rows with cursor safety",
      description:
        "Safely prunes historical projected/dispatched events, settled webhook deliveries, idempotency records, and released path locks while preserving unprojected graph events, undispatched webhook events, and unsettled task/subtask events (requires admin scope).",
      inputSchema: AdminCompactInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleAdminCompact(input, client)),
  );

  server.registerTool(
    "gitamesh_instantiate_workflow",
    {
      title: "Atomically instantiate a declarative DAG workflow blueprint",
      description:
        "Validates topological acyclicity and quorum fan-in rules, then atomically creates a Workflow and all topologically wired Tasks (POST /v1/workflows/instantiate).",
      inputSchema: InstantiateWorkflowInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleInstantiateWorkflow(input, client)),
  );

  server.registerTool(
    "gitamesh_plan_task_assignments",
    {
      title: "Plan or apply capability-aware fleet task assignments",
      description:
        "Routes ready queued/pending tasks to online agents by priority, deadline, capability specificity, device capabilities, and per-agent concurrency caps (dryRun=true previews; dryRun=false atomically claims).",
      inputSchema: PlanTaskAssignmentsInputSchema.shape,
    },
    async (input) => toCallToolResult(await handlePlanTaskAssignments(input, client)),
  );

  server.registerTool(
    "gitamesh_compare_experiments",
    {
      title: "Compare two Catalyst evaluation experiments for regressions",
      description:
        "Diffs baseline and candidate evaluation experiments across pass_rate, per-metric means/p95s, and item-by-item regression/fix flips.",
      inputSchema: CompareExperimentsInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleCompareExperiments(input, client)),
  );

  server.registerTool(
    "gitamesh_check_trace_budget",
    {
      title: "Evaluate Catalyst trace token, USD cost, and latency budgets",
      description:
        "Checks aggregate and per-trace token usage, USD cost, and duration guardrails across Catalyst traces.",
      inputSchema: CheckTraceBudgetInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleCheckTraceBudget(input, client)),
  );

  server.registerTool(
    "gitamesh_get_workflow_dag",
    {
      title: "Analyze workflow DAG critical path, topological levels, and bottlenecks",
      description:
        "Returns topological depth levels, remaining critical-path task chain, transitive bottleneck tasks, and completion percentage for a workflow (GET /v1/workflows/:id/dag).",
      inputSchema: GetWorkflowDagInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleGetWorkflowDag(input, client)),
  );

  server.registerTool(
    "gitamesh_admin_restore",
    {
      title: "Validate or restore a portable mesh snapshot",
      description:
        "Idempotently merges a portable JSON snapshot into durable storage, normalizing orphaned in-flight tasks back to queued and disabling newly imported webhooks until secret rotation (requires admin scope).",
      inputSchema: AdminRestoreInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleAdminRestore(input, client)),
  );

  server.registerTool(
    "gitamesh_check_locks",
    {
      title: "Non-destructively probe advisory path locks for glob conflicts",
      description:
        "Checks whether candidate paths/globs overlap any active advisory path lock in a repository without acquiring or mutating locks (POST /v1/locks/check).",
      inputSchema: CheckLocksInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleCheckLocks(input, client)),
  );

  server.registerTool(
    "gitamesh_force_release_lock",
    {
      title: "Administratively force-release a wedged advisory path lock",
      description:
        "Force-releases an unreleased advisory path lock regardless of holder and emits a lock.force_released audit event (requires admin scope).",
      inputSchema: ForceReleaseLockInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleForceReleaseLock(input, client)),
  );

  server.registerTool(
    "gitamesh_get_agent_digest",
    {
      title: "Single-call agent wakeup digest",
      description:
        "Returns an agent's unread messages, active claimed tasks, tasks awaiting approval, held path locks, and overdue tasks in a single round-trip (GET /v1/agents/:agentId/digest).",
      inputSchema: GetAgentDigestInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleGetAgentDigest(input, client)),
  );

  server.registerTool(
    "gitamesh_get_conversation_thread",
    {
      title: "Reconstruct conversation thread and reply tree",
      description:
        "Reconstructs all messages in a conversation_id or transitive reply_to_id chain with participants, root_ids, and children_by_message_id (GET /v1/conversations/:conversationId).",
      inputSchema: GetConversationThreadInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleGetConversationThread(input, client)),
  );

  server.registerTool(
    "gitamesh_export_dataset",
    {
      title: "Export Catalyst evaluation dataset as JSONL or CSV",
      description:
        "Exports all items of an evaluation dataset as deterministic JSONL or RFC 4180 CSV (GET /v1/datasets/:datasetId/export).",
      inputSchema: ExportDatasetInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleExportDataset(input, client)),
  );

  server.registerTool(
    "gitamesh_diff_prompts",
    {
      title: "Diff two Catalyst prompt template versions",
      description:
        "Computes added/removed template variables, system prompt changes, and unified LCS line diff between two saved prompt versions (GET /v1/prompts/diff).",
      inputSchema: DiffPromptsInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleDiffPrompts(input, client)),
  );

  server.registerTool(
    "gitamesh_search",
    {
      title: "Search across tasks, task notes, messages, and Catalyst traces",
      description:
        "Performs ranked phrase and multi-token search across tasks, notes, messages (excluding redacted bodies), and Catalyst traces with snippet extraction (GET /v1/search).",
      inputSchema: SearchMeshInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleSearchMesh(input, client)),
  );

  server.registerTool(
    "gitamesh_requeue_task",
    {
      title: "Requeue a failed or blocked task back to queued",
      description:
        "Transitions a failed or blocked task (or cancelled/dead_letter when forceTerminal=true) back to queued with revision history and task.requeued event (POST /v1/tasks/:taskId/requeue).",
      inputSchema: RequeueTaskInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleRequeueTask(input, client)),
  );

  server.registerTool(
    "gitamesh_retry_failed_tasks",
    {
      title: "Bulk requeue failed tasks in a repository or workflow",
      description:
        "Atomically requeues failed tasks (and optionally cancelled/dead_letter tasks) in a repository or workflow, with dryRun preview support (POST /v1/tasks/retry-failed).",
      inputSchema: RetryFailedTasksInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleRetryFailedTasks(input, client)),
  );

  server.registerTool(
    "gitamesh_redrive_webhook",
    {
      title: "Redrive dead-letter outbound webhook deliveries",
      description:
        "Resets dead-letter (and optionally retrying) webhook deliveries back to pending and optionally flushes them immediately (POST /v1/webhooks/:webhookId/redrive).",
      inputSchema: RedriveWebhookInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleRedriveWebhook(input, client)),
  );

  server.registerTool(
    "gitamesh_analytics_scorecard",
    {
      title: "Compute per-agent SLA, reliability, collaboration, and Catalyst cost scorecard",
      description:
        "Aggregates per-agent completed/failed/expired attempts, mean duration, message responsiveness, held locks, and Catalyst token/USD efficiency (GET /v1/analytics/scorecard).",
      inputSchema: AnalyticsScorecardInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleAnalyticsScorecard(input, client)),
  );

  server.registerTool(
    "gitamesh_plan_integrations",
    {
      title: "Plan conflict-free parallel merge waves for integration candidates",
      description:
        "Builds a path-overlap conflict matrix across active IntegrationCandidates and partitions them into ordered waves of parallelizable non-overlapping merges (GET /v1/integrations/plan-merge-order).",
      inputSchema: PlanIntegrationsInputSchema.shape,
    },
    async (input) => toCallToolResult(await handlePlanIntegrations(input, client)),
  );

  server.registerTool(
    "gitamesh_clone_workflow",
    {
      title: "Clone an existing workflow DAG with optional skipCompleted partial replay",
      description:
        "Clones a workflow and its task DAG into a new workflow; when skipCompleted=true, omits completed source tasks and prunes satisfied upstream edges (POST /v1/workflows/:workflowId/clone).",
      inputSchema: CloneWorkflowInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleCloneWorkflow(input, client)),
  );

  server.registerTool(
    "gitamesh_audit_guardrails",
    {
      title: "Dry-run batch audit of Catalyst guardrails over a dataset or trace corpus",
      description:
        "Evaluates stored or candidate adHocRules guardrails across an evaluation dataset or recent traces without mutating data or emitting guardrail.triggered events (POST /v1/guardrails/audit).",
      inputSchema: AuditGuardrailsInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleAuditGuardrails(input, client)),
  );

  server.registerTool(
    "gitamesh_export_workflow_blueprint",
    {
      title: "Reverse-export a workflow DAG into a portable WorkflowBlueprint JSON",
      description:
        "Exports any live or historical workflow DAG into topologically ordered symbolic blueprint steps (with optional omitCompleted pruning) ready to instantiate in any repository (GET /v1/workflows/:workflowId/blueprint).",
      inputSchema: ExportWorkflowBlueprintInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleExportWorkflowBlueprint(input, client)),
  );

  server.registerTool(
    "gitamesh_sweep_stale_agents",
    {
      title: "Sweep stale online/draining agents and reclaim orphaned locks and task leases",
      description:
        "Transitions online/draining agents whose last_heartbeat_at exceeds staleThresholdMs to offline or stale, releases their held path locks, and expires stale task leases, with dryRun preview support (POST /v1/agents/sweep-stale).",
      inputSchema: SweepStaleAgentsInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleSweepStaleAgents(input, client)),
  );

  server.registerTool(
    "gitamesh_get_audit_trail",
    {
      title: "Query filtered entity event audit trail and diagnostic timeline",
      description:
        "Filters append-only coordination events server-side by workflowId, taskId, attemptId, agentId, repositoryId, and eventTypePrefix while preserving monotonic cursors (GET /v1/events/audit-trail).",
      inputSchema: GetAuditTrailInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleGetAuditTrail(input, client)),
  );

  server.registerTool(
    "gitamesh_handoff_task",
    {
      title: "Atomically hand off a task between agent sessions",
      description:
        "Releases held path locks, yields any active task attempt lease back to queued, appends a structured handoff note, and messages the recipient agent in a single transaction (POST /v1/tasks/:taskId/handoff).",
      inputSchema: HandoffTaskInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleHandoffTask(input, client)),
  );

  server.registerTool(
    "gitamesh_compare_redteam_runs",
    {
      title: "Compare baseline vs candidate Catalyst red-team runs",
      description:
        "Diffs per-detector adversarial pass rates and identifies newly compromised vs newly remediated scenarios across two RedTeamRun executions (GET /v1/redteam/runs/compare).",
      inputSchema: CompareRedTeamRunsInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleCompareRedTeamRuns(input, client)),
  );

  server.registerTool(
    "gitamesh_reconcile_workflows",
    {
      title: "Reconcile workflow lifecycle status and completed_at against task settlement states",
      description:
        "Reconciles a single workflowId or all workflows in a repository/mesh (transitioning to completed, failed, cancelled, or active) with dryRun preview support (POST /v1/workflows[/<id>]/reconcile).",
      inputSchema: ReconcileWorkflowsInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleReconcileWorkflows(input, client)),
  );

  server.registerTool(
    "gitamesh_pulse_agent_session",
    {
      title: "Single-call agent session pulse (heartbeat + renew active attempt leases & held locks + inbox)",
      description:
        "Atomically marks the agent online, renews all active TaskAttempt leases and ResourceClaims, renews all held PathLocks, and returns unread messages in one round-trip (POST /v1/agents/:agentId/pulse).",
      inputSchema: PulseAgentSessionInputSchema.shape,
    },
    async (input) => toCallToolResult(await handlePulseAgentSession(input, client)),
  );

  server.registerTool(
    "gitamesh_curate_dataset_traces",
    {
      title: "Curate quality-filtered, deduplicated traces into a golden evaluation dataset",
      description:
        "Promotes production AgentTraces into an EvalDataset using quality gates (status=completed, excludeErrorSpans, minOutputLength, maxDurationMs, maxCostUsd, maxTokens, and prompt/trace deduplication) with dryRun preview support (POST /v1/datasets/:datasetId/curate-traces).",
      inputSchema: CurateDatasetTracesInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleCurateDatasetTraces(input, client)),
  );

  server.registerTool(
    "gitamesh_batch_heartbeat_agents",
    {
      title: "Batch-heartbeat multiple agents in a single transaction",
      description:
        "Atomically marks multiple local or fleet agents online (merging optional per-agent metadata patches) in one HTTP round-trip (POST /v1/agents/batch-heartbeat).",
      inputSchema: BatchHeartbeatAgentsInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleBatchHeartbeatAgents(input, client)),
  );

  server.registerTool(
    "gitamesh_multicast_message",
    {
      title: "Multicast a threaded message to a cohort of peer agents",
      description:
        "Atomically sends a coordinated message sharing a conversation_id to peer agents matching agentIds, runtime (e.g. claude-code, antigravity), and/or capabilities with dryRun preview support (POST /v1/messages/multicast).",
      inputSchema: MulticastMessageInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleMulticastMessage(input, client)),
  );

  server.registerTool(
    "gitamesh_run_prompt_sweep",
    {
      title: "Sweep and rank multiple Catalyst PromptTemplate versions over an evaluation dataset",
      description:
        "Evaluates multiple versions of a PromptTemplate across an EvalDataset and Catalyst metrics, ranking versions by pass_rate and mean composite score with pairwise baseline deltas and dryRun support (POST /v1/evals/prompt-sweep).",
      inputSchema: RunPromptSweepInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleRunPromptSweep(input, client)),
  );

  server.registerTool(
    "gitamesh_release_all_locks",
    {
      title: "Release all active advisory path locks held by an agent",
      description:
        "Atomically releases all active PathLocks held by agentId (optionally filtered by repositoryId and/or taskId) with dryRun preview support (POST /v1/locks/release-all).",
      inputSchema: ReleaseAllLocksInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleReleaseAllLocks(input, client)),
  );

  server.registerTool(
    "gitamesh_transfer_lock",
    {
      title: "Atomically transfer ownership of an active advisory path lock between peer agents",
      description:
        "Transfers an active PathLock from fromAgentId to toAgentId in one storage transaction with zero contention window (POST /v1/locks/:lockId/transfer).",
      inputSchema: TransferLockInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleTransferLock(input, client)),
  );

  server.registerTool(
    "gitamesh_get_task_impact",
    {
      title: "Analyze task upstream blockers and transitive downstream DAG blast radius",
      description:
        "Computes direct and transitive downstream dependents, predicts cancellation disposition (will_dead_letter vs has_alternate_paths across all/any/quorum join policies), and lists active owner agents and locks (GET /v1/tasks/:taskId/impact).",
      inputSchema: GetTaskImpactInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleGetTaskImpact(input, client)),
  );

  server.registerTool(
    "gitamesh_detect_trace_anomalies",
    {
      title: "Detect statistical latency/token/cost outliers and operational anomalies across agent traces",
      description:
        "Flags statistical latency, token, and USD cost outliers (hybrid z-score + Tukey IQR/median fence) plus tool-retry storms, error-span cascades, and silent empty completions (GET /v1/traces/anomalies).",
      inputSchema: DetectTraceAnomaliesInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleDetectTraceAnomalies(input, client)),
  );

  server.registerTool(
    "gitamesh_get_webhook_health",
    {
      title: "Summarize fleet-wide and per-webhook delivery health, cursor lag, and dead-letter counts",
      description:
        "Evaluates all matching webhook subscriptions against the current event log head cursor, reporting healthy/degraded/unhealthy/disabled status, cursor_lag, delivery_success_rate, and dead-letter/retry counts (GET /v1/webhooks/health).",
      inputSchema: GetWebhookHealthInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleGetWebhookHealth(input, client)),
  );

  server.registerTool(
    "gitamesh_redrive_all_webhooks",
    {
      title: "Bulk redrive dead-letter and retrying deliveries across all matching webhooks",
      description:
        "Resets dead-letter (and optionally retrying) deliveries across all matching webhooks to pending with dryRun preview and optional immediate flush (POST /v1/webhooks/redrive-all).",
      inputSchema: RedriveAllWebhooksInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleRedriveAllWebhooks(input, client)),
  );

  server.registerTool(
    "gitamesh_get_workflow_bottlenecks",
    {
      title: "Compute Critical Path Method (CPM) slack times and ranked bottlenecks for a workflow DAG",
      description:
        "Performs a Critical Path Method forward/backward pass across a workflow DAG, returning earliest/latest start & finish times, total/free slack, critical_path_task_ids, ready_critical_task_ids, parallelism_width, and ranked top_bottlenecks (GET /v1/workflows/:workflowId/bottlenecks).",
      inputSchema: GetWorkflowBottlenecksInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleGetWorkflowBottlenecks(input, client)),
  );

  server.registerTool(
    "gitamesh_audit_task_dependencies",
    {
      title: "Audit task dependency graphs for cycles, dangling edges, and stranded tasks with auto-repair",
      description:
        "Scans tasks for circular dependencies, self-dependencies, dangling missing upstream task IDs, invalid quorum_count thresholds, and stranded ready/doomed blocked tasks, with optional transactional autoRepair and dryRun preview (POST /v1/tasks/audit-dependencies).",
      inputSchema: AuditTaskDependenciesInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleAuditTaskDependencies(input, client)),
  );

  server.registerTool(
    "gitamesh_split_dataset",
    {
      title: "Deterministically partition an EvalDataset into holdout split datasets",
      description:
        "Partitions a source EvalDataset into 1..10 seed-hashed holdout split datasets (e.g. train 80% / test 20% or train/val/test) using Largest Remainder allocation with dryRun preview and zero data leakage (POST /v1/datasets/:datasetId/split).",
      inputSchema: SplitDatasetInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleSplitDataset(input, client)),
  );

  server.registerTool(
    "gitamesh_get_fleet_readiness",
    {
      title: "Evaluate fleet capability & runtime coverage against waiting tasks",
      description:
        "Analyzes online/draining/offline agent + device capabilities against queued/blocked task required_capabilities, identifying single-point-of-failure (SPOF) capabilities, unserviceable tasks, runtime distribution, and per-agent lease/lock utilization (GET /v1/agents/readiness).",
      inputSchema: GetFleetReadinessInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleGetFleetReadiness(input, client)),
  );

  // --- Pushgate Human-in-the-Loop Control Plane -------------------------------

  server.registerTool(
    "gitamesh_pushgate_status",
    {
      title: "Inspect Pushgate human-in-the-loop state, pending approvals, and audit log",
      description:
        "Returns the live Pushgate state snapshot (mode, topic, idle seconds, user away state, pending tool/question gates, recent audit log, and agent hook integrations) via GET /v1/pushgate/state.",
      inputSchema: PushgateStatusInputSchema.shape,
    },
    async (input) => toCallToolResult(await handlePushgateStatus(input, client)),
  );

  server.registerTool(
    "gitamesh_pushgate_configure",
    {
      title: "Configure Pushgate approval mode, ntfy topic, desktop bell, and regex policy rules",
      description:
        "Updates Pushgate configuration (smart/always/away/off mode, ntfy server & topic, HMAC secret rotation, idle/timeout thresholds, desktop bell, team routing rules) and/or adds/removes regex policy rules via POST /v1/pushgate/config and POST /v1/pushgate/rules.",
      inputSchema: PushgateConfigureInputSchema.shape,
    },
    async (input) => toCallToolResult(await handlePushgateConfigure(input, client)),
  );

  server.registerTool(
    "gitamesh_pushgate_evaluate",
    {
      title: "Evaluate a tool invocation against Pushgate smart risk tiers and regex policy rules",
      description:
        "Classifies a tool call (low/medium/high risk) and evaluates it against Pushgate custom regex rules, mode (smart/always/away/off), and system idle seconds via POST /v1/pushgate/evaluate.",
      inputSchema: PushgateEvaluateInputSchema.shape,
    },
    async (input) => toCallToolResult(await handlePushgateEvaluate(input, client)),
  );

  server.registerTool(
    "gitamesh_pushgate_notify",
    {
      title: "Send a one-way Pushgate notification to the human operator's phone and desktop",
      description:
        "Sends a push notification via Pushgate (ntfy + native desktop bell + durable Gitamesh audit trail) when milestones complete or errors occur (POST /v1/pushgate/notify).",
      inputSchema: PushgateNotifyInputSchema.shape,
    },
    async (input) => toCallToolResult(await handlePushgateNotify(input, client)),
  );

  server.registerTool(
    "gitamesh_pushgate_ask",
    {
      title: "Ask the human operator a multiple-choice or free-text question via Pushgate",
      description:
        "Creates a Pushgate question request with up to 3 tap-to-answer options on the user's phone lock screen / dashboard and optionally long-polls for the human response (POST /v1/pushgate/ask).",
      inputSchema: PushgateAskInputSchema.shape,
    },
    async (input) => toCallToolResult(await handlePushgateAsk(input, client)),
  );

  server.registerTool(
    "gitamesh_pushgate_gate",
    {
      title: "Request human-in-the-loop lock-screen approval via Pushgate before a sensitive action",
      description:
        "Creates a HMAC-SHA256 signed Pushgate approval request (optionally linked to a Gitamesh task_id) and optionally waits for the human operator to tap Approve or Deny (POST /v1/pushgate/gate).",
      inputSchema: PushgateGateInputSchema.shape,
    },
    async (input) => toCallToolResult(await handlePushgateGate(input, client)),
  );

  server.registerTool(
    "gitamesh_pushgate_resolve",
    {
      title: "Resolve a pending Pushgate approval or question request",
      description:
        "Resolves a pending Pushgate request with allow, deny, opt_0..opt_2, or custom text, verifying optional HMAC-SHA256 signatures and automatically resuming or rejecting any linked awaiting_approval Gitamesh task (POST /v1/pushgate/resolve).",
      inputSchema: PushgateResolveInputSchema.shape,
    },
    async (input) => toCallToolResult(await handlePushgateResolve(input, client)),
  );

  server.registerTool(
    "gitamesh_pushgate_hook",
    {
      title: "Invoke the native Pushgate coding-agent hook bridge (Claude Code, Gemini/AGY, Cursor, Codex)",
      description:
        "Evaluates a native coding-agent hook event (PreToolUse, BeforeTool, beforeShellExecution, beforeMcpExecution, Stop, AfterAgent, stop, notify) against Pushgate smart policy rules, optionally creates a pending approval gate, and returns the exact agent-native hook_response JSON (POST /v1/pushgate/hook).",
      inputSchema: PushgateHookInputSchema.shape,
    },
    async (input) => toCallToolResult(await handlePushgateHook(input, client)),
  );

  server.registerTool(
    "gitamesh_pushgate_analytics",
    {
      title: "Compute Pushgate operator response SLA latency percentiles and risk/agent analytics",
      description:
        "Computes Pushgate operator resolution latency percentiles (p50/p95/mean/max), pending request counts, risk-tier distribution, per-agent volume, Catalyst escalations, and approval rate (GET /v1/pushgate/analytics).",
      inputSchema: PushgateAnalyticsInputSchema.shape,
    },
    async (input) => toCallToolResult(await handlePushgateAnalytics(input, client)),
  );

  // --- Cloud Relay & Federated Internet Agent Mesh -----------------------------

  server.registerTool(
    "gitamesh_relay_status",
    {
      title: "Inspect Cloud Relay node identity, federated internet agents, exposed tools, and reverse-tunnel frames",
      description:
        "Returns the live Cloud Relay state snapshot including node identity, connected internet peers/tunnels, federated cross-mesh agent directory (mesh://<node>/<agent>), exposed tools, queued frames, and SSH tunnel specs (GET /v1/relay/state).",
      inputSchema: RelayStatusInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleRelayStatus(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_configure",
    {
      title: "Configure Cloud Relay node identity, role (hub/edge/hybrid), public/hub URLs, and SSH tunnel settings",
      description:
        "Updates this daemon's Cloud Relay configuration (node_id, display_name, role, region, public_url, hub_url, shared_secret, ssh_host/port/user) via POST /v1/relay/config.",
      inputSchema: RelayConfigureInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleRelayConfigure(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_peer",
    {
      title: "Register, update, heartbeat, or remove a remote Gitamesh Relay peer or NAT-tunneled edge node",
      description:
        "Registers or updates a remote Cloud Relay peer or reverse-tunneled edge node, advertising its agents and MCP-style tools into the federated cross-internet directory (POST /v1/relay/peers).",
      inputSchema: RelayPeerInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleRelayPeer(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_rpc",
    {
      title: "Universal Cross-Mesh Agent RPC ('MCP for All Agents Across the Internet')",
      description:
        "Routes an agent.message, agent.steer, agent.exec, tool.call, mcp.call, task.dispatch, or ping RPC to any agent or node across the internet (mesh://<node>/<agent>) via direct signed HTTPS or NAT-traversing reverse-tunnel mailbox (POST /v1/relay/rpc).",
      inputSchema: RelayRpcInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleRelayRpc(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_poll",
    {
      title: "Long-poll the Cloud Relay reverse-tunnel mailbox for inbound RPC frames",
      description:
        "Polls the Cloud Relay hub for inbound RPC frames targeted at a firewalled/NAT edge node (POST /v1/relay/poll).",
      inputSchema: RelayPollInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleRelayPoll(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_respond",
    {
      title: "Submit a signed RPC response for a delivered reverse-tunnel Relay frame",
      description:
        "Resolves a delivered reverse-tunnel Relay frame with structured result or error and HMAC-SHA256 signature verification (POST /v1/relay/respond).",
      inputSchema: RelayRespondInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleRelayRespond(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_ssh",
    {
      title: "Generate SSH reverse-tunnel (-R), local forward (-L), interactive attach commands & Cloud Relay deploy manifests",
      description:
        "Generates SSH reverse-tunnel, local port-forward, WebSocket tunnel URL, and optional Cloudflare Worker + Durable Object / Docker / Fly.io deployment manifests (POST /v1/relay/ssh & GET /v1/relay/deploy-manifest).",
      inputSchema: RelaySshInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleRelaySsh(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_sync",
    {
      title: "Synchronize federated peer agent directories, exposed MCP tools, and LoopMem shared memories across Cloud Relay nodes",
      description:
        "Publishes and exports federated peer agents, exposed MCP tools, and shared LoopMem memory entries across the Cloud Relay internet mesh (POST /v1/relay/sync).",
      inputSchema: RelaySyncInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleRelaySync(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_exec",
    {
      title: "Execute a virtual SSH command against any mesh://<node>/<agent> target across the Cloud Relay internet mesh",
      description:
        "Runs status, digest, tasks, locks, memories, traces, msg <text>, steer <instruction>, call <tool> [json], or remote agent.exec against any mesh://<node>/<agent> target with optional Pushgate human approval gating (POST /v1/relay/exec).",
      inputSchema: RelayExecInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleRelayExec(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_traces_sync",
    {
      title: "Synchronize and federate Catalyst agent traces and evaluation summaries across Cloud Relay nodes",
      description:
        "Harvests local Catalyst traces or ingests remote edge-node Catalyst traces into the federated Cloud Relay trace ledger and local Catalyst trace store (POST /v1/relay/traces-sync).",
      inputSchema: RelayTracesSyncInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleRelayTracesSync(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_routes",
    {
      title: "Compute the cross-mesh internet routing table and reachability planner across all mesh://<node>/<agent> targets",
      description:
        "Returns ranked mesh://<node>/<agent> routes with preferred/fallback transport (local, direct-https, reverse-tunnel, ssh-tunnel), estimated latency, exposed tools, and recommended best route (GET /v1/relay/routes).",
      inputSchema: RelayRoutesInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleRelayRoutes(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_broadcast",
    {
      title: "Broadcast a cross-mesh RPC frame across a filtered cohort of mesh://<node>/<agent> routes",
      description:
        "Fans out agent.message, agent.steer, agent.exec, tool.call, mcp.call, task.dispatch, or ping across all matching mesh://<node>/<agent> routes filtered by capability, runtime, region, or explicit target list (POST /v1/relay/broadcast).",
      inputSchema: RelayBroadcastInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleRelayBroadcast(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_gc",
    {
      title: "Expire stale queued/delivered Cloud Relay reverse-tunnel frames and prune settled frames",
      description:
        "Compacts the Cloud Relay reverse-tunnel mailbox by expiring stale queued/delivered frames and optionally pruning settled (responded/failed/expired) frames (POST /v1/relay/gc).",
      inputSchema: RelayGcInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleRelayGc(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_topology",
    {
      title: "Compute the Cloud Relay cross-mesh internet topology graph and latency matrix",
      description:
        "Returns all local and peer Cloud Relay nodes, directed peering/tunnel links, per-region clusters, and latency statistics (GET /v1/relay/topology).",
      inputSchema: RelayTopologyInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleRelayTopology(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_doctor",
    {
      title: "Diagnose Cloud Relay HMAC signing readiness, peer tunnel connectivity, and mailbox health",
      description:
        "Audits Cloud Relay HMAC frame signing secret, peer tunnel connectivity, reverse-tunnel mailbox backlog, reachable routes, and SSH tunnel readiness (GET /v1/relay/doctor).",
      inputSchema: RelayDoctorInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleRelayDoctor(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_delegate_task",
    {
      title: "Delegate and route a task across the Cloud Relay internet mesh",
      description:
        "Routes a task.dispatch RPC to a target mesh://<node>/<agent> or the highest-scoring capability-matched route across the Cloud Relay internet mesh (POST /v1/relay/delegate-task).",
      inputSchema: RelayDelegateTaskInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleRelayDelegateTask(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_events_sync",
    {
      title: "Replicate and synchronize mesh lifecycle events across Cloud Relay nodes",
      description:
        "Harvests local storage lifecycle events and/or ingests remote peer lifecycle events into the deduplicated Cloud Relay cross-mesh event store (POST /v1/relay/events/sync).",
      inputSchema: RelayEventsSyncInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleRelayEventsSync(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_events_query",
    {
      title: "Query and filter replicated cross-mesh lifecycle events",
      description:
        "Searches and filters replicated cross-mesh lifecycle events by node, region, event type prefix, agent, repository, task, or search query (GET /v1/relay/events/query).",
      inputSchema: RelayEventsQueryInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleRelayEventsQuery(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_locks_sync",
    {
      title: "Replicate and synchronize advisory path locks across Cloud Relay nodes",
      description:
        "Harvests local unreleased advisory path locks and/or ingests remote peer path locks into the federated Cloud Relay lock store (POST /v1/relay/locks/sync).",
      inputSchema: RelayLocksSyncInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleRelayLocksSync(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_locks_probe",
    {
      title: "Probe local and federated cross-mesh advisory path locks for conflicts",
      description:
        "Checks both local unreleased path locks and federated cross-mesh path locks for overlapping glob/prefix path conflicts before editing (POST /v1/relay/locks/probe).",
      inputSchema: RelayLocksProbeInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleRelayLocksProbe(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_digest",
    {
      title: "Compute a single-call federated cross-mesh wakeup digest",
      description:
        "Returns node health, cross-mesh topology, reachable routes, reverse-tunnel mailbox backlog, federated locks/events/memories/traces, and agent action items in one call (GET /v1/relay/digest).",
      inputSchema: RelayDigestInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleRelayDigest(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_approvals_sync",
    {
      title: "Replicate and synchronize Pushgate approval gates and questions across Cloud Relay nodes",
      description:
        "Harvests local Pushgate approval gates/questions and/or ingests remote peer approvals into the federated Cloud Relay approval store (POST /v1/relay/approvals/sync).",
      inputSchema: RelayApprovalsSyncInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleRelayApprovalsSync(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_approvals_resolve",
    {
      title: "Resolve a local or federated cross-mesh Pushgate approval or question",
      description:
        "Resolves a pending Pushgate approval or question locally or queues a signed reverse-tunnel resolution frame to the remote originating node (POST /v1/relay/approvals/resolve).",
      inputSchema: RelayApprovalsResolveInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleRelayApprovalsResolve(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_bundle_export",
    {
      title: "Export a secret-redacted portable Cloud Relay state bundle",
      description:
        "Exports node config, connected peers, federated memories/traces/locks/approvals, and replicated events as a portable JSON bundle (GET /v1/relay/bundle).",
      inputSchema: RelayBundleExportInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleRelayBundleExport(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_bundle_import",
    {
      title: "Import a portable Cloud Relay state bundle",
      description:
        "Imports peers, federated memories/traces/locks/approvals, and replicated events from a portable Cloud Relay bundle with optional dry-run preview (POST /v1/relay/bundle/import).",
      inputSchema: RelayBundleImportInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleRelayBundleImport(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_readiness",
    {
      title: "Evaluate cross-mesh capability coverage and fleet readiness across the Cloud Relay internet mesh",
      description:
        "Evaluates cross-mesh agent capability coverage, single-point-of-failure capabilities, runtime/region distribution, and unserviceable waiting tasks (GET /v1/relay/readiness).",
      inputSchema: RelayReadinessInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleRelayReadiness(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_handoff",
    {
      title: "Atomically hand off a task and its context across the Cloud Relay internet mesh",
      description:
        "Releases local/federated path locks, syncs LoopMem handoff context, records a task note, and routes a signed steering frame to a target mesh://<node>/<agent> route (POST /v1/relay/handoff).",
      inputSchema: RelayHandoffInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleRelayHandoff(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_failover",
    {
      title: "Execute automated cross-mesh failover for a failed or stale Cloud Relay peer node",
      description:
        "Marks failed/stale peer nodes offline, reroutes stranded queued/delivered Relay frames to healthy fallback routes with fresh HMAC signatures, and releases orphaned federated path locks (POST /v1/relay/failover).",
      inputSchema: RelayFailoverInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleRelayFailover(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_policies_sync",
    {
      title: "Replicate and synchronize Catalyst prompt templates and guardrail rules across Cloud Relay nodes",
      description:
        "Harvests local Catalyst prompt templates and guardrail rules and/or ingests remote peer prompts and guardrails into the federated Cloud Relay policy store (POST /v1/relay/policies/sync).",
      inputSchema: RelayPoliciesSyncInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleRelayPoliciesSync(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_evals_sync",
    {
      title: "Replicate and synchronize Catalyst evaluation datasets and benchmark experiments across Cloud Relay nodes",
      description:
        "Harvests local Catalyst evaluation datasets and benchmark experiments and/or ingests remote peer datasets and experiments into the federated Cloud Relay eval store (POST /v1/relay/evals/sync).",
      inputSchema: RelayEvalsSyncInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleRelayEvalsSync(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_redteam_sync",
    {
      title: "Replicate and synchronize Catalyst red-team adversarial campaign runs across Cloud Relay nodes",
      description:
        "Harvests local Catalyst red-team adversarial campaign runs and/or ingests remote peer red-team runs into the federated Cloud Relay red-team store (POST /v1/relay/redteam/sync).",
      inputSchema: RelayRedTeamSyncInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleRelayRedTeamSync(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_webhooks_sync",
    {
      title: "Replicate and synchronize signed outbound webhook subscriptions across Cloud Relay nodes",
      description:
        "Harvests local signed outbound webhook subscriptions and/or ingests remote peer webhook subscriptions into the federated Cloud Relay webhook directory (POST /v1/relay/webhooks/sync).",
      inputSchema: RelayWebhooksSyncInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleRelayWebhooksSync(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_blueprints_sync",
    {
      title: "Replicate and synchronize declarative workflow blueprints across Cloud Relay nodes",
      description:
        "Harvests local workflow blueprints and/or ingests remote peer workflow blueprints into the federated Cloud Relay blueprint catalog (POST /v1/relay/blueprints/sync).",
      inputSchema: RelayBlueprintsSyncInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleRelayBlueprintsSync(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_scorecards_sync",
    {
      title: "Replicate and synchronize agent fleet SLA, reliability, and cost scorecards across Cloud Relay nodes",
      description:
        "Harvests local agent fleet scorecards and/or ingests remote peer agent scorecards into the federated Cloud Relay scorecard store (POST /v1/relay/scorecards/sync).",
      inputSchema: RelayScorecardsSyncInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleRelayScorecardsSync(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_integrations_sync",
    {
      title: "Replicate and synchronize verified integration queue and merge candidates across Cloud Relay nodes",
      description:
        "Harvests local verified integration queue candidates and/or ingests remote peer integration candidates into the federated Cloud Relay integration queue (POST /v1/relay/integrations/sync).",
      inputSchema: RelayIntegrationsSyncInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleRelayIntegrationsSync(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_devices_sync",
    {
      title: "Replicate and synchronize worker devices and Git worktree topology across Cloud Relay nodes",
      description:
        "Harvests local worker devices and Git worktrees and/or ingests remote peer devices and worktrees into the federated Cloud Relay device topology store (POST /v1/relay/devices/sync).",
      inputSchema: RelayDevicesSyncInputSchema.shape,
    },
    async (input) => toCallToolResult(await handleRelayDevicesSync(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_workspace_sessions_sync",
    {
      title: "Replicate and synchronize active workspace sessions and running task execution attempts across Cloud Relay nodes",
      description:
        "Harvests local workspace sessions and active task attempts and/or ingests remote peer workspace sessions and active attempts into the federated Cloud Relay execution topology store (POST /v1/relay/workspace-sessions/sync).",
      inputSchema: RelayWorkspaceSessionsSyncInputSchema.shape,
    },
    async (input) =>
      toCallToolResult(await handleRelayWorkspaceSessionsSync(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_resource_claims_sync",
    {
      title: "Replicate and synchronize active resource claims and lease fencing tokens across Cloud Relay nodes",
      description:
        "Harvests local active resource claims and/or ingests remote peer resource claims and lease fencing tokens into the federated Cloud Relay resource claim store (POST /v1/relay/resource-claims/sync).",
      inputSchema: RelayResourceClaimsSyncInputSchema.shape,
    },
    async (input) =>
      toCallToolResult(await handleRelayResourceClaimsSync(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_agents_sync",
    {
      title: "Replicate and synchronize agent presence, runtime capabilities, and access modes across Cloud Relay nodes",
      description:
        "Harvests local registered agent sessions and/or ingests remote peer agent presence entries into the federated Cloud Relay agent presence directory (POST /v1/relay/agents/sync).",
      inputSchema: RelayAgentsSyncInputSchema.shape,
    },
    async (input) =>
      toCallToolResult(await handleRelayAgentsSync(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_checkpoints_sync",
    {
      title: "Replicate and synchronize property-graph projector checkpoints and event cursor watermarks across Cloud Relay nodes",
      description:
        "Harvests local property-graph projector checkpoints and node/edge counts and/or ingests remote peer checkpoints into the federated Cloud Relay checkpoint store (POST /v1/relay/checkpoints/sync).",
      inputSchema: RelayCheckpointsSyncInputSchema.shape,
    },
    async (input) =>
      toCallToolResult(await handleRelayCheckpointsSync(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_anomalies_sync",
    {
      title: "Replicate and synchronize Catalyst trace anomalies and latency/cost/token outliers across Cloud Relay nodes",
      description:
        "Harvests local Catalyst trace anomalies and outliers and/or ingests remote peer trace anomalies into the federated Cloud Relay anomaly store (POST /v1/relay/anomalies/sync).",
      inputSchema: RelayAnomaliesSyncInputSchema.shape,
    },
    async (input) =>
      toCallToolResult(await handleRelayAnomaliesSync(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_budgets_sync",
    {
      title: "Replicate and synchronize Catalyst trace spend and token budget guardrails across Cloud Relay nodes",
      description:
        "Harvests local Catalyst trace spend and token budget evaluations and/or ingests remote peer budget snapshots into the federated Cloud Relay budget store (POST /v1/relay/budgets/sync).",
      inputSchema: RelayBudgetsSyncInputSchema.shape,
    },
    async (input) =>
      toCallToolResult(await handleRelayBudgetsSync(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_bottlenecks_sync",
    {
      title: "Replicate and synchronize workflow DAG bottlenecks and critical-path schedules across Cloud Relay nodes",
      description:
        "Harvests local workflow DAG bottleneck & critical-path analyses and/or ingests remote peer workflow bottleneck snapshots into the federated Cloud Relay bottleneck store (POST /v1/relay/bottlenecks/sync).",
      inputSchema: RelayBottlenecksSyncInputSchema.shape,
    },
    async (input) =>
      toCallToolResult(await handleRelayBottlenecksSync(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_dependency_audits_sync",
    {
      title: "Replicate and synchronize task dependency graph audit reports, cycle detections, and stranded task counts across Cloud Relay nodes",
      description:
        "Harvests local task dependency graph audit reports and/or ingests remote peer dependency audit snapshots into the federated Cloud Relay dependency audit store (POST /v1/relay/dependency-audits/sync).",
      inputSchema: RelayDependencyAuditsSyncInputSchema.shape,
    },
    async (input) =>
      toCallToolResult(await handleRelayDependencyAuditsSync(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_integrity_audits_sync",
    {
      title: "Replicate and synchronize storage integrity and invariant audit reports across Cloud Relay nodes",
      description:
        "Harvests local storage integrity and invariant audit reports and/or ingests remote peer storage integrity audit snapshots into the federated Cloud Relay integrity audit store (POST /v1/relay/integrity-audits/sync).",
      inputSchema: RelayIntegrityAuditsSyncInputSchema.shape,
    },
    async (input) =>
      toCallToolResult(await handleRelayIntegrityAuditsSync(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_pushgate_analytics_sync",
    {
      title: "Replicate and synchronize Pushgate human-in-the-loop approval latency and SLA analytics across Cloud Relay nodes",
      description:
        "Harvests local Pushgate operator resolution latency percentiles and approval rate analytics and/or ingests remote peer Pushgate analytics snapshots into the federated Cloud Relay Pushgate analytics store (POST /v1/relay/pushgate-analytics/sync).",
      inputSchema: RelayPushgateAnalyticsSyncInputSchema.shape,
    },
    async (input) =>
      toCallToolResult(await handleRelayPushgateAnalyticsSync(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_overdue_tasks_sync",
    {
      title: "Replicate and synchronize overdue task deadlines and escalation alerts across Cloud Relay nodes",
      description:
        "Harvests local overdue non-terminal tasks past their deadline_at and/or ingests remote peer overdue task snapshots into the federated Cloud Relay overdue task store (POST /v1/relay/overdue-tasks/sync).",
      inputSchema: RelayOverdueTasksSyncInputSchema.shape,
    },
    async (input) =>
      toCallToolResult(await handleRelayOverdueTasksSync(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_subtask_trees_sync",
    {
      title: "Replicate and synchronize parent-child subtask trees and fan-in completion progress across Cloud Relay nodes",
      description:
        "Harvests local parent-child subtask trees and completion counts and/or ingests remote peer subtask tree snapshots into the federated Cloud Relay subtask tree store (POST /v1/relay/subtask-trees/sync).",
      inputSchema: RelaySubtaskTreesSyncInputSchema.shape,
    },
    async (input) =>
      toCallToolResult(await handleRelaySubtaskTreesSync(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_task_impacts_sync",
    {
      title: "Replicate and synchronize task dependency impacts and downstream blast-radius analyses across Cloud Relay nodes",
      description:
        "Harvests local task dependency impact & blast-radius analyses and/or ingests remote peer task impact snapshots into the federated Cloud Relay task impact store (POST /v1/relay/task-impacts/sync).",
      inputSchema: RelayTaskImpactsSyncInputSchema.shape,
    },
    async (input) =>
      toCallToolResult(await handleRelayTaskImpactsSync(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_agent_digests_sync",
    {
      title: "Replicate and synchronize agent wakeup digests, unread inbox counts, and active lock summaries across Cloud Relay nodes",
      description:
        "Harvests local agent wakeup digests and/or ingests remote peer agent digest snapshots into the federated Cloud Relay agent digest store (POST /v1/relay/agent-digests/sync).",
      inputSchema: RelayAgentDigestsSyncInputSchema.shape,
    },
    async (input) =>
      toCallToolResult(await handleRelayAgentDigestsSync(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_conversations_sync",
    {
      title: "Replicate and synchronize multi-agent conversation threads and multicast cohorts across Cloud Relay nodes",
      description:
        "Harvests local multi-agent conversation threads and multicast cohorts and/or ingests remote peer conversation snapshots into the federated Cloud Relay conversation store (POST /v1/relay/conversations/sync).",
      inputSchema: RelayConversationsSyncInputSchema.shape,
    },
    async (input) =>
      toCallToolResult(await handleRelayConversationsSync(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_prompt_sweeps_sync",
    {
      title: "Replicate and synchronize Catalyst prompt version sweeps and A/B pass-rate rankings across Cloud Relay nodes",
      description:
        "Harvests local Catalyst prompt version sweeps and A/B rankings and/or ingests remote peer prompt sweep snapshots into the federated Cloud Relay prompt sweep store (POST /v1/relay/prompt-sweeps/sync).",
      inputSchema: RelayPromptSweepsSyncInputSchema.shape,
    },
    async (input) =>
      toCallToolResult(await handleRelayPromptSweepsSync(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_dataset_splits_sync",
    {
      title: "Replicate and synchronize Catalyst dataset holdout splits and partition lineages across Cloud Relay nodes",
      description:
        "Harvests local Catalyst dataset holdout splits and partition lineages and/or ingests remote peer dataset split snapshots into the federated Cloud Relay dataset split store (POST /v1/relay/dataset-splits/sync).",
      inputSchema: RelayDatasetSplitsSyncInputSchema.shape,
    },
    async (input) =>
      toCallToolResult(await handleRelayDatasetSplitsSync(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_trace_curations_sync",
    {
      title: "Replicate and synchronize Catalyst trace curations and golden dataset promotions across Cloud Relay nodes",
      description:
        "Harvests local Catalyst trace curations and golden dataset promotions and/or ingests remote peer trace curation snapshots into the federated Cloud Relay trace curation store (POST /v1/relay/trace-curations/sync).",
      inputSchema: RelayTraceCurationsSyncInputSchema.shape,
    },
    async (input) =>
      toCallToolResult(await handleRelayTraceCurationsSync(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_guardrail_audits_sync",
    {
      title: "Replicate and synchronize Catalyst guardrail corpus audits and safety compliance summaries across Cloud Relay nodes",
      description:
        "Harvests local Catalyst guardrail corpus audits and safety compliance summaries and/or ingests remote peer guardrail audit snapshots into the federated Cloud Relay guardrail audit store (POST /v1/relay/guardrail-audits/sync).",
      inputSchema: RelayGuardrailAuditsSyncInputSchema.shape,
    },
    async (input) =>
      toCallToolResult(await handleRelayGuardrailAuditsSync(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_synthetic_jobs_sync",
    {
      title: "Replicate and synchronize Catalyst synthetic dataset generation jobs and lineage summaries across Cloud Relay nodes",
      description:
        "Harvests local Catalyst synthetic dataset generation jobs and lineage summaries and/or ingests remote peer synthetic job snapshots into the federated Cloud Relay synthetic job store (POST /v1/relay/synthetic-jobs/sync).",
      inputSchema: RelaySyntheticJobsSyncInputSchema.shape,
    },
    async (input) =>
      toCallToolResult(await handleRelaySyntheticJobsSync(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_otlp_batches_sync",
    {
      title: "Replicate and synchronize OpenTelemetry OTLP/JSON trace export/import batches and gen_ai.* span lineages across Cloud Relay nodes",
      description:
        "Harvests local OpenTelemetry OTLP/JSON trace export/import batches and gen_ai.* span lineages and/or ingests remote peer OTLP batch snapshots into the federated Cloud Relay OTLP batch store (POST /v1/relay/otlp-batches/sync).",
      inputSchema: RelayOtlpBatchesSyncInputSchema.shape,
    },
    async (input) =>
      toCallToolResult(await handleRelayOtlpBatchesSync(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_experiment_diffs_sync",
    {
      title: "Replicate and synchronize Catalyst experiment regression diffing reports and metric deltas across Cloud Relay nodes",
      description:
        "Harvests local Catalyst experiment regression diffing reports and metric deltas and/or ingests remote peer experiment diff snapshots into the federated Cloud Relay experiment diff store (POST /v1/relay/experiment-diffs/sync).",
      inputSchema: RelayExperimentDiffsSyncInputSchema.shape,
    },
    async (input) =>
      toCallToolResult(await handleRelayExperimentDiffsSync(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_redteam_diffs_sync",
    {
      title: "Replicate and synchronize Catalyst red-team regression comparisons and vulnerability remediation summaries across Cloud Relay nodes",
      description:
        "Harvests local Catalyst red-team regression comparisons and vulnerability remediation summaries and/or ingests remote peer red-team diff snapshots into the federated Cloud Relay red-team diff store (POST /v1/relay/redteam-diffs/sync).",
      inputSchema: RelayRedTeamDiffsSyncInputSchema.shape,
    },
    async (input) =>
      toCallToolResult(await handleRelayRedTeamDiffsSync(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_prompt_diffs_sync",
    {
      title: "Replicate and synchronize Catalyst prompt template version diffs and variable drift reports across Cloud Relay nodes",
      description:
        "Harvests local Catalyst prompt template version diffs and variable drift reports and/or ingests remote peer prompt diff snapshots into the federated Cloud Relay prompt diff store (POST /v1/relay/prompt-diffs/sync).",
      inputSchema: RelayPromptDiffsSyncInputSchema.shape,
    },
    async (input) =>
      toCallToolResult(await handleRelayPromptDiffsSync(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_dataset_exports_sync",
    {
      title: "Replicate and synchronize Catalyst dataset export bundles and portable JSONL/JSON corpus digests across Cloud Relay nodes",
      description:
        "Harvests local Catalyst dataset export bundles and portable JSONL/JSON corpus digests and/or ingests remote peer dataset export snapshots into the federated Cloud Relay dataset export store (POST /v1/relay/dataset-exports/sync).",
      inputSchema: RelayDatasetExportsSyncInputSchema.shape,
    },
    async (input) =>
      toCallToolResult(await handleRelayDatasetExportsSync(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_trace_evaluations_sync",
    {
      title: "Replicate and synchronize Catalyst trace evaluation verdicts and rubric scores across Cloud Relay nodes",
      description:
        "Harvests local Catalyst trace evaluation verdicts and rubric scores and/or ingests remote peer trace evaluation snapshots into the federated Cloud Relay trace evaluation store (POST /v1/relay/trace-evaluations/sync).",
      inputSchema: RelayTraceEvaluationsSyncInputSchema.shape,
    },
    async (input) =>
      toCallToolResult(await handleRelayTraceEvaluationsSync(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_synthetic_augmentations_sync",
    {
      title: "Replicate and synchronize Catalyst synthetic dataset expansion and adversarial augmentation lineage across Cloud Relay nodes",
      description:
        "Harvests local Catalyst synthetic dataset expansion and adversarial augmentation lineage and/or ingests remote peer synthetic augmentation snapshots into the federated Cloud Relay synthetic augmentation store (POST /v1/relay/synthetic-augmentations/sync).",
      inputSchema: RelaySyntheticAugmentationsSyncInputSchema.shape,
    },
    async (input) =>
      toCallToolResult(
        await handleRelaySyntheticAugmentationsSync(input, client),
      ),
  );

  server.registerTool(
    "gitamesh_relay_execution_graphs_sync",
    {
      title: "Replicate and synchronize Catalyst trace execution graphs and span DAG topology across Cloud Relay nodes",
      description:
        "Harvests local Catalyst trace execution graphs and span DAG topology and/or ingests remote peer execution graph snapshots into the federated Cloud Relay execution graph store (POST /v1/relay/execution-graphs/sync).",
      inputSchema: RelayExecutionGraphsSyncInputSchema.shape,
    },
    async (input) =>
      toCallToolResult(await handleRelayExecutionGraphsSync(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_trace_timelines_sync",
    {
      title: "Replicate and synchronize Catalyst trace timelines and critical span latency profiles across Cloud Relay nodes",
      description:
        "Harvests local Catalyst trace timelines and critical span latency profiles and/or ingests remote peer trace timeline snapshots into the federated Cloud Relay trace timeline store (POST /v1/relay/trace-timelines/sync).",
      inputSchema: RelayTraceTimelinesSyncInputSchema.shape,
    },
    async (input) =>
      toCallToolResult(await handleRelayTraceTimelinesSync(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_trace_costs_sync",
    {
      title: "Replicate and synchronize Catalyst trace cost profiles and model token efficiency metrics across Cloud Relay nodes",
      description:
        "Harvests local Catalyst trace cost profiles and model token efficiency metrics and/or ingests remote peer trace cost snapshots into the federated Cloud Relay trace cost store (POST /v1/relay/trace-costs/sync).",
      inputSchema: RelayTraceCostsSyncInputSchema.shape,
    },
    async (input) =>
      toCallToolResult(await handleRelayTraceCostsSync(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_guardrail_verdicts_sync",
    {
      title: "Replicate and synchronize Catalyst guardrail realtime enforcement verdicts and violation findings across Cloud Relay nodes",
      description:
        "Harvests local Catalyst guardrail realtime enforcement verdicts and violation findings and/or ingests remote peer guardrail verdict snapshots into the federated Cloud Relay guardrail verdict store (POST /v1/relay/guardrail-verdicts/sync).",
      inputSchema: RelayGuardrailVerdictsSyncInputSchema.shape,
    },
    async (input) =>
      toCallToolResult(await handleRelayGuardrailVerdictsSync(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_prompt_compilations_sync",
    {
      title: "Replicate and synchronize Catalyst prompt template compilations and variable bindings across Cloud Relay nodes",
      description:
        "Harvests local Catalyst prompt template compilations and variable bindings and/or ingests remote peer prompt compilation snapshots into the federated Cloud Relay prompt compilation store (POST /v1/relay/prompt-compilations/sync).",
      inputSchema: RelayPromptCompilationsSyncInputSchema.shape,
    },
    async (input) =>
      toCallToolResult(await handleRelayPromptCompilationsSync(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_redteam_matrices_sync",
    {
      title: "Replicate and synchronize Catalyst red-team attack category and adversarial probe matrices across Cloud Relay nodes",
      description:
        "Harvests local Catalyst red-team attack category and adversarial probe matrices and/or ingests remote peer red-team matrix snapshots into the federated Cloud Relay red-team matrix store (POST /v1/relay/redteam-matrices/sync).",
      inputSchema: RelayRedTeamMatricesSyncInputSchema.shape,
    },
    async (input) =>
      toCallToolResult(await handleRelayRedTeamMatricesSync(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_benchmarks_sync",
    {
      title: "Replicate and synchronize Catalyst mesh coordination benchmark suites and SLA pass-rate results across Cloud Relay nodes",
      description:
        "Harvests local Catalyst mesh coordination benchmark suites and SLA pass-rate results and/or ingests remote peer benchmark snapshots into the federated Cloud Relay benchmark store (POST /v1/relay/benchmarks/sync).",
      inputSchema: RelayBenchmarksSyncInputSchema.shape,
    },
    async (input) =>
      toCallToolResult(await handleRelayBenchmarksSync(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_storage_compactions_sync",
    {
      title: "Replicate and synchronize durable storage retention compaction and cursor-safe snapshot hygiene reports across Cloud Relay nodes",
      description:
        "Harvests local storage retention compaction and cursor-safe snapshot hygiene reports and/or ingests remote peer storage compaction snapshots into the federated Cloud Relay storage compaction store (POST /v1/relay/storage-compactions/sync).",
      inputSchema: RelayStorageCompactionsSyncInputSchema.shape,
    },
    async (input) =>
      toCallToolResult(await handleRelayStorageCompactionsSync(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_workflow_reconciliations_sync",
    {
      title: "Replicate and synchronize workflow lifecycle reconciliations and auto-settlement snapshots across Cloud Relay nodes",
      description:
        "Harvests local workflow lifecycle reconciliations and auto-settlement snapshots and/or ingests remote peer workflow reconciliation snapshots into the federated Cloud Relay workflow reconciliation store (POST /v1/relay/workflow-reconciliations/sync).",
      inputSchema: RelayWorkflowReconciliationsSyncInputSchema.shape,
    },
    async (input) =>
      toCallToolResult(
        await handleRelayWorkflowReconciliationsSync(input, client),
      ),
  );

  server.registerTool(
    "gitamesh_relay_fleet_sweeps_sync",
    {
      title: "Replicate and synchronize agent batch heartbeats and stale lease sweep summaries across Cloud Relay nodes",
      description:
        "Harvests local agent batch heartbeat and stale lease sweep summaries and/or ingests remote peer fleet sweep snapshots into the federated Cloud Relay fleet sweep store (POST /v1/relay/fleet-sweeps/sync).",
      inputSchema: RelayFleetSweepsSyncInputSchema.shape,
    },
    async (input) =>
      toCallToolResult(await handleRelayFleetSweepsSync(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_multicasts_sync",
    {
      title: "Replicate and synchronize agent capability multicast and broadcast delivery summaries across Cloud Relay nodes",
      description:
        "Harvests local agent capability multicast and broadcast delivery summaries and/or ingests remote peer multicast snapshots into the federated Cloud Relay multicast store (POST /v1/relay/multicasts/sync).",
      inputSchema: RelayMulticastsSyncInputSchema.shape,
    },
    async (input) =>
      toCallToolResult(await handleRelayMulticastsSync(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_lock_transfers_sync",
    {
      title: "Replicate and synchronize path lock ownership transfers and atomic lease handoff summaries across Cloud Relay nodes",
      description:
        "Harvests local path lock ownership transfer and atomic lease handoff summaries and/or ingests remote peer lock transfer snapshots into the federated Cloud Relay lock transfer store (POST /v1/relay/lock-transfers/sync).",
      inputSchema: RelayLockTransfersSyncInputSchema.shape,
    },
    async (input) =>
      toCallToolResult(await handleRelayLockTransfersSync(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_task_requeues_sync",
    {
      title: "Replicate and synchronize failed/cancelled task requeues and dead-letter revival summaries across Cloud Relay nodes",
      description:
        "Harvests local failed/cancelled task requeue and dead-letter revival summaries and/or ingests remote peer task requeue snapshots into the federated Cloud Relay task requeue store (POST /v1/relay/task-requeues/sync).",
      inputSchema: RelayTaskRequeuesSyncInputSchema.shape,
    },
    async (input) =>
      toCallToolResult(await handleRelayTaskRequeuesSync(input, client)),
  );

  server.registerTool(
    "gitamesh_relay_webhook_redrives_sync",
    {
      title: "Replicate and synchronize webhook dead-letter redrives and delivery replay summaries across Cloud Relay nodes",
      description:
        "Harvests local webhook dead-letter redrive and delivery replay summaries and/or ingests remote peer webhook redrive snapshots into the federated Cloud Relay webhook redrive store (POST /v1/relay/webhook-redrives/sync).",
      inputSchema: RelayWebhookRedrivesSyncInputSchema.shape,
    },
    async (input) =>
      toCallToolResult(await handleRelayWebhookRedrivesSync(input, client)),
  );

  return server;
}
