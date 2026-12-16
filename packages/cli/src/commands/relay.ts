import { readFileSync, writeFileSync } from "node:fs";
import { Command } from "commander";
import { createClient } from "../context.js";
import type { CliDeps } from "../context.js";
import { printJson, printTable } from "../output.js";

export function registerRelayCommands(program: Command, deps: CliDeps): void {
  const relay = program
    .command("relay")
    .description(
      "Cloud Relay, Reverse-Tunnel Agent Bridge & Federated Internet Agent Mesh ('MCP for All Agents Across the Internet')",
    );

  relay
    .command("status")
    .alias("state")
    .description(
      "Inspect Cloud Relay node identity, connected internet peers/tunnels, federated cross-mesh agents, exposed tools, and SSH tunnel specs",
    )
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--frame-limit <n>", "number of recent relay frames to include", "25")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        namespaceId?: string;
        frameLimit: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const state = (await client.getRelayState({
          ...(options.namespaceId ? { namespaceId: options.namespaceId } : {}),
          frameLimit: Number.parseInt(options.frameLimit, 10) || 25,
        })) as {
          config: {
            node_id: string;
            display_name: string;
            role: string;
            region: string;
            public_url: string | null;
            hub_url: string | null;
          };
          counts: {
            peers_total: number;
            peers_online: number;
            federated_agents_total: number;
            federated_tools_total: number;
            queued_frames: number;
            responded_frames: number;
          };
          ssh_spec: {
            mesh_uri: string;
            ssh_reverse_tunnel_cmd: string;
            websocket_tunnel_url: string;
          };
          federated_agents: Array<{
            address: string;
            display_name: string;
            runtime: string;
            region: string;
            transport: string;
            status: string;
          }>;
        };

        if (options.json) {
          printJson(deps.sink, state);
          return;
        }

        deps.sink.log(
          `Gitamesh Cloud Relay — node=${state.config.node_id} (${state.config.display_name}) role=${state.config.role} region=${state.config.region}`,
        );
        deps.sink.log(
          `  peers=${state.counts.peers_online}/${state.counts.peers_total}  federated_agents=${state.counts.federated_agents_total}  tools=${state.counts.federated_tools_total}  queued_frames=${state.counts.queued_frames}  responded=${state.counts.responded_frames}`,
        );
        deps.sink.log(`  reverse_tunnel_ssh: ${state.ssh_spec.ssh_reverse_tunnel_cmd}`);
        deps.sink.log(`  websocket_tunnel:   ${state.ssh_spec.websocket_tunnel_url}`);
        if (state.federated_agents.length > 0) {
          printTable(
            deps.sink,
            ["address", "name", "runtime", "region", "transport", "status"],
            state.federated_agents.map((a) => [
              a.address,
              a.display_name,
              a.runtime,
              a.region,
              a.transport,
              a.status,
            ]),
          );
        }
      },
    );

  relay
    .command("config")
    .description(
      "Configure Cloud Relay node identity, role (hub|edge|hybrid), public/hub URLs, HMAC secret, and SSH tunnel settings",
    )
    .option("--node-id <id>", "mesh node ID (e.g. node_cloud_us)")
    .option("--display-name <name>", "human-friendly node display name")
    .option("--role <role>", "node role: hub | edge | hybrid")
    .option("--region <region>", "cloud region or edge location")
    .option("--public-url <url>", "public HTTPS URL of this relay hub")
    .option("--hub-url <url>", "upstream Cloud Relay Hub URL for edge nodes")
    .option("--secret <hex>", "shared HMAC-SHA256 signing secret")
    .option("--rotate-secret", "generate a fresh random 48-char hex secret", false)
    .option("--ssh-host <host>", "SSH relay bastion hostname")
    .option("--ssh-port <port>", "SSH relay port")
    .option("--ssh-user <user>", "SSH relay username")
    .option("--remote-forward-port <port>", "remote reverse-tunnel port (-R)")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        nodeId?: string;
        displayName?: string;
        role?: string;
        region?: string;
        publicUrl?: string;
        hubUrl?: string;
        secret?: string;
        rotateSecret: boolean;
        sshHost?: string;
        sshPort?: string;
        sshUser?: string;
        remoteForwardPort?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.configureRelay({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.nodeId ? { node_id: options.nodeId } : {}),
          ...(options.displayName ? { display_name: options.displayName } : {}),
          ...(options.role ? { role: options.role } : {}),
          ...(options.region ? { region: options.region } : {}),
          ...(options.publicUrl !== undefined ? { public_url: options.publicUrl } : {}),
          ...(options.hubUrl !== undefined ? { hub_url: options.hubUrl } : {}),
          ...(options.secret ? { shared_secret: options.secret } : {}),
          ...(options.rotateSecret ? { rotate_secret: true } : {}),
          ...(options.sshHost !== undefined ? { ssh_host: options.sshHost } : {}),
          ...(options.sshPort !== undefined
            ? { ssh_port: Number.parseInt(options.sshPort, 10) }
            : {}),
          ...(options.sshUser ? { ssh_user: options.sshUser } : {}),
          ...(options.remoteForwardPort !== undefined
            ? { remote_forward_port: Number.parseInt(options.remoteForwardPort, 10) }
            : {}),
        })) as {
          config: { node_id: string; role: string; region: string };
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Updated Relay node config: node_id=${res.config.node_id} role=${res.config.role} region=${res.config.region}`,
        );
      },
    );

  relay
    .command("peer <operation> <nodeId>")
    .description(
      "Register, update, heartbeat, or remove a remote Gitamesh Relay peer or NAT-tunneled edge node (operation: upsert|remove|heartbeat)",
    )
    .option("--name <name>", "peer display name")
    .option("--role <role>", "peer role: hub | edge | hybrid")
    .option("--region <region>", "peer region")
    .option("--endpoint <url>", "peer HTTPS endpoint URL (omit for reverse-tunnel)")
    .option("--transport <mode>", "direct-https | reverse-tunnel | ssh-tunnel | auto")
    .option("--ssh-host <host>", "optional SSH host for peer")
    .option("--ssh-port <port>", "optional SSH port for peer")
    .option("--ssh-user <user>", "optional SSH user for peer")
    .option("--secret <hex>", "shared HMAC-SHA256 secret for peer")
    .option("--agents <json>", "JSON array of advertised agents on peer")
    .option("--tools <json>", "JSON array of advertised tools on peer")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (
        operation: string,
        nodeId: string,
        options: {
          name?: string;
          role?: string;
          region?: string;
          endpoint?: string;
          transport?: string;
          sshHost?: string;
          sshPort?: string;
          sshUser?: string;
          secret?: string;
          agents?: string;
          tools?: string;
          namespaceId?: string;
          json: boolean;
        },
      ) => {
        const { client } = await createClient(deps);
        const agents = options.agents ? (JSON.parse(options.agents) as unknown[]) : undefined;
        const tools = options.tools ? (JSON.parse(options.tools) as unknown[]) : undefined;
        const res = (await client.manageRelayPeers({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          operation,
          node_id: nodeId,
          ...(options.name ? { display_name: options.name } : {}),
          ...(options.role ? { role: options.role } : {}),
          ...(options.region ? { region: options.region } : {}),
          ...(options.endpoint !== undefined ? { endpoint_url: options.endpoint } : {}),
          ...(options.transport ? { transport: options.transport } : {}),
          ...(options.sshHost !== undefined ? { ssh_host: options.sshHost } : {}),
          ...(options.sshPort !== undefined
            ? { ssh_port: Number.parseInt(options.sshPort, 10) }
            : {}),
          ...(options.sshUser ? { ssh_user: options.sshUser } : {}),
          ...(options.secret ? { shared_secret: options.secret } : {}),
          ...(agents ? { agents } : {}),
          ...(tools ? { tools } : {}),
        })) as {
          peers: unknown[];
          peer: { node_id: string; status: string; transport: string } | null;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        if (res.peer) {
          deps.sink.log(
            `Relay peer ${res.peer.node_id}: status=${res.peer.status} transport=${res.peer.transport} (total peers=${res.peers.length})`,
          );
        } else {
          deps.sink.log(`Removed Relay peer ${nodeId} (total peers=${res.peers.length})`);
        }
      },
    );

  relay
    .command("rpc <target> <method>")
    .description(
      "Universal Cross-Mesh Agent RPC ('MCP for All Agents Across the Internet'): invoke agent.message, agent.steer, agent.exec, tool.call, mcp.call, task.dispatch, or ping on any mesh://<node>/<agent>",
    )
    .option("--tool <name>", "tool name for tool.call or mcp.call")
    .option("--params <json>", "JSON parameters object", "{}")
    .option("--wait-ms <ms>", "optional bounded long-poll wait in ms for reverse-tunnel response", "0")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (
        target: string,
        method: string,
        options: {
          tool?: string;
          params: string;
          waitMs: string;
          namespaceId?: string;
          json: boolean;
        },
      ) => {
        const { client } = await createClient(deps);
        const parsedParams = JSON.parse(options.params || "{}") as Record<string, unknown>;
        const isMeshAgent = target.startsWith("mesh://") && target.slice(7).includes("/");
        const res = (await client.invokeRelayRpc({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(isMeshAgent ? { target_agent: target } : { target_node_id: target }),
          method,
          ...(options.tool ? { tool_name: options.tool } : {}),
          params: parsedParams,
          wait_ms: Number.parseInt(options.waitMs, 10) || 0,
        })) as {
          routed_via: string;
          frame: {
            frame_id: string;
            status: string;
            target_node_id: string;
            target_agent: string | null;
            response: { ok: boolean; result: unknown } | null;
          };
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay RPC ${res.frame.frame_id} -> ${res.frame.target_node_id}${res.frame.target_agent ? `/${res.frame.target_agent}` : ""} (${res.routed_via}): status=${res.frame.status}`,
        );
      },
    );

  relay
    .command("poll <nodeId>")
    .description("Long-poll the Cloud Relay reverse-tunnel mailbox for inbound RPC frames targeted at an edge node")
    .option("-n, --limit <n>", "maximum frames to dequeue", "25")
    .option("--wait-ms <ms>", "optional bounded long-poll wait in milliseconds", "0")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (
        nodeId: string,
        options: {
          limit: string;
          waitMs: string;
          namespaceId?: string;
          json: boolean;
        },
      ) => {
        const { client } = await createClient(deps);
        const res = (await client.pollRelayTunnel({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          node_id: nodeId,
          limit: Number.parseInt(options.limit, 10) || 25,
          wait_ms: Number.parseInt(options.waitMs, 10) || 0,
        })) as { node_id: string; count: number; frames: Array<{ frame_id: string; method: string }> };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(`Polled ${res.count} frame(s) for node ${res.node_id}`);
      },
    );

  relay
    .command("respond <frameId>")
    .description("Submit a signed RPC response for a delivered reverse-tunnel Relay frame")
    .requiredOption("--node <nodeId>", "responding node ID")
    .option("--agent <agentId>", "optional responding agent ID")
    .option("--result <json>", "JSON result object", "{}")
    .option("--error <msg>", "optional error message if RPC failed")
    .option("--sig <hex>", "optional 32-char HMAC-SHA256 frame signature")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (
        frameId: string,
        options: {
          node: string;
          agent?: string;
          result: string;
          error?: string;
          sig?: string;
          namespaceId?: string;
          json: boolean;
        },
      ) => {
        const { client } = await createClient(deps);
        const parsedResult = JSON.parse(options.result || "{}") as Record<string, unknown>;
        const res = (await client.respondRelayTunnel({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          frame_id: frameId,
          ok: !options.error,
          result: parsedResult,
          ...(options.error ? { error: options.error } : {}),
          responded_by_node: options.node,
          ...(options.agent ? { responded_by_agent: options.agent } : {}),
          ...(options.sig ? { signature: options.sig } : {}),
        })) as { frame: { frame_id: string; status: string } };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(`Responded to Relay frame ${res.frame.frame_id}: status=${res.frame.status}`);
      },
    );

  relay
    .command("ssh [target]")
    .description(
      "Generate SSH reverse-tunnel (-R), local port-forward (-L), and interactive remote agent attach commands",
    )
    .option("--host <host>", "override SSH relay hostname")
    .option("--port <port>", "override SSH relay port")
    .option("--user <user>", "override SSH relay username")
    .option("--remote-port <port>", "override remote forward port (-R)")
    .option("--local-port <port>", "override local daemon port", "8787")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (
        target: string | undefined,
        options: {
          host?: string;
          port?: string;
          user?: string;
          remotePort?: string;
          localPort: string;
          namespaceId?: string;
          json: boolean;
        },
      ) => {
        const { client } = await createClient(deps);
        const spec = (await client.getRelaySshSpec({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(target ? { target_agent: target } : {}),
          ...(options.host ? { ssh_host: options.host } : {}),
          ...(options.port ? { ssh_port: Number.parseInt(options.port, 10) } : {}),
          ...(options.user ? { ssh_user: options.user } : {}),
          ...(options.remotePort
            ? { remote_forward_port: Number.parseInt(options.remotePort, 10) }
            : {}),
          local_port: Number.parseInt(options.localPort, 10) || 8787,
        })) as {
          mesh_uri: string;
          ssh_reverse_tunnel_cmd: string;
          ssh_local_forward_cmd: string;
          ssh_interactive_attach_cmd: string;
          websocket_tunnel_url: string;
          http_rpc_endpoint: string;
        };
        if (options.json) {
          printJson(deps.sink, spec);
          return;
        }
        deps.sink.log(`Mesh Target:      ${spec.mesh_uri}`);
        deps.sink.log(`Reverse Tunnel:   ${spec.ssh_reverse_tunnel_cmd}`);
        deps.sink.log(`Local Forward:    ${spec.ssh_local_forward_cmd}`);
        deps.sink.log(`Interactive SSH:  ${spec.ssh_interactive_attach_cmd}`);
        deps.sink.log(`WebSocket Tunnel: ${spec.websocket_tunnel_url}`);
        deps.sink.log(`HTTP RPC URL:     ${spec.http_rpc_endpoint}`);
      },
    );

  relay
    .command("deploy-manifest")
    .description(
      "Generate ready-to-deploy Cloud Relay manifests for Cloudflare Workers + Durable Objects (wrangler.jsonc), Docker, Fly.io, and systemd SSH tunnels",
    )
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(async (options: { namespaceId?: string; json: boolean }) => {
      const { client } = await createClient(deps);
      const manifest = (await client.getRelayDeployManifest({
        ...(options.namespaceId ? { namespaceId: options.namespaceId } : {}),
      })) as {
        node_id: string;
        wrangler_jsonc: string;
        dockerfile: string;
        fly_toml: string;
      };
      if (options.json) {
        printJson(deps.sink, manifest);
        return;
      }
      deps.sink.log(`=== Cloudflare Workers + Durable Objects (wrangler.jsonc) ===\n${manifest.wrangler_jsonc}\n`);
      deps.sink.log(`=== Dockerfile ===\n${manifest.dockerfile}\n`);
      deps.sink.log(`=== Fly.io (fly.toml) ===\n${manifest.fly_toml}`);
    });

  relay
    .command("sync")
    .description(
      "Synchronize federated peer agent directories, exposed MCP tools, and LoopMem shared memory entries across Cloud Relay nodes",
    )
    .option("--memory-key <key>", "optional LoopMem shared memory key to publish")
    .option("--memory-content <text>", "optional LoopMem shared memory content to publish")
    .option("--tags <csv>", "optional comma-separated memory tags")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        memoryKey?: string;
        memoryContent?: string;
        tags?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const memories =
          options.memoryKey && options.memoryContent !== undefined
            ? [
                {
                  key: options.memoryKey,
                  content: options.memoryContent,
                  tags: options.tags
                    ? options.tags
                        .split(",")
                        .map((s) => s.trim())
                        .filter(Boolean)
                    : [],
                },
              ]
            : undefined;
        const res = (await client.syncRelayFederation({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(memories ? { memories } : {}),
        })) as {
          local_node: { node_id: string };
          imported_memories_count: number;
          total_memories: number;
          exported_bundle: { agents: unknown[]; tools: unknown[] };
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Sync (${res.local_node.node_id}): imported=${res.imported_memories_count} totalMemories=${res.total_memories} agents=${res.exported_bundle.agents.length} tools=${res.exported_bundle.tools.length}`,
        );
      },
    );

  relay
    .command("exec")
    .description(
      "Execute a virtual SSH command (status, digest, tasks, locks, memories, msg, steer, call) against any mesh://<node>/<agent> target",
    )
    .argument("<target>", "Target mesh://<node>/<agent> URI or node ID")
    .argument("<command...>", "Command to execute on the target mesh node/agent")
    .option("--session-id <id>", "optional virtual SSH session ID")
    .option("--operator <name>", "operator or caller agent identifier", "operator")
    .option("--gate", "require Pushgate human approval before execution", false)
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (
        target: string,
        commandParts: string[],
        options: {
          sessionId?: string;
          operator: string;
          gate: boolean;
          namespaceId?: string;
          json: boolean;
        },
      ) => {
        const { client } = await createClient(deps);
        const isMeshUri = target.startsWith("mesh://");
        const res = (await client.execRelayCommand({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sessionId ? { session_id: options.sessionId } : {}),
          ...(isMeshUri ? { target_agent: target } : { target_node_id: target }),
          command: commandParts.join(" "),
          operator: options.operator,
          require_pushgate_approval: options.gate,
        })) as {
          session: { session_id: string; target_address: string; command_count: number };
          entry: {
            cmd_id: string;
            routed_via: string;
            pushgate_req_id: string | null;
            output: string;
          };
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `[${res.session.session_id} -> ${res.session.target_address} via ${res.entry.routed_via}${res.entry.pushgate_req_id ? ` pushgate=${res.entry.pushgate_req_id}` : ""}]\n${res.entry.output}`,
        );
      },
    );

  relay
    .command("shell")
    .description(
      "Open or inspect a virtual SSH session against a mesh://<node>/<agent> target (with optional initial --cmd)",
    )
    .argument("[target]", "Target mesh://<node>/<agent> URI or node ID", "mesh://local")
    .option("-c, --cmd <command>", "initial command to run in the virtual SSH session", "status")
    .option("--session-id <id>", "optional virtual SSH session ID")
    .option("--operator <name>", "operator or caller agent identifier", "operator")
    .option("--gate", "require Pushgate human approval", false)
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (
        target: string,
        options: {
          cmd: string;
          sessionId?: string;
          operator: string;
          gate: boolean;
          namespaceId?: string;
          json: boolean;
        },
      ) => {
        const { client } = await createClient(deps);
        const isMeshUri = target.startsWith("mesh://");
        const res = (await client.execRelayCommand({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sessionId ? { session_id: options.sessionId } : {}),
          ...(isMeshUri ? { target_agent: target } : { target_node_id: target }),
          command: options.cmd,
          operator: options.operator,
          require_pushgate_approval: options.gate,
        })) as {
          session: { session_id: string; target_address: string; command_count: number };
          entry: { routed_via: string; output: string };
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Connected to ${res.session.target_address} (session=${res.session.session_id}, cmds=${res.session.command_count}, transport=${res.entry.routed_via})\n${res.entry.output}`,
        );
      },
    );

  relay
    .command("sessions")
    .description("List active and historical Cloud Relay virtual SSH sessions")
    .option("--limit <n>", "max sessions to list", "25")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: { limit: string; namespaceId?: string; json: boolean }) => {
        const { client } = await createClient(deps);
        const res = (await client.listRelaySessions({
          limit: Number.parseInt(options.limit, 10) || 25,
          ...(options.namespaceId ? { namespaceId: options.namespaceId } : {}),
        })) as {
          count: number;
          sessions: Array<{
            session_id: string;
            target_address: string;
            operator: string;
            status: string;
            command_count: number;
            updated_at: string;
          }>;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(`Relay Virtual SSH Sessions (${res.count}):`);
        for (const s of res.sessions) {
          deps.sink.log(
            `  - ${s.session_id} [${s.status}] target=${s.target_address} operator=${s.operator} cmds=${s.command_count} updated=${s.updated_at}`,
          );
        }
      },
    );

  relay
    .command("traces-sync")
    .description(
      "Synchronize and federate Catalyst agent traces and evaluation summaries across Cloud Relay nodes",
    )
    .option("--source-node <id>", "optional source node ID override")
    .option("--limit <n>", "max local Catalyst traces to harvest", "25")
    .option("--no-ingest", "do not ingest federated traces into local Catalyst trace store")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNode?: string;
        limit: string;
        ingest: boolean;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelayTraces({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNode ? { source_node_id: options.sourceNode } : {}),
          include_local_catalyst_traces: true,
          ingest_into_catalyst: options.ingest,
          limit: Number.parseInt(options.limit, 10) || 25,
        })) as {
          node_id: string;
          imported_traces_count: number;
          ingested_into_catalyst_count: number;
          total_federated_traces: number;
          summary: {
            total_tokens: number;
            total_cost_usd: number;
            avg_duration_ms: number;
            failed_count: number;
          };
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Traces Sync (${res.node_id}): imported=${res.imported_traces_count} ingested=${res.ingested_into_catalyst_count} totalFederated=${res.total_federated_traces} tokens=${res.summary.total_tokens} cost=$${res.summary.total_cost_usd.toFixed(4)}`,
        );
      },
    );

  relay
    .command("routes")
    .description(
      "Compute and inspect the cross-mesh internet routing table and reachability planner across all mesh://<node>/<agent> targets",
    )
    .option("--capability <cap>", "filter routes by agent capability")
    .option("--runtime <rt>", "filter routes by agent runtime (e.g. claude-code, antigravity)")
    .option("--region <reg>", "filter routes by node region")
    .option("--reachable-only", "only return reachable routes", false)
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        capability?: string;
        runtime?: string;
        region?: string;
        reachableOnly: boolean;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.getRelayRoutingTable({
          ...(options.namespaceId ? { namespaceId: options.namespaceId } : {}),
          ...(options.capability ? { capability: options.capability } : {}),
          ...(options.runtime ? { runtime: options.runtime } : {}),
          ...(options.region ? { region: options.region } : {}),
          ...(options.reachableOnly ? { reachableOnly: "true" } : {}),
        })) as {
          local_node_id: string;
          total_routes: number;
          reachable_routes: number;
          recommended_route: { mesh_uri: string; preferred_transport: string } | null;
          routes: Array<{
            mesh_uri: string;
            preferred_transport: string;
            region: string;
            estimated_latency_ms: number;
            reachable: boolean;
            score: number;
          }>;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Routing Table (${res.local_node_id}): ${res.reachable_routes}/${res.total_routes} reachable${res.recommended_route ? ` (best=${res.recommended_route.mesh_uri} via ${res.recommended_route.preferred_transport})` : ""}`,
        );
        for (const r of res.routes) {
          deps.sink.log(
            `  - ${r.mesh_uri} [${r.preferred_transport}] region=${r.region} latency=${r.estimated_latency_ms}ms reachable=${r.reachable} score=${r.score}`,
          );
        }
      },
    );

  relay
    .command("broadcast")
    .description(
      "Broadcast a cross-mesh RPC frame across a filtered cohort of mesh://<node>/<agent> targets",
    )
    .argument(
      "[method]",
      "RPC method: agent.message | agent.steer | agent.exec | tool.call | mcp.call | task.dispatch | ping",
      "agent.message",
    )
    .option("--targets <csv>", "comma-separated explicit mesh://<node>/<agent> targets")
    .option("--capability <cap>", "filter target cohort by capability")
    .option("--runtime <rt>", "filter target cohort by runtime")
    .option("--region <reg>", "filter target cohort by region")
    .option("--no-local", "exclude local node agents from broadcast")
    .option("--max-targets <n>", "maximum targets to fan out to", "25")
    .option("--message <text>", "convenience message/instruction payload")
    .option("--tool <name>", "tool name when method is tool.call or mcp.call")
    .option("--params <json>", "JSON object payload for RPC params")
    .option("--from <agent>", "source agent identifier")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (
        method: string,
        options: {
          targets?: string;
          capability?: string;
          runtime?: string;
          region?: string;
          local: boolean;
          maxTargets: string;
          message?: string;
          tool?: string;
          params?: string;
          from?: string;
          namespaceId?: string;
          json: boolean;
        },
      ) => {
        const { client } = await createClient(deps);
        let parsedParams: Record<string, unknown> = {};
        if (options.params) {
          parsedParams = JSON.parse(options.params) as Record<string, unknown>;
        }
        if (options.message) {
          parsedParams.body = options.message;
          parsedParams.instruction = options.message;
        }
        const targets = options.targets
          ? options.targets
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean)
          : undefined;
        const res = (await client.broadcastRelayRpc({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(targets ? { targets } : {}),
          ...(options.capability ? { capability: options.capability } : {}),
          ...(options.runtime ? { runtime: options.runtime } : {}),
          ...(options.region ? { region: options.region } : {}),
          include_local: options.local,
          max_targets: Number.parseInt(options.maxTargets, 10) || 25,
          method,
          ...(options.tool ? { tool_name: options.tool } : {}),
          params: parsedParams,
          ...(options.from ? { source_agent: options.from } : {}),
        })) as {
          source_node_id: string;
          method: string;
          matched_routes_count: number;
          dispatched_count: number;
          responded_count: number;
          queued_count: number;
          failed_count: number;
          deliveries: Array<{
            mesh_uri: string;
            routed_via: string;
            frame_id: string;
            status: string;
          }>;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Broadcast (${res.method} from ${res.source_node_id}): dispatched=${res.dispatched_count}/${res.matched_routes_count} (responded=${res.responded_count}, queued=${res.queued_count}, failed=${res.failed_count})`,
        );
        for (const d of res.deliveries) {
          deps.sink.log(
            `  - ${d.mesh_uri} [${d.routed_via}] frame=${d.frame_id} status=${d.status}`,
          );
        }
      },
    );

  relay
    .command("gc")
    .description(
      "Expire stale queued/delivered Cloud Relay reverse-tunnel frames and optionally prune settled frames",
    )
    .option("--node-id <id>", "optional target edge node ID filter")
    .option("--max-age-seconds <n>", "expire/prune frames older than N seconds")
    .option("--prune-settled", "also prune settled (responded/failed/expired) frames", false)
    .option("--dry-run", "preview frame GC without persisting", false)
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        nodeId?: string;
        maxAgeSeconds?: string;
        pruneSettled: boolean;
        dryRun: boolean;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.compactRelayFrames({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.nodeId ? { target_node_id: options.nodeId } : {}),
          ...(options.maxAgeSeconds !== undefined
            ? { max_age_seconds: Number.parseFloat(options.maxAgeSeconds) }
            : {}),
          prune_settled: options.pruneSettled,
          dry_run: options.dryRun,
        })) as {
          dry_run: boolean;
          scanned_frames: number;
          expired_count: number;
          pruned_count: number;
          remaining_frames: number;
          counts_by_status: Record<string, number>;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Mailbox GC${res.dry_run ? " (dry-run)" : ""}: scanned=${res.scanned_frames} expired=${res.expired_count} pruned=${res.pruned_count} remaining=${res.remaining_frames}`,
        );
      },
    );

  relay
    .command("topology")
    .description(
      "Inspect the Cloud Relay cross-mesh internet topology graph, directed peering/tunnel links, per-region clusters, and latency matrix",
    )
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(async (options: { namespaceId?: string; json: boolean }) => {
      const { client } = await createClient(deps);
      const res = (await client.getRelayTopology({
        ...(options.namespaceId ? { namespaceId: options.namespaceId } : {}),
      })) as {
        local_node_id: string;
        summary: {
          total_nodes: number;
          online_nodes: number;
          total_links: number;
          healthy_links: number;
          total_regions: number;
          avg_latency_ms: number;
        };
        regions: Array<{
          region: string;
          node_count: number;
          agent_count: number;
          avg_latency_ms: number;
        }>;
      };
      if (options.json) {
        printJson(deps.sink, res);
        return;
      }
      deps.sink.log(
        `Relay Topology (${res.local_node_id}): nodes=${res.summary.online_nodes}/${res.summary.total_nodes} links=${res.summary.healthy_links}/${res.summary.total_links} regions=${res.summary.total_regions} avg_latency=${res.summary.avg_latency_ms}ms`,
      );
      for (const r of res.regions) {
        deps.sink.log(
          `  - region ${r.region}: nodes=${r.node_count} agents=${r.agent_count} avg_latency=${r.avg_latency_ms}ms`,
        );
      }
    });

  relay
    .command("doctor")
    .description(
      "Diagnose Cloud Relay HMAC signing readiness, peer tunnel connectivity, reverse-tunnel mailbox backlog, and cross-mesh route health",
    )
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(async (options: { namespaceId?: string; json: boolean }) => {
      const { client } = await createClient(deps);
      const res = (await client.diagnoseRelayHealth({
        ...(options.namespaceId ? { namespaceId: options.namespaceId } : {}),
      })) as {
        local_node_id: string;
        overall_status: string;
        score: number;
        checks: Array<{
          id: string;
          title: string;
          status: string;
          detail: string;
          remediation: string | null;
        }>;
      };
      if (options.json) {
        printJson(deps.sink, res);
        return;
      }
      deps.sink.log(
        `Relay Doctor (${res.local_node_id}): status=${res.overall_status} score=${res.score}/100`,
      );
      for (const c of res.checks) {
        deps.sink.log(
          `  - [${c.status.toUpperCase()}] ${c.title}: ${c.detail}${c.remediation ? ` -> ${c.remediation}` : ""}`,
        );
      }
    });

  relay
    .command("delegate-task <title>")
    .description(
      "Delegate and route a task across the Cloud Relay internet mesh to a target mesh://<node>/<agent> or capability-matched route",
    )
    .option("--target <uri>", "explicit target mesh://<node>/<agent> URI")
    .option("--capability <cap>", "filter route by required agent capability")
    .option("--runtime <rt>", "filter route by agent runtime")
    .option("--region <reg>", "filter route by cloud/edge region")
    .option("--prefer-remote", "prefer remote peer route over local node", false)
    .option("--repository-id <id>", "repository ID", "repo_gitamesh")
    .option("--workflow-id <id>", "workflow ID", "wf_relay_dispatch")
    .option("--description <text>", "task description")
    .option("--priority <n>", "task priority (1..100)", "85")
    .option("--from <agent>", "source agent ID")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (
        title: string,
        options: {
          target?: string;
          capability?: string;
          runtime?: string;
          region?: string;
          preferRemote: boolean;
          repositoryId: string;
          workflowId: string;
          description?: string;
          priority: string;
          from?: string;
          namespaceId?: string;
          json: boolean;
        },
      ) => {
        const { client } = await createClient(deps);
        const res = (await client.delegateRelayTask({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.target ? { target_address: options.target } : {}),
          ...(options.capability ? { capability: options.capability } : {}),
          ...(options.runtime ? { runtime: options.runtime } : {}),
          ...(options.region ? { region: options.region } : {}),
          prefer_remote: options.preferRemote,
          repository_id: options.repositoryId,
          workflow_id: options.workflowId,
          title,
          ...(options.description ? { description: options.description } : {}),
          priority: Number.parseInt(options.priority, 10) || 85,
          ...(options.from ? { source_agent: options.from } : {}),
        })) as {
          delegation_id: string;
          target_mesh_uri: string;
          routed_via: string;
          frame_id: string;
          frame_status: string;
          dispatched_task_id: string | null;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Delegated "${title}" -> ${res.target_mesh_uri} [${res.routed_via}] frame=${res.frame_id} status=${res.frame_status}${res.dispatched_task_id ? ` task=${res.dispatched_task_id}` : ""}`,
        );
      },
    );

  relay
    .command("events-sync")
    .description(
      "Replicate and synchronize mesh lifecycle events across Cloud Relay nodes",
    )
    .option("--source-node-id <id>", "override source node ID")
    .option("--region <reg>", "override region")
    .option("--prefix <prefix>", "filter by event type prefix (e.g. task., relay.)")
    .option("--limit <n>", "max events to sync (1..200)", "25")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNodeId?: string;
        region?: string;
        prefix?: string;
        limit: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelayEvents({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNodeId ? { source_node_id: options.sourceNodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          ...(options.prefix ? { event_type_prefix: options.prefix } : {}),
          include_local_events: true,
          limit: Number.parseInt(options.limit, 10) || 25,
        })) as {
          node_id: string;
          imported_events_count: number;
          total_replicated_events: number;
          by_node: Record<string, number>;
          by_type_prefix: Record<string, number>;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Events Sync (${res.node_id}): imported=${res.imported_events_count} total=${res.total_replicated_events}`,
        );
      },
    );

  relay
    .command("events-query")
    .description(
      "Query and filter replicated cross-mesh lifecycle events by node, region, event type prefix, agent, repository, task, or search query",
    )
    .option("--node-id <id>", "filter by source node ID")
    .option("--region <reg>", "filter by region")
    .option("--prefix <prefix>", "filter by event type prefix")
    .option("--agent-id <id>", "filter by agent ID")
    .option("--repository-id <id>", "filter by repository ID")
    .option("--task-id <id>", "filter by task ID")
    .option("--query <q>", "free-text search query")
    .option("--limit <n>", "max results (1..500)", "25")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        nodeId?: string;
        region?: string;
        prefix?: string;
        agentId?: string;
        repositoryId?: string;
        taskId?: string;
        query?: string;
        limit: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.queryRelayEvents({
          ...(options.namespaceId ? { namespaceId: options.namespaceId } : {}),
          ...(options.nodeId ? { sourceNodeId: options.nodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          ...(options.prefix ? { eventTypePrefix: options.prefix } : {}),
          ...(options.agentId ? { agentId: options.agentId } : {}),
          ...(options.repositoryId ? { repositoryId: options.repositoryId } : {}),
          ...(options.taskId ? { taskId: options.taskId } : {}),
          ...(options.query ? { query: options.query } : {}),
          limit: Number.parseInt(options.limit, 10) || 25,
        })) as {
          local_node_id: string;
          total_matched: number;
          events: Array<{
            event_id: string;
            event_type: string;
            source_node_id: string;
            region: string;
            summary: string;
          }>;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Events Query (${res.local_node_id}): matched=${res.total_matched}`,
        );
        for (const ev of res.events) {
          deps.sink.log(
            `  - ${ev.event_id} [${ev.event_type}] node=${ev.source_node_id} (${ev.region}) ${ev.summary}`,
          );
        }
      },
    );

  relay
    .command("locks-sync")
    .description(
      "Replicate and synchronize advisory path locks across Cloud Relay nodes",
    )
    .option("--source-node-id <id>", "override source node ID")
    .option("--region <reg>", "override region")
    .option("--repository-id <id>", "optional repository ID filter")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNodeId?: string;
        region?: string;
        repositoryId?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelayLocks({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNodeId ? { source_node_id: options.sourceNodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          ...(options.repositoryId ? { repository_id: options.repositoryId } : {}),
          include_local_locks: true,
        })) as {
          node_id: string;
          imported_locks_count: number;
          active_federated_locks_count: number;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Locks Sync (${res.node_id}): imported=${res.imported_locks_count} active=${res.active_federated_locks_count}`,
        );
      },
    );

  relay
    .command("locks-probe <paths...>")
    .description(
      "Probe local and federated cross-mesh advisory path locks for overlapping path conflicts before editing",
    )
    .option("--repository-id <id>", "optional repository ID filter")
    .option("--exclude-agent-id <id>", "exclude locks held by this agent")
    .option("--exclude-node-id <id>", "exclude locks held on this node")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (
        paths: string[],
        options: {
          repositoryId?: string;
          excludeAgentId?: string;
          excludeNodeId?: string;
          namespaceId?: string;
          json: boolean;
        },
      ) => {
        const { client } = await createClient(deps);
        const res = (await client.probeRelayLocks({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.repositoryId ? { repository_id: options.repositoryId } : {}),
          paths,
          ...(options.excludeAgentId ? { exclude_agent_id: options.excludeAgentId } : {}),
          ...(options.excludeNodeId ? { exclude_node_id: options.excludeNodeId } : {}),
        })) as {
          local_node_id: string;
          safe_to_edit: boolean;
          conflict_count: number;
          conflicts: Array<{
            lock_id: string;
            source_node_id: string;
            agent_id: string;
            paths: string[];
          }>;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Locks Probe (${res.local_node_id}): safe_to_edit=${res.safe_to_edit} conflicts=${res.conflict_count}`,
        );
        for (const c of res.conflicts) {
          deps.sink.log(
            `  - ${c.lock_id}@${c.source_node_id} holder=${c.agent_id} paths=${c.paths.join(",")}`,
          );
        }
      },
    );

  relay
    .command("digest")
    .description(
      "Compute a single-call federated cross-mesh wakeup digest (node health, topology, routes, mailbox frames, federated locks/events/memories/traces, and agent focus)",
    )
    .option("--agent-id <id>", "optional focus agent ID")
    .option("--repository-id <id>", "optional repository ID filter")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        agentId?: string;
        repositoryId?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.getRelayDigest({
          ...(options.namespaceId ? { namespaceId: options.namespaceId } : {}),
          ...(options.agentId ? { agentId: options.agentId } : {}),
          ...(options.repositoryId ? { repositoryId: options.repositoryId } : {}),
        })) as {
          local_node: {
            node_id: string;
            health_status: string;
            health_score: number;
          };
          topology_summary: {
            online_nodes: number;
            total_nodes: number;
          };
          routing_summary: {
            reachable_routes: number;
            total_routes: number;
          };
          mailbox_summary: {
            total_queued_frames_across_mesh: number;
          };
          federation_summary: {
            active_federated_locks_count: number;
            total_replicated_events_count: number;
            total_federated_memories_count: number;
            total_federated_traces_count: number;
          };
          agent_focus: {
            action_items: string[];
          };
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Mesh Digest (${res.local_node.node_id}): health=${res.local_node.health_status}(${res.local_node.health_score}/100) nodes=${res.topology_summary.online_nodes}/${res.topology_summary.total_nodes} routes=${res.routing_summary.reachable_routes}/${res.routing_summary.total_routes} queued_frames=${res.mailbox_summary.total_queued_frames_across_mesh} locks=${res.federation_summary.active_federated_locks_count} events=${res.federation_summary.total_replicated_events_count}`,
        );
        for (const item of res.agent_focus.action_items) {
          deps.sink.log(`  - ${item}`);
        }
      },
    );

  relay
    .command("approvals-sync")
    .description(
      "Replicate and synchronize Pushgate human-in-the-loop approval gates and questions across Cloud Relay nodes",
    )
    .option("--source-node-id <id>", "override source node ID")
    .option("--region <reg>", "override region")
    .option("--include-resolved", "include resolved and expired approvals", false)
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNodeId?: string;
        region?: string;
        includeResolved: boolean;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelayApprovals({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNodeId ? { source_node_id: options.sourceNodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          include_local_approvals: true,
          include_resolved: options.includeResolved,
        })) as {
          node_id: string;
          imported_approvals_count: number;
          pending_approvals_count: number;
          total_approvals_count: number;
          approvals: Array<{
            req_id: string;
            status: string;
            risk: string;
            source_node_id: string;
            title: string;
          }>;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Approvals Sync (${res.node_id}): imported=${res.imported_approvals_count} pending=${res.pending_approvals_count} total=${res.total_approvals_count}`,
        );
        for (const a of res.approvals) {
          deps.sink.log(
            `  - ${a.req_id}@${a.source_node_id} [${a.status}/${a.risk}] ${a.title}`,
          );
        }
      },
    );

  relay
    .command("approvals-resolve <reqId> <decision>")
    .description(
      "Resolve a local or federated cross-mesh Pushgate approval or question (ALLOW | DENY | custom answer)",
    )
    .option("--node-id <id>", "target source node ID for federated approval")
    .option("--by <actor>", "operator identifier", "operator")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (
        reqId: string,
        decision: string,
        options: {
          nodeId?: string;
          by: string;
          namespaceId?: string;
          json: boolean;
        },
      ) => {
        const { client } = await createClient(deps);
        const res = (await client.resolveRelayApproval({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          req_id: reqId,
          ...(options.nodeId ? { source_node_id: options.nodeId } : {}),
          decision,
          resolved_by: options.by,
        })) as {
          routed_via: string;
          frame_id: string | null;
          approval: {
            req_id: string;
            source_node_id: string;
            status: string;
            decision: string | null;
          };
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Resolved approval ${res.approval.req_id}@${res.approval.source_node_id} -> ${res.approval.decision} via ${res.routed_via}${res.frame_id ? ` (frame=${res.frame_id})` : ""}`,
        );
      },
    );

  relay
    .command("bundle-export")
    .description(
      "Export a secret-redacted portable Cloud Relay state bundle (node config, peers, federated memories/traces/locks/approvals, and replicated events)",
    )
    .option("--out <file>", "optional file path to write JSON bundle")
    .option("--events-limit <n>", "max replicated events to include", "500")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        out?: string;
        eventsLimit: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.exportRelayBundle({
          ...(options.namespaceId ? { namespaceId: options.namespaceId } : {}),
          includeEventsLimit: Number.parseInt(options.eventsLimit, 10) || 500,
        })) as {
          source_node: { node_id: string };
          counts: {
            peers: number;
            federated_memories: number;
            federated_traces: number;
            federated_locks: number;
            replicated_events: number;
            federated_approvals: number;
          };
        };
        if (options.out) {
          writeFileSync(options.out, JSON.stringify(res, null, 2), "utf8");
        }
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Exported Cloud Relay Bundle (${res.source_node.node_id})${options.out ? ` -> ${options.out}` : ""}: peers=${res.counts.peers} memories=${res.counts.federated_memories} traces=${res.counts.federated_traces} locks=${res.counts.federated_locks} events=${res.counts.replicated_events} approvals=${res.counts.federated_approvals}`,
        );
      },
    );

  relay
    .command("bundle-import <fileOrJson>")
    .description(
      "Import a portable Cloud Relay state bundle from a file path or inline JSON string",
    )
    .option("--dry-run", "preview bundle import counts without writing", false)
    .option(
      "--ingest-traces",
      "also ingest federated traces into the local Catalyst trace store",
      false,
    )
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (
        fileOrJson: string,
        options: {
          dryRun: boolean;
          ingestTraces: boolean;
          namespaceId?: string;
          json: boolean;
        },
      ) => {
        const { client } = await createClient(deps);
        const raw = fileOrJson.trim().startsWith("{")
          ? fileOrJson.trim()
          : readFileSync(fileOrJson, "utf8");
        const parsedBundle = JSON.parse(raw) as Record<string, unknown>;
        const res = (await client.importRelayBundle({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          bundle: parsedBundle,
          dry_run: options.dryRun,
          ingest_traces_into_catalyst: options.ingestTraces,
        })) as {
          dry_run: boolean;
          target_node_id: string;
          imported_counts: {
            peers: number;
            federated_memories: number;
            federated_traces: number;
            federated_locks: number;
            replicated_events: number;
            federated_approvals: number;
          };
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Imported Cloud Relay Bundle into ${res.target_node_id}${res.dry_run ? " (dry-run)" : ""}: peers=${res.imported_counts.peers} memories=${res.imported_counts.federated_memories} traces=${res.imported_counts.federated_traces} locks=${res.imported_counts.federated_locks} events=${res.imported_counts.replicated_events} approvals=${res.imported_counts.federated_approvals}`,
        );
      },
    );

  relay
    .command("readiness")
    .description(
      "Evaluate cross-mesh capability coverage, single-point-of-failure capabilities, runtime/region distribution, and unserviceable waiting tasks across the Cloud Relay internet mesh",
    )
    .option("--repository-id <id>", "optional repository ID filter")
    .option("--capabilities <csv>", "comma-separated required capabilities to probe")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        repositoryId?: string;
        capabilities?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.getRelayReadiness({
          ...(options.namespaceId ? { namespaceId: options.namespaceId } : {}),
          ...(options.repositoryId ? { repositoryId: options.repositoryId } : {}),
          ...(options.capabilities ? { requiredCapabilities: options.capabilities } : {}),
        })) as {
          local_node_id: string;
          fleet_ready: boolean;
          readiness_score: number;
          totals: {
            reachable_agents: number;
            total_agents: number;
            total_capabilities: number;
            spof_capabilities_count: number;
            uncovered_capabilities_count: number;
            unserviceable_tasks_count: number;
          };
          capability_matrix: Array<{
            capability: string;
            status: string;
            reachable_agents_count: number;
            regions: string[];
          }>;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Fleet Readiness (${res.local_node_id}): ready=${res.fleet_ready} score=${res.readiness_score}/100 agents=${res.totals.reachable_agents}/${res.totals.total_agents} caps=${res.totals.total_capabilities} spof=${res.totals.spof_capabilities_count} uncovered=${res.totals.uncovered_capabilities_count} unserviceable=${res.totals.unserviceable_tasks_count}`,
        );
        for (const c of res.capability_matrix) {
          deps.sink.log(
            `  - ${c.capability} [${c.status}] reachable=${c.reachable_agents_count} regions=${c.regions.join(",") || "none"}`,
          );
        }
      },
    );

  relay
    .command("handoff <taskId>")
    .description(
      "Atomically hand off a task and its context (releasing path locks, syncing LoopMem handoff notes, and routing a signed steering frame) across the Cloud Relay internet mesh",
    )
    .requiredOption("--from <agent>", "originating agent ID handing off the task")
    .requiredOption("--summary <text>", "handoff summary")
    .option("--target <uri>", "explicit target mesh://<node>/<agent> URI")
    .option("--capability <cap>", "filter route by required agent capability")
    .option("--runtime <rt>", "filter route by agent runtime")
    .option("--region <reg>", "filter route by cloud/edge region")
    .option("--prefer-remote", "prefer remote peer route over local node", false)
    .option("--next-steps <csv>", "comma-separated next steps for the receiving agent")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (
        taskId: string,
        options: {
          from: string;
          summary: string;
          target?: string;
          capability?: string;
          runtime?: string;
          region?: string;
          preferRemote: boolean;
          nextSteps?: string;
          namespaceId?: string;
          json: boolean;
        },
      ) => {
        const { client } = await createClient(deps);
        const nextSteps = options.nextSteps
          ? options.nextSteps
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean)
          : undefined;
        const res = (await client.handoffRelayTask({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          task_id: taskId,
          from_agent: options.from,
          summary: options.summary,
          ...(options.target ? { target_address: options.target } : {}),
          ...(options.capability ? { capability: options.capability } : {}),
          ...(options.runtime ? { runtime: options.runtime } : {}),
          ...(options.region ? { region: options.region } : {}),
          prefer_remote: options.preferRemote,
          ...(nextSteps ? { next_steps: nextSteps } : {}),
        })) as {
          handoff_id: string;
          task_id: string;
          target_mesh_uri: string;
          routed_via: string;
          frame_id: string;
          released_locks_count: number;
          synced_memories_count: number;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Handed off ${res.task_id} -> ${res.target_mesh_uri} [${res.routed_via}] handoff=${res.handoff_id} frame=${res.frame_id} releasedLocks=${res.released_locks_count} syncedMemories=${res.synced_memories_count}`,
        );
      },
    );

  relay
    .command("failover [failedNodeId]")
    .description(
      "Execute automated cross-mesh failover for a failed or stale Relay peer node (marking it offline, rerouting queued/delivered frames to healthy fallback routes, and releasing orphaned federated locks)",
    )
    .option("--fallback <nodeId>", "explicit fallback node ID")
    .option("--capability <cap>", "filter fallback route by required capability")
    .option("--runtime <rt>", "filter fallback route by agent runtime")
    .option("--region <reg>", "filter fallback route by region")
    .option("--no-release-locks", "do not release federated locks held on failed nodes")
    .option("--no-mark-offline", "do not mark failed peer nodes as offline")
    .option("--dry-run", "preview failover actions without mutating state", false)
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (
        failedNodeId: string | undefined,
        options: {
          fallback?: string;
          capability?: string;
          runtime?: string;
          region?: string;
          releaseLocks: boolean;
          markOffline: boolean;
          dryRun: boolean;
          namespaceId?: string;
          json: boolean;
        },
      ) => {
        const { client } = await createClient(deps);
        const res = (await client.failoverRelayNode({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(failedNodeId ? { failed_node_id: failedNodeId } : {}),
          ...(options.fallback ? { fallback_node_id: options.fallback } : {}),
          ...(options.capability ? { capability: options.capability } : {}),
          ...(options.runtime ? { runtime: options.runtime } : {}),
          ...(options.region ? { region: options.region } : {}),
          release_locks: options.releaseLocks,
          mark_offline: options.markOffline,
          dry_run: options.dryRun,
        })) as {
          failover_id: string;
          dry_run: boolean;
          local_node_id: string;
          failed_node_ids: string[];
          fallback_node_id: string | null;
          marked_offline_count: number;
          rerouted_frames_count: number;
          unroutable_frames_count: number;
          released_federated_locks_count: number;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Failover (${res.local_node_id})${res.dry_run ? " [dry-run]" : ""}: failed=${res.failed_node_ids.join(",") || "none"} fallback=${res.fallback_node_id ?? "none"} markedOffline=${res.marked_offline_count} reroutedFrames=${res.rerouted_frames_count} releasedLocks=${res.released_federated_locks_count}`,
        );
      },
    );

  relay
    .command("policies-sync")
    .description(
      "Replicate and synchronize Catalyst prompt templates and guardrail rules across Cloud Relay nodes",
    )
    .option("--source-node-id <id>", "override source node ID")
    .option("--region <reg>", "override region")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNodeId?: string;
        region?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelayPolicies({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNodeId ? { source_node_id: options.sourceNodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          include_local_policies: true,
        })) as {
          node_id: string;
          imported_prompts_count: number;
          imported_guardrails_count: number;
          total_prompts_count: number;
          total_guardrails_count: number;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Policies Sync (${res.node_id}): importedPrompts=${res.imported_prompts_count} importedGuardrails=${res.imported_guardrails_count} totalPrompts=${res.total_prompts_count} totalGuardrails=${res.total_guardrails_count}`,
        );
      },
    );

  relay
    .command("evals-sync")
    .description(
      "Replicate and synchronize Catalyst evaluation datasets and benchmark experiments across Cloud Relay nodes",
    )
    .option("--source-node-id <id>", "override source node ID")
    .option("--region <reg>", "override region")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNodeId?: string;
        region?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelayEvals({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNodeId ? { source_node_id: options.sourceNodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          include_local_evals: true,
        })) as {
          node_id: string;
          imported_datasets_count: number;
          imported_experiments_count: number;
          total_datasets_count: number;
          total_experiments_count: number;
          avg_pass_rate: number;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Evals Sync (${res.node_id}): importedDatasets=${res.imported_datasets_count} importedExperiments=${res.imported_experiments_count} totalDatasets=${res.total_datasets_count} totalExperiments=${res.total_experiments_count} avgPassRate=${res.avg_pass_rate}`,
        );
      },
    );

  relay
    .command("redteam-sync")
    .description(
      "Replicate and synchronize Catalyst red-team adversarial campaign runs across Cloud Relay nodes",
    )
    .option("--source-node-id <id>", "override source node ID")
    .option("--region <reg>", "override region")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNodeId?: string;
        region?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelayRedTeam({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNodeId ? { source_node_id: options.sourceNodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          include_local_runs: true,
        })) as {
          node_id: string;
          imported_runs_count: number;
          total_runs_count: number;
          total_cases: number;
          total_failed_cases: number;
          avg_pass_rate: number;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Red-Team Sync (${res.node_id}): importedRuns=${res.imported_runs_count} totalRuns=${res.total_runs_count} totalCases=${res.total_cases} failedCases=${res.total_failed_cases} avgPassRate=${res.avg_pass_rate}`,
        );
      },
    );

  relay
    .command("webhooks-sync")
    .description(
      "Replicate and synchronize signed outbound webhook subscriptions across Cloud Relay nodes",
    )
    .option("--source-node-id <id>", "override source node ID")
    .option("--region <reg>", "override region")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNodeId?: string;
        region?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelayWebhooks({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNodeId ? { source_node_id: options.sourceNodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          include_local_webhooks: true,
        })) as {
          node_id: string;
          imported_webhooks_count: number;
          total_webhooks_count: number;
          enabled_webhooks_count: number;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Webhooks Sync (${res.node_id}): imported=${res.imported_webhooks_count} total=${res.total_webhooks_count} enabled=${res.enabled_webhooks_count}`,
        );
      },
    );

  relay
    .command("blueprints-sync")
    .description(
      "Replicate and synchronize declarative workflow blueprints across Cloud Relay nodes",
    )
    .option("--source-node-id <id>", "override source node ID")
    .option("--region <reg>", "override region")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNodeId?: string;
        region?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelayBlueprints({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNodeId ? { source_node_id: options.sourceNodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          include_local_blueprints: true,
        })) as {
          node_id: string;
          imported_blueprints_count: number;
          total_blueprints_count: number;
          total_steps_count: number;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Blueprints Sync (${res.node_id}): imported=${res.imported_blueprints_count} total=${res.total_blueprints_count} totalSteps=${res.total_steps_count}`,
        );
      },
    );

  relay
    .command("scorecards-sync")
    .description(
      "Replicate and synchronize agent fleet SLA, reliability, and cost scorecards across Cloud Relay nodes",
    )
    .option("--source-node-id <id>", "override source node ID")
    .option("--region <reg>", "override region")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNodeId?: string;
        region?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelayScorecards({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNodeId ? { source_node_id: options.sourceNodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          include_local_scorecards: true,
        })) as {
          node_id: string;
          imported_scorecards_count: number;
          total_scorecards_count: number;
          avg_reliability_score: number;
          total_completed_attempts: number;
          total_cost_usd: number;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Scorecards Sync (${res.node_id}): imported=${res.imported_scorecards_count} total=${res.total_scorecards_count} avgReliability=${res.avg_reliability_score} completedAttempts=${res.total_completed_attempts} totalCostUsd=${res.total_cost_usd}`,
        );
      },
    );

  relay
    .command("integrations-sync")
    .description(
      "Replicate and synchronize verified integration queue and merge candidates across Cloud Relay nodes",
    )
    .option("--source-node-id <id>", "override source node ID")
    .option("--region <reg>", "override region")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNodeId?: string;
        region?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelayIntegrations({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNodeId ? { source_node_id: options.sourceNodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          include_local_integrations: true,
        })) as {
          node_id: string;
          imported_integrations_count: number;
          total_integrations_count: number;
          ready_or_integrated_count: number;
          conflicted_count: number;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Integrations Sync (${res.node_id}): imported=${res.imported_integrations_count} total=${res.total_integrations_count} readyOrIntegrated=${res.ready_or_integrated_count} conflicted=${res.conflicted_count}`,
        );
      },
    );

  relay
    .command("devices-sync")
    .description(
      "Replicate and synchronize worker devices and Git worktree topology across Cloud Relay nodes",
    )
    .option("--source-node-id <id>", "override source node ID")
    .option("--region <reg>", "override region")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNodeId?: string;
        region?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelayDevices({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNodeId ? { source_node_id: options.sourceNodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          include_local_devices: true,
        })) as {
          node_id: string;
          imported_devices_count: number;
          imported_worktrees_count: number;
          total_devices_count: number;
          online_devices_count: number;
          total_worktrees_count: number;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Devices Sync (${res.node_id}): importedDevices=${res.imported_devices_count} importedWorktrees=${res.imported_worktrees_count} totalDevices=${res.total_devices_count} onlineDevices=${res.online_devices_count} totalWorktrees=${res.total_worktrees_count}`,
        );
      },
    );

  relay
    .command("workspace-sessions-sync")
    .description(
      "Replicate and synchronize active workspace sessions and running task execution attempts across Cloud Relay nodes",
    )
    .option("--source-node-id <id>", "override source node ID")
    .option("--region <reg>", "override region")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNodeId?: string;
        region?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelayWorkspaceSessions({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNodeId ? { source_node_id: options.sourceNodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          include_local_sessions: true,
        })) as {
          node_id: string;
          imported_sessions_count: number;
          imported_attempts_count: number;
          total_sessions_count: number;
          active_sessions_count: number;
          total_active_attempts_count: number;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Workspace Sessions Sync (${res.node_id}): importedSessions=${res.imported_sessions_count} importedAttempts=${res.imported_attempts_count} totalSessions=${res.total_sessions_count} activeSessions=${res.active_sessions_count} activeAttempts=${res.total_active_attempts_count}`,
        );
      },
    );

  relay
    .command("resource-claims-sync")
    .description(
      "Replicate and synchronize active resource claims and lease fencing tokens across Cloud Relay nodes",
    )
    .option("--source-node-id <id>", "override source node ID")
    .option("--region <reg>", "override region")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNodeId?: string;
        region?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelayResourceClaims({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNodeId ? { source_node_id: options.sourceNodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          include_local_claims: true,
        })) as {
          node_id: string;
          imported_claims_count: number;
          total_claims_count: number;
          exclusive_or_write_claims_count: number;
          max_fencing_token: number;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Resource Claims Sync (${res.node_id}): imported=${res.imported_claims_count} total=${res.total_claims_count} exclusiveOrWrite=${res.exclusive_or_write_claims_count} maxFencingToken=${res.max_fencing_token}`,
        );
      },
    );

  relay
    .command("agents-sync")
    .description(
      "Replicate and synchronize agent presence, runtime capabilities, and access modes across Cloud Relay nodes",
    )
    .option("--source-node-id <id>", "override source node ID")
    .option("--region <reg>", "override region")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNodeId?: string;
        region?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelayAgents({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNodeId ? { source_node_id: options.sourceNodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          include_local_agents: true,
        })) as {
          node_id: string;
          imported_agents_count: number;
          total_agents_count: number;
          online_agents_count: number;
          distinct_capabilities_count: number;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Agents Sync (${res.node_id}): imported=${res.imported_agents_count} total=${res.total_agents_count} online=${res.online_agents_count} capabilities=${res.distinct_capabilities_count}`,
        );
      },
    );

  relay
    .command("checkpoints-sync")
    .description(
      "Replicate and synchronize property-graph projector checkpoints and event cursor watermarks across Cloud Relay nodes",
    )
    .option("--source-node-id <id>", "override source node ID")
    .option("--region <reg>", "override region")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNodeId?: string;
        region?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelayCheckpoints({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNodeId ? { source_node_id: options.sourceNodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          include_local_checkpoints: true,
        })) as {
          node_id: string;
          imported_checkpoints_count: number;
          total_checkpoints_count: number;
          current_checkpoints_count: number;
          total_graph_nodes_count: number;
          total_graph_edges_count: number;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Checkpoints Sync (${res.node_id}): imported=${res.imported_checkpoints_count} total=${res.total_checkpoints_count} current=${res.current_checkpoints_count} graphNodes=${res.total_graph_nodes_count} graphEdges=${res.total_graph_edges_count}`,
        );
      },
    );

  relay
    .command("anomalies-sync")
    .description(
      "Replicate and synchronize Catalyst trace anomalies and latency/cost/token outliers across Cloud Relay nodes",
    )
    .option("--source-node-id <id>", "override source node ID")
    .option("--region <reg>", "override region")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNodeId?: string;
        region?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelayAnomalies({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNodeId ? { source_node_id: options.sourceNodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          include_local_anomalies: true,
        })) as {
          node_id: string;
          imported_anomalies_count: number;
          total_anomalies_count: number;
          critical_anomalies_count: number;
          distinct_kinds_count: number;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Anomalies Sync (${res.node_id}): imported=${res.imported_anomalies_count} total=${res.total_anomalies_count} critical=${res.critical_anomalies_count} distinctKinds=${res.distinct_kinds_count}`,
        );
      },
    );

  relay
    .command("budgets-sync")
    .description(
      "Replicate and synchronize Catalyst trace spend & token budget guardrails across Cloud Relay nodes",
    )
    .option("--source-node-id <id>", "override source node ID")
    .option("--region <reg>", "override region")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNodeId?: string;
        region?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelayBudgets({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNodeId ? { source_node_id: options.sourceNodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          include_local_budgets: true,
        })) as {
          node_id: string;
          imported_budgets_count: number;
          total_budgets_count: number;
          within_budget_nodes_count: number;
          over_budget_nodes_count: number;
          mesh_total_tokens: number;
          mesh_total_cost_usd: number;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Budgets Sync (${res.node_id}): imported=${res.imported_budgets_count} total=${res.total_budgets_count} withinBudget=${res.within_budget_nodes_count} overBudget=${res.over_budget_nodes_count} meshTokens=${res.mesh_total_tokens} meshCostUsd=$${res.mesh_total_cost_usd}`,
        );
      },
    );

  relay
    .command("bottlenecks-sync")
    .description(
      "Replicate and synchronize workflow DAG bottlenecks and critical-path schedules across Cloud Relay nodes",
    )
    .option("--source-node-id <id>", "override source node ID")
    .option("--region <reg>", "override region")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNodeId?: string;
        region?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelayBottlenecks({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNodeId ? { source_node_id: options.sourceNodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          include_local_bottlenecks: true,
        })) as {
          node_id: string;
          imported_bottlenecks_count: number;
          total_bottlenecks_count: number;
          active_workflows_count: number;
          total_critical_path_tasks_count: number;
          max_bottleneck_score: number;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Bottlenecks Sync (${res.node_id}): imported=${res.imported_bottlenecks_count} total=${res.total_bottlenecks_count} active=${res.active_workflows_count} criticalPathTasks=${res.total_critical_path_tasks_count} maxScore=${res.max_bottleneck_score}`,
        );
      },
    );

  relay
    .command("dependency-audits-sync")
    .description(
      "Replicate and synchronize task dependency graph audit reports, cycle detections, and stranded task counts across Cloud Relay nodes",
    )
    .option("--source-node-id <id>", "override source node ID")
    .option("--region <reg>", "override region")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNodeId?: string;
        region?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelayDependencyAudits({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNodeId ? { source_node_id: options.sourceNodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          include_local_audits: true,
        })) as {
          node_id: string;
          imported_audits_count: number;
          total_audits_count: number;
          healthy_nodes_count: number;
          unhealthy_nodes_count: number;
          total_issues_count: number;
          total_cycles_count: number;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Dependency Audits Sync (${res.node_id}): imported=${res.imported_audits_count} total=${res.total_audits_count} healthy=${res.healthy_nodes_count} unhealthy=${res.unhealthy_nodes_count} issues=${res.total_issues_count} cycles=${res.total_cycles_count}`,
        );
      },
    );

  relay
    .command("integrity-audits-sync")
    .description(
      "Replicate and synchronize storage integrity and invariant audit reports across Cloud Relay nodes",
    )
    .option("--source-node-id <id>", "override source node ID")
    .option("--region <reg>", "override region")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNodeId?: string;
        region?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelayIntegrityAudits({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNodeId ? { source_node_id: options.sourceNodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          include_local_audits: true,
        })) as {
          node_id: string;
          imported_audits_count: number;
          total_audits_count: number;
          healthy_nodes_count: number;
          unhealthy_nodes_count: number;
          total_violations_count: number;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Integrity Audits Sync (${res.node_id}): imported=${res.imported_audits_count} total=${res.total_audits_count} healthy=${res.healthy_nodes_count} unhealthy=${res.unhealthy_nodes_count} violations=${res.total_violations_count}`,
        );
      },
    );

  relay
    .command("pushgate-analytics-sync")
    .description(
      "Replicate and synchronize Pushgate human-in-the-loop approval latency and SLA analytics across Cloud Relay nodes",
    )
    .option("--source-node-id <id>", "override source node ID")
    .option("--region <reg>", "override region")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNodeId?: string;
        region?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelayPushgateAnalytics({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNodeId ? { source_node_id: options.sourceNodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          include_local_analytics: true,
        })) as {
          node_id: string;
          imported_analytics_count: number;
          total_analytics_count: number;
          mesh_pending_total: number;
          mesh_pending_high_risk: number;
          avg_approval_rate: number;
          max_p95_latency_ms: number;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Pushgate Analytics Sync (${res.node_id}): imported=${res.imported_analytics_count} total=${res.total_analytics_count} pending=${res.mesh_pending_total} avgApprovalRate=${res.avg_approval_rate} maxP95Ms=${res.max_p95_latency_ms}`,
        );
      },
    );

  relay
    .command("overdue-tasks-sync")
    .description(
      "Replicate and synchronize overdue task deadlines and escalation alerts across Cloud Relay nodes",
    )
    .option("--source-node-id <id>", "override source node ID")
    .option("--region <reg>", "override region")
    .option("--repository-id <id>", "optional repository ID filter")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNodeId?: string;
        region?: string;
        repositoryId?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelayOverdueTasks({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNodeId ? { source_node_id: options.sourceNodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          ...(options.repositoryId ? { repository_id: options.repositoryId } : {}),
          include_local_overdue: true,
        })) as {
          node_id: string;
          imported_overdue_count: number;
          total_overdue_count: number;
          escalated_count: number;
          max_overdue_by_ms: number;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Overdue Tasks Sync (${res.node_id}): imported=${res.imported_overdue_count} total=${res.total_overdue_count} escalated=${res.escalated_count} maxOverdueMs=${res.max_overdue_by_ms}`,
        );
      },
    );

  relay
    .command("subtask-trees-sync")
    .description(
      "Replicate and synchronize parent-child subtask trees and fan-in completion progress across Cloud Relay nodes",
    )
    .option("--source-node-id <id>", "override source node ID")
    .option("--region <reg>", "override region")
    .option("--repository-id <id>", "optional repository ID filter")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNodeId?: string;
        region?: string;
        repositoryId?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelaySubtaskTrees({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNodeId ? { source_node_id: options.sourceNodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          ...(options.repositoryId ? { repository_id: options.repositoryId } : {}),
          include_local_trees: true,
        })) as {
          node_id: string;
          imported_trees_count: number;
          total_trees_count: number;
          total_subtasks_count: number;
          completed_subtasks_count: number;
          avg_completion_ratio: number;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Subtask Trees Sync (${res.node_id}): imported=${res.imported_trees_count} totalTrees=${res.total_trees_count} subtasks=${res.completed_subtasks_count}/${res.total_subtasks_count} avgCompletionRatio=${res.avg_completion_ratio}`,
        );
      },
    );

  relay
    .command("task-impacts-sync")
    .description(
      "Replicate and synchronize task dependency impacts and downstream blast-radius analyses across Cloud Relay nodes",
    )
    .option("--source-node-id <id>", "override source node ID")
    .option("--region <reg>", "override region")
    .option("--repository-id <id>", "optional repository ID filter")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNodeId?: string;
        region?: string;
        repositoryId?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelayTaskImpacts({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNodeId ? { source_node_id: options.sourceNodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          ...(options.repositoryId ? { repository_id: options.repositoryId } : {}),
          include_local_impacts: true,
        })) as {
          node_id: string;
          imported_impacts_count: number;
          total_impacts_count: number;
          critical_blast_radius_count: number;
          max_transitive_dependents_count: number;
          total_blocked_downstream_count: number;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Task Impacts Sync (${res.node_id}): imported=${res.imported_impacts_count} totalImpacts=${res.total_impacts_count} critical=${res.critical_blast_radius_count} maxTransitive=${res.max_transitive_dependents_count} blockedDownstream=${res.total_blocked_downstream_count}`,
        );
      },
    );

  relay
    .command("agent-digests-sync")
    .description(
      "Replicate and synchronize agent wakeup digests, unread inbox counts, and active lock summaries across Cloud Relay nodes",
    )
    .option("--source-node-id <id>", "override source node ID")
    .option("--region <reg>", "override region")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNodeId?: string;
        region?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelayAgentDigests({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNodeId ? { source_node_id: options.sourceNodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          include_local_digests: true,
        })) as {
          node_id: string;
          imported_digests_count: number;
          total_digests_count: number;
          attention_required_count: number;
          total_unread_messages_count: number;
          total_active_locks_count: number;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Agent Digests Sync (${res.node_id}): imported=${res.imported_digests_count} totalDigests=${res.total_digests_count} attentionRequired=${res.attention_required_count} unreadMessages=${res.total_unread_messages_count} activeLocks=${res.total_active_locks_count}`,
        );
      },
    );

  relay
    .command("conversations-sync")
    .description(
      "Replicate and synchronize multi-agent conversation threads and multicast cohorts across Cloud Relay nodes",
    )
    .option("--source-node-id <id>", "override source node ID")
    .option("--region <reg>", "override region")
    .option("--repository-id <id>", "optional repository ID filter")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNodeId?: string;
        region?: string;
        repositoryId?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelayConversations({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNodeId ? { source_node_id: options.sourceNodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          ...(options.repositoryId ? { repository_id: options.repositoryId } : {}),
          include_local_conversations: true,
        })) as {
          node_id: string;
          imported_conversations_count: number;
          total_conversations_count: number;
          multicast_conversations_count: number;
          total_messages_count: number;
          total_unacked_count: number;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Conversations Sync (${res.node_id}): imported=${res.imported_conversations_count} totalConversations=${res.total_conversations_count} multicast=${res.multicast_conversations_count} messages=${res.total_messages_count} unacked=${res.total_unacked_count}`,
        );
      },
    );

  relay
    .command("prompt-sweeps-sync")
    .description(
      "Replicate and synchronize Catalyst prompt version sweeps and A/B pass-rate rankings across Cloud Relay nodes",
    )
    .option("--source-node-id <id>", "override source node ID")
    .option("--region <reg>", "override region")
    .option("--prompt-name <name>", "optional prompt name filter")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNodeId?: string;
        region?: string;
        promptName?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelayPromptSweeps({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNodeId ? { source_node_id: options.sourceNodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          ...(options.promptName ? { prompt_name: options.promptName } : {}),
          include_local_sweeps: true,
        })) as {
          node_id: string;
          imported_sweeps_count: number;
          total_sweeps_count: number;
          auto_promoted_count: number;
          avg_winning_pass_rate: number;
          max_lift_delta: number;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Prompt Sweeps Sync (${res.node_id}): imported=${res.imported_sweeps_count} totalSweeps=${res.total_sweeps_count} autoPromoted=${res.auto_promoted_count} avgWinRate=${res.avg_winning_pass_rate} maxLift=${res.max_lift_delta}`,
        );
      },
    );

  relay
    .command("dataset-splits-sync")
    .description(
      "Replicate and synchronize Catalyst dataset holdout splits and partition lineages across Cloud Relay nodes",
    )
    .option("--source-node-id <id>", "override source node ID")
    .option("--region <reg>", "override region")
    .option("--source-dataset-id <id>", "optional source dataset ID filter")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNodeId?: string;
        region?: string;
        sourceDatasetId?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelayDatasetSplits({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNodeId ? { source_node_id: options.sourceNodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          ...(options.sourceDatasetId
            ? { source_dataset_id: options.sourceDatasetId }
            : {}),
          include_local_splits: true,
        })) as {
          node_id: string;
          imported_splits_count: number;
          total_splits_count: number;
          verified_zero_leakage_count: number;
          total_partitioned_items_count: number;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Dataset Splits Sync (${res.node_id}): imported=${res.imported_splits_count} totalSplits=${res.total_splits_count} verified=${res.verified_zero_leakage_count} partitionedItems=${res.total_partitioned_items_count}`,
        );
      },
    );

  relay
    .command("trace-curations-sync")
    .description(
      "Replicate and synchronize Catalyst trace curations and golden dataset promotions across Cloud Relay nodes",
    )
    .option("--source-node-id <id>", "override source node ID")
    .option("--region <reg>", "override region")
    .option("--target-dataset-id <id>", "optional target dataset ID filter")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNodeId?: string;
        region?: string;
        targetDatasetId?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelayTraceCurations({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNodeId ? { source_node_id: options.sourceNodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          ...(options.targetDatasetId
            ? { target_dataset_id: options.targetDatasetId }
            : {}),
          include_local_curations: true,
        })) as {
          node_id: string;
          imported_curations_count: number;
          total_curations_count: number;
          promoted_golden_count: number;
          total_curated_traces_count: number;
          avg_curated_score: number;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Trace Curations Sync (${res.node_id}): imported=${res.imported_curations_count} totalCurations=${res.total_curations_count} golden=${res.promoted_golden_count} curatedTraces=${res.total_curated_traces_count} avgScore=${res.avg_curated_score}`,
        );
      },
    );

  relay
    .command("guardrail-audits-sync")
    .description(
      "Replicate and synchronize Catalyst guardrail corpus audits and safety compliance summaries across Cloud Relay nodes",
    )
    .option("--source-node-id <id>", "override source node ID")
    .option("--region <reg>", "override region")
    .option("--guardrail-id <id>", "optional guardrail ID filter")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNodeId?: string;
        region?: string;
        guardrailId?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelayGuardrailAudits({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNodeId ? { source_node_id: options.sourceNodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          ...(options.guardrailId
            ? { guardrail_id: options.guardrailId }
            : {}),
          include_local_audits: true,
        })) as {
          node_id: string;
          imported_audits_count: number;
          total_audits_count: number;
          verified_zero_bypass_count: number;
          total_evaluated_items_count: number;
          total_blocked_count: number;
          avg_compliance_pass_rate: number;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Guardrail Audits Sync (${res.node_id}): imported=${res.imported_audits_count} totalAudits=${res.total_audits_count} verified=${res.verified_zero_bypass_count} evaluatedItems=${res.total_evaluated_items_count} blocked=${res.total_blocked_count} avgPassRate=${res.avg_compliance_pass_rate}`,
        );
      },
    );

  relay
    .command("synthetic-jobs-sync")
    .description(
      "Replicate and synchronize Catalyst synthetic dataset generation jobs and lineage summaries across Cloud Relay nodes",
    )
    .option("--source-node-id <id>", "override source node ID")
    .option("--region <reg>", "override region")
    .option("--dataset-id <id>", "optional dataset ID filter")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNodeId?: string;
        region?: string;
        datasetId?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelaySyntheticJobs({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNodeId ? { source_node_id: options.sourceNodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          ...(options.datasetId
            ? { dataset_id: options.datasetId }
            : {}),
          include_local_jobs: true,
        })) as {
          node_id: string;
          imported_jobs_count: number;
          total_jobs_count: number;
          verified_lineage_count: number;
          total_generated_items_count: number;
          avg_diversity_score: number;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Synthetic Jobs Sync (${res.node_id}): imported=${res.imported_jobs_count} totalJobs=${res.total_jobs_count} verified=${res.verified_lineage_count} generatedItems=${res.total_generated_items_count} avgDiversity=${res.avg_diversity_score}`,
        );
      },
    );

  relay
    .command("otlp-batches-sync")
    .description(
      "Replicate and synchronize OpenTelemetry OTLP/JSON trace export/import batches and gen_ai.* span lineages across Cloud Relay nodes",
    )
    .option("--source-node-id <id>", "override source node ID")
    .option("--region <reg>", "override region")
    .option("--trace-id <id>", "optional trace ID filter")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNodeId?: string;
        region?: string;
        traceId?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelayOtlpBatches({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNodeId ? { source_node_id: options.sourceNodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          ...(options.traceId ? { trace_id: options.traceId } : {}),
          include_local_batches: true,
        })) as {
          node_id: string;
          imported_batches_count: number;
          total_batches_count: number;
          verified_lineage_count: number;
          total_spans_count: number;
          total_gen_ai_attributes_count: number;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay OTLP Batches Sync (${res.node_id}): imported=${res.imported_batches_count} totalBatches=${res.total_batches_count} verified=${res.verified_lineage_count} totalSpans=${res.total_spans_count} genAiAttrs=${res.total_gen_ai_attributes_count}`,
        );
      },
    );

  relay
    .command("experiment-diffs-sync")
    .description(
      "Replicate and synchronize Catalyst experiment regression diffing reports and metric deltas across Cloud Relay nodes",
    )
    .option("--source-node-id <id>", "override source node ID")
    .option("--region <reg>", "override region")
    .option("--dataset-id <id>", "optional dataset ID filter")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNodeId?: string;
        region?: string;
        datasetId?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelayExperimentDiffs({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNodeId ? { source_node_id: options.sourceNodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          ...(options.datasetId ? { dataset_id: options.datasetId } : {}),
          include_local_diffs: true,
        })) as {
          node_id: string;
          imported_diffs_count: number;
          total_diffs_count: number;
          improved_verdicts_count: number;
          regressed_verdicts_count: number;
          max_pass_rate_delta: number;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Experiment Diffs Sync (${res.node_id}): imported=${res.imported_diffs_count} totalDiffs=${res.total_diffs_count} improved=${res.improved_verdicts_count} regressed=${res.regressed_verdicts_count} maxDelta=${res.max_pass_rate_delta}`,
        );
      },
    );

  relay
    .command("redteam-diffs-sync")
    .description(
      "Replicate and synchronize Catalyst red-team regression comparisons and vulnerability remediation summaries across Cloud Relay nodes",
    )
    .option("--source-node-id <id>", "override source node ID")
    .option("--region <reg>", "override region")
    .option("--agent-id <id>", "optional agent ID filter")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNodeId?: string;
        region?: string;
        agentId?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelayRedTeamDiffs({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNodeId ? { source_node_id: options.sourceNodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          ...(options.agentId ? { agent_id: options.agentId } : {}),
          include_local_diffs: true,
        })) as {
          node_id: string;
          imported_diffs_count: number;
          total_diffs_count: number;
          hardened_verdicts_count: number;
          regressed_verdicts_count: number;
          total_remediated_vulnerabilities_count: number;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Red-Team Diffs Sync (${res.node_id}): imported=${res.imported_diffs_count} totalDiffs=${res.total_diffs_count} hardened=${res.hardened_verdicts_count} regressed=${res.regressed_verdicts_count} remediated=${res.total_remediated_vulnerabilities_count}`,
        );
      },
    );

  relay
    .command("prompt-diffs-sync")
    .description(
      "Replicate and synchronize Catalyst prompt template version diffs and variable drift reports across Cloud Relay nodes",
    )
    .option("--source-node-id <id>", "override source node ID")
    .option("--region <reg>", "override region")
    .option("--prompt-name <name>", "optional prompt name filter")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNodeId?: string;
        region?: string;
        promptName?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelayPromptDiffs({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNodeId ? { source_node_id: options.sourceNodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          ...(options.promptName ? { prompt_name: options.promptName } : {}),
          include_local_diffs: true,
        })) as {
          node_id: string;
          imported_diffs_count: number;
          total_diffs_count: number;
          variable_drift_count: number;
          total_changed_lines_count: number;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Prompt Diffs Sync (${res.node_id}): imported=${res.imported_diffs_count} totalDiffs=${res.total_diffs_count} variableDrift=${res.variable_drift_count} changedLines=${res.total_changed_lines_count}`,
        );
      },
    );

  relay
    .command("dataset-exports-sync")
    .description(
      "Replicate and synchronize Catalyst dataset export bundles and portable JSONL/JSON corpus digests across Cloud Relay nodes",
    )
    .option("--source-node-id <id>", "override source node ID")
    .option("--region <reg>", "override region")
    .option("--dataset-id <id>", "optional dataset ID filter")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNodeId?: string;
        region?: string;
        datasetId?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelayDatasetExports({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNodeId ? { source_node_id: options.sourceNodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          ...(options.datasetId ? { dataset_id: options.datasetId } : {}),
          include_local_exports: true,
        })) as {
          node_id: string;
          imported_exports_count: number;
          total_exports_count: number;
          verified_integrity_count: number;
          total_exported_items_count: number;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Dataset Exports Sync (${res.node_id}): imported=${res.imported_exports_count} totalExports=${res.total_exports_count} verified=${res.verified_integrity_count} exportedItems=${res.total_exported_items_count}`,
        );
      },
    );

  relay
    .command("trace-evaluations-sync")
    .description(
      "Replicate and synchronize Catalyst trace evaluation verdicts and rubric scores across Cloud Relay nodes",
    )
    .option("--source-node-id <id>", "override source node ID")
    .option("--region <reg>", "override region")
    .option("--trace-id <id>", "optional trace ID filter")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNodeId?: string;
        region?: string;
        traceId?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelayTraceEvaluations({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNodeId ? { source_node_id: options.sourceNodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          ...(options.traceId ? { trace_id: options.traceId } : {}),
          include_local_evaluations: true,
        })) as {
          node_id: string;
          imported_evaluations_count: number;
          total_evaluations_count: number;
          passed_evaluations_count: number;
          avg_score: number;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Trace Evaluations Sync (${res.node_id}): imported=${res.imported_evaluations_count} totalEvaluations=${res.total_evaluations_count} passed=${res.passed_evaluations_count} avgScore=${res.avg_score}`,
        );
      },
    );

  relay
    .command("synthetic-augmentations-sync")
    .description(
      "Replicate and synchronize Catalyst synthetic dataset expansion and adversarial augmentation lineage across Cloud Relay nodes",
    )
    .option("--source-node-id <id>", "override source node ID")
    .option("--region <reg>", "override region")
    .option("--dataset-id <id>", "optional dataset ID filter")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNodeId?: string;
        region?: string;
        datasetId?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelaySyntheticAugmentations({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNodeId ? { source_node_id: options.sourceNodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          ...(options.datasetId ? { dataset_id: options.datasetId } : {}),
          include_local_augmentations: true,
        })) as {
          node_id: string;
          imported_augmentations_count: number;
          total_augmentations_count: number;
          adversarial_verified_count: number;
          total_augmented_items_count: number;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Synthetic Augmentations Sync (${res.node_id}): imported=${res.imported_augmentations_count} totalAugmentations=${res.total_augmentations_count} adversarialVerified=${res.adversarial_verified_count} totalAugmentedItems=${res.total_augmented_items_count}`,
        );
      },
    );

  relay
    .command("execution-graphs-sync")
    .description(
      "Replicate and synchronize Catalyst trace execution graphs and span DAG topology across Cloud Relay nodes",
    )
    .option("--source-node-id <id>", "override source node ID")
    .option("--region <reg>", "override region")
    .option("--trace-id <id>", "optional trace ID filter")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNodeId?: string;
        region?: string;
        traceId?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelayExecutionGraphs({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNodeId ? { source_node_id: options.sourceNodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          ...(options.traceId ? { trace_id: options.traceId } : {}),
          include_local_graphs: true,
        })) as {
          node_id: string;
          imported_graphs_count: number;
          total_graphs_count: number;
          dag_acyclic_verified_count: number;
          total_nodes_count: number;
          total_edges_count: number;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Execution Graphs Sync (${res.node_id}): imported=${res.imported_graphs_count} totalGraphs=${res.total_graphs_count} acyclicVerified=${res.dag_acyclic_verified_count} totalNodes=${res.total_nodes_count} totalEdges=${res.total_edges_count}`,
        );
      },
    );

  relay
    .command("trace-timelines-sync")
    .description(
      "Replicate and synchronize Catalyst trace timelines and critical span latency profiles across Cloud Relay nodes",
    )
    .option("--source-node-id <id>", "override source node ID")
    .option("--region <reg>", "override region")
    .option("--trace-id <id>", "optional trace ID filter")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNodeId?: string;
        region?: string;
        traceId?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelayTraceTimelines({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNodeId ? { source_node_id: options.sourceNodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          ...(options.traceId ? { trace_id: options.traceId } : {}),
          include_local_timelines: true,
        })) as {
          node_id: string;
          imported_timelines_count: number;
          total_timelines_count: number;
          sla_compliant_count: number;
          max_critical_span_duration_ms: number;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Trace Timelines Sync (${res.node_id}): imported=${res.imported_timelines_count} totalTimelines=${res.total_timelines_count} slaCompliant=${res.sla_compliant_count} maxCriticalSpanMs=${res.max_critical_span_duration_ms}`,
        );
      },
    );

  relay
    .command("trace-costs-sync")
    .description(
      "Replicate and synchronize Catalyst trace cost profiles and model token efficiency metrics across Cloud Relay nodes",
    )
    .option("--source-node-id <id>", "override source node ID")
    .option("--region <reg>", "override region")
    .option("--trace-id <id>", "optional trace ID filter")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNodeId?: string;
        region?: string;
        traceId?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelayTraceCosts({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNodeId ? { source_node_id: options.sourceNodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          ...(options.traceId ? { trace_id: options.traceId } : {}),
          include_local_costs: true,
        })) as {
          node_id: string;
          imported_costs_count: number;
          total_costs_count: number;
          cost_efficient_count: number;
          total_tokens_count: number;
          total_cost_usd: number;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Trace Costs Sync (${res.node_id}): imported=${res.imported_costs_count} totalCosts=${res.total_costs_count} costEfficient=${res.cost_efficient_count} totalTokens=${res.total_tokens_count} totalCostUsd=${res.total_cost_usd}`,
        );
      },
    );

  relay
    .command("guardrail-verdicts-sync")
    .description(
      "Replicate and synchronize Catalyst guardrail realtime enforcement verdicts and violation findings across Cloud Relay nodes",
    )
    .option("--source-node-id <id>", "override source node ID")
    .option("--region <reg>", "override region")
    .option("--guardrail-id <id>", "optional guardrail ID filter")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNodeId?: string;
        region?: string;
        guardrailId?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelayGuardrailVerdicts({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNodeId ? { source_node_id: options.sourceNodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          ...(options.guardrailId ? { guardrail_id: options.guardrailId } : {}),
          include_local_verdicts: true,
        })) as {
          node_id: string;
          imported_verdicts_count: number;
          total_verdicts_count: number;
          allowed_verdicts_count: number;
          blocked_verdicts_count: number;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Guardrail Verdicts Sync (${res.node_id}): imported=${res.imported_verdicts_count} totalVerdicts=${res.total_verdicts_count} allowed=${res.allowed_verdicts_count} blocked=${res.blocked_verdicts_count}`,
        );
      },
    );

  relay
    .command("prompt-compilations-sync")
    .description(
      "Replicate and synchronize Catalyst prompt template compilations and variable bindings across Cloud Relay nodes",
    )
    .option("--source-node-id <id>", "override source node ID")
    .option("--region <reg>", "override region")
    .option("--prompt-name <name>", "optional prompt name filter")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNodeId?: string;
        region?: string;
        promptName?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelayPromptCompilations({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNodeId ? { source_node_id: options.sourceNodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          ...(options.promptName ? { prompt_name: options.promptName } : {}),
          include_local_compilations: true,
        })) as {
          node_id: string;
          imported_compilations_count: number;
          total_compilations_count: number;
          fully_bound_count: number;
          total_compiled_chars_count: number;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Prompt Compilations Sync (${res.node_id}): imported=${res.imported_compilations_count} totalCompilations=${res.total_compilations_count} fullyBound=${res.fully_bound_count} totalChars=${res.total_compiled_chars_count}`,
        );
      },
    );

  relay
    .command("redteam-matrices-sync")
    .description(
      "Replicate and synchronize Catalyst red-team attack category and adversarial probe matrices across Cloud Relay nodes",
    )
    .option("--source-node-id <id>", "override source node ID")
    .option("--region <reg>", "override region")
    .option("--run-id <id>", "optional red-team run ID filter")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNodeId?: string;
        region?: string;
        runId?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelayRedTeamMatrices({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNodeId ? { source_node_id: options.sourceNodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          ...(options.runId ? { run_id: options.runId } : {}),
          include_local_matrices: true,
        })) as {
          node_id: string;
          imported_matrices_count: number;
          total_matrices_count: number;
          zero_breach_matrices_count: number;
          total_probes_count: number;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Red-Team Matrices Sync (${res.node_id}): imported=${res.imported_matrices_count} totalMatrices=${res.total_matrices_count} zeroBreach=${res.zero_breach_matrices_count} totalProbes=${res.total_probes_count}`,
        );
      },
    );

  relay
    .command("benchmarks-sync")
    .description(
      "Replicate and synchronize Catalyst mesh coordination benchmark suites and SLA pass-rate results across Cloud Relay nodes",
    )
    .option("--source-node-id <id>", "override source node ID")
    .option("--region <reg>", "override region")
    .option("--suite-name <name>", "optional benchmark suite name filter")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNodeId?: string;
        region?: string;
        suiteName?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelayBenchmarks({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNodeId ? { source_node_id: options.sourceNodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          ...(options.suiteName ? { suite_name: options.suiteName } : {}),
          include_local_benchmarks: true,
        })) as {
          node_id: string;
          imported_benchmarks_count: number;
          total_benchmarks_count: number;
          sla_compliant_count: number;
          avg_pass_rate: number;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Benchmarks Sync (${res.node_id}): imported=${res.imported_benchmarks_count} totalBenchmarks=${res.total_benchmarks_count} slaCompliant=${res.sla_compliant_count} avgPassRate=${res.avg_pass_rate}`,
        );
      },
    );

  relay
    .command("storage-compactions-sync")
    .description(
      "Replicate and synchronize durable storage retention compaction and cursor-safe snapshot hygiene reports across Cloud Relay nodes",
    )
    .option("--source-node-id <id>", "override source node ID")
    .option("--region <reg>", "override region")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNodeId?: string;
        region?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelayStorageCompactions({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNodeId ? { source_node_id: options.sourceNodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          include_local_compactions: true,
        })) as {
          node_id: string;
          imported_compactions_count: number;
          total_compactions_count: number;
          cursor_safe_count: number;
          total_pruned_events_count: number;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Storage Compactions Sync (${res.node_id}): imported=${res.imported_compactions_count} totalCompactions=${res.total_compactions_count} cursorSafe=${res.cursor_safe_count} prunedEvents=${res.total_pruned_events_count}`,
        );
      },
    );

  relay
    .command("workflow-reconciliations-sync")
    .description(
      "Replicate and synchronize workflow lifecycle reconciliations and auto-settlement snapshots across Cloud Relay nodes",
    )
    .option("--source-node-id <id>", "override source node ID")
    .option("--region <reg>", "override region")
    .option("--workflow-id <id>", "optional workflow ID filter")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNodeId?: string;
        region?: string;
        workflowId?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelayWorkflowReconciliations({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNodeId ? { source_node_id: options.sourceNodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          ...(options.workflowId ? { workflow_id: options.workflowId } : {}),
          include_local_reconciliations: true,
        })) as {
          node_id: string;
          imported_reconciliations_count: number;
          total_reconciliations_count: number;
          auto_settled_count: number;
          total_completed_tasks_count: number;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Workflow Reconciliations Sync (${res.node_id}): imported=${res.imported_reconciliations_count} totalReconciliations=${res.total_reconciliations_count} autoSettled=${res.auto_settled_count} completedTasks=${res.total_completed_tasks_count}`,
        );
      },
    );

  relay
    .command("fleet-sweeps-sync")
    .description(
      "Replicate and synchronize agent batch heartbeats and stale lease sweep summaries across Cloud Relay nodes",
    )
    .option("--source-node-id <id>", "override source node ID")
    .option("--region <reg>", "override region")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNodeId?: string;
        region?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelayFleetSweeps({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNodeId ? { source_node_id: options.sourceNodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          include_local_sweeps: true,
        })) as {
          node_id: string;
          imported_sweeps_count: number;
          total_sweeps_count: number;
          zero_stale_sweeps_count: number;
          total_online_agents_count: number;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Fleet Sweeps Sync (${res.node_id}): imported=${res.imported_sweeps_count} totalSweeps=${res.total_sweeps_count} zeroStale=${res.zero_stale_sweeps_count} onlineAgents=${res.total_online_agents_count}`,
        );
      },
    );

  relay
    .command("multicasts-sync")
    .description(
      "Replicate and synchronize agent capability multicast and broadcast delivery summaries across Cloud Relay nodes",
    )
    .option("--source-node-id <id>", "override source node ID")
    .option("--region <reg>", "override region")
    .option("--target-capability <cap>", "optional target capability filter")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNodeId?: string;
        region?: string;
        targetCapability?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelayMulticasts({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNodeId ? { source_node_id: options.sourceNodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          ...(options.targetCapability
            ? { target_capability: options.targetCapability }
            : {}),
          include_local_multicasts: true,
        })) as {
          node_id: string;
          imported_multicasts_count: number;
          total_multicasts_count: number;
          full_delivery_count: number;
          total_delivered_messages_count: number;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Multicasts Sync (${res.node_id}): imported=${res.imported_multicasts_count} totalMulticasts=${res.total_multicasts_count} fullDelivery=${res.full_delivery_count} deliveredMessages=${res.total_delivered_messages_count}`,
        );
      },
    );

  relay
    .command("lock-transfers-sync")
    .description(
      "Replicate and synchronize path lock ownership transfers and atomic lease handoff summaries across Cloud Relay nodes",
    )
    .option("--source-node-id <id>", "override source node ID")
    .option("--region <reg>", "override region")
    .option("--lock-id <id>", "optional lock ID filter")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNodeId?: string;
        region?: string;
        lockId?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelayLockTransfers({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNodeId ? { source_node_id: options.sourceNodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          ...(options.lockId ? { lock_id: options.lockId } : {}),
          include_local_transfers: true,
        })) as {
          node_id: string;
          imported_transfers_count: number;
          total_transfers_count: number;
          atomic_handoff_count: number;
          total_paths_transferred_count: number;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Lock Transfers Sync (${res.node_id}): imported=${res.imported_transfers_count} totalTransfers=${res.total_transfers_count} atomicHandoff=${res.atomic_handoff_count} pathsTransferred=${res.total_paths_transferred_count}`,
        );
      },
    );

  relay
    .command("task-requeues-sync")
    .description(
      "Replicate and synchronize failed/cancelled task requeues and dead-letter revival summaries across Cloud Relay nodes",
    )
    .option("--source-node-id <id>", "override source node ID")
    .option("--region <reg>", "override region")
    .option("--task-id <id>", "optional task ID filter")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNodeId?: string;
        region?: string;
        taskId?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelayTaskRequeues({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNodeId ? { source_node_id: options.sourceNodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          ...(options.taskId ? { task_id: options.taskId } : {}),
          include_local_requeues: true,
        })) as {
          node_id: string;
          imported_requeues_count: number;
          total_requeues_count: number;
          revival_verified_count: number;
          total_revived_dependents_count: number;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Task Requeues Sync (${res.node_id}): imported=${res.imported_requeues_count} totalRequeues=${res.total_requeues_count} revivalVerified=${res.revival_verified_count} revivedDependents=${res.total_revived_dependents_count}`,
        );
      },
    );

  relay
    .command("webhook-redrives-sync")
    .description(
      "Replicate and synchronize webhook dead-letter redrives and delivery replay summaries across Cloud Relay nodes",
    )
    .option("--source-node-id <id>", "override source node ID")
    .option("--region <reg>", "override region")
    .option("--webhook-id <id>", "optional webhook ID filter")
    .option("--namespace-id <id>", "optional tenant namespace ID")
    .option("--json", "machine-readable output", false)
    .action(
      async (options: {
        sourceNodeId?: string;
        region?: string;
        webhookId?: string;
        namespaceId?: string;
        json: boolean;
      }) => {
        const { client } = await createClient(deps);
        const res = (await client.syncRelayWebhookRedrives({
          ...(options.namespaceId ? { namespace_id: options.namespaceId } : {}),
          ...(options.sourceNodeId ? { source_node_id: options.sourceNodeId } : {}),
          ...(options.region ? { region: options.region } : {}),
          ...(options.webhookId ? { webhook_id: options.webhookId } : {}),
          include_local_redrives: true,
        })) as {
          node_id: string;
          imported_redrives_count: number;
          total_redrives_count: number;
          replay_verified_count: number;
          total_succeeded_deliveries_count: number;
        };
        if (options.json) {
          printJson(deps.sink, res);
          return;
        }
        deps.sink.log(
          `Relay Webhook Redrives Sync (${res.node_id}): imported=${res.imported_redrives_count} totalRedrives=${res.total_redrives_count} replayVerified=${res.replay_verified_count} succeededDeliveries=${res.total_succeeded_deliveries_count}`,
        );
      },
    );
}
