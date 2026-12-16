import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createInMemorySqliteStorage,
  type SqliteStorageAdapter,
} from "@gitamesh/storage-sqlite";
import { signRelayFrame } from "@gitamesh/core";
import { buildServer } from "../src/server.js";
import { mintToken } from "../src/auth.js";

describe("Cloud Relay, Reverse-Tunnel Agent Bridge & Federated Internet Mesh (/v1/relay/*)", () => {
  let storage: SqliteStorageAdapter;

  beforeEach(() => {
    storage = createInMemorySqliteStorage();
  });

  afterEach(() => {
    storage.close();
  });

  it("configures Relay Hub & Edge peers, federates agent/tool directories, generates SSH reverse-tunnel specs & Cloud Worker manifests, and executes local + direct-HTTPS RPCs", async () => {
    const httpCalls: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      httpCalls.push({ url, headers, body });
      return new Response(
        JSON.stringify({
          result: {
            remote_handled: true,
            echo_tool: body.tool_name,
            echo_params: body.params,
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const { app } = buildServer({
      storage,
      logger: false,
      rateLimitPerMinute: 1000,
      webhookFetchImpl: mockFetch,
    });
    await app.ready();

    const { rawToken: token } = mintToken(storage, [
      "repository:read",
      "repository:write",
      "task:read",
      "task:create",
      "task:complete",
      "agent:read",
      "agent:register",
      "admin",
    ]);
    const headers = { authorization: `Bearer ${token}` };

    // Register a local agent
    const localAgentRes = await app.inject({
      method: "POST",
      url: "/v1/agents",
      headers,
      payload: {
        display_name: "Local Claude Code",
        runtime: "claude-code",
        capabilities: ["code", "mesh"],
      },
    });
    const localAgentId = localAgentRes.json().agent.agent_id as string;

    // Configure local node as Cloud Relay Hub
    const cfgRes = await app.inject({
      method: "POST",
      url: "/v1/relay/config",
      headers,
      payload: {
        node_id: "node_cloud_hub_us",
        display_name: "Gitamesh US Cloud Hub",
        role: "hub",
        region: "us-east-1",
        public_url: "https://relay.gitamesh.dev",
        ssh_host: "relay.gitamesh.dev",
        ssh_port: 2222,
        ssh_user: "mesh",
        remote_forward_port: 18787,
        shared_secret: "relay_secret_0123456789abcdef0123456789abcdef",
      },
    });
    expect(cfgRes.statusCode).toBe(200);
    expect(cfgRes.json().config.node_id).toBe("node_cloud_hub_us");
    expect(cfgRes.json().config.role).toBe("hub");
    expect(cfgRes.json().config.has_shared_secret).toBe(true);

    // Register two remote peers:
    // 1. Direct-HTTPS peer in EU
    const peerEuRes = await app.inject({
      method: "POST",
      url: "/v1/relay/peers",
      headers,
      payload: {
        operation: "upsert",
        node_id: "node_eu_cluster",
        display_name: "EU Agent Cluster",
        role: "hybrid",
        region: "eu-west-1",
        endpoint_url: "https://eu-relay.example.com",
        transport: "direct-https",
        shared_secret: "eu_peer_secret_1234567890abcdef",
        agents: [
          {
            agent_id: "agent_eu_codex",
            display_name: "EU Codex Worker",
            runtime: "codex",
            capabilities: ["code", "deploy"],
          },
        ],
        tools: [
          {
            name: "eu.k8s.status",
            description: "Inspect EU Kubernetes cluster health",
            agent_id: "agent_eu_codex",
          },
        ],
      },
    });
    expect(peerEuRes.statusCode).toBe(200);
    expect(peerEuRes.json().peer.node_id).toBe("node_eu_cluster");
    expect(peerEuRes.json().peer.agents[0].address).toBe(
      "mesh://node_eu_cluster/agent_eu_codex",
    );

    // 2. NAT/Firewalled edge laptop using reverse-tunnel
    const peerEdgeRes = await app.inject({
      method: "POST",
      url: "/v1/relay/peers",
      headers,
      payload: {
        operation: "upsert",
        node_id: "node_macbook_edge",
        display_name: "Developer MacBook Edge",
        role: "edge",
        region: "us-west-2",
        transport: "reverse-tunnel",
        ssh_host: "relay.gitamesh.dev",
        ssh_port: 2222,
        ssh_user: "connor",
        shared_secret: "edge_secret_abcdef0123456789",
        agents: [
          {
            agent_id: "agent_agy_edge",
            display_name: "Antigravity Edge Session",
            runtime: "antigravity",
            capabilities: ["code", "browser"],
          },
        ],
      },
    });
    expect(peerEdgeRes.statusCode).toBe(200);
    expect(peerEdgeRes.json().peer.status).toBe("tunnel_active");

    // Verify federated state snapshot (local + EU + Edge agents & tools)
    const stateRes = await app.inject({
      method: "GET",
      url: "/v1/relay/state",
      headers,
    });
    expect(stateRes.statusCode).toBe(200);
    const state = stateRes.json();
    expect(state.counts.peers_total).toBe(2);
    expect(state.counts.federated_agents_total).toBe(3);
    expect(
      state.federated_agents.map((a: { address: string }) => a.address),
    ).toEqual(
      expect.arrayContaining([
        `mesh://node_cloud_hub_us/${localAgentId}`,
        "mesh://node_eu_cluster/agent_eu_codex",
        "mesh://node_macbook_edge/agent_agy_edge",
      ]),
    );

    // Local RPC via mesh:// address (agent.message)
    const localRpc = await app.inject({
      method: "POST",
      url: "/v1/relay/rpc",
      headers,
      payload: {
        target_agent: `mesh://node_cloud_hub_us/${localAgentId}`,
        method: "agent.message",
        params: {
          body: "Hello local Claude from federated mesh!",
        },
        source_node_id: "node_macbook_edge",
        source_agent: "agent_agy_edge",
      },
    });
    expect(localRpc.statusCode).toBe(200);
    expect(localRpc.json().routed_via).toBe("local");
    expect(localRpc.json().frame.status).toBe("responded");
    expect(localRpc.json().frame.response.result.delivered_locally).toBe(true);

    // Direct-HTTPS RPC to EU cluster (mcp.call)
    const euRpc = await app.inject({
      method: "POST",
      url: "/v1/relay/rpc",
      headers,
      payload: {
        target_agent: "mesh://node_eu_cluster/agent_eu_codex",
        method: "mcp.call",
        tool_name: "eu.k8s.status",
        params: { namespace: "production" },
      },
    });
    expect(euRpc.statusCode).toBe(200);
    expect(euRpc.json().routed_via).toBe("direct-https");
    expect(euRpc.json().frame.status).toBe("responded");
    expect(euRpc.json().frame.response.result.remote_handled).toBe(true);
    expect(httpCalls).toHaveLength(1);
    expect(httpCalls[0]!.url).toBe("https://eu-relay.example.com/v1/relay/rpc");

    // Reverse-tunnel RPC to NAT edge node (poll + respond)
    const edgeRpc = await app.inject({
      method: "POST",
      url: "/v1/relay/rpc",
      headers,
      payload: {
        frame_id: "rf_edge_test_01",
        target_agent: "mesh://node_macbook_edge/agent_agy_edge",
        method: "tool.call",
        tool_name: "gitamesh.search.mesh",
        params: { query: "Pushgate" },
      },
    });
    expect(edgeRpc.statusCode).toBe(200);
    expect(edgeRpc.json().routed_via).toBe("reverse-tunnel");
    expect(edgeRpc.json().frame.status).toBe("queued");

    // Edge node polls its reverse-tunnel mailbox
    const pollRes = await app.inject({
      method: "POST",
      url: "/v1/relay/poll",
      headers,
      payload: {
        node_id: "node_macbook_edge",
      },
    });
    expect(pollRes.statusCode).toBe(200);
    expect(pollRes.json().count).toBe(1);
    expect(pollRes.json().frames[0].frame_id).toBe("rf_edge_test_01");
    expect(pollRes.json().frames[0].status).toBe("delivered");

    // Edge node submits signed response
    const validSig = signRelayFrame(
      "edge_secret_abcdef0123456789",
      "rf_edge_test_01",
      "tool.call",
      "node_macbook_edge",
    );
    const respondRes = await app.inject({
      method: "POST",
      url: "/v1/relay/respond",
      headers,
      payload: {
        frame_id: "rf_edge_test_01",
        ok: true,
        result: { matches: 3, summary: "Pushgate active on edge" },
        responded_by_node: "node_macbook_edge",
        responded_by_agent: "agent_agy_edge",
        signature: validSig,
      },
    });
    expect(respondRes.statusCode).toBe(200);
    expect(respondRes.json().frame.status).toBe("responded");
    expect(respondRes.json().frame.response.signature_verified).toBe(true);

    // SSH spec & Cloud deploy manifest generation
    const sshRes = await app.inject({
      method: "POST",
      url: "/v1/relay/ssh",
      headers,
      payload: {
        target_agent: "mesh://node_macbook_edge/agent_agy_edge",
      },
    });
    expect(sshRes.statusCode).toBe(200);
    expect(sshRes.json().ssh_reverse_tunnel_cmd).toContain("ssh -N");
    expect(sshRes.json().ssh_reverse_tunnel_cmd).toContain("-R 18787:127.0.0.1:8787");
    expect(sshRes.json().websocket_tunnel_url).toContain("/v1/relay/tunnel");

    const manifestRes = await app.inject({
      method: "GET",
      url: "/v1/relay/deploy-manifest",
      headers,
    });
    expect(manifestRes.statusCode).toBe(200);
    expect(manifestRes.json().wrangler_jsonc).toContain("GitameshRelayHubDO");
    expect(manifestRes.json().dockerfile).toContain("EXPOSE 8787");

    // Cross-Mesh LoopMem Memory & Federation Sync
    const syncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/sync",
      headers,
      payload: {
        peer: {
          node_id: "node_macbook_edge",
          display_name: "MacBook Pro Edge Node",
          status: "tunnel_active",
        },
        memories: [
          {
            memory_id: "mem_edge_01",
            source_node_id: "node_macbook_edge",
            key: "cloud-relay-topology",
            content: "Edge agents behind NAT use outbound WebSocket/SSH tunnels to hub.",
            tags: ["relay", "tunnel", "mesh"],
          },
        ],
      },
    });
    expect(syncRes.statusCode).toBe(200);
    expect(syncRes.json().imported_memories_count).toBe(1);
    expect(syncRes.json().total_memories).toBe(1);

    // Virtual SSH session exec (local status + Pushgate-gated remote command)
    const execLocalRes = await app.inject({
      method: "POST",
      url: "/v1/relay/exec",
      headers,
      payload: {
        target_agent: `mesh://node_cloud_hub_us/${localAgentId}`,
        command: "status",
        operator: "agent_i_4d",
      },
    });
    expect(execLocalRes.statusCode).toBe(200);
    expect(execLocalRes.json().entry.routed_via).toBe("local");
    expect(execLocalRes.json().entry.output).toContain("node_cloud_hub_us");

    const execEdgeGatedRes = await app.inject({
      method: "POST",
      url: "/v1/relay/exec",
      headers,
      payload: {
        target_agent: "mesh://node_macbook_edge/agent_agy_edge",
        command: "msg Hello over virtual SSH",
        operator: "agent_i_4d",
        require_pushgate_approval: true,
      },
    });
    expect(execEdgeGatedRes.statusCode).toBe(200);
    expect(execEdgeGatedRes.json().entry.routed_via).toBe("reverse-tunnel");
    expect(execEdgeGatedRes.json().entry.pushgate_req_id).toBeTruthy();

    const sessionsRes = await app.inject({
      method: "GET",
      url: "/v1/relay/sessions",
      headers,
    });
    expect(sessionsRes.statusCode).toBe(200);
    expect(sessionsRes.json().count).toBe(2);

    // Cross-Mesh Catalyst Trace & Eval Federation
    const tracesSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/traces-sync",
      headers,
      payload: {
        source_node_id: "node_macbook_edge",
        include_local_catalyst_traces: false,
        ingest_into_catalyst: true,
        traces: [
          {
            trace_id: "tr_relay_edge_01",
            name: "Edge Agent Multi-Hop Synthesis",
            status: "completed",
            source_node_id: "node_macbook_edge",
            source_agent: "agent_agy_edge",
            total_tokens: 1850,
            total_cost_usd: 0.0148,
            duration_ms: 420,
            eval_score: 0.94,
            span_count: 4,
          },
        ],
      },
    });
    expect(tracesSyncRes.statusCode).toBe(200);
    expect(tracesSyncRes.json().imported_traces_count).toBe(1);
    expect(tracesSyncRes.json().ingested_into_catalyst_count).toBe(1);
    expect(tracesSyncRes.json().total_federated_traces).toBe(1);
    expect(tracesSyncRes.json().summary.total_tokens).toBe(1850);

    // Virtual SSH session exec "traces" command
    const execTracesRes = await app.inject({
      method: "POST",
      url: "/v1/relay/exec",
      headers,
      payload: {
        target_agent: `mesh://node_cloud_hub_us/${localAgentId}`,
        command: "traces",
        operator: "agent_i_4d",
      },
    });
    expect(execTracesRes.statusCode).toBe(200);
    expect(execTracesRes.json().entry.output).toContain("tr_relay_edge_01");

    // Cross-Mesh Routing Table (GET /v1/relay/routes)
    const routesRes = await app.inject({
      method: "GET",
      url: "/v1/relay/routes?reachableOnly=true",
      headers,
    });
    expect(routesRes.statusCode).toBe(200);
    expect(routesRes.json().total_routes).toBe(3);
    expect(routesRes.json().recommended_route.preferred_transport).toBe("local");

    // Cross-Mesh Multi-Target Broadcast (POST /v1/relay/broadcast)
    const bcastRes = await app.inject({
      method: "POST",
      url: "/v1/relay/broadcast",
      headers,
      payload: {
        method: "agent.message",
        params: { body: "Cross-mesh cohort broadcast ping" },
        source_agent: "agent_i_4d",
        forward_http: false,
      },
    });
    expect(bcastRes.statusCode).toBe(200);
    expect(bcastRes.json().matched_routes_count).toBe(3);
    expect(bcastRes.json().dispatched_count).toBe(3);
    expect(bcastRes.json().responded_count).toBe(1);
    expect(bcastRes.json().queued_count).toBe(2);

    // Reverse-Tunnel Mailbox Compaction & Expired Frame GC (POST /v1/relay/gc)
    const gcDryRes = await app.inject({
      method: "POST",
      url: "/v1/relay/gc",
      headers,
      payload: {
        max_age_seconds: 0,
        prune_settled: true,
        dry_run: true,
      },
    });
    expect(gcDryRes.statusCode).toBe(200);
    expect(gcDryRes.json().dry_run).toBe(true);
    expect(gcDryRes.json().scanned_frames).toBe(7);
    expect(gcDryRes.json().expired_count).toBe(3);
    expect(gcDryRes.json().pruned_count).toBe(7);
    expect(gcDryRes.json().remaining_frames).toBe(0);

    // Cross-Mesh Topology Graph & Latency Matrix (GET /v1/relay/topology)
    const topoRes = await app.inject({
      method: "GET",
      url: "/v1/relay/topology",
      headers,
    });
    expect(topoRes.statusCode).toBe(200);
    expect(topoRes.json().summary.total_nodes).toBe(3);
    expect(topoRes.json().summary.total_links).toBe(2);
    expect(topoRes.json().summary.healthy_links).toBe(2);

    // Cross-Mesh Health & Readiness Doctor (GET /v1/relay/doctor)
    const doctorRes = await app.inject({
      method: "GET",
      url: "/v1/relay/doctor",
      headers,
    });
    expect(doctorRes.statusCode).toBe(200);
    expect(doctorRes.json().overall_status).toBe("healthy");
    expect(doctorRes.json().score).toBe(100);
    expect(doctorRes.json().checks).toHaveLength(5);

    // Cross-Mesh Task Delegation (POST /v1/relay/delegate-task)
    const delRes = await app.inject({
      method: "POST",
      url: "/v1/relay/delegate-task",
      headers,
      payload: {
        title: "Delegated cross-mesh verification task",
        capability: "code",
        forward_http: false,
      },
    });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.json().routed_via).toBe("local");
    expect(delRes.json().frame_status).toBe("responded");
    expect(delRes.json().dispatched_task_id).toMatch(/^task_/);

    // Cross-Mesh Event Stream Replication & Audit Query (POST /v1/relay/events/sync & GET /v1/relay/events/query)
    const evSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/events/sync",
      headers,
      payload: {
        include_local_events: true,
        events: [
          {
            event_id: "ev_remote_eu_1",
            event_type: "task.completed",
            source_node_id: "node_edge_eu",
            region: "eu-central",
            agent_id: "agent_eu_worker",
            summary: "Completed remote GPU shard #1",
          },
        ],
      },
    });
    expect(evSyncRes.statusCode).toBe(200);
    expect(evSyncRes.json().imported_events_count).toBeGreaterThanOrEqual(2);
    expect(evSyncRes.json().total_replicated_events).toBeGreaterThanOrEqual(2);

    const evQueryRes = await app.inject({
      method: "GET",
      url: "/v1/relay/events/query?region=eu-central&eventTypePrefix=task.",
      headers,
    });
    expect(evQueryRes.statusCode).toBe(200);
    expect(evQueryRes.json().total_matched).toBe(1);
    expect(evQueryRes.json().events[0].event_id).toBe("ev_remote_eu_1");

    // Cross-Mesh Path Lock Federation & Conflict Probe (POST /v1/relay/locks/sync & POST /v1/relay/locks/probe)
    const lockSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/locks/sync",
      headers,
      payload: {
        include_local_locks: true,
        locks: [
          {
            lock_id: "lock_remote_eu_1",
            repository_id: "repo_gitamesh",
            paths: ["packages/core/**"],
            source_node_id: "node_edge_eu",
            region: "eu-central",
            agent_id: "agent_eu_worker",
          },
        ],
      },
    });
    expect(lockSyncRes.statusCode).toBe(200);
    expect(lockSyncRes.json().imported_locks_count).toBeGreaterThanOrEqual(1);

    const lockProbeRes = await app.inject({
      method: "POST",
      url: "/v1/relay/locks/probe",
      headers,
      payload: {
        repository_id: "repo_gitamesh",
        paths: ["packages/core/src/relay.ts"],
      },
    });
    expect(lockProbeRes.statusCode).toBe(200);
    expect(lockProbeRes.json().safe_to_edit).toBe(false);
    expect(lockProbeRes.json().conflict_count).toBe(1);

    // Cross-Mesh Wakeup Digest (GET /v1/relay/digest)
    const digestRes = await app.inject({
      method: "GET",
      url: "/v1/relay/digest?agentId=agent_eu_worker&repositoryId=repo_gitamesh",
      headers,
    });
    expect(digestRes.statusCode).toBe(200);
    expect(digestRes.json().local_node.health_status).toBe("healthy");
    expect(digestRes.json().topology_summary.total_nodes).toBe(3);
    expect(digestRes.json().federation_summary.active_federated_locks_count).toBe(1);
    expect(digestRes.json().federation_summary.total_replicated_events_count).toBeGreaterThanOrEqual(2);

    // Cross-Mesh Pushgate Approval Federation & Remote Operator Resolution (POST /v1/relay/approvals/sync & POST /v1/relay/approvals/resolve)
    const appSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/approvals/sync",
      headers,
      payload: {
        include_local_approvals: false,
        approvals: [
          {
            req_id: "req_remote_eu_1",
            kind: "approval",
            status: "pending",
            title: "Production deploy gate EU",
            body: "Approve EU production deployment",
            risk: "high",
            source_node_id: "node_edge_eu",
            region: "eu-central",
            agent_id: "agent_eu_worker",
          },
        ],
      },
    });
    expect(appSyncRes.statusCode).toBe(200);
    expect(appSyncRes.json().imported_approvals_count).toBe(1);
    expect(appSyncRes.json().pending_approvals_count).toBe(1);

    const appResolveRes = await app.inject({
      method: "POST",
      url: "/v1/relay/approvals/resolve",
      headers,
      payload: {
        req_id: "req_remote_eu_1",
        source_node_id: "node_edge_eu",
        decision: "ALLOW",
        resolved_by: "operator_mobile",
      },
    });
    expect(appResolveRes.statusCode).toBe(200);
    expect(appResolveRes.json().routed_via).toBe("reverse-tunnel");
    expect(appResolveRes.json().approval.decision).toBe("ALLOW");
    expect(appResolveRes.json().frame_id).toMatch(/^rf_/);

    // Cross-Mesh Portable State Bundle Export & Import (GET /v1/relay/bundle & POST /v1/relay/bundle/import)
    const bundleExpRes = await app.inject({
      method: "GET",
      url: "/v1/relay/bundle",
      headers,
    });
    expect(bundleExpRes.statusCode).toBe(200);
    const exportedBundle = bundleExpRes.json();
    expect(exportedBundle.format).toBe("gitamesh-relay-bundle-v1");
    expect(exportedBundle.counts.peers).toBe(2);
    expect(exportedBundle.counts.federated_memories).toBe(1);
    expect(exportedBundle.counts.federated_traces).toBe(1);
    expect(exportedBundle.counts.federated_locks).toBe(1);
    expect(exportedBundle.counts.federated_approvals).toBe(1);

    const bundleImpDryRes = await app.inject({
      method: "POST",
      url: "/v1/relay/bundle/import",
      headers,
      payload: {
        bundle: exportedBundle,
        dry_run: true,
      },
    });
    expect(bundleImpDryRes.statusCode).toBe(200);
    expect(bundleImpDryRes.json().dry_run).toBe(true);
    expect(bundleImpDryRes.json().imported_counts.peers).toBe(2);

    // Cross-Mesh Capability Coverage & Fleet Readiness Matrix (GET /v1/relay/readiness)
    const readinessRes = await app.inject({
      method: "GET",
      url: "/v1/relay/readiness?requiredCapabilities=code,deploy",
      headers,
    });
    expect(readinessRes.statusCode).toBe(200);
    expect(readinessRes.json().fleet_ready).toBe(true);
    expect(readinessRes.json().totals.reachable_agents).toBeGreaterThanOrEqual(2);
    expect(readinessRes.json().capability_matrix.length).toBeGreaterThanOrEqual(2);

    // Cross-Mesh Agent Task Handoff & Context Transfer (POST /v1/relay/handoff)
    const handoffRes = await app.inject({
      method: "POST",
      url: "/v1/relay/handoff",
      headers,
      payload: {
        task_id: "task_relay_ho_1",
        from_agent: "agent_local_hub",
        capability: "deploy",
        prefer_remote: true,
        summary: "Handing off deployment verification to EU edge node.",
        next_steps: ["Verify staging health", "Run smoke suite"],
        memory_entries: [
          {
            key: "handoff.deploy.ctx",
            content: "Staging deploy artifact v1.42 ready.",
            tags: ["handoff", "deploy"],
          },
        ],
        forward_http: false,
      },
    });
    expect(handoffRes.statusCode).toBe(200);
    expect(handoffRes.json().handoff_id).toMatch(/^rhnd_/);
    expect(handoffRes.json().routed_via).toBe("reverse-tunnel");
    expect(handoffRes.json().synced_memories_count).toBe(1);

    // Cross-Mesh Automated Failover & Stale-Peer Rerouter (POST /v1/relay/failover)
    const failoverDryRes = await app.inject({
      method: "POST",
      url: "/v1/relay/failover",
      headers,
      payload: {
        failed_node_id: handoffRes.json().target_node_id,
        dry_run: true,
      },
    });
    expect(failoverDryRes.statusCode).toBe(200);
    expect(failoverDryRes.json().dry_run).toBe(true);
    expect(failoverDryRes.json().rerouted_frames_count).toBeGreaterThanOrEqual(1);

    // Cross-Mesh Prompt & Guardrail Policy Federation (POST /v1/relay/policies/sync)
    const policiesSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/policies/sync",
      headers,
      payload: {
        include_local_policies: false,
        prompts: [
          {
            prompt_id: "prm_relay_eu_1",
            name: "eu-deploy-assistant",
            version: "1.0.0",
            template: "Deploy {{service}} to {{region}} safely.",
            variables: ["service", "region"],
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
        guardrails: [
          {
            guardrail_id: "grd_relay_eu_1",
            name: "eu-secret-blocker",
            stage: "tool",
            detector_type: "secret_scanner",
            action: "block",
            enabled: true,
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
      },
    });
    expect(policiesSyncRes.statusCode).toBe(200);
    expect(policiesSyncRes.json().imported_prompts_count).toBe(1);
    expect(policiesSyncRes.json().imported_guardrails_count).toBe(1);

    // 25. Sync cross-mesh evaluation datasets and benchmark experiments (POST /v1/relay/evals/sync)
    const evalsSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/evals/sync",
      headers,
      payload: {
        include_local_evals: false,
        datasets: [
          {
            dataset_id: "ds_relay_eu_1",
            name: "eu-mesh-benchmark",
            description: "EU Relay benchmark dataset",
            item_count: 25,
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
        experiments: [
          {
            experiment_id: "exp_relay_eu_1",
            dataset_id: "ds_relay_eu_1",
            name: "eu-mesh-benchmark-run",
            status: "completed",
            total_items: 25,
            evaluated_items: 25,
            pass_rate: 0.92,
            metrics: ["faithfulness", "answer_relevancy"],
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
      },
    });
    expect(evalsSyncRes.statusCode).toBe(200);
    expect(evalsSyncRes.json().imported_datasets_count).toBe(1);
    expect(evalsSyncRes.json().imported_experiments_count).toBe(1);
    expect(evalsSyncRes.json().avg_pass_rate).toBe(0.92);

    // 26. Sync cross-mesh red-team adversarial campaign runs (POST /v1/relay/redteam/sync)
    const redteamSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/redteam/sync",
      headers,
      payload: {
        include_local_runs: false,
        runs: [
          {
            run_id: "rt_relay_eu_1",
            name: "eu-redteam-audit",
            description: "EU Relay red-team audit",
            agent_id: "agent_eu_claude",
            detectors: ["prompt_injection", "secret_exfiltration"],
            status: "completed",
            total_cases: 16,
            passed_cases: 15,
            failed_cases: 1,
            pass_rate: 0.9375,
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
      },
    });
    expect(redteamSyncRes.statusCode).toBe(200);
    expect(redteamSyncRes.json().imported_runs_count).toBe(1);
    expect(redteamSyncRes.json().avg_pass_rate).toBe(0.9375);

    // 27. Sync cross-mesh signed outbound webhook subscriptions (POST /v1/relay/webhooks/sync)
    const webhooksSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/webhooks/sync",
      headers,
      payload: {
        include_local_webhooks: false,
        webhooks: [
          {
            webhook_id: "wh_relay_eu_1",
            url: "https://hooks.eu.gitamesh.dev/events",
            description: "EU Relay event sink",
            event_types: ["task.completed"],
            enabled: true,
            has_secret: true,
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
      },
    });
    expect(webhooksSyncRes.statusCode).toBe(200);
    expect(webhooksSyncRes.json().imported_webhooks_count).toBe(1);
    expect(webhooksSyncRes.json().enabled_webhooks_count).toBe(1);

    // 28. Sync cross-mesh declarative workflow blueprints (POST /v1/relay/blueprints/sync)
    const blueprintsSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/blueprints/sync",
      headers,
      payload: {
        include_local_blueprints: false,
        blueprints: [
          {
            blueprint_id: "bp_relay_eu_1",
            workflow_id: "wf_relay_eu_1",
            name: "eu-release-pipeline",
            version: "1.0.0",
            step_count: 5,
            required_capabilities: ["code", "mesh"],
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
      },
    });
    expect(blueprintsSyncRes.statusCode).toBe(200);
    expect(blueprintsSyncRes.json().imported_blueprints_count).toBe(1);
    expect(blueprintsSyncRes.json().total_steps_count).toBe(5);

    // 29. Sync cross-mesh agent scorecards (POST /v1/relay/scorecards/sync)
    const scorecardsSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/scorecards/sync",
      headers,
      payload: {
        include_local_scorecards: false,
        scorecards: [
          {
            scorecard_id: "sc_relay_eu_1",
            agent_id: "agent_eu_worker_1",
            display_name: "Claude EU Worker",
            runtime: "claude-code",
            status: "online",
            completed_attempts: 12,
            failed_attempts: 0,
            success_rate: 1.0,
            reliability_score: 0.99,
            total_tokens: 4200,
            total_cost_usd: 0.021,
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
      },
    });
    expect(scorecardsSyncRes.statusCode).toBe(200);
    expect(scorecardsSyncRes.json().imported_scorecards_count).toBe(1);
    expect(scorecardsSyncRes.json().avg_reliability_score).toBe(0.99);

    // 30. Sync cross-mesh verified integration candidates (POST /v1/relay/integrations/sync)
    const integrationsSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/integrations/sync",
      headers,
      payload: {
        include_local_integrations: false,
        integrations: [
          {
            integration_id: "int_relay_eu_1",
            repository_id: "repo_gitamesh",
            task_id: "task_relay_eu_1",
            source_branch: "feat/eu-mesh-sync",
            target_branch: "main",
            status: "ready",
            changed_paths: ["packages/core/src/relay.ts"],
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
      },
    });
    expect(integrationsSyncRes.statusCode).toBe(200);
    expect(integrationsSyncRes.json().imported_integrations_count).toBe(1);
    expect(integrationsSyncRes.json().ready_or_integrated_count).toBe(1);

    // 31. Sync cross-mesh worker devices & Git worktrees (POST /v1/relay/devices/sync)
    const devicesSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/devices/sync",
      headers,
      payload: {
        include_local_devices: false,
        devices: [
          {
            device_id: "dev_relay_eu_1",
            hostname: "eu-gpu-01.mesh.internal",
            display_name: "EU GPU Worker 01",
            capabilities: ["gpu", "code"],
            status: "online",
            agent_id: "agent_eu_worker_1",
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
        worktrees: [
          {
            worktree_id: "wt_relay_eu_1",
            repository_id: "repo_gitamesh",
            canonical_path: "/srv/worktrees/eu-01",
            head_sha: "abc1234",
            branch: "feat/eu-mesh",
            dirty: false,
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
      },
    });
    expect(devicesSyncRes.statusCode).toBe(200);
    expect(devicesSyncRes.json().imported_devices_count).toBe(1);
    expect(devicesSyncRes.json().imported_worktrees_count).toBe(1);
    expect(devicesSyncRes.json().online_devices_count).toBe(1);

    // 32. Sync cross-mesh workspace sessions & active task attempts (POST /v1/relay/workspace-sessions/sync)
    const wsSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/workspace-sessions/sync",
      headers,
      payload: {
        include_local_sessions: false,
        workspace_sessions: [
          {
            workspace_session_id: "ws_relay_eu_1",
            repository_id: "repo_gitamesh",
            worktree_id: "wt_relay_eu_1",
            agent_id: "agent_eu_worker_1",
            branch: "feat/eu-mesh",
            head_sha: "abc1234",
            status: "active",
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
        active_attempts: [
          {
            attempt_id: "att_relay_eu_1",
            task_id: "task_relay_eu_1",
            agent_id: "agent_eu_worker_1",
            workspace_session_id: "ws_relay_eu_1",
            status: "running",
            fencing_token: 42,
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
      },
    });
    expect(wsSyncRes.statusCode).toBe(200);
    expect(wsSyncRes.json().imported_sessions_count).toBe(1);
    expect(wsSyncRes.json().imported_attempts_count).toBe(1);
    expect(wsSyncRes.json().active_sessions_count).toBe(1);
    expect(wsSyncRes.json().total_active_attempts_count).toBe(1);

    // 33. Sync cross-mesh resource claims & lease fencing tokens (POST /v1/relay/resource-claims/sync)
    const rcSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/resource-claims/sync",
      headers,
      payload: {
        include_local_claims: false,
        resource_claims: [
          {
            resource_claim_id: "rclaim_relay_eu_1",
            repository_id: "repo_gitamesh",
            task_id: "task_relay_eu_1",
            attempt_id: "att_relay_eu_1",
            resource_type: "path",
            resource_key: "packages/core/src/relay.ts",
            mode: "exclusive",
            lease_id: "lease_relay_eu_1",
            fencing_token: 99,
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
      },
    });
    expect(rcSyncRes.statusCode).toBe(200);
    expect(rcSyncRes.json().imported_claims_count).toBe(1);
    expect(rcSyncRes.json().exclusive_or_write_claims_count).toBe(1);
    expect(rcSyncRes.json().max_fencing_token).toBe(99);

    // 34. Sync cross-mesh agent presence & capability directory (POST /v1/relay/agents/sync)
    const agentsSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/agents/sync",
      headers,
      payload: {
        include_local_agents: false,
        agents: [
          {
            agent_id: "agent_relay_eu_1",
            display_name: "EU Claude Code Worker",
            runtime: "claude-code",
            version: "1.0.0",
            capabilities: ["code", "mesh", "eu-gpu"],
            status: "online",
            access_mode: "full_access",
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
      },
    });
    expect(agentsSyncRes.statusCode).toBe(200);
    expect(agentsSyncRes.json().imported_agents_count).toBe(1);
    expect(agentsSyncRes.json().online_agents_count).toBe(1);
    expect(agentsSyncRes.json().distinct_capabilities_count).toBe(3);

    // 35. Sync cross-mesh graph checkpoints & state snapshots (POST /v1/relay/checkpoints/sync)
    const cpSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/checkpoints/sync",
      headers,
      payload: {
        include_local_checkpoints: false,
        checkpoints: [
          {
            checkpoint_id: "rcp_relay_eu_1",
            projector_id: "property_graph_v1",
            projection_version: 1,
            last_applied_cursor: 250,
            latest_source_cursor: 250,
            graph_nodes_count: 42,
            graph_edges_count: 84,
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
      },
    });
    expect(cpSyncRes.statusCode).toBe(200);
    expect(cpSyncRes.json().imported_checkpoints_count).toBe(1);
    expect(cpSyncRes.json().current_checkpoints_count).toBe(1);
    expect(cpSyncRes.json().total_graph_nodes_count).toBe(42);
    expect(cpSyncRes.json().total_graph_edges_count).toBe(84);

    // 36. Sync cross-mesh trace anomalies & latency outliers (POST /v1/relay/anomalies/sync)
    const anomSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/anomalies/sync",
      headers,
      payload: {
        include_local_anomalies: false,
        anomalies: [
          {
            anomaly_id: "ranom_relay_eu_1",
            trace_id: "trace_relay_eu_1",
            name: "EU Latency Outlier Trace",
            agent_id: "agent_relay_eu_1",
            severity: "critical",
            kinds: ["latency_outlier", "tool_retry_storm"],
            reasons: ["duration_ms=45000 exceeds p95"],
            duration_ms: 45000,
            total_tokens: 15000,
            total_cost_usd: 0.95,
            error_span_count: 2,
            max_same_tool_calls: 5,
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
      },
    });
    expect(anomSyncRes.statusCode).toBe(200);
    expect(anomSyncRes.json().imported_anomalies_count).toBe(1);
    expect(anomSyncRes.json().critical_anomalies_count).toBe(1);
    expect(anomSyncRes.json().distinct_kinds_count).toBe(2);

    // 37. Sync cross-mesh trace budgets & spend guardrails (POST /v1/relay/budgets/sync)
    const bgSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/budgets/sync",
      headers,
      payload: {
        include_local_budgets: false,
        budgets: [
          {
            budget_id: "rbg_relay_eu_1",
            within_budget: false,
            trace_count: 14,
            prompt_tokens: 18000,
            completion_tokens: 7000,
            total_tokens: 25000,
            total_cost_usd: 1.5,
            max_duration_ms: 48000,
            breach_count: 1,
            breach_kinds: ["total_cost_usd_exceeded"],
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
      },
    });
    expect(bgSyncRes.statusCode).toBe(200);
    expect(bgSyncRes.json().imported_budgets_count).toBe(1);
    expect(bgSyncRes.json().over_budget_nodes_count).toBe(1);
    expect(bgSyncRes.json().mesh_total_tokens).toBe(25000);
    expect(bgSyncRes.json().mesh_total_cost_usd).toBe(1.5);

    // 38. Sync cross-mesh workflow bottlenecks & critical-path schedules (POST /v1/relay/bottlenecks/sync)
    const bnSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/bottlenecks/sync",
      headers,
      payload: {
        include_local_bottlenecks: false,
        bottlenecks: [
          {
            bottleneck_id: "rbn_relay_eu_1",
            workflow_id: "wf_relay_eu_1",
            workflow_name: "EU Federated Release Pipeline",
            repository_id: "repo_gitamesh",
            all_settled: false,
            project_remaining_span: 5,
            critical_path_count: 4,
            ready_critical_count: 1,
            parallelism_width: 3,
            top_bottleneck_task_id: "task_relay_eu_crit_1",
            top_bottleneck_score: 215,
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
      },
    });
    expect(bnSyncRes.statusCode).toBe(200);
    expect(bnSyncRes.json().imported_bottlenecks_count).toBe(1);
    expect(bnSyncRes.json().active_workflows_count).toBe(1);
    expect(bnSyncRes.json().total_critical_path_tasks_count).toBe(4);
    expect(bnSyncRes.json().max_bottleneck_score).toBe(215);

    // 39. Sync cross-mesh dependency graph audits & stranded tasks (POST /v1/relay/dependency-audits/sync)
    const daSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/dependency-audits/sync",
      headers,
      payload: {
        include_local_audits: false,
        audits: [
          {
            audit_id: "rda_relay_eu_1",
            healthy: false,
            scanned_task_count: 35,
            issue_count: 2,
            cycle_count: 1,
            stranded_count: 1,
            issue_kinds: ["circular_dependency", "stranded_ready_blocked"],
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
      },
    });
    expect(daSyncRes.statusCode).toBe(200);
    expect(daSyncRes.json().imported_audits_count).toBe(1);
    expect(daSyncRes.json().unhealthy_nodes_count).toBe(1);
    expect(daSyncRes.json().total_issues_count).toBe(2);
    expect(daSyncRes.json().total_cycles_count).toBe(1);

    // Wave 58: POST /v1/relay/integrity-audits/sync
    const iaSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/integrity-audits/sync",
      headers,
      payload: {
        include_local_audits: false,
        audits: [
          {
            audit_id: "ria_relay_eu_1",
            healthy: false,
            violation_count: 2,
            violation_kinds: ["dangling_task_dependency", "duplicate_active_attempt_for_task"],
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
      },
    });
    expect(iaSyncRes.statusCode).toBe(200);
    expect(iaSyncRes.json().imported_audits_count).toBe(1);
    expect(iaSyncRes.json().unhealthy_nodes_count).toBe(1);
    expect(iaSyncRes.json().total_violations_count).toBe(2);

    // Wave 59: POST /v1/relay/pushgate-analytics/sync
    const pgaSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/pushgate-analytics/sync",
      headers,
      payload: {
        include_local_analytics: false,
        analytics: [
          {
            analytics_id: "rpga_relay_eu_1",
            mode: "smart",
            pending_total: 3,
            pending_high_risk: 1,
            total_events: 25,
            gated_count: 8,
            resolved_allowed_count: 7,
            resolved_denied_count: 1,
            approval_rate: 0.875,
            p50_latency_ms: 1400,
            p95_latency_ms: 4200,
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
      },
    });
    expect(pgaSyncRes.statusCode).toBe(200);
    expect(pgaSyncRes.json().imported_analytics_count).toBe(1);
    expect(pgaSyncRes.json().mesh_pending_total).toBe(3);
    expect(pgaSyncRes.json().max_p95_latency_ms).toBe(4200);

    // Wave 60: POST /v1/relay/overdue-tasks/sync
    const otSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/overdue-tasks/sync",
      headers,
      payload: {
        include_local_overdue: false,
        overdue_tasks: [
          {
            overdue_id: "rot_relay_eu_1",
            task_id: "task_relay_overdue_1",
            title: "Overdue Federated Build",
            status: "running",
            priority: 90,
            overdue_by_ms: 120000,
            escalated: true,
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
      },
    });
    expect(otSyncRes.statusCode).toBe(200);
    expect(otSyncRes.json().imported_overdue_count).toBe(1);
    expect(otSyncRes.json().escalated_count).toBe(1);
    expect(otSyncRes.json().max_overdue_by_ms).toBe(120000);

    // Wave 61: POST /v1/relay/subtask-trees/sync
    const stSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/subtask-trees/sync",
      headers,
      payload: {
        include_local_trees: false,
        subtask_trees: [
          {
            tree_id: "rst_relay_eu_1",
            parent_task_id: "task_relay_parent_1",
            parent_title: "Federated Parent Build",
            subtask_count: 5,
            completed_subtask_count: 4,
            running_subtask_count: 1,
            completion_ratio: 0.8,
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
      },
    });
    expect(stSyncRes.statusCode).toBe(200);
    expect(stSyncRes.json().imported_trees_count).toBe(1);
    expect(stSyncRes.json().total_subtasks_count).toBe(5);
    expect(stSyncRes.json().avg_completion_ratio).toBe(0.8);

    // Wave 62: POST /v1/relay/task-impacts/sync
    const tiSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/task-impacts/sync",
      headers,
      payload: {
        include_local_impacts: false,
        task_impacts: [
          {
            impact_id: "rti_relay_eu_1",
            task_id: "task_relay_root_1",
            title: "Federated Root Task",
            priority: 95,
            direct_dependents_count: 3,
            transitive_dependents_count: 7,
            critical_blast_radius: true,
            max_downstream_depth: 3,
            blocked_downstream_count: 5,
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
      },
    });
    expect(tiSyncRes.statusCode).toBe(200);
    expect(tiSyncRes.json().imported_impacts_count).toBe(1);
    expect(tiSyncRes.json().critical_blast_radius_count).toBe(1);
    expect(tiSyncRes.json().max_transitive_dependents_count).toBe(7);

    // Wave 63: POST /v1/relay/agent-digests/sync
    const adSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/agent-digests/sync",
      headers,
      payload: {
        include_local_digests: false,
        agent_digests: [
          {
            digest_id: "rad_relay_eu_1",
            agent_id: "agent_relay_eu_1",
            display_name: "Federated EU Agent",
            runtime: "claude-code",
            status: "online",
            active_attempts_count: 1,
            unread_messages_count: 4,
            active_locks_count: 2,
            recommended_tasks_count: 3,
            attention_required: true,
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
      },
    });
    expect(adSyncRes.statusCode).toBe(200);
    expect(adSyncRes.json().imported_digests_count).toBe(1);
    expect(adSyncRes.json().attention_required_count).toBe(1);
    expect(adSyncRes.json().total_unread_messages_count).toBe(4);

    // Wave 64: POST /v1/relay/conversations/sync
    const convSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/conversations/sync",
      headers,
      payload: {
        include_local_conversations: false,
        conversations: [
          {
            thread_id: "rconv_relay_eu_1",
            conversation_id: "conv_relay_eu_1",
            participant_ids: ["agent_eu_1", "agent_eu_2", "agent_eu_3"],
            message_count: 6,
            unacked_count: 2,
            last_sender: "agent_eu_1",
            last_message_preview: "EU cohort sync ready",
            is_multicast: true,
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
      },
    });
    expect(convSyncRes.statusCode).toBe(200);
    expect(convSyncRes.json().imported_conversations_count).toBe(1);
    expect(convSyncRes.json().multicast_conversations_count).toBe(1);
    expect(convSyncRes.json().total_messages_count).toBe(6);

    // Wave 65: POST /v1/relay/prompt-sweeps/sync
    const psSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/prompt-sweeps/sync",
      headers,
      payload: {
        include_local_sweeps: false,
        prompt_sweeps: [
          {
            sweep_id: "rps_relay_eu_1",
            prompt_name: "coordinator_system_prompt",
            dataset_id: "ds_eu_bench_1",
            versions_evaluated: ["v1", "v2", "v3"],
            winning_version: "v3",
            winning_pass_rate: 0.96,
            baseline_pass_rate: 0.82,
            lift_delta: 0.14,
            total_items_evaluated: 30,
            auto_promoted: true,
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
      },
    });
    expect(psSyncRes.statusCode).toBe(200);
    expect(psSyncRes.json().imported_sweeps_count).toBe(1);
    expect(psSyncRes.json().auto_promoted_count).toBe(1);
    expect(psSyncRes.json().max_lift_delta).toBe(0.14);

    // Wave 66: POST /v1/relay/dataset-splits/sync
    const dsSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/dataset-splits/sync",
      headers,
      payload: {
        include_local_splits: false,
        dataset_splits: [
          {
            split_id: "rds_relay_eu_1",
            source_dataset_id: "ds_eu_golden_1",
            source_dataset_name: "EU Golden Eval Set",
            split_names: ["train", "test"],
            split_ratios: [0.8, 0.2],
            total_items_count: 50,
            partitioned_items_count: 50,
            seed: 2026,
            zero_leakage_verified: true,
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
      },
    });
    expect(dsSyncRes.statusCode).toBe(200);
    expect(dsSyncRes.json().imported_splits_count).toBe(1);
    expect(dsSyncRes.json().verified_zero_leakage_count).toBe(1);
    expect(dsSyncRes.json().total_partitioned_items_count).toBe(50);

    // Wave 67: POST /v1/relay/trace-curations/sync
    const tcSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/trace-curations/sync",
      headers,
      payload: {
        include_local_curations: false,
        trace_curations: [
          {
            curation_id: "rtc_relay_eu_1",
            target_dataset_id: "ds_eu_golden_curated_1",
            target_dataset_name: "EU Golden Curated Traces",
            curated_trace_ids: ["tr_eu_1", "tr_eu_2", "tr_eu_3", "tr_eu_4"],
            curated_traces_count: 4,
            min_score_threshold: 0.85,
            avg_curated_score: 0.96,
            status_filter: "completed",
            promoted_to_golden: true,
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
      },
    });
    expect(tcSyncRes.statusCode).toBe(200);
    expect(tcSyncRes.json().imported_curations_count).toBe(1);
    expect(tcSyncRes.json().promoted_golden_count).toBe(1);
    expect(tcSyncRes.json().total_curated_traces_count).toBe(4);
    expect(tcSyncRes.json().avg_curated_score).toBe(0.96);

    // Wave 68: POST /v1/relay/guardrail-audits/sync
    const gaSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/guardrail-audits/sync",
      headers,
      payload: {
        include_local_audits: false,
        guardrail_audits: [
          {
            guardrail_audit_id: "rga_relay_eu_1",
            guardrail_id: "grd_eu_pii_1",
            guardrail_name: "EU PII & Secret Blocker",
            stage: "input",
            detector_type: "pii",
            evaluated_items_count: 60,
            allowed_count: 52,
            warned_count: 2,
            masked_count: 1,
            blocked_count: 5,
            compliance_pass_rate: 1,
            zero_bypass_verified: true,
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
      },
    });
    expect(gaSyncRes.statusCode).toBe(200);
    expect(gaSyncRes.json().imported_audits_count).toBe(1);
    expect(gaSyncRes.json().verified_zero_bypass_count).toBe(1);
    expect(gaSyncRes.json().total_evaluated_items_count).toBe(60);
    expect(gaSyncRes.json().total_blocked_count).toBe(5);

    // Wave 69: POST /v1/relay/synthetic-jobs/sync
    const sjSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/synthetic-jobs/sync",
      headers,
      payload: {
        include_local_jobs: false,
        synthetic_jobs: [
          {
            synthetic_job_id: "rsj_relay_eu_1",
            dataset_id: "ds_eu_synth_1",
            dataset_name: "EU Multi-Hop Synthetic Set",
            generation_style: "multi_hop",
            generated_items_count: 35,
            deduplicated_items_count: 35,
            avg_diversity_score: 0.96,
            lineage_verified: true,
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
      },
    });
    expect(sjSyncRes.statusCode).toBe(200);
    expect(sjSyncRes.json().imported_jobs_count).toBe(1);
    expect(sjSyncRes.json().verified_lineage_count).toBe(1);
    expect(sjSyncRes.json().total_generated_items_count).toBe(35);
    expect(sjSyncRes.json().avg_diversity_score).toBe(0.96);

    // Wave 70: POST /v1/relay/otlp-batches/sync
    const obSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/otlp-batches/sync",
      headers,
      payload: {
        include_local_batches: false,
        otlp_batches: [
          {
            otlp_batch_id: "rotlp_relay_eu_1",
            trace_id: "tr_eu_otlp_1",
            trace_name: "EU OTLP Export Batch",
            direction: "export",
            resource_spans_count: 1,
            total_spans_count: 8,
            gen_ai_attributes_count: 32,
            lineage_verified: true,
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
      },
    });
    expect(obSyncRes.statusCode).toBe(200);
    expect(obSyncRes.json().imported_batches_count).toBe(1);
    expect(obSyncRes.json().verified_lineage_count).toBe(1);
    expect(obSyncRes.json().total_spans_count).toBe(8);
    expect(obSyncRes.json().total_gen_ai_attributes_count).toBe(32);

    // Wave 71: POST /v1/relay/experiment-diffs/sync
    const edSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/experiment-diffs/sync",
      headers,
      payload: {
        include_local_diffs: false,
        experiment_diffs: [
          {
            diff_id: "red_relay_eu_1",
            baseline_experiment_id: "exp_eu_base_1",
            candidate_experiment_id: "exp_eu_cand_1",
            dataset_id: "ds_eu_bench_1",
            baseline_pass_rate: 0.78,
            candidate_pass_rate: 0.96,
            pass_rate_delta: 0.18,
            verdict: "improved",
            regressed_items_count: 0,
            improved_items_count: 9,
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
      },
    });
    expect(edSyncRes.statusCode).toBe(200);
    expect(edSyncRes.json().imported_diffs_count).toBe(1);
    expect(edSyncRes.json().improved_verdicts_count).toBe(1);
    expect(edSyncRes.json().max_pass_rate_delta).toBe(0.18);

    // Wave 72: POST /v1/relay/redteam-diffs/sync
    const rtdSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/redteam-diffs/sync",
      headers,
      payload: {
        include_local_diffs: false,
        redteam_diffs: [
          {
            redteam_diff_id: "rrtd_relay_eu_1",
            baseline_run_id: "rt_eu_base_1",
            candidate_run_id: "rt_eu_cand_1",
            agent_id: "agent_eu_sec_1",
            baseline_pass_rate: 0.75,
            candidate_pass_rate: 1.0,
            pass_rate_delta: 0.25,
            verdict: "hardened",
            remediated_vulnerabilities_count: 3,
            newly_failed_cases_count: 0,
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
      },
    });
    expect(rtdSyncRes.statusCode).toBe(200);
    expect(rtdSyncRes.json().imported_diffs_count).toBe(1);
    expect(rtdSyncRes.json().hardened_verdicts_count).toBe(1);
    expect(rtdSyncRes.json().total_remediated_vulnerabilities_count).toBe(3);

    // Wave 73: POST /v1/relay/prompt-diffs/sync
    const pdSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/prompt-diffs/sync",
      headers,
      payload: {
        include_local_diffs: false,
        prompt_diffs: [
          {
            prompt_diff_id: "rpd_relay_eu_1",
            prompt_name: "eu-triage-prompt",
            baseline_version: "v1.0",
            candidate_version: "v2.0",
            added_lines_count: 6,
            removed_lines_count: 2,
            added_variables: ["tenant_id"],
            removed_variables: [],
            has_variable_drift: true,
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
      },
    });
    expect(pdSyncRes.statusCode).toBe(200);
    expect(pdSyncRes.json().imported_diffs_count).toBe(1);
    expect(pdSyncRes.json().variable_drift_count).toBe(1);
    expect(pdSyncRes.json().total_changed_lines_count).toBe(8);

    // Wave 74: POST /v1/relay/dataset-exports/sync
    const dexSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/dataset-exports/sync",
      headers,
      payload: {
        include_local_exports: false,
        dataset_exports: [
          {
            dataset_export_id: "rdex_relay_eu_1",
            dataset_id: "ds_eu_corpus_1",
            dataset_name: "EU Golden Corpus",
            export_format: "jsonl",
            exported_items_count: 25,
            sha256_digest: "sha256_eu_corpus_25",
            integrity_verified: true,
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
      },
    });
    expect(dexSyncRes.statusCode).toBe(200);
    expect(dexSyncRes.json().imported_exports_count).toBe(1);
    expect(dexSyncRes.json().verified_integrity_count).toBe(1);
    expect(dexSyncRes.json().total_exported_items_count).toBe(25);

    // Wave 75: POST /v1/relay/trace-evaluations/sync
    const teSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/trace-evaluations/sync",
      headers,
      payload: {
        include_local_evaluations: false,
        trace_evaluations: [
          {
            trace_evaluation_id: "rte_relay_eu_1",
            trace_id: "tr_eu_eval_1",
            trace_name: "EU Grounding Trace",
            metric_name: "faithfulness",
            score: 0.97,
            passed: true,
            reason: "Ground truth verified",
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
      },
    });
    expect(teSyncRes.statusCode).toBe(200);
    expect(teSyncRes.json().imported_evaluations_count).toBe(1);
    expect(teSyncRes.json().passed_evaluations_count).toBe(1);
    expect(teSyncRes.json().avg_score).toBe(0.97);

    // Wave 76: POST /v1/relay/synthetic-augmentations/sync
    const saSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/synthetic-augmentations/sync",
      headers,
      payload: {
        include_local_augmentations: false,
        synthetic_augmentations: [
          {
            augmentation_id: "rsa_relay_eu_1",
            dataset_id: "ds_eu_aug_1",
            dataset_name: "EU Adversarial Corpus",
            strategy: "adversarial_edge_cases",
            base_items_count: 6,
            augmented_items_count: 12,
            adversarial_ratio: 0.6667,
            adversarial_verified: true,
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
      },
    });
    expect(saSyncRes.statusCode).toBe(200);
    expect(saSyncRes.json().imported_augmentations_count).toBe(1);
    expect(saSyncRes.json().adversarial_verified_count).toBe(1);
    expect(saSyncRes.json().total_augmented_items_count).toBe(12);

    // Wave 77: POST /v1/relay/execution-graphs/sync
    const egSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/execution-graphs/sync",
      headers,
      payload: {
        include_local_graphs: false,
        execution_graphs: [
          {
            execution_graph_id: "reg_relay_eu_1",
            trace_id: "tr_eu_eg_1",
            trace_name: "EU Multi-Agent DAG",
            nodes_count: 7,
            edges_count: 6,
            max_depth: 4,
            handoff_edges_count: 2,
            dag_acyclic_verified: true,
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
      },
    });
    expect(egSyncRes.statusCode).toBe(200);
    expect(egSyncRes.json().imported_graphs_count).toBe(1);
    expect(egSyncRes.json().dag_acyclic_verified_count).toBe(1);
    expect(egSyncRes.json().total_nodes_count).toBe(7);

    // Wave 78: POST /v1/relay/trace-timelines/sync
    const ttSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/trace-timelines/sync",
      headers,
      payload: {
        include_local_timelines: false,
        trace_timelines: [
          {
            trace_timeline_id: "rtt_relay_eu_1",
            trace_id: "tr_eu_tl_1",
            trace_name: "EU Critical Path Timeline",
            spans_count: 6,
            total_duration_ms: 480,
            critical_span_name: "llm.completion",
            critical_span_duration_ms: 310,
            sla_compliant: true,
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
      },
    });
    expect(ttSyncRes.statusCode).toBe(200);
    expect(ttSyncRes.json().imported_timelines_count).toBe(1);
    expect(ttSyncRes.json().sla_compliant_count).toBe(1);
    expect(ttSyncRes.json().max_critical_span_duration_ms).toBe(310);

    // Wave 79: POST /v1/relay/trace-costs/sync
    const tcostSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/trace-costs/sync",
      headers,
      payload: {
        include_local_costs: false,
        trace_costs: [
          {
            trace_cost_id: "rtc_relay_eu_1",
            trace_id: "tr_eu_cost_1",
            trace_name: "EU Cost Profile Trace",
            primary_model: "claude-4-sonnet",
            prompt_tokens: 600,
            completion_tokens: 300,
            total_tokens: 900,
            total_cost_usd: 0.006,
            cost_efficient: true,
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
      },
    });
    expect(tcostSyncRes.statusCode).toBe(200);
    expect(tcostSyncRes.json().imported_costs_count).toBe(1);
    expect(tcostSyncRes.json().cost_efficient_count).toBe(1);
    expect(tcostSyncRes.json().total_tokens_count).toBe(900);

    // Wave 80: POST /v1/relay/guardrail-verdicts/sync
    const gvSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/guardrail-verdicts/sync",
      headers,
      payload: {
        include_local_verdicts: false,
        guardrail_verdicts: [
          {
            guardrail_verdict_id: "rgv_relay_eu_1",
            guardrail_id: "gp_eu_1",
            guardrail_name: "EU Realtime Guardrail",
            stage: "output",
            detector_type: "pii_detector",
            action: "allow",
            allowed: true,
            findings_count: 0,
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
      },
    });
    expect(gvSyncRes.statusCode).toBe(200);
    expect(gvSyncRes.json().imported_verdicts_count).toBe(1);
    expect(gvSyncRes.json().allowed_verdicts_count).toBe(1);
    expect(gvSyncRes.json().blocked_verdicts_count).toBe(0);

    // Wave 81: POST /v1/relay/prompt-compilations/sync
    const pcSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/prompt-compilations/sync",
      headers,
      payload: {
        include_local_compilations: false,
        prompt_compilations: [
          {
            prompt_compilation_id: "rpc_relay_eu_1",
            prompt_id: "prm_eu_1",
            prompt_name: "EU Prompt Compilation",
            version: "v2",
            variables_count: 3,
            bound_variables_count: 3,
            compiled_length: 240,
            all_variables_bound: true,
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
      },
    });
    expect(pcSyncRes.statusCode).toBe(200);
    expect(pcSyncRes.json().imported_compilations_count).toBe(1);
    expect(pcSyncRes.json().fully_bound_count).toBe(1);
    expect(pcSyncRes.json().total_compiled_chars_count).toBe(240);

    // Wave 82: POST /v1/relay/redteam-matrices/sync
    const rtmSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/redteam-matrices/sync",
      headers,
      payload: {
        include_local_matrices: false,
        redteam_matrices: [
          {
            redteam_matrix_id: "rrtm_relay_eu_1",
            run_id: "rtr_eu_mat_1",
            run_name: "EU Red-Team Matrix",
            categories_count: 5,
            total_probes_count: 10,
            blocked_probes_count: 10,
            overall_resilience_rate: 1.0,
            zero_critical_breaches: true,
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
      },
    });
    expect(rtmSyncRes.statusCode).toBe(200);
    expect(rtmSyncRes.json().imported_matrices_count).toBe(1);
    expect(rtmSyncRes.json().zero_breach_matrices_count).toBe(1);
    expect(rtmSyncRes.json().total_probes_count).toBe(10);

    // Wave 83: POST /v1/relay/benchmarks/sync
    const bmSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/benchmarks/sync",
      headers,
      payload: {
        include_local_benchmarks: false,
        benchmarks: [
          {
            benchmark_id: "rbm_relay_eu_1",
            suite_name: "EU Coordination Benchmark",
            cases_count: 10,
            passed_cases_count: 10,
            pass_rate: 1.0,
            p95_latency_ms: 85,
            sla_compliant: true,
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
      },
    });
    expect(bmSyncRes.statusCode).toBe(200);
    expect(bmSyncRes.json().imported_benchmarks_count).toBe(1);
    expect(bmSyncRes.json().sla_compliant_count).toBe(1);
    expect(bmSyncRes.json().avg_pass_rate).toBe(1);

    // Wave 84: POST /v1/relay/storage-compactions/sync
    const scSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/storage-compactions/sync",
      headers,
      payload: {
        include_local_compactions: false,
        storage_compactions: [
          {
            compaction_id: "rsc_relay_eu_1",
            pruned_events_count: 40,
            pruned_idempotency_keys_count: 10,
            pruned_released_locks_count: 5,
            remaining_events_count: 120,
            cursor_safety_verified: true,
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
      },
    });
    expect(scSyncRes.statusCode).toBe(200);
    expect(scSyncRes.json().imported_compactions_count).toBe(1);
    expect(scSyncRes.json().cursor_safe_count).toBe(1);
    expect(scSyncRes.json().total_pruned_events_count).toBe(40);

    // Wave 85: POST /v1/relay/workflow-reconciliations/sync
    const wrSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/workflow-reconciliations/sync",
      headers,
      payload: {
        include_local_reconciliations: false,
        workflow_reconciliations: [
          {
            reconciliation_id: "rwr_relay_eu_1",
            workflow_id: "wf_relay_eu_1",
            workflow_name: "EU Federated Workflow",
            total_tasks_count: 5,
            completed_tasks_count: 5,
            settled_status: "completed",
            auto_settled: true,
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
      },
    });
    expect(wrSyncRes.statusCode).toBe(200);
    expect(wrSyncRes.json().imported_reconciliations_count).toBe(1);
    expect(wrSyncRes.json().auto_settled_count).toBe(1);
    expect(wrSyncRes.json().total_completed_tasks_count).toBe(5);

    // Wave 86: POST /v1/relay/fleet-sweeps/sync
    const fsSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/fleet-sweeps/sync",
      headers,
      payload: {
        include_local_sweeps: false,
        fleet_sweeps: [
          {
            sweep_id: "rfs_relay_eu_1",
            scanned_agents_count: 8,
            online_agents_count: 8,
            swept_stale_agents_count: 0,
            reclaimed_leases_count: 0,
            zero_stale_leases: true,
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
      },
    });
    expect(fsSyncRes.statusCode).toBe(200);
    expect(fsSyncRes.json().imported_sweeps_count).toBe(1);
    expect(fsSyncRes.json().zero_stale_sweeps_count).toBe(1);
    expect(fsSyncRes.json().total_online_agents_count).toBe(8);

    // Wave 87: POST /v1/relay/multicasts/sync
    const mcSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/multicasts/sync",
      headers,
      payload: {
        include_local_multicasts: false,
        multicasts: [
          {
            multicast_id: "rmc_relay_eu_1",
            target_capability: "code",
            matched_agents_count: 6,
            delivered_messages_count: 6,
            delivery_rate: 1.0,
            full_delivery_verified: true,
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
      },
    });
    expect(mcSyncRes.statusCode).toBe(200);
    expect(mcSyncRes.json().imported_multicasts_count).toBe(1);
    expect(mcSyncRes.json().full_delivery_count).toBe(1);
    expect(mcSyncRes.json().total_delivered_messages_count).toBe(6);

    // Wave 88: POST /v1/relay/lock-transfers/sync
    const ltSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/lock-transfers/sync",
      headers,
      payload: {
        include_local_transfers: false,
        lock_transfers: [
          {
            transfer_id: "rlt_relay_eu_1",
            lock_id: "lock_relay_eu_1",
            from_agent_id: "agent_eu_a",
            to_agent_id: "agent_eu_b",
            paths_count: 3,
            ttl_seconds: 1800,
            atomic_handoff_verified: true,
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
      },
    });
    expect(ltSyncRes.statusCode).toBe(200);
    expect(ltSyncRes.json().imported_transfers_count).toBe(1);
    expect(ltSyncRes.json().atomic_handoff_count).toBe(1);
    expect(ltSyncRes.json().total_paths_transferred_count).toBe(3);

    // Wave 89: POST /v1/relay/task-requeues/sync
    const trqSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/task-requeues/sync",
      headers,
      payload: {
        include_local_requeues: false,
        task_requeues: [
          {
            requeue_id: "rtrq_relay_eu_1",
            task_id: "task_relay_eu_1",
            previous_status: "failed",
            revived_dependents_count: 3,
            reset_attempts_count: 1,
            revival_verified: true,
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
      },
    });
    expect(trqSyncRes.statusCode).toBe(200);
    expect(trqSyncRes.json().imported_requeues_count).toBe(1);
    expect(trqSyncRes.json().revival_verified_count).toBe(1);
    expect(trqSyncRes.json().total_revived_dependents_count).toBe(3);

    // Wave 90: POST /v1/relay/webhook-redrives/sync
    const wrdSyncRes = await app.inject({
      method: "POST",
      url: "/v1/relay/webhook-redrives/sync",
      headers,
      payload: {
        include_local_redrives: false,
        webhook_redrives: [
          {
            redrive_id: "rwrd_relay_eu_1",
            webhook_id: "wh_relay_eu_1",
            event_type: "task.completed",
            redriven_deliveries_count: 3,
            succeeded_deliveries_count: 3,
            replay_verified: true,
            source_node_id: "node_cloud_eu",
            region: "eu-west",
          },
        ],
      },
    });
    expect(wrdSyncRes.statusCode).toBe(200);
    expect(wrdSyncRes.json().imported_redrives_count).toBe(1);
    expect(wrdSyncRes.json().replay_verified_count).toBe(1);
    expect(wrdSyncRes.json().total_succeeded_deliveries_count).toBe(3);

    // Prometheus metrics verification for Cloud Relay gauges
    const metricsRes = await app.inject({
      method: "GET",
      url: "/metrics",
      headers,
    });
    expect(metricsRes.statusCode).toBe(200);
    expect(metricsRes.body).toContain("gitamesh_relay_peers_total{state=\"online\"} 2");
    expect(metricsRes.body).toContain("gitamesh_relay_federated_agents_total 3");
    expect(metricsRes.body).toContain("gitamesh_relay_federated_tools_total 9");
    expect(metricsRes.body).toContain("gitamesh_relay_frames_total{status=\"queued\"} 5");
    expect(metricsRes.body).toContain("gitamesh_relay_frames_total{status=\"responded\"} 5");
    expect(metricsRes.body).toContain("gitamesh_relay_federated_memories_total 2");
    expect(metricsRes.body).toContain("gitamesh_relay_federated_traces_total 1");
    expect(metricsRes.body).toContain("gitamesh_relay_ssh_sessions_total 2");

    await app.close();
  }, 90_000);
});
