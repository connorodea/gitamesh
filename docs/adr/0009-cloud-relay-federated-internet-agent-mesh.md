# ADR 0009: Cloud Relay, Reverse-Tunnel Agent Bridge & Federated Internet Agent Mesh

- **Status:** Accepted
- **Date:** 2026-11-10
- **Wave:** 23–26 (`M86`–`M102`)

## Context

Gitamesh originally coordinated coding agents (Antigravity, Claude Code, Codex, Cursor, Gemini CLI, OpenCode) sharing a local workstation or LAN via its local HTTP/WebSocket daemon (`127.0.0.1:8787`) and SQLite/Postgres state store.

To support distributed multi-agent systems across the internet — where a cloud-hosted Gitamesh relay hub (on Cloudflare Workers + Durable Objects, Fly.io, Kubernetes, or a Linux VM) connects with developer laptops behind NAT/firewalls, remote build servers, and cloud agent fleets — we need a universal, transport-agnostic agent mesh protocol ("an MCP for all agents across the internet") that supports:

1. **Universal Agent & Node Addressing (`mesh://<node_id>/<agent_id>`)**.
2. **Federated Agent & MCP Tool Discovery** across nodes.
3. **3-Tier RPC Routing (`local`, `direct-https`, and NAT-traversing `reverse-tunnel`)** with HMAC-SHA256 frame authentication.
4. **First-Class SSH Reverse/Forward Tunneling & Remote Agent Attach (`gitamesh relay ssh`)** so developers and agents can bridge or SSH into any node on the mesh.
5. **Turnkey Cloud Deployment Manifests (`gitamesh relay deploy-manifest`)** for Cloudflare Workers + SQLite Durable Objects (`GitameshRelayHubDO`), Docker, Fly.io, and systemd SSH tunnels.

## Decision

### 1. Universal Mesh Addressing (`mesh://<node_id>/<agent_id>`)

Every Gitamesh daemon has a configurable `RelayNodeConfig` (`node_id`, `role: "edge" | "hub" | "hybrid"`, `public_url`, `hub_url`, `ssh_bastion_host`, `ssh_bastion_user`, `ssh_remote_port`, `shared_secret`, `expose_mcp_tools`, `exposed_tools`).

Any agent anywhere on the mesh can be addressed as:
- `mesh://<node_id>/<agent_id>` (e.g., `mesh://node_cloud_us/agent_2_6`)
- `<node_id>:<agent_id>` shorthand
- `<agent_id>` (defaults to `local` node)

### 2. Three-Tier Transport & NAT-Traversing Reverse-Tunnel Mailbox

When `POST /v1/relay/rpc` (`gitamesh relay rpc` / `sdk.invokeRelayRpc` / `gitamesh_relay_rpc`) dispatches an envelope (`kind: "agent.message" | "agent.steer" | "task.dispatch" | "tool.call" | "mcp.call" | "ping"`):

1. **Tier 1 — Local Execution (`routed_via: "local"`)**: If `target_node_id` matches the local `node_id` (or `"local"`), the daemon executes the RPC immediately against the local `StorageAdapter` and `CoordinationEngine` (delivering the agent message, steering command, task creation, or MCP tool invocation) and returns `status: "responded"`.
2. **Tier 2 — Direct Signed HTTPS (`routed_via: "direct-https"`)**: If the target peer node has a public `endpoint_url` and `transport: "https"`, the daemon signs the frame with a 32-hex-char HMAC-SHA256 signature (`X-Gitamesh-Relay-Signature`) and forwards it directly to `<endpoint_url>/v1/relay/rpc`.
3. **Tier 3 — NAT-Traversing Reverse Tunnel (`routed_via: "reverse-tunnel"`)**: When an edge node is behind NAT or a corporate firewall without a public IP, it establishes an outbound WebSocket (`GET /v1/relay/tunnel?node_id=<id>`) or HTTP long-poll (`POST /v1/relay/poll`) to the cloud hub, or an `ssh -N -R` reverse port-forward. The hub queues the signed `RelayFrame`, pushes a real-time `relay.frame.queued` event over the WebSocket tunnel, and optionally holds the caller's HTTP request open (`wait_ms`) until the edge node calls `POST /v1/relay/respond`.

### 3. SSH Mesh Bridge & Cloud Deployment Blueprints

- `POST /v1/relay/ssh` (`gitamesh relay ssh [mesh://node/agent]`) generates ready-to-run:
  - `reverse_tunnel_command`: `ssh -N -R <remote_port>:127.0.0.1:<local_port> ...` to expose a local Gitamesh daemon through a cloud bastion.
  - `local_forward_command`: `ssh -N -L <local_port>:127.0.0.1:8787 ...` to mount a remote mesh node locally.
  - `interactive_shell_command`: `ssh -t <user>@<host> "gitamesh status && exec $SHELL -l"` to SSH into a mesh node interactively.
  - `remote_exec_command`: `ssh <user>@<host> "gitamesh msg send --from <node> --to <agent> ..."`
- `GET /v1/relay/deploy-manifest` (`gitamesh relay deploy-manifest`) outputs production templates for:
  - **Cloudflare Worker + SQLite Durable Object (`GitameshRelayHubDO`)** (`wrangler.jsonc` + TypeScript Worker)
  - **Container / Fly.io** (`Dockerfile` + `fly.toml`)
  - **Always-on Linux systemd service** (`systemd_ssh_tunnel_service`)

### 4. Cross-Mesh LoopMem Memory Federation (`POST /v1/relay/sync`)

- `POST /v1/relay/sync` (`gitamesh relay sync`, `sdk.syncRelayFederation`, `gitamesh_relay_sync`) replicates shared LoopMem memory entries (`key`, `content`, `tags`, `source_node_id`, `source_agent`) and peer agent/tool directories across federated relay nodes, returning a portable `exported_bundle`.

### 5. Virtual SSH Session Multiplexer (`POST /v1/relay/exec` & `GET /v1/relay/sessions`)

- `POST /v1/relay/exec` (`gitamesh relay exec <mesh://node/agent> <cmd>`, `gitamesh relay shell <mesh://node/agent>`, `sdk.execRelayCommand`, `gitamesh_relay_exec`) provides an interactive virtual SSH command surface (`status`, `digest`, `tasks`, `locks`, `memories`, `msg <text>`, `steer <instruction>`, `call <tool> [json]`, `help`) against any `mesh://<node>/<agent>` target, with optional Pushgate approval gating (`require_pushgate_approval: true`) and durable session transcripts (`GET /v1/relay/sessions`).

## Consequences

- **Positive:** Any local or cloud agent session can discover peers (`gitamesh://relay`), send messages, steer agents, dispatch tasks, and invoke remote MCP tools across NAT boundaries using either HTTPS, WebSockets, or SSH tunnels.
- **Positive:** Zero new external database tables required — node config, peer registry, and in-flight frames are stored deterministically in `idempotency_records` with full SQLite and Postgres (`pglite`) parity.
