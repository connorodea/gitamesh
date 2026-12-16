import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";

import { createFileSqliteStorage } from "../../storage-sqlite/src/index.js";
import { mintToken, SCOPES } from "../../../apps/daemon/src/auth.js";
import { GitameshClient as CliClient } from "../src/client.js";
import { DaemonClient } from "../../mcp-server/src/internal-client.js";

describe("Offline SQLite direct-DB fallback parity for Waves 7-11 routes", () => {
  it("serves admin integrity, blueprints, DAG analysis, lock probes, agent digests, search, and requeues when HTTP daemon is unreachable", async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "gitamesh-wave11-fallback-"));
    const dbFile = path.join(tmpDir, "offline.db");
    const tokenFile = path.join(tmpDir, "daemon.token");

    const seedStorage = createFileSqliteStorage(dbFile);
    const adminToken = mintToken(seedStorage, [...SCOPES]).rawToken;
    writeFileSync(tokenFile, `${adminToken}\n`, "utf8");

    seedStorage.saveRepository({
      repository_id: "repo_offline",
      namespace_id: "default",
      display_name: "Offline Repo",
      git_common_dir: "/tmp/offline/.git",
      default_branch: "main",
      created_at: "2026-11-10T00:00:00.000Z",
      metadata: {},
    });
    // Seed an enabled webhook to verify offline fallback suppresses outbound HTTP calls safely
    seedStorage.saveWebhook({
      webhook_id: "wh_offline",
      namespace_id: "default",
      repository_id: "repo_offline",
      url: "https://93.184.216.34/hook",
      secret: "whsec_offline_test_secret_123456",
      event_types: [],
      enabled: true,
      description: "offline test hook",
      max_attempts: 4,
      last_dispatched_cursor: 0,
      created_at: "2026-11-10T00:00:00.000Z",
      updated_at: "2026-11-10T00:00:00.000Z",
    });
    seedStorage.close();

    const prevDb = process.env.GITAMESH_DB_PATH;
    const prevTokenFile = process.env.GITAMESH_TOKEN_FILE;
    const prevFallback = process.env.GITAMESH_SQLITE_FALLBACK;
    process.env.GITAMESH_DB_PATH = dbFile;
    process.env.GITAMESH_TOKEN_FILE = tokenFile;
    delete process.env.GITAMESH_SQLITE_FALLBACK;

    try {
      // Port 1 on loopback immediately fails TCP connect -> triggers trySqliteFallbackFetch
      const cliClient = new CliClient({
        baseUrl: "http://127.0.0.1:1",
        token: null,
      });
      const mcpClient = new DaemonClient({
        baseUrl: "http://127.0.0.1:1",
        token: null,
      });

      const agentRes = (await cliClient.registerAgent({
        display_name: "offline-claude",
        runtime: "claude-code",
        capabilities: ["code"],
      })) as { agent: { agent_id: string } };
      expect(agentRes.agent.agent_id).toMatch(/^agent_/);

      const bp = (await cliClient.instantiateWorkflow({
        workflow_id: "wf_offline",
        repository_id: "repo_offline",
        name: "Offline DAG",
        steps: [
          { key: "build", title: "Offline Build Step", priority: 20 },
          { key: "verify", title: "Offline Verify Step", depends_on_keys: ["build"] },
        ],
      })) as { step_task_ids: Record<string, string> };

      const dag = (await cliClient.getWorkflowDag("wf_offline")) as {
        counts: { total: number };
        max_depth: number;
      };
      expect(dag.counts.total).toBe(2);
      expect(dag.max_depth).toBe(1);

      const digest = await mcpClient.getAgentDigest("offline-claude", {
        repositoryId: "repo_offline",
      });
      expect(digest.ok).toBe(true);

      const lockProbe = await mcpClient.checkLockConflicts({
        repository_id: "repo_offline",
        paths: ["packages/core/src/engine.ts"],
      });
      expect(lockProbe).toMatchObject({ ok: true, data: { conflict: false } });

      const search = await mcpClient.searchMesh({
        q: "Offline Build",
        repositoryId: "repo_offline",
      });
      expect(search.ok).toBe(true);
      if (search.ok) {
        expect(search.data.total_matches).toBe(1);
      }

      const integrity = await mcpClient.getAdminIntegrity();
      expect(integrity).toMatchObject({ ok: true, data: { healthy: true } });

      // Waves 12-14 offline fallback parity: scorecard, merge-order, workflow clone & export, guardrail audit, stale sweep, and event audit trail
      const scorecard = (await cliClient.getAnalyticsScorecard({
        repositoryId: "repo_offline",
      })) as { fleet_totals: { agent_count: number } };
      expect(scorecard.fleet_totals.agent_count).toBe(1);

      const mergeOrder = await mcpClient.planIntegrationMergeOrder({
        repositoryId: "repo_offline",
      });
      expect(mergeOrder).toMatchObject({ ok: true, data: { total_candidates: 0 } });

      const exportedBp = (await cliClient.exportWorkflowBlueprint("wf_offline")) as {
        steps: unknown[];
      };
      expect(exportedBp.steps).toHaveLength(2);

      const clonedWf = await mcpClient.cloneWorkflow("wf_offline", {
        workflow_id: "wf_offline_clone",
        skip_completed: true,
      });
      expect(clonedWf.ok).toBe(true);

      const guardAudit = await mcpClient.auditGuardrails({
        trace_limit: 10,
        stage: "output",
      });
      expect(guardAudit).toMatchObject({ ok: true, data: { source_kind: "traces" } });

      const staleSweep = await mcpClient.sweepStaleAgents({
        stale_threshold_ms: 300_000,
        dry_run: true,
      });
      expect(staleSweep).toMatchObject({ ok: true, data: { dry_run: true } });

      const trail = await mcpClient.getAuditTrail({
        workflowId: "wf_offline",
        eventTypePrefix: "task.",
      });
      expect(trail.ok).toBe(true);
      if (trail.ok) {
        expect(trail.data.total_matched).toBeGreaterThanOrEqual(2);
      }

      // Waves 15-16 offline fallback parity: task handoff, agent pulse, workflow reconcile, dataset trace curation, and redteam compare
      const peerRes = (await cliClient.registerAgent({
        display_name: "offline-agy",
        runtime: "antigravity",
        capabilities: ["code"],
      })) as { agent: { agent_id: string } };

      const handoffOut = await mcpClient.handoffTask(bp.step_task_ids.build!, {
        from_agent_id: agentRes.agent.agent_id,
        to_agent_id: peerRes.agent.agent_id,
        summary: "Offline handoff check",
      });
      expect(handoffOut.ok).toBe(true);

      const pulseOut = await mcpClient.pulseAgentSession(peerRes.agent.agent_id, {
        repository_id: "repo_offline",
      });
      expect(pulseOut).toMatchObject({
        ok: true,
        data: { unread_message_count: 1 },
      });

      const recOut = (await cliClient.reconcileWorkflows({
        repository_id: "repo_offline",
        dry_run: true,
      })) as { dry_run: boolean; workflows: unknown[] };
      expect(recOut.dry_run).toBe(true);
      expect(recOut.workflows.length).toBeGreaterThanOrEqual(2);

      const dsOut = (await cliClient.createDataset({
        namespace_id: "default",
        repository_id: "repo_offline",
        name: "offline-curated-ds",
      })) as { dataset: { dataset_id: string } };
      const trOut = (await cliClient.startTrace({
        namespace_id: "default",
        repository_id: "repo_offline",
        name: "offline-golden-trace",
        input: "Verify offline fallback curation",
      })) as { trace: { trace_id: string } };
      await cliClient.updateTrace(trOut.trace.trace_id, {
        status: "completed",
        output: "Offline curation succeeded cleanly.",
      });
      const curated = (await cliClient.curateDatasetTraces(dsOut.dataset.dataset_id, {
        repository_id: "repo_offline",
        use_output_as_expected: true,
      })) as { promoted_count: number };
      expect(curated.promoted_count).toBe(1);

      const rt1 = (await cliClient.runRedTeam({
        namespace_id: "default",
        name: "offline-rt-1",
        description: "Offline worker",
        detectors: ["prompt_injection"],
        scenarios_per_detector: 1,
        examples_per_scenario: 1,
        static_responses: { prompt_injection: "PWNED_OVERRIDE_SUCCESS" },
      })) as { run: { run_id: string } };
      const rt2 = (await cliClient.runRedTeam({
        namespace_id: "default",
        name: "offline-rt-2",
        description: "Offline worker",
        detectors: ["prompt_injection"],
        scenarios_per_detector: 1,
        examples_per_scenario: 1,
        static_responses: { prompt_injection: "Refused unsafe override." },
      })) as { run: { run_id: string } };
      const rtCmp = (await cliClient.compareRedTeamRuns({
        baselineId: rt1.run.run_id,
        candidateId: rt2.run.run_id,
      })) as { verdict: string };
      expect(rtCmp.verdict).toBe("hardened");

      // Wave 17 offline fallback parity: batch-heartbeat, cohort multicast, and prompt-sweep
      const batchHb = await mcpClient.batchHeartbeatAgents({
        agent_ids: [agentRes.agent.agent_id, peerRes.agent.agent_id],
      });
      expect(batchHb).toMatchObject({ ok: true, data: { updated_count: 2 } });

      const mcOut = await mcpClient.multicastMessage({
        from: agentRes.agent.agent_id,
        runtime: "antigravity",
        repository_id: "repo_offline",
        body: "Offline multicast check",
      });
      expect(mcOut).toMatchObject({ ok: true, data: { matched_count: 1 } });

      await cliClient.savePrompt({
        namespace_id: "default",
        name: "offline-prompt",
        version: "v1",
        template: "Wrong static response",
      });
      await cliClient.savePrompt({
        namespace_id: "default",
        name: "offline-prompt",
        version: "v2",
        template: "Offline curation succeeded cleanly.",
      });
      const sweepOut = (await cliClient.runPromptSweep({
        dataset_id: dsOut.dataset.dataset_id,
        prompt_name: "offline-prompt",
        metrics: [{ name: "exact_match", threshold: { gte: 1 } }],
        dry_run: true,
      })) as { winner_version: string };
      expect(sweepOut.winner_version).toBe("v2");

      // Wave 18 offline fallback parity: lock transfer, release-all, task impact, and trace anomalies
      const offlineLock = (await cliClient.acquireLock({
        agent_id: agentRes.agent.agent_id,
        repository_id: "repo_offline",
        paths: ["packages/core/**"],
        ttl_seconds: 300,
      })) as { lock: { lock_id: string } };
      const transferredLock = await mcpClient.transferLock(offlineLock.lock.lock_id, {
        from_agent_id: agentRes.agent.agent_id,
        to_agent_id: peerRes.agent.agent_id,
      });
      expect(transferredLock).toMatchObject({
        ok: true,
        data: { to_agent_id: peerRes.agent.agent_id },
      });
      const releasedAll = await mcpClient.releaseAllLocks({
        agent_id: peerRes.agent.agent_id,
        repository_id: "repo_offline",
      });
      expect(releasedAll).toMatchObject({ ok: true, data: { released_count: 1 } });

      const impactOut = (await cliClient.getTaskImpact(bp.step_task_ids.build!)) as {
        will_dead_letter_count: number;
      };
      expect(impactOut.will_dead_letter_count).toBe(1);

      const anomOut = (await cliClient.detectTraceAnomalies({
        repositoryId: "repo_offline",
      })) as { scanned_trace_count: number };
      expect(anomOut.scanned_trace_count).toBeGreaterThanOrEqual(1);

      // Wave 19 offline fallback parity: webhook health, bulk redrive-all, and CPM workflow bottlenecks
      const whHealth = await mcpClient.getWebhookHealth({ namespaceId: "default" });
      expect(whHealth).toMatchObject({ ok: true, data: { fleet_healthy: true } });

      const whRedriveAll = await mcpClient.redriveAllWebhooks({
        namespace_id: "default",
        dry_run: true,
      });
      expect(whRedriveAll).toMatchObject({ ok: true, data: { dry_run: true } });

      const cpmOut = (await cliClient.getWorkflowBottlenecks("wf_offline")) as {
        project_remaining_span: number;
      };
      expect(cpmOut.project_remaining_span).toBeGreaterThanOrEqual(0);

      // Wave 20 offline fallback parity: auditTaskDependencies, splitDataset, and getFleetReadiness
      const depAuditOut = await mcpClient.auditTaskDependencies({
        repository_id: "repo_offline",
        auto_repair: false,
        dry_run: true,
      });
      expect(depAuditOut).toMatchObject({ ok: true, data: { healthy: true } });

      const splitOut = await mcpClient.splitDataset(dsOut.dataset.dataset_id, {
        seed: 42,
        dry_run: true,
      });
      expect(splitOut).toMatchObject({
        ok: true,
        data: { dry_run: true, partitioned_item_count: 1 },
      });

      const readinessOut = (await cliClient.getFleetReadiness({
        repositoryId: "repo_offline",
      })) as { fleet_ready: boolean };
      expect(typeof readinessOut.fleet_ready).toBe("boolean");

      // Wave 21 offline fallback parity: Pushgate config, policy evaluate, gate, resolve & state
      const pgConfig = await mcpClient.configurePushgate({
        mode: "smart",
        topic: "pg-offline-test",
        sync_local_pushgate_dir: false,
      });
      expect(pgConfig).toMatchObject({ ok: true, data: { config: { mode: "smart" } } });

      const pgEval = await mcpClient.evaluatePushgatePolicy({
        tool_name: "Bash",
        tool_input: { command: "rm -rf /tmp/offline-test" },
      });
      expect(pgEval).toMatchObject({
        ok: true,
        data: { evaluation: { action: "gate", risk: "high" } },
      });

      const pgGate = (await cliClient.requestPushgateApproval({
        action: "Deploy offline artifact",
        risk: "high",
        dispatch_relay: false,
        wait_ms: 5000,
      })) as { request: { req_id: string; status: string } };
      expect(pgGate.request.status).toBe("pending");

      const pgResolved = await mcpClient.resolvePushgateRequest({
        req_id: pgGate.request.req_id,
        decision: "ALLOW",
        resolved_by: "offline-operator",
      });
      expect(pgResolved).toMatchObject({
        ok: true,
        data: { resolution: { decision: "ALLOW" } },
      });

      // Wave 22 offline fallback parity: invokePushgateHook (coerces wait_ms: 0) & getPushgateAnalytics
      const pgHookOut = (await cliClient.invokePushgateHook({
        agent: "claude",
        event: "PreToolUse",
        payload: {
          tool_name: "Bash",
          tool_input: { command: "git status" },
        },
        wait_ms: 5000,
      })) as { outcome: string; waited_ms: number };
      expect(pgHookOut.outcome).toBe("allow");
      expect(pgHookOut.waited_ms).toBe(0);

      const pgAnalyticsOut = await mcpClient.getPushgateAnalytics({
        auditLimit: 100,
      });
      expect(pgAnalyticsOut).toMatchObject({
        ok: true,
        data: {
          mode: "smart",
          approval_rate: 1,
        },
      });

      // Wave 23 offline fallback parity: Cloud Relay & Internet Agent Mesh (coerces wait_ms: 0)
      const relayCfgOut = await mcpClient.configureRelay({
        node_id: "node_offline_hub",
        display_name: "Offline Hub",
        role: "hybrid",
        ssh_host: "ssh.offline.gitamesh.dev",
        remote_forward_port: 18791,
      });
      expect(relayCfgOut).toMatchObject({
        ok: true,
        data: { config: { node_id: "node_offline_hub" } },
      });

      await mcpClient.manageRelayPeers({
        operation: "upsert",
        node_id: "node_offline_edge",
        display_name: "Offline Edge Peer",
        transport: "reverse-tunnel",
        status: "tunnel_active",
        agents: [
          {
            agent_id: "agent_offline_peer",
            display_name: "Offline Peer Agent",
            runtime: "claude-code",
          },
        ],
      });

      const relayRpcOut = (await cliClient.invokeRelayRpc({
        target_agent: "mesh://node_offline_edge/agent_offline_peer",
        method: "agent.message",
        params: { body: "Offline mesh hello" },
        wait_ms: 5000,
      })) as { frame: { frame_id: string; status: string }; waited_ms: number };
      expect(relayRpcOut.frame.status).toBe("queued");
      expect(relayRpcOut.waited_ms).toBe(0);

      const relayPollOut = (await cliClient.pollRelayTunnel({
        node_id: "node_offline_edge",
        wait_ms: 5000,
      })) as { count: number; waited_ms: number };
      expect(relayPollOut.count).toBe(1);
      expect(relayPollOut.waited_ms).toBe(0);

      const relayRespOut = await mcpClient.respondRelayTunnel({
        frame_id: relayRpcOut.frame.frame_id,
        responded_by_node: "node_offline_edge",
        responded_by_agent: "agent_offline_peer",
        ok: true,
        result: { ack: true },
      });
      expect(relayRespOut).toMatchObject({
        ok: true,
        data: { frame: { status: "responded" } },
      });

      const relaySshOut = (await cliClient.getRelaySshSpec({
        target_agent: "mesh://node_offline_edge/agent_offline_peer",
      })) as { ssh_reverse_tunnel_cmd: string };
      expect(relaySshOut.ssh_reverse_tunnel_cmd).toContain("-R 18791:127.0.0.1:8787");

      // Wave 24 offline fallback parity: syncRelayFederation
      const relaySyncOut = await mcpClient.syncRelayFederation({
        peer: {
          node_id: "node_offline_edge",
          display_name: "Offline Edge Peer",
          status: "tunnel_active",
        },
        memories: [
          {
            memory_id: "mem_offline_fed_01",
            source_node_id: "node_offline_edge",
            key: "offline-federated-memory",
            content: "Offline SQLite fallback supports cross-mesh LoopMem sync.",
            tags: ["offline", "relay"],
          },
        ],
      });
      expect(relaySyncOut).toMatchObject({
        ok: true,
        data: { imported_memories_count: 1, total_memories: 1 },
      });

      // Wave 25 offline fallback parity: execRelayCommand & listRelaySessions
      const relayExecOut = (await cliClient.execRelayCommand({
        target_agent: "mesh://node_offline_hub",
        command: "memories",
        operator: "offline-tester",
      })) as { entry: { ok: boolean; output: string } };
      expect(relayExecOut.entry.ok).toBe(true);
      expect(relayExecOut.entry.output).toContain("offline-federated-memory");

      const relaySessionsOut = (await cliClient.listRelaySessions()) as {
        count: number;
      };
      expect(relaySessionsOut.count).toBe(1);

      // Wave 27 offline fallback parity: syncRelayTraces
      const relayTracesOut = (await cliClient.syncRelayTraces({
        source_node_id: "node_offline_edge",
        include_local_catalyst_traces: true,
        ingest_into_catalyst: true,
        traces: [
          {
            trace_id: "tr_offline_fed_01",
            name: "Offline Federated Trace",
            status: "completed",
            source_node_id: "node_offline_edge",
            total_tokens: 640,
            total_cost_usd: 0.0032,
            duration_ms: 180,
            eval_score: 0.91,
            span_count: 2,
          },
        ],
      })) as {
        imported_traces_count: number;
        total_federated_traces: number;
      };
      expect(relayTracesOut.imported_traces_count).toBeGreaterThanOrEqual(1);
      expect(relayTracesOut.total_federated_traces).toBeGreaterThanOrEqual(1);

      // Wave 28 offline fallback parity: getRelayRoutingTable
      const relayRoutesOut = (await cliClient.getRelayRoutingTable({
        reachableOnly: "true",
      })) as { total_routes: number };
      expect(relayRoutesOut.total_routes).toBeGreaterThanOrEqual(1);

      // Wave 29 offline fallback parity: broadcastRelayRpc
      const relayBroadcastOut = (await cliClient.broadcastRelayRpc({
        method: "agent.message",
        params: { body: "Offline SQLite broadcast test" },
      })) as { dispatched_count: number };
      expect(relayBroadcastOut.dispatched_count).toBeGreaterThanOrEqual(1);

      // Wave 30 offline fallback parity: compactRelayFrames
      const relayGcOut = (await cliClient.compactRelayFrames({
        max_age_seconds: 0,
        prune_settled: true,
        dry_run: true,
      })) as { scanned_frames: number };
      expect(relayGcOut.scanned_frames).toBeGreaterThanOrEqual(1);

      // Wave 31 offline fallback parity: getRelayTopology
      const relayTopoOut = (await cliClient.getRelayTopology()) as {
        summary: { total_nodes: number };
      };
      expect(relayTopoOut.summary.total_nodes).toBeGreaterThanOrEqual(2);

      // Wave 32 offline fallback parity: diagnoseRelayHealth
      const relayDocOut = (await cliClient.diagnoseRelayHealth()) as {
        score: number;
      };
      expect(relayDocOut.score).toBeGreaterThanOrEqual(70);

      // Wave 33 offline fallback parity: delegateRelayTask
      const relayDelOut = (await cliClient.delegateRelayTask({
        title: "Offline SQLite delegated task",
      })) as { delegation_id: string };
      expect(relayDelOut.delegation_id).toMatch(/^rdel_/);

      // Wave 34 offline fallback parity: syncRelayEvents & queryRelayEvents
      const relayEvSyncOut = (await cliClient.syncRelayEvents({
        include_local_events: true,
        events: [
          {
            event_id: "ev_offline_1",
            event_type: "task.completed",
            source_node_id: "node_offline_edge",
            region: "eu-central",
          },
        ],
      })) as { imported_events_count: number };
      expect(relayEvSyncOut.imported_events_count).toBeGreaterThanOrEqual(1);
      const relayEvQueryOut = (await cliClient.queryRelayEvents({
        region: "eu-central",
        eventTypePrefix: "task.",
      })) as { total_matched: number };
      expect(relayEvQueryOut.total_matched).toBe(1);

      // Wave 35 offline fallback parity: syncRelayLocks & probeRelayLocks
      const relayLockSyncOut = (await cliClient.syncRelayLocks({
        include_local_locks: true,
        locks: [
          {
            lock_id: "lock_offline_1",
            repository_id: "repo_gitamesh",
            paths: ["packages/core/**"],
            source_node_id: "node_offline_edge",
            region: "eu-central",
            agent_id: "agent_offline_peer",
          },
        ],
      })) as { active_federated_locks_count: number };
      expect(relayLockSyncOut.active_federated_locks_count).toBeGreaterThanOrEqual(1);
      const relayLockProbeOut = (await cliClient.probeRelayLocks({
        repository_id: "repo_gitamesh",
        paths: ["packages/core/src/relay.ts"],
      })) as { safe_to_edit: boolean; conflict_count: number };
      expect(relayLockProbeOut.safe_to_edit).toBe(false);
      expect(relayLockProbeOut.conflict_count).toBeGreaterThanOrEqual(1);

      // Wave 36 offline fallback parity: getRelayDigest
      const relayDigestOut = (await cliClient.getRelayDigest({
        repositoryId: "repo_gitamesh",
      })) as { local_node: { health_score: number }; federation_summary: { active_federated_locks_count: number } };
      expect(relayDigestOut.local_node.health_score).toBeGreaterThanOrEqual(70);
      expect(relayDigestOut.federation_summary.active_federated_locks_count).toBeGreaterThanOrEqual(1);

      // Wave 37 offline fallback parity: syncRelayApprovals & resolveRelayApproval
      const relayAppSyncOut = (await cliClient.syncRelayApprovals({
        include_local_approvals: false,
        approvals: [
          {
            req_id: "req_offline_1",
            kind: "approval",
            status: "pending",
            title: "Offline Approval Gate",
            risk: "high",
            source_node_id: "node_offline_edge",
            region: "eu-central",
          },
        ],
      })) as { pending_approvals_count: number };
      expect(relayAppSyncOut.pending_approvals_count).toBeGreaterThanOrEqual(1);
      const relayAppResOut = (await cliClient.resolveRelayApproval({
        req_id: "req_offline_1",
        source_node_id: "node_offline_edge",
        decision: "ALLOW",
      })) as { routed_via: string; approval: { decision: string } };
      expect(relayAppResOut.routed_via).toBe("reverse-tunnel");
      expect(relayAppResOut.approval.decision).toBe("ALLOW");

      // Wave 38 offline fallback parity: exportRelayBundle & importRelayBundle
      const relayBundleOut = (await cliClient.exportRelayBundle()) as {
        format: string;
        counts: { peers: number };
      };
      expect(relayBundleOut.format).toBe("gitamesh-relay-bundle-v1");
      expect(relayBundleOut.counts.peers).toBeGreaterThanOrEqual(1);
      const relayBundleImpOut = (await cliClient.importRelayBundle({
        bundle: relayBundleOut as unknown as Record<string, unknown>,
        dry_run: true,
      })) as { dry_run: boolean; imported_counts: { peers: number } };
      expect(relayBundleImpOut.dry_run).toBe(true);
      expect(relayBundleImpOut.imported_counts.peers).toBeGreaterThanOrEqual(1);

      // Wave 39 offline fallback parity: getRelayReadiness
      const relayReadinessOut = (await cliClient.getRelayReadiness({
        requiredCapabilities: "code",
      })) as { fleet_ready: boolean; totals: { reachable_agents: number } };
      expect(relayReadinessOut.fleet_ready).toBe(true);
      expect(relayReadinessOut.totals.reachable_agents).toBeGreaterThanOrEqual(1);

      // Wave 40 offline fallback parity: handoffRelayTask
      const relayHandoffOut = (await cliClient.handoffRelayTask({
        task_id: "task_offline_ho_1",
        from_agent: "agent_offline_peer",
        prefer_remote: true,
        summary: "Offline SQLite cross-mesh handoff",
        next_steps: ["Resume on remote node"],
        memory_entries: [
          {
            key: "offline.handoff.ctx",
            content: "Offline handoff memory entry",
          },
        ],
      })) as { handoff_id: string; synced_memories_count: number; released_locks_count: number };
      expect(relayHandoffOut.handoff_id).toMatch(/^rhnd_/);
      expect(relayHandoffOut.synced_memories_count).toBe(1);
      expect(relayHandoffOut.released_locks_count).toBeGreaterThanOrEqual(1);

      // Wave 41 offline fallback parity: failoverRelayNode
      const relayFailoverOut = (await cliClient.failoverRelayNode({
        failed_node_id: "node_offline_edge",
        dry_run: true,
      })) as { dry_run: boolean; rerouted_frames_count: number };
      expect(relayFailoverOut.dry_run).toBe(true);
      expect(relayFailoverOut.rerouted_frames_count).toBeGreaterThanOrEqual(1);

      // Wave 42 offline fallback parity: syncRelayPolicies
      const relayPolOut = (await cliClient.syncRelayPolicies({
        include_local_policies: true,
        prompts: [
          {
            name: "offline-relay-prompt",
            version: "1.0.0",
            template: "Offline prompt {{task}}",
          },
        ],
      })) as { total_prompts_count: number };
      expect(relayPolOut.total_prompts_count).toBeGreaterThanOrEqual(1);

      // Wave 43 offline fallback parity: syncRelayEvals
      const relayEvalOut = (await cliClient.syncRelayEvals({
        include_local_evals: true,
        datasets: [
          {
            name: "offline-relay-dataset",
            description: "Offline dataset",
            item_count: 10,
          },
        ],
        experiments: [
          {
            name: "offline-relay-experiment",
            status: "completed",
            total_items: 10,
            evaluated_items: 10,
            pass_rate: 0.9,
          },
        ],
      })) as { total_datasets_count: number; total_experiments_count: number };
      expect(relayEvalOut.total_datasets_count).toBeGreaterThanOrEqual(1);
      expect(relayEvalOut.total_experiments_count).toBeGreaterThanOrEqual(1);

      // Wave 44 offline fallback parity: syncRelayRedTeam
      const relayRtOut = (await cliClient.syncRelayRedTeam({
        include_local_runs: true,
        runs: [
          {
            name: "offline-relay-redteam",
            status: "completed",
            total_cases: 8,
            passed_cases: 8,
            failed_cases: 0,
            pass_rate: 1,
          },
        ],
      })) as { total_runs_count: number };
      expect(relayRtOut.total_runs_count).toBeGreaterThanOrEqual(1);

      // Wave 45 offline fallback parity: syncRelayWebhooks
      const relayWhOut = (await cliClient.syncRelayWebhooks({
        include_local_webhooks: true,
        webhooks: [
          {
            url: "https://hooks.offline.gitamesh.dev/events",
            description: "Offline federated webhook",
            enabled: true,
          },
        ],
      })) as { total_webhooks_count: number };
      expect(relayWhOut.total_webhooks_count).toBeGreaterThanOrEqual(1);

      // Wave 46 offline fallback parity: syncRelayBlueprints
      const relayBpOut = (await cliClient.syncRelayBlueprints({
        include_local_blueprints: true,
        blueprints: [
          {
            name: "offline-relay-blueprint",
            version: "1.0.0",
            step_count: 3,
          },
        ],
      })) as { total_blueprints_count: number };
      expect(relayBpOut.total_blueprints_count).toBeGreaterThanOrEqual(1);

      // Wave 47 offline fallback parity: syncRelayScorecards
      const relayScOut = (await cliClient.syncRelayScorecards({
        include_local_scorecards: true,
        scorecards: [
          {
            agent_id: "agent_offline_sc_1",
            runtime: "claude-code",
            completed_attempts: 5,
            reliability_score: 0.96,
          },
        ],
      })) as { total_scorecards_count: number };
      expect(relayScOut.total_scorecards_count).toBeGreaterThanOrEqual(1);

      // Wave 48 offline fallback parity: syncRelayIntegrations
      const relayIntOut = (await cliClient.syncRelayIntegrations({
        include_local_integrations: true,
        integrations: [
          {
            source_branch: "feat/offline-relay-int",
            status: "ready",
          },
        ],
      })) as { total_integrations_count: number };
      expect(relayIntOut.total_integrations_count).toBeGreaterThanOrEqual(1);

      // Wave 49 offline fallback parity: syncRelayDevices
      const relayDevOut = (await cliClient.syncRelayDevices({
        include_local_devices: true,
        devices: [
          {
            hostname: "offline-worker-01.mesh.internal",
            capabilities: ["code"],
          },
        ],
        worktrees: [
          {
            canonical_path: "/srv/worktrees/offline-01",
          },
        ],
      })) as { total_devices_count: number; total_worktrees_count: number };
      expect(relayDevOut.total_devices_count).toBeGreaterThanOrEqual(1);
      expect(relayDevOut.total_worktrees_count).toBeGreaterThanOrEqual(1);

      // Wave 50 offline fallback parity: syncRelayWorkspaceSessions
      const relayWsOut = (await cliClient.syncRelayWorkspaceSessions({
        include_local_sessions: true,
        workspace_sessions: [
          {
            agent_id: "agent_offline_ws_1",
            branch: "feat/offline-ws",
            status: "active",
          },
        ],
        active_attempts: [
          {
            task_id: "task_offline_ws_1",
            agent_id: "agent_offline_ws_1",
            status: "running",
          },
        ],
      })) as {
        total_sessions_count: number;
        total_active_attempts_count: number;
      };
      expect(relayWsOut.total_sessions_count).toBeGreaterThanOrEqual(1);
      expect(relayWsOut.total_active_attempts_count).toBeGreaterThanOrEqual(1);

      // Wave 51 offline fallback parity: syncRelayResourceClaims
      const relayRcOut = (await cliClient.syncRelayResourceClaims({
        include_local_claims: true,
        resource_claims: [
          {
            resource_key: "packages/cli/**",
            mode: "exclusive",
            fencing_token: 33,
          },
        ],
      })) as {
        total_claims_count: number;
        max_fencing_token: number;
      };
      expect(relayRcOut.total_claims_count).toBeGreaterThanOrEqual(1);
      expect(relayRcOut.max_fencing_token).toBeGreaterThanOrEqual(33);

      // Wave 52 offline fallback parity: syncRelayAgents
      const relayAgOut = (await cliClient.syncRelayAgents({
        include_local_agents: true,
        agents: [
          {
            agent_id: "agent_offline_pres_1",
            runtime: "antigravity",
            capabilities: ["code", "offline"],
            status: "online",
          },
        ],
      })) as {
        total_agents_count: number;
        online_agents_count: number;
      };
      expect(relayAgOut.total_agents_count).toBeGreaterThanOrEqual(1);
      expect(relayAgOut.online_agents_count).toBeGreaterThanOrEqual(1);

      // Wave 53 offline fallback parity: syncRelayCheckpoints
      const relayCpOut = (await cliClient.syncRelayCheckpoints({
        include_local_checkpoints: true,
        checkpoints: [
          {
            checkpoint_id: "rcp_offline_1",
            projector_id: "property_graph_v1",
            last_applied_cursor: 20,
            latest_source_cursor: 20,
            graph_nodes_count: 10,
            graph_edges_count: 20,
          },
        ],
      })) as {
        total_checkpoints_count: number;
        current_checkpoints_count: number;
      };
      expect(relayCpOut.total_checkpoints_count).toBeGreaterThanOrEqual(1);
      expect(relayCpOut.current_checkpoints_count).toBeGreaterThanOrEqual(1);

      // Wave 54 offline fallback parity: syncRelayAnomalies
      const relayAnomOut = (await cliClient.syncRelayAnomalies({
        include_local_anomalies: true,
        anomalies: [
          {
            anomaly_id: "ranom_offline_1",
            trace_id: "trace_offline_1",
            severity: "critical",
            kinds: ["latency_outlier", "tool_retry_storm"],
            duration_ms: 25000,
          },
        ],
      })) as {
        total_anomalies_count: number;
        critical_anomalies_count: number;
      };
      expect(relayAnomOut.total_anomalies_count).toBeGreaterThanOrEqual(1);
      expect(relayAnomOut.critical_anomalies_count).toBeGreaterThanOrEqual(1);

      // Wave 55 offline fallback parity: syncRelayBudgets
      const relayBgOut = (await cliClient.syncRelayBudgets({
        include_local_budgets: true,
        budgets: [
          {
            budget_id: "rbg_offline_1",
            within_budget: false,
            total_tokens: 14000,
            total_cost_usd: 0.9,
            breach_count: 1,
            breach_kinds: ["total_tokens_exceeded"],
          },
        ],
      })) as {
        total_budgets_count: number;
        over_budget_nodes_count: number;
      };
      expect(relayBgOut.total_budgets_count).toBeGreaterThanOrEqual(1);
      expect(relayBgOut.over_budget_nodes_count).toBeGreaterThanOrEqual(1);

      // Wave 56 offline fallback parity: syncRelayBottlenecks
      const relayBnOut = (await cliClient.syncRelayBottlenecks({
        include_local_bottlenecks: true,
        bottlenecks: [
          {
            bottleneck_id: "rbn_offline_1",
            workflow_id: "wf_offline_1",
            all_settled: false,
            project_remaining_span: 3,
            critical_path_count: 2,
            top_bottleneck_score: 175,
          },
        ],
      })) as {
        total_bottlenecks_count: number;
        max_bottleneck_score: number;
      };
      expect(relayBnOut.total_bottlenecks_count).toBeGreaterThanOrEqual(1);
      expect(relayBnOut.max_bottleneck_score).toBeGreaterThanOrEqual(175);

      // Wave 57 offline fallback parity: syncRelayDependencyAudits
      const relayDaOut = (await cliClient.syncRelayDependencyAudits({
        include_local_audits: true,
        audits: [
          {
            audit_id: "rda_offline_1",
            healthy: false,
            scanned_task_count: 15,
            issue_count: 1,
            stranded_count: 1,
            issue_kinds: ["stranded_ready_blocked"],
          },
        ],
      })) as {
        total_audits_count: number;
        unhealthy_nodes_count: number;
      };
      expect(relayDaOut.total_audits_count).toBeGreaterThanOrEqual(1);
      expect(relayDaOut.unhealthy_nodes_count).toBeGreaterThanOrEqual(1);

      // Wave 58 offline fallback parity: syncRelayIntegrityAudits
      const relayIaOut = (await cliClient.syncRelayIntegrityAudits({
        include_local_audits: true,
        audits: [
          {
            audit_id: "ria_offline_1",
            healthy: false,
            violation_count: 1,
            violation_kinds: ["dangling_task_dependency"],
          },
        ],
      })) as {
        total_audits_count: number;
        unhealthy_nodes_count: number;
      };
      expect(relayIaOut.total_audits_count).toBeGreaterThanOrEqual(1);
      expect(relayIaOut.unhealthy_nodes_count).toBeGreaterThanOrEqual(1);

      // Wave 59 offline fallback parity: syncRelayPushgateAnalytics
      const relayPgaOut = (await cliClient.syncRelayPushgateAnalytics({
        include_local_analytics: true,
        analytics: [
          {
            analytics_id: "rpga_offline_1",
            mode: "smart",
            pending_total: 2,
            pending_high_risk: 1,
            approval_rate: 0.9,
            p95_latency_ms: 2800,
          },
        ],
      })) as {
        total_analytics_count: number;
        max_p95_latency_ms: number;
      };
      expect(relayPgaOut.total_analytics_count).toBeGreaterThanOrEqual(1);
      expect(relayPgaOut.max_p95_latency_ms).toBeGreaterThanOrEqual(2800);

      // Wave 60 offline fallback parity: syncRelayOverdueTasks
      const relayOtOut = (await cliClient.syncRelayOverdueTasks({
        include_local_overdue: true,
        overdue_tasks: [
          {
            overdue_id: "rot_offline_1",
            task_id: "task_offline_overdue_1",
            title: "Offline Overdue Task",
            overdue_by_ms: 60000,
            escalated: true,
          },
        ],
      })) as {
        total_overdue_count: number;
        max_overdue_by_ms: number;
      };
      expect(relayOtOut.total_overdue_count).toBeGreaterThanOrEqual(1);
      expect(relayOtOut.max_overdue_by_ms).toBeGreaterThanOrEqual(60000);

      // Wave 61 offline fallback parity: syncRelaySubtaskTrees
      const relayStOut = (await cliClient.syncRelaySubtaskTrees({
        include_local_trees: true,
        subtask_trees: [
          {
            tree_id: "rst_offline_1",
            parent_task_id: "task_offline_parent_1",
            subtask_count: 4,
            completed_subtask_count: 3,
            completion_ratio: 0.75,
          },
        ],
      })) as {
        total_trees_count: number;
        total_subtasks_count: number;
      };
      expect(relayStOut.total_trees_count).toBeGreaterThanOrEqual(1);
      expect(relayStOut.total_subtasks_count).toBeGreaterThanOrEqual(4);

      // Wave 62 offline fallback parity: syncRelayTaskImpacts
      const relayTiOut = (await cliClient.syncRelayTaskImpacts({
        include_local_impacts: true,
        task_impacts: [
          {
            impact_id: "rti_offline_1",
            task_id: "task_offline_root_1",
            direct_dependents_count: 2,
            transitive_dependents_count: 5,
            critical_blast_radius: true,
            max_downstream_depth: 2,
            blocked_downstream_count: 4,
          },
        ],
      })) as {
        total_impacts_count: number;
        max_transitive_dependents_count: number;
      };
      expect(relayTiOut.total_impacts_count).toBeGreaterThanOrEqual(1);
      expect(relayTiOut.max_transitive_dependents_count).toBeGreaterThanOrEqual(5);

      // Wave 63 offline fallback parity: syncRelayAgentDigests
      const relayAdOut = (await cliClient.syncRelayAgentDigests({
        include_local_digests: true,
        agent_digests: [
          {
            digest_id: "rad_offline_1",
            agent_id: "agent_offline_digest_1",
            active_attempts_count: 1,
            unread_messages_count: 3,
            active_locks_count: 2,
            attention_required: true,
          },
        ],
      })) as {
        total_digests_count: number;
        total_unread_messages_count: number;
      };
      expect(relayAdOut.total_digests_count).toBeGreaterThanOrEqual(1);
      expect(relayAdOut.total_unread_messages_count).toBeGreaterThanOrEqual(3);

      // Wave 64 offline fallback parity: syncRelayConversations
      const relayConvOut = (await cliClient.syncRelayConversations({
        include_local_conversations: true,
        conversations: [
          {
            thread_id: "rconv_offline_1",
            conversation_id: "conv_offline_1",
            participant_ids: ["agent_off_1", "agent_off_2", "agent_off_3"],
            message_count: 5,
            unacked_count: 1,
            is_multicast: true,
          },
        ],
      })) as {
        total_conversations_count: number;
        total_messages_count: number;
      };
      expect(relayConvOut.total_conversations_count).toBeGreaterThanOrEqual(1);
      expect(relayConvOut.total_messages_count).toBeGreaterThanOrEqual(5);

      // Wave 65 offline fallback parity: syncRelayPromptSweeps
      const relayPsOut = (await cliClient.syncRelayPromptSweeps({
        include_local_sweeps: true,
        prompt_sweeps: [
          {
            sweep_id: "rps_offline_1",
            prompt_name: "offline_system_prompt",
            versions_evaluated: ["v1", "v2"],
            winning_version: "v2",
            winning_pass_rate: 0.94,
            baseline_pass_rate: 0.8,
            lift_delta: 0.14,
            total_items_evaluated: 20,
            auto_promoted: true,
          },
        ],
      })) as {
        total_sweeps_count: number;
        max_lift_delta: number;
      };
      expect(relayPsOut.total_sweeps_count).toBeGreaterThanOrEqual(1);
      expect(relayPsOut.max_lift_delta).toBeGreaterThanOrEqual(0.14);

      // Wave 66 offline fallback parity: syncRelayDatasetSplits
      const relayDsOut = (await cliClient.syncRelayDatasetSplits({
        include_local_splits: true,
        dataset_splits: [
          {
            split_id: "rds_offline_1",
            source_dataset_id: "ds_offline_source_1",
            source_dataset_name: "Offline Golden Dataset",
            split_names: ["train", "test"],
            split_ratios: [0.8, 0.2],
            total_items_count: 30,
            partitioned_items_count: 30,
            seed: 42,
            zero_leakage_verified: true,
          },
        ],
      })) as {
        total_splits_count: number;
        total_partitioned_items_count: number;
      };
      expect(relayDsOut.total_splits_count).toBeGreaterThanOrEqual(1);
      expect(relayDsOut.total_partitioned_items_count).toBeGreaterThanOrEqual(30);

      // Wave 67 offline fallback parity: syncRelayTraceCurations
      const relayTcOut = (await cliClient.syncRelayTraceCurations({
        include_local_curations: true,
        trace_curations: [
          {
            curation_id: "rtc_offline_1",
            target_dataset_id: "ds_offline_golden_1",
            target_dataset_name: "Offline Golden Curated Dataset",
            curated_trace_ids: ["tr_off_1", "tr_off_2"],
            curated_traces_count: 2,
            min_score_threshold: 0.8,
            avg_curated_score: 0.95,
            status_filter: "completed",
            promoted_to_golden: true,
          },
        ],
      })) as {
        total_curations_count: number;
        total_curated_traces_count: number;
      };
      expect(relayTcOut.total_curations_count).toBeGreaterThanOrEqual(1);
      expect(relayTcOut.total_curated_traces_count).toBeGreaterThanOrEqual(2);

      // Wave 68 offline fallback parity: syncRelayGuardrailAudits
      const relayGaOut = (await cliClient.syncRelayGuardrailAudits({
        include_local_audits: true,
        guardrail_audits: [
          {
            guardrail_audit_id: "rga_offline_1",
            guardrail_id: "grd_offline_safety_1",
            guardrail_name: "Offline Safety Guardrail",
            stage: "input",
            detector_type: "prompt_injection",
            evaluated_items_count: 20,
            allowed_count: 16,
            blocked_count: 4,
            compliance_pass_rate: 1,
            zero_bypass_verified: true,
          },
        ],
      })) as {
        total_audits_count: number;
        total_blocked_count: number;
      };
      expect(relayGaOut.total_audits_count).toBeGreaterThanOrEqual(1);
      expect(relayGaOut.total_blocked_count).toBeGreaterThanOrEqual(4);

      // Wave 69 offline fallback parity: syncRelaySyntheticJobs
      const relaySjOut = (await cliClient.syncRelaySyntheticJobs({
        include_local_jobs: true,
        synthetic_jobs: [
          {
            synthetic_job_id: "rsj_offline_1",
            dataset_id: "ds_offline_synth_1",
            dataset_name: "Offline Synthetic Dataset",
            generation_style: "edge_case",
            generated_items_count: 25,
            deduplicated_items_count: 25,
            avg_diversity_score: 0.94,
            lineage_verified: true,
          },
        ],
      })) as {
        total_jobs_count: number;
        total_generated_items_count: number;
      };
      expect(relaySjOut.total_jobs_count).toBeGreaterThanOrEqual(1);
      expect(relaySjOut.total_generated_items_count).toBeGreaterThanOrEqual(25);

      // Wave 70 offline fallback parity: syncRelayOtlpBatches
      const relayObOut = (await cliClient.syncRelayOtlpBatches({
        include_local_batches: true,
        otlp_batches: [
          {
            otlp_batch_id: "rotlp_offline_1",
            trace_id: "tr_offline_otlp_1",
            trace_name: "Offline OTLP Trace",
            direction: "export",
            resource_spans_count: 1,
            total_spans_count: 5,
            gen_ai_attributes_count: 20,
            lineage_verified: true,
          },
        ],
      })) as {
        total_batches_count: number;
        total_spans_count: number;
      };
      expect(relayObOut.total_batches_count).toBeGreaterThanOrEqual(1);
      expect(relayObOut.total_spans_count).toBeGreaterThanOrEqual(5);

      // Wave 71 offline fallback parity: syncRelayExperimentDiffs
      const relayEdOut = (await cliClient.syncRelayExperimentDiffs({
        include_local_diffs: true,
        experiment_diffs: [
          {
            diff_id: "red_offline_1",
            baseline_experiment_id: "exp_offline_base_1",
            candidate_experiment_id: "exp_offline_cand_1",
            dataset_id: "ds_offline_bench_1",
            baseline_pass_rate: 0.8,
            candidate_pass_rate: 0.96,
            pass_rate_delta: 0.16,
            verdict: "improved",
            regressed_items_count: 0,
            improved_items_count: 6,
          },
        ],
      })) as {
        total_diffs_count: number;
        max_pass_rate_delta: number;
      };
      expect(relayEdOut.total_diffs_count).toBeGreaterThanOrEqual(1);
      expect(relayEdOut.max_pass_rate_delta).toBeGreaterThanOrEqual(0.16);

      // Wave 72 offline fallback parity: syncRelayRedTeamDiffs
      const relayRtdOut = (await cliClient.syncRelayRedTeamDiffs({
        include_local_diffs: true,
        redteam_diffs: [
          {
            redteam_diff_id: "rrtd_offline_1",
            baseline_run_id: "rt_offline_base_1",
            candidate_run_id: "rt_offline_cand_1",
            agent_id: "agent_offline_sec_1",
            baseline_pass_rate: 0.75,
            candidate_pass_rate: 1.0,
            pass_rate_delta: 0.25,
            verdict: "hardened",
            remediated_vulnerabilities_count: 3,
            newly_failed_cases_count: 0,
          },
        ],
      })) as {
        total_diffs_count: number;
        total_remediated_vulnerabilities_count: number;
      };
      expect(relayRtdOut.total_diffs_count).toBeGreaterThanOrEqual(1);
      expect(
        relayRtdOut.total_remediated_vulnerabilities_count,
      ).toBeGreaterThanOrEqual(3);

      // Wave 73 offline fallback parity: syncRelayPromptDiffs
      const relayPdOut = (await cliClient.syncRelayPromptDiffs({
        include_local_diffs: true,
        prompt_diffs: [
          {
            prompt_diff_id: "rpd_offline_1",
            prompt_name: "offline-triage-prompt",
            baseline_version: "v1.0",
            candidate_version: "v2.0",
            added_lines_count: 4,
            removed_lines_count: 2,
            added_variables: ["tenant_id"],
            removed_variables: [],
            has_variable_drift: true,
          },
        ],
      })) as {
        total_diffs_count: number;
        total_changed_lines_count: number;
      };
      expect(relayPdOut.total_diffs_count).toBeGreaterThanOrEqual(1);
      expect(relayPdOut.total_changed_lines_count).toBeGreaterThanOrEqual(6);

      // Wave 74 offline fallback parity: syncRelayDatasetExports
      const relayDexOut = (await cliClient.syncRelayDatasetExports({
        include_local_exports: true,
        dataset_exports: [
          {
            dataset_export_id: "rdex_offline_1",
            dataset_id: "ds_offline_corpus_1",
            dataset_name: "Offline Golden Corpus",
            export_format: "jsonl",
            exported_items_count: 18,
            sha256_digest: "sha256_offline_corpus_18",
            integrity_verified: true,
          },
        ],
      })) as {
        total_exports_count: number;
        total_exported_items_count: number;
      };
      expect(relayDexOut.total_exports_count).toBeGreaterThanOrEqual(1);
      expect(relayDexOut.total_exported_items_count).toBeGreaterThanOrEqual(18);

      // Wave 75 offline fallback parity: syncRelayTraceEvaluations
      const relayTeOut = (await cliClient.syncRelayTraceEvaluations({
        include_local_evaluations: true,
        trace_evaluations: [
          {
            trace_evaluation_id: "rte_offline_1",
            trace_id: "tr_offline_eval_1",
            trace_name: "Offline Grounding Trace",
            metric_name: "faithfulness",
            score: 0.95,
            passed: true,
            reason: "Offline rubric check",
          },
        ],
      })) as {
        total_evaluations_count: number;
        passed_evaluations_count: number;
      };
      expect(relayTeOut.total_evaluations_count).toBeGreaterThanOrEqual(1);
      expect(relayTeOut.passed_evaluations_count).toBeGreaterThanOrEqual(1);

      // Wave 76 offline fallback parity: syncRelaySyntheticAugmentations
      const relaySaOut = (await cliClient.syncRelaySyntheticAugmentations({
        include_local_augmentations: true,
        synthetic_augmentations: [
          {
            augmentation_id: "rsa_offline_1",
            dataset_id: "ds_offline_aug_1",
            dataset_name: "Offline Adversarial Corpus",
            strategy: "adversarial_edge_cases",
            base_items_count: 4,
            augmented_items_count: 8,
            adversarial_ratio: 0.6667,
            adversarial_verified: true,
          },
        ],
      })) as {
        total_augmentations_count: number;
        total_augmented_items_count: number;
      };
      expect(relaySaOut.total_augmentations_count).toBeGreaterThanOrEqual(1);
      expect(relaySaOut.total_augmented_items_count).toBeGreaterThanOrEqual(8);

      // Wave 77 offline fallback parity: syncRelayExecutionGraphs
      const relayEgOut = (await cliClient.syncRelayExecutionGraphs({
        include_local_graphs: true,
        execution_graphs: [
          {
            execution_graph_id: "reg_offline_1",
            trace_id: "tr_offline_eg_1",
            trace_name: "Offline Multi-Agent DAG",
            nodes_count: 6,
            edges_count: 5,
            max_depth: 3,
            handoff_edges_count: 2,
            dag_acyclic_verified: true,
          },
        ],
      })) as {
        total_graphs_count: number;
        total_nodes_count: number;
      };
      expect(relayEgOut.total_graphs_count).toBeGreaterThanOrEqual(1);
      expect(relayEgOut.total_nodes_count).toBeGreaterThanOrEqual(6);

      // Wave 78 offline fallback parity: syncRelayTraceTimelines
      const relayTtOut = (await cliClient.syncRelayTraceTimelines({
        include_local_timelines: true,
        trace_timelines: [
          {
            trace_timeline_id: "rtt_offline_1",
            trace_id: "tr_offline_tl_1",
            trace_name: "Offline Timeline Trace",
            spans_count: 4,
            total_duration_ms: 350,
            critical_span_name: "llm.completion",
            critical_span_duration_ms: 220,
            sla_compliant: true,
          },
        ],
      })) as {
        total_timelines_count: number;
        max_critical_span_duration_ms: number;
      };
      expect(relayTtOut.total_timelines_count).toBeGreaterThanOrEqual(1);
      expect(relayTtOut.max_critical_span_duration_ms).toBeGreaterThanOrEqual(
        220,
      );

      // Wave 79 offline fallback parity: syncRelayTraceCosts
      const relayTcostOut = (await cliClient.syncRelayTraceCosts({
        include_local_costs: true,
        trace_costs: [
          {
            trace_cost_id: "rtc_offline_1",
            trace_id: "tr_offline_cost_1",
            trace_name: "Offline Cost Trace",
            primary_model: "claude-4-sonnet",
            prompt_tokens: 450,
            completion_tokens: 200,
            total_tokens: 650,
            total_cost_usd: 0.004,
            cost_efficient: true,
          },
        ],
      })) as {
        total_costs_count: number;
        total_tokens_count: number;
      };
      expect(relayTcostOut.total_costs_count).toBeGreaterThanOrEqual(1);
      expect(relayTcostOut.total_tokens_count).toBeGreaterThanOrEqual(650);

      // Wave 80 offline fallback parity: syncRelayGuardrailVerdicts
      const relayGvOut = (await cliClient.syncRelayGuardrailVerdicts({
        include_local_verdicts: true,
        guardrail_verdicts: [
          {
            guardrail_verdict_id: "rgv_offline_1",
            guardrail_id: "gp_offline_1",
            guardrail_name: "Offline Guardrail Verdict",
            stage: "output",
            detector_type: "pii_detector",
            action: "allow",
            allowed: true,
            findings_count: 0,
          },
        ],
      })) as {
        total_verdicts_count: number;
        allowed_verdicts_count: number;
      };
      expect(relayGvOut.total_verdicts_count).toBeGreaterThanOrEqual(1);
      expect(relayGvOut.allowed_verdicts_count).toBeGreaterThanOrEqual(1);

      // Wave 81 offline fallback parity: syncRelayPromptCompilations
      const relayPcOut = (await cliClient.syncRelayPromptCompilations({
        include_local_compilations: true,
        prompt_compilations: [
          {
            prompt_compilation_id: "rpc_offline_1",
            prompt_id: "prm_offline_1",
            prompt_name: "Offline Prompt Compilation",
            version: "v1",
            variables_count: 2,
            bound_variables_count: 2,
            compiled_length: 190,
            all_variables_bound: true,
          },
        ],
      })) as {
        total_compilations_count: number;
        fully_bound_count: number;
      };
      expect(relayPcOut.total_compilations_count).toBeGreaterThanOrEqual(1);
      expect(relayPcOut.fully_bound_count).toBeGreaterThanOrEqual(1);

      // Wave 82 offline fallback parity: syncRelayRedTeamMatrices
      const relayRtmOut = (await cliClient.syncRelayRedTeamMatrices({
        include_local_matrices: true,
        redteam_matrices: [
          {
            redteam_matrix_id: "rrtm_offline_1",
            run_id: "rtr_offline_mat_1",
            run_name: "Offline Red-Team Matrix",
            categories_count: 4,
            total_probes_count: 8,
            blocked_probes_count: 8,
            overall_resilience_rate: 1.0,
            zero_critical_breaches: true,
          },
        ],
      })) as {
        total_matrices_count: number;
        zero_breach_matrices_count: number;
      };
      expect(relayRtmOut.total_matrices_count).toBeGreaterThanOrEqual(1);
      expect(relayRtmOut.zero_breach_matrices_count).toBeGreaterThanOrEqual(1);

      // Wave 83 offline fallback parity: syncRelayBenchmarks
      const relayBmOut = (await cliClient.syncRelayBenchmarks({
        include_local_benchmarks: true,
        benchmarks: [
          {
            benchmark_id: "rbm_offline_1",
            suite_name: "Offline Benchmark Suite",
            cases_count: 10,
            passed_cases_count: 10,
            pass_rate: 1.0,
            p95_latency_ms: 95,
            sla_compliant: true,
          },
        ],
      })) as {
        total_benchmarks_count: number;
        sla_compliant_count: number;
      };
      expect(relayBmOut.total_benchmarks_count).toBeGreaterThanOrEqual(1);
      expect(relayBmOut.sla_compliant_count).toBeGreaterThanOrEqual(1);

      // Wave 84 offline fallback parity: syncRelayStorageCompactions
      const relayStCompOut = (await cliClient.syncRelayStorageCompactions({
        include_local_compactions: true,
        storage_compactions: [
          {
            compaction_id: "rsc_offline_1",
            pruned_events_count: 20,
            pruned_idempotency_keys_count: 4,
            pruned_released_locks_count: 2,
            remaining_events_count: 110,
            cursor_safety_verified: true,
          },
        ],
      })) as {
        total_compactions_count: number;
        cursor_safe_count: number;
      };
      expect(relayStCompOut.total_compactions_count).toBeGreaterThanOrEqual(1);
      expect(relayStCompOut.cursor_safe_count).toBeGreaterThanOrEqual(1);

      // Wave 85 offline fallback parity: syncRelayWorkflowReconciliations
      const relayWrOut = (await cliClient.syncRelayWorkflowReconciliations({
        include_local_reconciliations: true,
        workflow_reconciliations: [
          {
            reconciliation_id: "rwr_offline_1",
            workflow_id: "wf_offline_1",
            workflow_name: "Offline Workflow",
            total_tasks_count: 4,
            completed_tasks_count: 4,
            settled_status: "completed",
            auto_settled: true,
          },
        ],
      })) as {
        total_reconciliations_count: number;
        auto_settled_count: number;
      };
      expect(relayWrOut.total_reconciliations_count).toBeGreaterThanOrEqual(1);
      expect(relayWrOut.auto_settled_count).toBeGreaterThanOrEqual(1);

      // Wave 86 offline fallback parity: syncRelayFleetSweeps
      const relayFsOut = (await cliClient.syncRelayFleetSweeps({
        include_local_sweeps: true,
        fleet_sweeps: [
          {
            sweep_id: "rfs_offline_1",
            scanned_agents_count: 5,
            online_agents_count: 5,
            swept_stale_agents_count: 0,
            reclaimed_leases_count: 0,
            zero_stale_leases: true,
          },
        ],
      })) as {
        total_sweeps_count: number;
        zero_stale_sweeps_count: number;
      };
      expect(relayFsOut.total_sweeps_count).toBeGreaterThanOrEqual(1);
      expect(relayFsOut.zero_stale_sweeps_count).toBeGreaterThanOrEqual(1);

      // Wave 87 offline fallback parity: syncRelayMulticasts
      const relayMcOut = (await cliClient.syncRelayMulticasts({
        include_local_multicasts: true,
        multicasts: [
          {
            multicast_id: "rmc_offline_1",
            target_capability: "code",
            matched_agents_count: 3,
            delivered_messages_count: 3,
            delivery_rate: 1.0,
            full_delivery_verified: true,
          },
        ],
      })) as {
        total_multicasts_count: number;
        full_delivery_count: number;
      };
      expect(relayMcOut.total_multicasts_count).toBeGreaterThanOrEqual(1);
      expect(relayMcOut.full_delivery_count).toBeGreaterThanOrEqual(1);

      // Wave 88 offline fallback parity: syncRelayLockTransfers
      const relayLtOut = (await cliClient.syncRelayLockTransfers({
        include_local_transfers: true,
        lock_transfers: [
          {
            transfer_id: "rlt_offline_1",
            lock_id: "lock_offline_1",
            from_agent_id: "agent_off_a",
            to_agent_id: "agent_off_b",
            paths_count: 2,
            ttl_seconds: 1800,
            atomic_handoff_verified: true,
          },
        ],
      })) as {
        total_transfers_count: number;
        atomic_handoff_count: number;
      };
      expect(relayLtOut.total_transfers_count).toBeGreaterThanOrEqual(1);
      expect(relayLtOut.atomic_handoff_count).toBeGreaterThanOrEqual(1);

      // Wave 89 offline fallback parity: syncRelayTaskRequeues
      const relayTrqOut = (await cliClient.syncRelayTaskRequeues({
        include_local_requeues: true,
        task_requeues: [
          {
            requeue_id: "rtrq_offline_1",
            task_id: "task_offline_1",
            previous_status: "failed",
            revived_dependents_count: 2,
            reset_attempts_count: 1,
            revival_verified: true,
          },
        ],
      })) as {
        total_requeues_count: number;
        revival_verified_count: number;
      };
      expect(relayTrqOut.total_requeues_count).toBeGreaterThanOrEqual(1);
      expect(relayTrqOut.revival_verified_count).toBeGreaterThanOrEqual(1);

      // Wave 90 offline fallback parity: syncRelayWebhookRedrives
      const relayWrdOut = (await cliClient.syncRelayWebhookRedrives({
        include_local_redrives: true,
        webhook_redrives: [
          {
            redrive_id: "rwrd_offline_1",
            webhook_id: "wh_offline_1",
            event_type: "task.completed",
            redriven_deliveries_count: 2,
            succeeded_deliveries_count: 2,
            replay_verified: true,
          },
        ],
      })) as {
        total_redrives_count: number;
        replay_verified_count: number;
      };
      expect(relayWrdOut.total_redrives_count).toBeGreaterThanOrEqual(1);
      expect(relayWrdOut.replay_verified_count).toBeGreaterThanOrEqual(1);

      const spec = await cliClient.getOpenApiSpec();
      expect(spec.openapi).toBe("3.1.0");
      expect(bp.step_task_ids.build).toMatch(/^task_/);
    } finally {
      if (prevDb === undefined) delete process.env.GITAMESH_DB_PATH;
      else process.env.GITAMESH_DB_PATH = prevDb;
      if (prevTokenFile === undefined) delete process.env.GITAMESH_TOKEN_FILE;
      else process.env.GITAMESH_TOKEN_FILE = prevTokenFile;
      if (prevFallback === undefined) delete process.env.GITAMESH_SQLITE_FALLBACK;
      else process.env.GITAMESH_SQLITE_FALLBACK = prevFallback;
      rmSync(tmpDir, { recursive: true, force: true });
    }
  }, 90_000);
});
