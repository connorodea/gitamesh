import AppKit
import Foundation
import SwiftUI

// MARK: - Cluely-Inspired Smoked Glass HUD Theme

private enum Theme {
    // Deep translucent obsidian / charcoal glass layers
    static let hudCanvas = Color(red: 0.039, green: 0.043, blue: 0.063)          // #0A0B10
    static let glassSurface = Color.white.opacity(0.045)
    static let glassSurfaceElevated = Color.white.opacity(0.075)
    static let glassSurfaceHover = Color.white.opacity(0.095)
    static let glassPill = Color.white.opacity(0.065)
    static let glassPillActive = Color.white.opacity(0.13)
    static let glassToast = Color(red: 0.110, green: 0.114, blue: 0.137).opacity(0.88)

    // Top-lit specular borders (signature Cluely 1px inner highlight)
    static let borderSubtle = Color.white.opacity(0.07)
    static let borderSpecularTop = Color.white.opacity(0.22)
    static let borderSpecularBottom = Color.white.opacity(0.04)
    static let borderStrong = Color.white.opacity(0.18)

    // Luminous Cluely accents: pearlescent indigo, ice cyan, emerald, and bypass amber
    static let cluelyIndigo = Color(red: 0.506, green: 0.549, blue: 0.973)       // #818CF8
    static let cluelyViolet = Color(red: 0.655, green: 0.545, blue: 0.980)       // #A78BFA
    static let cluelyCyan = Color(red: 0.220, green: 0.741, blue: 0.973)         // #38BDF8
    static let meshEmerald = Color(red: 0.204, green: 0.827, blue: 0.600)        // #34D399
    static let bypassOrange = Color(red: 0.878, green: 0.478, blue: 0.235)       // #E07A3C
    static let dangerRed = Color(red: 0.984, green: 0.443, blue: 0.443)

    // Crisp silver / ice-white typography
    static let textPrimary = Color(red: 0.969, green: 0.976, blue: 0.988)        // #F7F9FC
    static let textSecondary = Color(red: 0.620, green: 0.655, blue: 0.722)      // #9EA7B8
    static let textMuted = Color(red: 0.420, green: 0.451, blue: 0.518)          // #6B7384

    static var specularBorderGradient: LinearGradient {
        LinearGradient(
            colors: [borderSpecularTop, borderSpecularBottom],
            startPoint: .top,
            endPoint: .bottom
        )
    }

    static var clearBorderGradient: LinearGradient {
        LinearGradient(
            colors: [.clear, .clear],
            startPoint: .top,
            endPoint: .bottom
        )
    }

    static var hoverBorderGradient: LinearGradient {
        LinearGradient(
            colors: [Color.white.opacity(0.30), Color.white.opacity(0.08)],
            startPoint: .top,
            endPoint: .bottom
        )
    }

    static func accentBorderGradient(_ accent: Color) -> LinearGradient {
        LinearGradient(
            colors: [accent.opacity(0.65), accent.opacity(0.22)],
            startPoint: .top,
            endPoint: .bottom
        )
    }

    static let palette: [Color] = [
        cluelyIndigo,
        meshEmerald,
        cluelyCyan,
        bypassOrange,
        cluelyViolet,
        Color(red: 0.957, green: 0.447, blue: 0.714) // #F472B6
    ]

    static func agentColor(_ agentId: String) -> Color {
        let sum = agentId.unicodeScalars.reduce(0) { ($0 &* 31 &+ Int($1.value)) & 0x7fffffff }
        return palette[sum % palette.count]
    }

    static func agentInitials(_ name: String) -> String {
        let parts = name.split(separator: "-")
        if parts.count >= 2 {
            return String(parts[0].prefix(1) + parts[1].prefix(1)).uppercased()
        }
        return String(name.prefix(2)).uppercased()
    }
}

// MARK: - Native macOS Vibrancy & Translucent HUD Window Primitives

struct VisualEffectBlur: NSViewRepresentable {
    var material: NSVisualEffectView.Material = .hudWindow
    var blendingMode: NSVisualEffectView.BlendingMode = .behindWindow
    var state: NSVisualEffectView.State = .active

    func makeNSView(context: Context) -> NSVisualEffectView {
        let view = NSVisualEffectView()
        view.material = material
        view.blendingMode = blendingMode
        view.state = state
        view.isEmphasized = true
        return view
    }

    func updateNSView(_ nsView: NSVisualEffectView, context: Context) {
        nsView.material = material
        nsView.blendingMode = blendingMode
        nsView.state = state
    }
}

struct HUDWindowConfigurator: NSViewRepresentable {
    func makeNSView(context: Context) -> NSView {
        let view = NSView()
        DispatchQueue.main.async {
            guard let window = view.window else { return }
            window.isOpaque = false
            window.backgroundColor = .clear
            window.titlebarAppearsTransparent = true
            window.titleVisibility = .hidden
            window.isMovableByWindowBackground = true
            window.hasShadow = true
        }
        return view
    }

    func updateNSView(_ nsView: NSView, context: Context) {}
}

struct KeycapBadge: View {
    let keys: String
    var tint: Color = Theme.textSecondary

    var body: some View {
        Text(keys)
            .font(.system(size: 10, weight: .medium, design: .monospaced))
            .foregroundColor(tint)
            .padding(.horizontal, 6)
            .padding(.vertical, 2.5)
            .background(
                RoundedRectangle(cornerRadius: 5, style: .continuous)
                    .fill(Color.white.opacity(0.06))
                    .overlay(
                        RoundedRectangle(cornerRadius: 5, style: .continuous)
                            .stroke(
                                LinearGradient(
                                    colors: [Color.white.opacity(0.22), Color.white.opacity(0.06)],
                                    startPoint: .top,
                                    endPoint: .bottom
                                ),
                                lineWidth: 1
                            )
                    )
            )
    }
}

// MARK: - Domain Models (100% Live Daemon Wire Schema)

enum AccessMode: String, CaseIterable, Codable {
    case `default` = "default"
    case autoEdit = "auto_edit"
    case plan = "plan"
    case fullAccess = "full_access"

    var label: String {
        switch self {
        case .default: return "Default permissions"
        case .autoEdit: return "Auto-accept edits"
        case .plan: return "Plan mode"
        case .fullAccess: return "Full access"
        }
    }

    var subtitle: String {
        switch self {
        case .default: return "Prompts for confirmation before outside-workspace or network actions"
        case .autoEdit: return "Automatically applies workspace file edits; prompts for shell commands"
        case .plan: return "Read-only research and planning before making changes"
        case .fullAccess: return "Unrestricted access to the internet and any file on your computer"
        }
    }

    var isBypass: Bool {
        self == .fullAccess
    }

    func next() -> AccessMode {
        let all = Self.allCases
        guard let idx = all.firstIndex(of: self) else { return .default }
        return all[(idx + 1) % all.count]
    }
}

struct AgentRecord: Identifiable, Codable {
    var id: String { agent_id }
    let agent_id: String
    let display_name: String
    let runtime: String
    let version: String
    let capabilities: [String]
    let status: String
    let access_mode: String?
    let last_heartbeat_at: String?
}

struct MessageAckRecord: Codable {
    let agent_id: String
    let acked_at: String
}

struct MessageRecord: Identifiable, Codable {
    var id: String { message_id }
    let message_id: String
    let from: String
    let to: String
    let repository_id: String?
    let task_id: String?
    let body: String
    let created_at: String
    var acked_by: [MessageAckRecord]
}

struct TaskOwnerRecord: Codable {
    let agent_id: String
    let display_name: String
    let attempt_id: String
    let heartbeat_at: String
    let expires_at: String
}

struct TaskRecord: Identifiable, Codable {
    var id: String { task_id }
    let task_id: String
    let workflow_id: String?
    let repository_id: String?
    let title: String
    let status: String
    let priority: Double
    let branch: String?
    let owner: TaskOwnerRecord?
    let readiness: String?
}

struct LockRecord: Identifiable, Codable {
    var id: String { lock_id }
    let lock_id: String
    let agent_id: String
    let task_id: String?
    let paths: [String]
    let expires_at: String
}

struct ActiveExecutionRecord: Codable {
    let execution_id: String
    let agent_id: String
    let pid: Int?
    let command: String
    let cwd: String
    let access_mode: String
    let prompt: String
    let started_at: String
}

struct EventRecord: Identifiable, Codable {
    var id: String { event_id }
    let cursor: Int
    let event_id: String
    let event_type: String
    let entity_type: String?
    let entity_id: String?
    let repository_id: String?
    let workflow_id: String?
    let task_id: String?
    let attempt_id: String?
    let agent_id: String?
    let occurred_at: String

    var entitySummary: String {
        if let entity_type, let entity_id { return "\(entity_type):\(entity_id)" }
        if let task_id { return "task:\(task_id)" }
        if let agent_id { return "agent:\(agent_id)" }
        if let workflow_id { return "wf:\(workflow_id)" }
        if let repository_id { return "repo:\(repository_id)" }
        return event_id
    }
}

struct TraceRecord: Identifiable, Codable {
    var id: String { trace_id }
    let trace_id: String
    let name: String
    let status: String
    let agent_id: String?
    let runtime: String?
    let duration_ms: Double?
    let total_tokens: Int?
    let total_cost_usd: Double?
    let scores: [String: Double]?
    let started_at: String
}

struct EvalSummaryRecord: Codable {
    let total_items: Int
    let passed_items: Int
    let pass_rate: Double
}

struct EvalExperimentRecord: Identifiable, Codable {
    var id: String { experiment_id }
    let experiment_id: String
    let name: String
    let status: String
    let summary: EvalSummaryRecord?
    let created_at: String
}

private struct AgentsResponse: Codable { let agents: [AgentRecord] }
private struct AgentEnvelope: Codable { let agent: AgentRecord }
private struct MessagesResponse: Codable { let messages: [MessageRecord] }
private struct TasksResponse: Codable { let tasks: [TaskRecord] }
struct RuntimeDescriptorRecord: Identifiable, Codable {
    var id: String { runtime }
    let runtime: String
    let binary_name: String
    let executable_path: String?
    let installed: Bool
}

private struct LocksResponse: Codable { let locks: [LockRecord] }
private struct RuntimesResponse: Codable {
    let runtimes: [RuntimeDescriptorRecord]?
    let active_executions: [ActiveExecutionRecord]?
}
private struct EventsResponse: Codable { let events: [EventRecord] }
private struct TracesResponse: Codable { let traces: [TraceRecord] }
private struct EvalExperimentsResponse: Codable { let experiments: [EvalExperimentRecord] }

struct SchemaStatusRecord: Codable {
    let current_version: Int
    let applied_version: Int
    let up_to_date: Bool
}

struct SearchHitRecord: Identifiable, Codable {
    var id: String { "\(entity_type):\(entity_id)" }
    let entity_type: String
    let entity_id: String
    let title: String
    let snippet: String
    let score: Double
}

private struct SearchResponse: Codable {
    let total_matches: Int
    let hits: [SearchHitRecord]
}

private struct AuditTrailResponse: Codable {
    let total_matched: Int
    let events: [EventRecord]
}

struct AnalyticsSummaryRecord: Codable {
    struct Coverage: Codable { let total_messages_evaluated: Int }
    struct Latency: Codable {
        let median_ms: Double?
        let p95_ms: Double?
    }
    struct TaskOutcomes: Codable {
        let total_tasks: Int
        let completed_tasks: Int
        let completion_rate: Double
        let retry_attempts: Int
    }
    let coverage: Coverage?
    let ack_latency: Latency?
    let task_outcomes: TaskOutcomes?
}

struct AnalyticsPatternsRecord: Codable {
    struct BottleneckAgent: Codable, Identifiable {
        var id: String { agent_id }
        let agent_id: String
        let betweenness_centrality: Double
        let median_ack_delay_ms: Double?
        let is_empirical_bottleneck: Bool
    }
    struct Bottlenecks: Codable { let agents: [BottleneckAgent] }
    struct HandoffLoop: Codable {
        let task_id: String
        let agent_a: String
        let agent_b: String
        let turnaround_ms: Double
    }
    struct TemporalLoops: Codable { let loops: [HandoffLoop] }
    let bottlenecks: Bottlenecks?
    let temporal_handoff_loops: TemporalLoops?
}

// MARK: - Live Daemon Connection & Steering Store (Zero Simulation)

enum ConnectionState {
    case connecting
    case live
    case offline
    case unauthorized
}

@MainActor
final class MonitorStore: ObservableObject {
    @Published var daemonUrl: String = "http://127.0.0.1:8787"
    @Published var webMonitorUrl: String = "http://localhost:3000/monitor"
    @Published var token: String = ""
    @Published var accessMode: AccessMode = .fullAccess
    @Published var connection: ConnectionState = .connecting
    @Published var workspaceDir: String
    @Published var lastActionBanner: String? = nil

    var isDaemonOnline: Bool { connection == .live }

    @Published var selectedTab: Int = 0
    @Published var composeFrom: String = ""
    @Published var composeTo: String = "all"
    @Published var composeBody: String = ""

    @Published var newAgentName: String = ""
    @Published var newAgentRuntime: String = "claude-code"
    @Published var newTaskTitle: String = ""
    @Published var newTaskBranch: String = "main"

    @Published var selectedAgentFilter: String = "all"
    @Published var selectedWorkflowFilter: String = "all"
    @Published var messageChannelFilter: String = "all"
    @Published var searchQuery: String = ""
    @Published var meshSearchQuery: String = ""
    @Published var remoteSearchHits: [SearchHitRecord] = []
    @Published var eventTypePrefixFilter: String = ""
    @Published var filteredAuditEvents: [EventRecord]? = nil
    @Published var activePacketEdge: (from: String, to: String)? = nil

    @Published var agents: [AgentRecord] = []
    @Published var messages: [MessageRecord] = []
    @Published var tasks: [TaskRecord] = []
    @Published var locks: [LockRecord] = []
    @Published var events: [EventRecord] = []
    @Published var traces: [TraceRecord] = []
    @Published var experiments: [EvalExperimentRecord] = []
    @Published var schemaStatus: SchemaStatusRecord? = nil
    @Published var analyticsSummary: AnalyticsSummaryRecord? = nil
    @Published var analyticsPatterns: AnalyticsPatternsRecord? = nil
    @Published var discoveredRuntimes: [RuntimeDescriptorRecord] = []
    @Published var activeExecutions: [String: ActiveExecutionRecord] = [:]

    private var pollTimer: Timer?
    private var didAttemptAutoStart: Bool = false
    private static let workspaceDefaultsKey = "workspaceDir"

    private var defaultTokenFilePath: String {
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        return (home as NSString).appendingPathComponent(".gitamesh/daemon.token")
    }

    private var defaultDbFilePath: String {
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        return (home as NSString).appendingPathComponent(".gitamesh/gitamesh.db")
    }

    init() {
        let env = ProcessInfo.processInfo.environment
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        let repoUpper = (home as NSString).appendingPathComponent("Developer/gitamesh")
        let repoLower = (home as NSString).appendingPathComponent("developer/gitamesh")
        let repoDefault = FileManager.default.fileExists(atPath: repoUpper) ? repoUpper : repoLower

        if let ws = env["GITAMESH_WORKSPACE"], !ws.isEmpty {
            self.workspaceDir = ws
            UserDefaults.standard.set(ws, forKey: Self.workspaceDefaultsKey)
        } else if let saved = UserDefaults.standard.string(forKey: Self.workspaceDefaultsKey),
                  !saved.isEmpty,
                  saved != home {
            self.workspaceDir = saved
        } else if FileManager.default.fileExists(atPath: repoDefault) {
            self.workspaceDir = repoDefault
            UserDefaults.standard.set(repoDefault, forKey: Self.workspaceDefaultsKey)
        } else {
            self.workspaceDir = home
        }

        loadConfig()
        startTimers()
    }

    var connectionLabel: String {
        switch connection {
        case .live: return "LIVE"
        case .connecting: return "SYNCING"
        case .offline: return "OFFLINE"
        case .unauthorized: return "TOKEN"
        }
    }

    var connectionLongLabel: String {
        switch connection {
        case .live: return "DAEMON LIVE"
        case .connecting: return "CONNECTING DAEMON..."
        case .offline: return "DAEMON OFFLINE"
        case .unauthorized: return "TOKEN REQUIRED"
        }
    }

    var connectionColor: Color {
        switch connection {
        case .live: return Theme.meshEmerald
        case .connecting: return Theme.cluelyCyan
        case .offline: return Theme.bypassOrange
        case .unauthorized: return Theme.dangerRed
        }
    }

    var workspaceDisplayName: String {
        (workspaceDir as NSString).abbreviatingWithTildeInPath
    }

    func chooseWorkspace() {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.allowsMultipleSelection = false
        panel.prompt = "Use Workspace"
        panel.message = "Choose the repository whose .gitamesh/config.yaml Gitamesh Monitor should use."
        panel.directoryURL = URL(fileURLWithPath: workspaceDir)
        NSApp.activate(ignoringOtherApps: true)
        guard panel.runModal() == .OK, let url = panel.url else { return }
        workspaceDir = url.path
        UserDefaults.standard.set(url.path, forKey: Self.workspaceDefaultsKey)
        loadConfig()
        Task { await refresh() }
    }

    func loadConfig() {
        let env = ProcessInfo.processInfo.environment
        let configPath = (workspaceDir as NSString).appendingPathComponent(".gitamesh/config.yaml")
        var fileMap: [String: String] = [:]
        if let raw = try? String(contentsOfFile: configPath, encoding: .utf8) {
            for line in raw.components(separatedBy: .newlines) {
                let trimmed = line.trimmingCharacters(in: .whitespaces)
                if trimmed.isEmpty || trimmed.hasPrefix("#") { continue }
                guard let colon = trimmed.firstIndex(of: ":") else { continue }
                let key = String(trimmed[..<colon]).trimmingCharacters(in: .whitespaces)
                var val = String(trimmed[trimmed.index(after: colon)...]).trimmingCharacters(in: .whitespaces)
                if (val.hasPrefix("\"") && val.hasSuffix("\"")) || (val.hasPrefix("'") && val.hasSuffix("'")) {
                    val = String(val.dropFirst().dropLast())
                }
                fileMap[key] = val
            }
        }

        if let url = env["GITAMESH_URL"] ?? env["GITAMESH_DAEMON_URL"] ?? fileMap["daemonUrl"], !url.isEmpty {
            self.daemonUrl = url
        }

        if let tok = env["GITAMESH_TOKEN"] ?? fileMap["token"], !tok.isEmpty {
            self.token = tok
        } else if let sharedTok = try? String(contentsOfFile: defaultTokenFilePath, encoding: .utf8)
            .trimmingCharacters(in: .whitespacesAndNewlines),
                  !sharedTok.isEmpty {
            self.token = sharedTok
        }

        if let rawMode = env["GITAMESH_ACCESS_MODE"] ?? fileMap["accessMode"],
           let parsed = AccessMode(rawValue: rawMode) {
            self.accessMode = parsed
        }
    }

    func startTimers() {
        Task { await refresh() }
        pollTimer = Timer.scheduledTimer(withTimeInterval: 2.0, repeats: true) { [weak self] _ in
            guard let self else { return }
            Task { @MainActor in
                await self.refresh()
            }
        }
    }

    /// Launches the real local `gitamesh` daemon process in the background
    /// if it is not already listening on 127.0.0.1:8787.
    func startLocalDaemon() {
        let daemonEntry = (workspaceDir as NSString).appendingPathComponent("apps/daemon/dist/index.js")
        guard FileManager.default.fileExists(atPath: daemonEntry) else {
            lastActionBanner = "Daemon binary not found at \(daemonEntry)"
            return
        }

        let nodeCandidates = [
            "/opt/homebrew/bin/node",
            "/usr/local/bin/node",
            "/usr/bin/env"
        ]
        guard let execPath = nodeCandidates.first(where: { FileManager.default.isExecutableFile(atPath: $0) }) else {
            lastActionBanner = "Node.js executable not found"
            return
        }

        let homeGitamesh = (FileManager.default.homeDirectoryForCurrentUser.path as NSString)
            .appendingPathComponent(".gitamesh")
        try? FileManager.default.createDirectory(atPath: homeGitamesh, withIntermediateDirectories: true)

        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: execPath)
        if execPath.hasSuffix("/env") {
            proc.arguments = ["node", daemonEntry, "--token-file", defaultTokenFilePath]
        } else {
            proc.arguments = [daemonEntry, "--token-file", defaultTokenFilePath]
        }
        proc.currentDirectoryURL = URL(fileURLWithPath: workspaceDir)

        var env = ProcessInfo.processInfo.environment
        env["GITAMESH_DB_PATH"] = defaultDbFilePath
        env["GITAMESH_TOKEN_FILE"] = defaultTokenFilePath
        env["PATH"] = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
        proc.environment = env

        let logPath = (homeGitamesh as NSString).appendingPathComponent("daemon.log")
        FileManager.default.createFile(atPath: logPath, contents: nil)
        if let logHandle = FileHandle(forWritingAtPath: logPath) {
            logHandle.seekToEndOfFile()
            proc.standardOutput = logHandle
            proc.standardError = logHandle
        }

        do {
            try proc.run()
            connection = .connecting
            lastActionBanner = "Starting local gitamesh-daemon..."
            Task {
                try? await Task.sleep(nanoseconds: 1_200_000_000)
                self.loadConfig()
                await self.refresh()
            }
        } catch {
            lastActionBanner = "Failed to start daemon: \(error.localizedDescription)"
        }
    }

    func refresh() async {
        // Reload token file if token is currently empty
        if token.isEmpty {
            loadConfig()
        }

        let base = daemonUrl.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard let healthUrl = URL(string: "\(base)/healthz") else { return }

        var healthy = false
        if let (_, response) = try? await URLSession.shared.data(from: healthUrl),
           let http = response as? HTTPURLResponse, http.statusCode == 200 {
            healthy = true
        }

        guard healthy else {
            connection = .offline
            if !didAttemptAutoStart {
                didAttemptAutoStart = true
                startLocalDaemon()
            }
            return
        }

        var agentsResult: AgentsResponse?
        var messagesResult: MessagesResponse?
        var tasksResult: TasksResponse?
        var locksResult: LocksResponse?
        var runtimesResult: RuntimesResponse?
        var eventsResult: EventsResponse?
        var tracesResult: TracesResponse?
        var experimentsResult: EvalExperimentsResponse?
        var schemaResult: SchemaStatusRecord?
        var summaryResult: AnalyticsSummaryRecord?
        var patternsResult: AnalyticsPatternsRecord?
        var statuses: [Int] = []

        statuses.append(await fetchEndpoint("\(base)/v1/agents", as: AgentsResponse.self) { agentsResult = $0 })
        statuses.append(await fetchEndpoint("\(base)/v1/messages", as: MessagesResponse.self) { messagesResult = $0 })
        statuses.append(await fetchEndpoint("\(base)/v1/tasks", as: TasksResponse.self) { tasksResult = $0 })
        statuses.append(await fetchEndpoint("\(base)/v1/locks", as: LocksResponse.self) { locksResult = $0 })
        _ = await fetchEndpoint("\(base)/v1/runtimes", as: RuntimesResponse.self) { runtimesResult = $0 }
        _ = await fetchEndpoint("\(base)/v1/events?limit=100", as: EventsResponse.self) { eventsResult = $0 }
        _ = await fetchEndpoint("\(base)/v1/traces?limit=40", as: TracesResponse.self) { tracesResult = $0 }
        _ = await fetchEndpoint("\(base)/v1/evals/experiments", as: EvalExperimentsResponse.self) { experimentsResult = $0 }
        _ = await fetchEndpoint("\(base)/v1/schema", as: SchemaStatusRecord.self) { schemaResult = $0 }
        _ = await fetchEndpoint("\(base)/v1/analytics/summary", as: AnalyticsSummaryRecord.self) { summaryResult = $0 }
        _ = await fetchEndpoint("\(base)/v1/analytics/patterns", as: AnalyticsPatternsRecord.self) { patternsResult = $0 }

        if statuses.contains(401) || statuses.contains(403) {
            // Try re-reading the shared token file in case the daemon just minted one
            if let diskToken = try? String(contentsOfFile: defaultTokenFilePath, encoding: .utf8)
                .trimmingCharacters(in: .whitespacesAndNewlines),
               !diskToken.isEmpty,
               diskToken != token {
                token = diskToken
                return await refresh()
            }
            connection = .unauthorized
            return
        }

        connection = .live
        if let a = agentsResult { agents = a.agents }
        if let m = messagesResult {
            if let newest = m.messages.last, messages.last?.message_id != newest.message_id {
                activePacketEdge = (from: newest.from, to: newest.to)
            }
            messages = m.messages
        }
        if let t = tasksResult { tasks = t.tasks }
        if let l = locksResult { locks = l.locks }
        if let e = eventsResult { events = e.events }
        if let tr = tracesResult { traces = tr.traces }
        if let ex = experimentsResult { experiments = ex.experiments }
        if let sc = schemaResult { schemaStatus = sc }
        if let sm = summaryResult { analyticsSummary = sm }
        if let pt = patternsResult { analyticsPatterns = pt }
        if let r = runtimesResult {
            if let rts = r.runtimes {
                discoveredRuntimes = rts
            }
            if let execs = r.active_executions {
                var map: [String: ActiveExecutionRecord] = [:]
                for ex in execs {
                    map[ex.agent_id] = ex
                }
                activeExecutions = map
            }
        }

        if let first = agents.first,
           composeFrom.isEmpty || !agents.contains(where: { $0.agent_id == composeFrom }) {
            composeFrom = first.agent_id
        }
    }

    @discardableResult
    private func fetchEndpoint<T: Decodable>(_ urlString: String, as type: T.Type, apply: (T) -> Void) async -> Int {
        guard let url = URL(string: urlString) else { return 0 }
        var req = URLRequest(url: url)
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        if !token.isEmpty {
            req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }
        guard let (data, res) = try? await URLSession.shared.data(for: req),
              let http = res as? HTTPURLResponse else {
            return 0
        }
        if http.statusCode == 200, let decoded = try? JSONDecoder().decode(T.self, from: data) {
            apply(decoded)
        }
        return http.statusCode
    }

    private func authorizedRequest(path: String, method: String, body: [String: Any?]? = nil) -> URLRequest? {
        let base = daemonUrl.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard let url = URL(string: "\(base)\(path)") else { return nil }
        var req = URLRequest(url: url)
        req.httpMethod = method
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        if !token.isEmpty {
            req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }
        if let body {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            let compacted = body.compactMapValues { $0 }
            req.httpBody = try? JSONSerialization.data(withJSONObject: compacted)
        }
        return req
    }

    // MARK: - Real Agent Steering Actions

    /// Cycles the workspace's `accessMode` and propagates it to all live agents in the daemon.
    func cycleAccessMode() {
        let nextMode = accessMode.next()
        withAnimation(.spring(response: 0.28, dampingFraction: 0.82)) {
            accessMode = nextMode
        }
        saveAccessModeToConfig()

        guard isDaemonOnline else { return }
        Task {
            for agent in agents {
                guard let req = authorizedRequest(
                    path: "/v1/agents/\(agent.agent_id)",
                    method: "PATCH",
                    body: ["access_mode": nextMode.rawValue]
                ) else { continue }
                _ = try? await URLSession.shared.data(for: req)
            }
            lastActionBanner = "Synced \(nextMode.label) to \(agents.count) agent(s)"
            await refresh()
        }
    }

    /// Cycles a single agent's `access_mode` in the live daemon (`PATCH /v1/agents/:agentId`).
    func cycleAgentAccessMode(_ agent: AgentRecord) async {
        let current = AccessMode(rawValue: agent.access_mode ?? "default") ?? .default
        let next = current.next()
        guard let req = authorizedRequest(
            path: "/v1/agents/\(agent.agent_id)",
            method: "PATCH",
            body: ["access_mode": next.rawValue]
        ) else { return }
        _ = try? await URLSession.shared.data(for: req)
        lastActionBanner = "\(agent.display_name) → \(next.label)"
        await refresh()
    }

    /// Toggles an agent between `online` (active) and `draining` (pause new claims) in the daemon.
    func toggleAgentDrain(_ agent: AgentRecord) async {
        if agent.status == "registered" || agent.status == "offline" || agent.status == "stale" {
            // Bring online via heartbeat/patch
            if let req = authorizedRequest(
                path: "/v1/agents/\(agent.agent_id)",
                method: "PATCH",
                body: ["status": "online"]
            ) {
                _ = try? await URLSession.shared.data(for: req)
            }
            lastActionBanner = "\(agent.display_name) is now online"
        } else if agent.status == "online" {
            if let req = authorizedRequest(
                path: "/v1/agents/\(agent.agent_id)",
                method: "PATCH",
                body: ["status": "draining"]
            ) {
                _ = try? await URLSession.shared.data(for: req)
            }
            lastActionBanner = "Draining \(agent.display_name) (paused new claims)"
        } else if agent.status == "draining" {
            if let reqOn = authorizedRequest(
                path: "/v1/agents/\(agent.agent_id)",
                method: "PATCH",
                body: ["status": "online"]
            ) {
                _ = try? await URLSession.shared.data(for: reqOn)
            }
            lastActionBanner = "Resumed \(agent.display_name) → online"
        }
        await refresh()
    }

    /// Registers a new real agent in the daemon and immediately heartbeats it online.
    func registerNewAgent() async {
        let trimmed = newAgentName.trimmingCharacters(in: .whitespacesAndNewlines)
        let displayName = trimmed.isEmpty ? "\(newAgentRuntime)-worker-\(agents.count + 1)" : trimmed
        guard let req = authorizedRequest(
            path: "/v1/agents",
            method: "POST",
            body: [
                "display_name": displayName,
                "runtime": newAgentRuntime,
                "version": "1.0.0",
                "capabilities": ["code", "plan", "test"],
                "access_mode": accessMode.rawValue
            ]
        ) else { return }

        if let (data, res) = try? await URLSession.shared.data(for: req),
           let http = res as? HTTPURLResponse,
           http.statusCode == 201,
           let created = try? JSONDecoder().decode(AgentEnvelope.self, from: data) {
            // Heartbeat immediately so status transitions registered -> online
            if let hbReq = authorizedRequest(
                path: "/v1/agents/\(created.agent.agent_id)/heartbeat",
                method: "POST",
                body: [:]
            ) {
                _ = try? await URLSession.shared.data(for: hbReq)
            }
            newAgentName = ""
            composeFrom = created.agent.agent_id
            lastActionBanner = "Registered agent \(displayName)"
            await refresh()
        }
    }

    /// Ensures at least one sender agent exists in the daemon before sending a message.
    private func ensureSenderAgentId() async -> String? {
        if !composeFrom.isEmpty, agents.contains(where: { $0.agent_id == composeFrom }) {
            return composeFrom
        }
        if let first = agents.first {
            composeFrom = first.agent_id
            return first.agent_id
        }
        guard let req = authorizedRequest(
            path: "/v1/agents",
            method: "POST",
            body: [
                "display_name": "operator-hud",
                "runtime": "macos-hud",
                "version": "1.0.0",
                "capabilities": ["steer", "dispatch"],
                "access_mode": accessMode.rawValue
            ]
        ),
        let (data, res) = try? await URLSession.shared.data(for: req),
        let http = res as? HTTPURLResponse,
        http.statusCode == 201,
        let created = try? JSONDecoder().decode(AgentEnvelope.self, from: data) else {
            return nil
        }
        if let hbReq = authorizedRequest(
            path: "/v1/agents/\(created.agent.agent_id)/heartbeat",
            method: "POST",
            body: [:]
        ) {
            _ = try? await URLSession.shared.data(for: hbReq)
        }
        composeFrom = created.agent.agent_id
        return created.agent.agent_id
    }

    func sendMessage() async {
        let body = composeBody.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !body.isEmpty, isDaemonOnline else { return }
        guard let senderId = await ensureSenderAgentId() else { return }

        guard let req = authorizedRequest(
            path: "/v1/messages",
            method: "POST",
            body: [
                "from": senderId,
                "to": composeTo,
                "repository_id": nil,
                "task_id": nil,
                "body": body,
                "execute": true,
                "cwd": workspaceDir
            ]
        ) else { return }

        if let (_, res) = try? await URLSession.shared.data(for: req),
           let http = res as? HTTPURLResponse,
           http.statusCode == 201 {
            composeBody = ""
            activePacketEdge = (from: senderId, to: composeTo)
            lastActionBanner = "Executing steering directive on \(displayName(for: composeTo))..."
            await refresh()
        }
    }

    func abortAgentExecution(_ agentId: String) async {
        guard isDaemonOnline else { return }
        guard let req = authorizedRequest(
            path: "/v1/agents/\(agentId)/abort",
            method: "POST",
            body: ["reason": "Aborted from macOS HUD"]
        ) else { return }
        _ = try? await URLSession.shared.data(for: req)
        lastActionBanner = "Aborted execution on \(displayName(for: agentId))"
        await refresh()
    }

    /// Launches a real interactive macOS Terminal.app window for the given agent
    /// inside `workspaceDir` with its current Gitamesh `access_mode` flags.
    func openAgentInTerminal(_ agent: AgentRecord) {
        let mode = agent.access_mode ?? "default"
        let rt = agent.runtime.lowercased()
        let cmd: String
        if rt.contains("claude") {
            let flag: String
            switch mode {
            case "full_access": flag = "--dangerously-skip-permissions"
            case "auto_edit": flag = "--permission-mode acceptEdits"
            case "plan": flag = "--permission-mode plan"
            default: flag = "--permission-mode auto"
            }
            cmd = "claude \(flag)"
        } else if rt.contains("codex") {
            let flag: String
            switch mode {
            case "full_access": flag = "--dangerously-bypass-approvals-and-sandbox"
            case "auto_edit": flag = "-s workspace-write"
            case "plan": flag = "-s read-only"
            default: flag = "-s workspace-write"
            }
            cmd = "codex \(flag)"
        } else if rt.contains("gemini") {
            let flag: String
            switch mode {
            case "full_access": flag = "--approval-mode yolo"
            case "auto_edit": flag = "--approval-mode auto_edit"
            case "plan": flag = "--approval-mode plan"
            default: flag = "--approval-mode default"
            }
            cmd = "gemini \(flag)"
        } else {
            let flag: String
            switch mode {
            case "full_access": flag = "--dangerously-skip-permissions"
            case "auto_edit": flag = "--mode accept-edits"
            case "plan": flag = "--mode plan"
            default: flag = "--mode auto"
            }
            cmd = "agy \(flag)"
        }

        func shellSingleQuote(_ value: String) -> String {
            return "'" + value.replacingOccurrences(of: "'", with: "'\\''") + "'"
        }
        func appleScriptQuote(_ value: String) -> String {
            return value
                .replacingOccurrences(of: "\\", with: "\\\\")
                .replacingOccurrences(of: "\"", with: "\\\"")
        }

        let shellLine = "cd \(shellSingleQuote(workspaceDir)) && export GITAMESH_AGENT_ID=\(shellSingleQuote(agent.agent_id)) && \(cmd)"
        let appleScript = "tell application \"Terminal\"\nactivate\ndo script \"\(appleScriptQuote(shellLine))\"\nend tell"

        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")
        proc.arguments = ["-e", appleScript]
        try? proc.run()
        lastActionBanner = "Opened interactive Terminal for \(agent.display_name) (\(cmd))"
    }

    func ackMessage(_ messageId: String) async {
        guard isDaemonOnline else { return }
        guard let ackerId = await ensureSenderAgentId() else { return }
        guard let req = authorizedRequest(
            path: "/v1/messages/\(messageId)/ack",
            method: "POST",
            body: ["agent_id": ackerId]
        ) else { return }
        _ = try? await URLSession.shared.data(for: req)
        await refresh()
    }

    // MARK: - Real Task & Lock Steering Actions

    func createTask() async {
        let title = newTaskTitle.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !title.isEmpty, isDaemonOnline else { return }
        let branch = newTaskBranch.trimmingCharacters(in: .whitespacesAndNewlines)
        let repoName = (workspaceDir as NSString).lastPathComponent
        guard let req = authorizedRequest(
            path: "/v1/tasks",
            method: "POST",
            body: [
                "repository_id": "repo_\(repoName)",
                "title": title,
                "priority": 10,
                "branch": branch.isEmpty ? "main" : branch
            ]
        ) else { return }

        if let (_, res) = try? await URLSession.shared.data(for: req),
           let http = res as? HTTPURLResponse,
           http.statusCode == 201 {
            newTaskTitle = ""
            lastActionBanner = "Created task: \(title)"
            await refresh()
        }
    }

    func claimTask(_ task: TaskRecord) async {
        guard isDaemonOnline, let agentId = await ensureSenderAgentId() else { return }
        guard let req = authorizedRequest(
            path: "/v1/tasks/\(task.task_id)/claim",
            method: "POST",
            body: [
                "agentId": agentId,
                "workspaceSessionId": "ws_\(Int(Date().timeIntervalSince1970))",
                "requiredResources": []
            ]
        ) else { return }
        _ = try? await URLSession.shared.data(for: req)
        lastActionBanner = "Claimed \(task.task_id) for \(displayName(for: agentId))"
        await refresh()
    }

    func runTask(_ task: TaskRecord) async {
        guard isDaemonOnline else { return }
        let preferredAgent = selectedAgentFilter != "all" ? selectedAgentFilter : task.owner?.agent_id
        var body: [String: Any?] = [
            "cwd": workspaceDir,
            "wait": false
        ]
        if let preferredAgent {
            body["agent_id"] = preferredAgent
        }
        guard let req = authorizedRequest(
            path: "/v1/tasks/\(task.task_id)/run",
            method: "POST",
            body: body
        ) else { return }
        _ = try? await URLSession.shared.data(for: req)
        lastActionBanner = "Running task \(task.task_id) on live agent..."
        await refresh()
    }

    func adjustTaskPriority(_ task: TaskRecord, delta: Double) async {
        guard isDaemonOnline else { return }
        guard let req = authorizedRequest(
            path: "/v1/tasks/\(task.task_id)",
            method: "PATCH",
            body: ["priority": max(0, task.priority + delta)]
        ) else { return }
        _ = try? await URLSession.shared.data(for: req)
        await refresh()
    }

    func cancelTask(_ task: TaskRecord) async {
        guard isDaemonOnline else { return }
        guard let req = authorizedRequest(
            path: "/v1/tasks/\(task.task_id)/cancel",
            method: "POST",
            body: [:]
        ) else { return }
        _ = try? await URLSession.shared.data(for: req)
        lastActionBanner = "Cancelled \(task.task_id)"
        await refresh()
    }

    func approveTask(_ task: TaskRecord) async {
        guard isDaemonOnline else { return }
        guard let req = authorizedRequest(
            path: "/v1/tasks/\(task.task_id)/approve",
            method: "POST",
            body: [
                "approved_by": "operator",
                "mode": "complete",
                "note": "Approved from macOS HUD"
            ]
        ) else { return }
        _ = try? await URLSession.shared.data(for: req)
        lastActionBanner = "Approved \(task.task_id)"
        await refresh()
    }

    func rejectTaskApproval(_ task: TaskRecord) async {
        guard isDaemonOnline else { return }
        guard let req = authorizedRequest(
            path: "/v1/tasks/\(task.task_id)/reject",
            method: "POST",
            body: [
                "rejected_by": "operator",
                "reason": "Sent back for rework from macOS HUD",
                "disposition": "rework"
            ]
        ) else { return }
        _ = try? await URLSession.shared.data(for: req)
        lastActionBanner = "Returned \(task.task_id) for rework"
        await refresh()
    }

    func autoAssignTasks() async {
        guard isDaemonOnline else { return }
        var body: [String: Any] = ["dry_run": false]
        if selectedWorkflowFilter != "all" {
            body["workflow_id"] = selectedWorkflowFilter
        }
        guard let req = authorizedRequest(
            path: "/v1/tasks/plan-assignments",
            method: "POST",
            body: body
        ) else { return }
        _ = try? await URLSession.shared.data(for: req)
        lastActionBanner = "Auto-assigned ready tasks across online fleet"
        await refresh()
    }

    func requeueTask(_ task: TaskRecord) async {
        guard isDaemonOnline else { return }
        let forceTerminal = task.status == "cancelled" || task.status == "dead_letter"
        guard let req = authorizedRequest(
            path: "/v1/tasks/\(task.task_id)/requeue",
            method: "POST",
            body: [
                "reason": "Requeued from macOS HUD",
                "force_terminal": forceTerminal
            ]
        ) else { return }
        _ = try? await URLSession.shared.data(for: req)
        lastActionBanner = "Requeued \(task.task_id) back to queue"
        await refresh()
    }

    func retryFailedTasks() async {
        guard isDaemonOnline else { return }
        var body: [String: Any] = ["reason": "Bulk retry-failed from macOS HUD"]
        if selectedWorkflowFilter != "all" {
            body["workflow_id"] = selectedWorkflowFilter
        }
        guard let req = authorizedRequest(
            path: "/v1/tasks/retry-failed",
            method: "POST",
            body: body
        ) else { return }
        _ = try? await URLSession.shared.data(for: req)
        lastActionBanner = "Requeued failed tasks in queue"
        await refresh()
    }

    func runMeshSearch() async {
        let q = meshSearchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty, isDaemonOnline else {
            remoteSearchHits = []
            return
        }
        let base = daemonUrl.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard let encoded = q.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) else { return }
        _ = await fetchEndpoint("\(base)/v1/search?q=\(encoded)&limit=12", as: SearchResponse.self) { res in
            self.remoteSearchHits = res.hits
            self.lastActionBanner = "Search matched \(res.total_matches) item(s)"
        }
    }

    func releaseLock(_ lock: LockRecord) async {
        guard isDaemonOnline else { return }
        guard let req = authorizedRequest(
            path: "/v1/locks/\(lock.lock_id)/release",
            method: "POST",
            body: ["agent_id": lock.agent_id]
        ) else { return }
        _ = try? await URLSession.shared.data(for: req)
        lastActionBanner = "Released lock \(lock.lock_id)"
        await refresh()
    }

    func sweepStaleAgents() async {
        guard isDaemonOnline else { return }
        guard let req = authorizedRequest(
            path: "/v1/agents/sweep-stale",
            method: "POST",
            body: [
                "stale_threshold_ms": 300_000,
                "target_status": "offline",
                "release_locks": true,
                "expire_leases": true
            ]
        ) else { return }
        _ = try? await URLSession.shared.data(for: req)
        lastActionBanner = "Swept stale agents & reclaimed orphaned locks/leases"
        await refresh()
    }

    func reconcileWorkflows() async {
        guard isDaemonOnline else { return }
        guard let req = authorizedRequest(
            path: "/v1/workflows/reconcile",
            method: "POST",
            body: [:]
        ) else { return }
        _ = try? await URLSession.shared.data(for: req)
        lastActionBanner = "Reconciled workflow lifecycle statuses"
        await refresh()
    }

    func auditTaskDependencies() async {
        guard isDaemonOnline else { return }
        var body: [String: Any] = ["auto_repair": true]
        if selectedWorkflowFilter != "all" {
            body["workflow_id"] = selectedWorkflowFilter
        }
        guard let req = authorizedRequest(
            path: "/v1/tasks/audit-dependencies",
            method: "POST",
            body: body
        ) else { return }
        _ = try? await URLSession.shared.data(for: req)
        lastActionBanner = "Audited & auto-repaired task dependency graph"
        await refresh()
    }

    func redriveAllWebhooks() async {
        guard isDaemonOnline else { return }
        guard let req = authorizedRequest(
            path: "/v1/webhooks/redrive-all",
            method: "POST",
            body: ["flush_now": true]
        ) else { return }
        _ = try? await URLSession.shared.data(for: req)
        lastActionBanner = "Redrove dead-letter deliveries across webhook fleet"
        await refresh()
    }

    func inspectPushgateState() async {
        guard isDaemonOnline else { return }
        guard let req = authorizedRequest(
            path: "/v1/pushgate/state",
            method: "GET"
        ) else { return }
        if let (data, _) = try? await URLSession.shared.data(for: req),
           let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            let cfg = json["config"] as? [String: Any]
            let mode = (cfg?["mode"] as? String ?? "smart").uppercased()
            let pending = (json["pending"] as? [Any])?.count ?? 0
            let idle = json["idle_seconds"] as? Int ?? 0
            lastActionBanner = "Pushgate [\(mode)] · \(pending) pending · idle \(idle)s"
        } else {
            lastActionBanner = "Inspected Pushgate control plane state"
        }
        await refresh()
    }

    func inspectRelayMesh() async {
        guard isDaemonOnline else { return }
        guard let req = authorizedRequest(
            path: "/v1/relay/state",
            method: "GET"
        ) else { return }
        if let (data, _) = try? await URLSession.shared.data(for: req),
           let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            let cfg = json["config"] as? [String: Any]
            let counts = json["counts"] as? [String: Any]
            let nodeId = cfg?["node_id"] as? String ?? "local"
            let role = (cfg?["role"] as? String ?? "hybrid").uppercased()
            let peers = counts?["peers_total"] as? Int ?? 0
            let fedAgents = counts?["federated_agents_total"] as? Int ?? 0
            let fedTools = counts?["federated_tools_total"] as? Int ?? 0
            let fedMemories = counts?["federated_memories_total"] as? Int ?? 0
            let fedTraces = counts?["federated_traces_total"] as? Int ?? 0
            let sshSessions = counts?["virtual_ssh_sessions_total"] as? Int ?? 0
            let queuedFrames = counts?["queued_frames"] as? Int ?? 0
            lastActionBanner = "Relay [\(role)] \(nodeId) · \(peers) peers · \(fedAgents) mesh agents · \(fedTools) tools · \(sshSessions) SSH · \(fedMemories) mem · \(fedTraces) traces · \(queuedFrames) queued"
        } else {
            lastActionBanner = "Inspected Cloud Relay internet mesh state"
        }
        await refresh()
    }

    func multicastRuntimeCohort(runtime: String) async {
        guard isDaemonOnline else { return }
        guard let senderId = await ensureSenderAgentId() else { return }
        let trimmed = composeBody.trimmingCharacters(in: .whitespacesAndNewlines)
        let text = trimmed.isEmpty ? "[macOS HUD] Sync check with online \(runtime) cohort." : trimmed
        guard let req = authorizedRequest(
            path: "/v1/messages/multicast",
            method: "POST",
            body: [
                "from": senderId,
                "runtime": runtime,
                "body": text
            ]
        ) else { return }
        _ = try? await URLSession.shared.data(for: req)
        if !trimmed.isEmpty { composeBody = "" }
        lastActionBanner = "Multicasted sync to online \(runtime) cohort"
        await refresh()
    }

    func loadAuditTrail(prefix: String) async {
        eventTypePrefixFilter = prefix
        guard !prefix.isEmpty, isDaemonOnline else {
            filteredAuditEvents = nil
            return
        }
        let base = daemonUrl.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard let encoded = prefix.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) else { return }
        _ = await fetchEndpoint("\(base)/v1/events/audit-trail?limit=60&eventTypePrefix=\(encoded)", as: AuditTrailResponse.self) { res in
            self.filteredAuditEvents = res.events
            self.lastActionBanner = "Audit trail matched \(res.total_matched) \(prefix)* event(s)"
        }
    }

    private func saveAccessModeToConfig() {
        let dirPath = (workspaceDir as NSString).appendingPathComponent(".gitamesh")
        let configPath = (dirPath as NSString).appendingPathComponent("config.yaml")
        try? FileManager.default.createDirectory(atPath: dirPath, withIntermediateDirectories: true)

        var lines: [String]
        if let raw = try? String(contentsOfFile: configPath, encoding: .utf8) {
            lines = raw.components(separatedBy: "\n")
            while let last = lines.last, last.trimmingCharacters(in: .whitespaces).isEmpty {
                lines.removeLast()
            }
        } else {
            lines = ["# Gitamesh local configuration", "daemonUrl: \(daemonUrl)"]
        }
        lines.removeAll { $0.trimmingCharacters(in: .whitespaces).hasPrefix("accessMode:") }
        if accessMode != .default {
            lines.append("accessMode: \(accessMode.rawValue)")
        }
        let payload = lines.joined(separator: "\n") + "\n"
        try? payload.write(toFile: configPath, atomically: true, encoding: .utf8)
    }

    func displayName(for agentId: String) -> String {
        if agentId == "all" { return "@all" }
        return agents.first(where: { $0.agent_id == agentId })?.display_name ?? agentId
    }

    func formattedTime(_ iso: String) -> String {
        let fracFormatter = ISO8601DateFormatter()
        fracFormatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let stdFormatter = ISO8601DateFormatter()
        guard let date = fracFormatter.date(from: iso) ?? stdFormatter.date(from: iso) else { return "now" }
        let sec = max(0, Int(Date().timeIntervalSince(date)))
        if sec < 5 { return "just now" }
        if sec < 60 { return "\(sec)s ago" }
        let min = sec / 60
        if min < 60 { return "\(min)m ago" }
        return "\(min / 60)h ago"
    }

    func openWebMonitor() {
        var urlString = webMonitorUrl
        if !token.isEmpty, let encoded = token.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) {
            let sep = urlString.contains("?") ? "&" : "?"
            urlString += "\(sep)token=\(encoded)"
        }
        if let url = URL(string: urlString) {
            NSWorkspace.shared.open(url)
        }
    }
}

// MARK: - Reusable Cluely HUD Components

struct CluelyOrbBadge: View {
    var size: CGFloat = 28

    var body: some View {
        ZStack {
            Circle()
                .fill(
                    RadialGradient(
                        colors: [
                            Theme.cluelyIndigo.opacity(0.45),
                            Theme.cluelyCyan.opacity(0.22),
                            Color.clear
                        ],
                        center: .center,
                        startRadius: 1,
                        endRadius: size * 0.7
                    )
                )
                .frame(width: size + 6, height: size + 6)

            Circle()
                .fill(
                    LinearGradient(
                        colors: [
                            Theme.cluelyIndigo.opacity(0.32),
                            Theme.meshEmerald.opacity(0.18)
                        ],
                        startPoint: .topLeading,
                        endPoint: .bottomTrailing
                    )
                )
                .frame(width: size, height: size)
                .overlay(
                    Circle()
                        .stroke(
                            LinearGradient(
                                colors: [Color.white.opacity(0.45), Theme.cluelyIndigo.opacity(0.25)],
                                startPoint: .topLeading,
                                endPoint: .bottomTrailing
                            ),
                            lineWidth: 1
                        )
                )

            Image(systemName: "point.3.connected.trianglepath.dotted")
                .font(.system(size: size * 0.44, weight: .semibold))
                .foregroundStyle(
                    LinearGradient(
                        colors: [.white, Theme.cluelyCyan],
                        startPoint: .top,
                        endPoint: .bottom
                    )
                )
        }
    }
}

struct AgentAvatarBadge: View {
    let agentId: String
    let displayName: String
    var size: CGFloat = 26

    var body: some View {
        let color = Theme.agentColor(agentId)
        ZStack {
            Circle()
                .fill(
                    LinearGradient(
                        colors: [color.opacity(0.28), color.opacity(0.08)],
                        startPoint: .topLeading,
                        endPoint: .bottomTrailing
                    )
                )
                .overlay(
                    Circle()
                        .stroke(
                            LinearGradient(
                                colors: [color.opacity(0.65), color.opacity(0.2)],
                                startPoint: .top,
                                endPoint: .bottom
                            ),
                            lineWidth: 1
                        )
                )
            Text(Theme.agentInitials(displayName))
                .font(.system(size: size * 0.37, weight: .semibold, design: .monospaced))
                .foregroundColor(color)
        }
        .frame(width: size, height: size)
    }
}

struct LiveMeshTopologyView: View {
    @ObservedObject var store: MonitorStore

    private func positions(in size: CGSize) -> [String: CGPoint] {
        let ids = store.agents.map(\.agent_id)
        guard !ids.isEmpty else { return [:] }
        let center = CGPoint(x: size.width / 2, y: size.height / 2)
        if ids.count == 1 { return [ids[0]: center] }
        let rx = size.width * 0.38
        let ry = size.height * 0.32
        var result: [String: CGPoint] = [:]
        for (i, id) in ids.enumerated() {
            let angle = -CGFloat.pi / 2 + 2 * CGFloat.pi * CGFloat(i) / CGFloat(ids.count)
            result[id] = CGPoint(x: center.x + rx * cos(angle), y: center.y + ry * sin(angle))
        }
        return result
    }

    private func communicationEdges() -> [(String, String)] {
        let known = Set(store.agents.map(\.agent_id))
        var seen = Set<String>()
        var edges: [(String, String)] = []
        func add(_ a: String, _ b: String) {
            guard a != b, known.contains(a), known.contains(b) else { return }
            let key = a < b ? "\(a)|\(b)" : "\(b)|\(a)"
            if seen.insert(key).inserted { edges.append((a, b)) }
        }
        for msg in store.messages.suffix(30) {
            if msg.to == "all" {
                for other in known { add(msg.from, other) }
            } else {
                add(msg.from, msg.to)
            }
        }
        return edges
    }

    private func isActive(_ a: String, _ b: String) -> Bool {
        guard let edge = store.activePacketEdge else { return false }
        if edge.to == "all" { return edge.from == a || edge.from == b }
        return (edge.from == a && edge.to == b) || (edge.from == b && edge.to == a)
    }

    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .fill(Theme.glassSurface)
                .overlay(
                    RadialGradient(
                        colors: [Theme.cluelyIndigo.opacity(0.14), Color.clear],
                        center: .center,
                        startRadius: 4,
                        endRadius: 95
                    )
                    .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 16, style: .continuous)
                        .stroke(Theme.specularBorderGradient, lineWidth: 1)
                )

            if store.agents.isEmpty {
                VStack(spacing: 4) {
                    Text("No live agents registered yet")
                        .font(.system(size: 11, weight: .medium, design: .monospaced))
                        .foregroundColor(Theme.textSecondary)
                    Text("Register an agent below or connect via MCP / CLI")
                        .font(.system(size: 9.5, design: .monospaced))
                        .foregroundColor(Theme.textMuted)
                }
            }

            GeometryReader { geo in
                let positions = positions(in: geo.size)
                let edges = communicationEdges()

                Canvas { context, _ in
                    for (a, b) in edges {
                        guard let p1 = positions[a], let p2 = positions[b] else { continue }
                        var path = Path()
                        path.move(to: p1)
                        path.addLine(to: p2)
                        let active = isActive(a, b)
                        context.stroke(
                            path,
                            with: .color(active ? Theme.cluelyCyan.opacity(0.85) : Color.white.opacity(0.12)),
                            style: StrokeStyle(lineWidth: active ? 1.8 : 1.0, dash: active ? [] : [3, 4])
                        )
                    }
                }

                ForEach(store.agents) { agent in
                    if let pos = positions[agent.agent_id] {
                        let isSelected = store.selectedAgentFilter == agent.agent_id
                        Button(action: {
                            withAnimation(.spring(response: 0.28, dampingFraction: 0.8)) {
                                store.selectedAgentFilter = isSelected ? "all" : agent.agent_id
                            }
                        }) {
                            VStack(spacing: 3) {
                                ZStack {
                                    if isSelected {
                                        Circle()
                                            .fill(Theme.agentColor(agent.agent_id).opacity(0.28))
                                            .frame(width: 34, height: 34)
                                    }
                                    AgentAvatarBadge(
                                        agentId: agent.agent_id,
                                        displayName: agent.display_name,
                                        size: 26
                                    )
                                }
                                Text(agent.display_name.replacingOccurrences(of: "-worker", with: ""))
                                    .font(.system(size: 9, weight: .medium, design: .monospaced))
                                    .foregroundColor(isSelected ? .white : Theme.textSecondary)
                                    .lineLimit(1)
                            }
                        }
                        .buttonStyle(.plain)
                        .position(pos)
                    }
                }
            }
            .padding(10)
        }
        .frame(height: 126)
    }
}

struct FullAccessBannerView: View {
    @ObservedObject var store: MonitorStore
    @State private var isHovered = false

    var body: some View {
        let accent = store.accessMode.isBypass ? Theme.bypassOrange : Theme.cluelyIndigo

        Button(action: { store.cycleAccessMode() }) {
            HStack(spacing: 12) {
                ZStack {
                    RoundedRectangle(cornerRadius: 9, style: .continuous)
                        .fill(accent.opacity(0.15))
                        .frame(width: 32, height: 32)
                        .overlay(
                            RoundedRectangle(cornerRadius: 9, style: .continuous)
                                .stroke(accent.opacity(0.35), lineWidth: 1)
                        )
                    Image(systemName: store.accessMode.isBypass ? "exclamationmark.shield" : "checkmark.shield")
                        .font(.system(size: 15.5, weight: .semibold))
                        .foregroundColor(accent)
                }

                VStack(alignment: .leading, spacing: 2) {
                    Text(store.accessMode.label)
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundColor(store.accessMode.isBypass ? Theme.bypassOrange : Theme.textPrimary)
                    Text(store.accessMode.subtitle)
                        .font(.system(size: 11.5))
                        .foregroundColor(
                            store.accessMode.isBypass
                                ? Theme.bypassOrange.opacity(0.92)
                                : Theme.textSecondary
                        )
                        .lineLimit(1)
                }

                Spacer(minLength: 8)

                HStack(spacing: 8) {
                    KeycapBadge(keys: "Shift+Tab")

                    Image(systemName: "checkmark")
                        .font(.system(size: 11.5, weight: .bold))
                        .foregroundColor(accent)
                }
            }
            .padding(.horizontal, 13)
            .padding(.vertical, 10)
            .background(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .fill(Theme.glassToast)
                    .overlay(
                        RoundedRectangle(cornerRadius: 14, style: .continuous)
                            .stroke(
                                isHovered ? Theme.accentBorderGradient(accent) : Theme.specularBorderGradient,
                                lineWidth: 1
                            )
                    )
            )
        }
        .buttonStyle(.plain)
        .onHover { isHovered = $0 }
        .keyboardShortcut(.tab, modifiers: [.shift])
        .help("Click or press Shift+Tab to cycle agent permission mode across all registered agents")
    }
}

struct ModernMessageCard: View {
    let msg: MessageRecord
    @ObservedObject var store: MonitorStore
    var compact: Bool = false
    @State private var isHovered = false

    var body: some View {
        let senderName = store.displayName(for: msg.from)
        let recipientName = store.displayName(for: msg.to)
        let isBroadcast = msg.to == "all"
        let senderColor = Theme.agentColor(msg.from)

        VStack(alignment: .leading, spacing: compact ? 7 : 9) {
            HStack(spacing: 8) {
                AgentAvatarBadge(
                    agentId: msg.from,
                    displayName: senderName,
                    size: compact ? 22 : 25
                )

                HStack(spacing: 5) {
                    Text(senderName)
                        .font(.system(size: compact ? 11.5 : 12, weight: .semibold, design: .monospaced))
                        .foregroundColor(senderColor)

                    Image(systemName: "arrow.right")
                        .font(.system(size: 8.5, weight: .bold))
                        .foregroundColor(Theme.textMuted)

                    HStack(spacing: 3.5) {
                        if isBroadcast {
                            Image(systemName: "sparkle")
                                .font(.system(size: 8.5))
                        }
                        Text(recipientName)
                            .font(.system(size: compact ? 10.5 : 11, weight: .medium, design: .monospaced))
                    }
                    .foregroundColor(isBroadcast ? Theme.bypassOrange : Theme.textPrimary)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 2)
                    .background(
                        Capsule()
                            .fill(isBroadcast ? Theme.bypassOrange.opacity(0.15) : Theme.glassPill)
                            .overlay(
                                Capsule()
                                    .stroke(
                                        isBroadcast ? Theme.bypassOrange.opacity(0.32) : Color.white.opacity(0.08),
                                        lineWidth: 0.8
                                    )
                            )
                    )
                }

                Spacer()

                Text(store.formattedTime(msg.created_at))
                    .font(.system(size: 10, design: .monospaced))
                    .foregroundColor(Theme.textMuted)
            }

            Text(msg.body)
                .font(.system(size: compact ? 12 : 12.8, weight: .regular))
                .foregroundColor(Theme.textPrimary.opacity(0.95))
                .lineSpacing(2.5)
                .fixedSize(horizontal: false, vertical: true)

            HStack(spacing: 8) {
                if let taskId = msg.task_id {
                    HStack(spacing: 4) {
                        Circle()
                            .fill(Theme.cluelyIndigo.opacity(0.8))
                            .frame(width: 4.5, height: 4.5)
                        Text(taskId)
                            .font(.system(size: 10, weight: .medium, design: .monospaced))
                    }
                    .foregroundColor(Theme.textSecondary)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 2.5)
                    .background(
                        Capsule()
                            .fill(Color.white.opacity(0.04))
                            .overlay(Capsule().stroke(Color.white.opacity(0.07), lineWidth: 0.8))
                    )
                }

                Spacer()

                Button(action: { Task { await store.ackMessage(msg.message_id) } }) {
                    HStack(spacing: 4) {
                        Image(systemName: msg.acked_by.isEmpty ? "checkmark.circle" : "checkmark.circle.fill")
                            .font(.system(size: 10))
                        Text(msg.acked_by.isEmpty ? "Ack" : "Acked · \(msg.acked_by.count)")
                            .font(.system(size: 10, weight: .medium, design: .monospaced))
                    }
                    .foregroundColor(msg.acked_by.isEmpty ? Theme.textSecondary : Theme.meshEmerald)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background(
                        Capsule()
                            .fill(msg.acked_by.isEmpty ? Theme.glassPill : Theme.meshEmerald.opacity(0.14))
                            .overlay(
                                Capsule()
                                    .stroke(
                                        msg.acked_by.isEmpty ? Color.white.opacity(0.09) : Theme.meshEmerald.opacity(0.32),
                                        lineWidth: 0.8
                                    )
                            )
                    )
                }
                .buttonStyle(.plain)
            }
        }
        .padding(compact ? 11 : 13)
        .background(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .fill(isHovered ? Theme.glassSurfaceHover : Theme.glassSurface)
                .overlay(
                    RoundedRectangle(cornerRadius: 14, style: .continuous)
                        .stroke(
                            isHovered ? Theme.hoverBorderGradient : Theme.specularBorderGradient,
                            lineWidth: 1
                        )
                )
        )
        .onHover { isHovered = $0 }
    }
}

// MARK: - Cluely-Style Floating Menu Bar HUD Popover

struct MenuBarPopoverView: View {
    @ObservedObject var store: MonitorStore
    @Environment(\.openWindow) private var openWindow

    var body: some View {
        ZStack {
            VisualEffectBlur(material: .popover, blendingMode: .behindWindow)
                .ignoresSafeArea()

            Theme.hudCanvas.opacity(0.76)
                .ignoresSafeArea()

            RadialGradient(
                colors: [Theme.cluelyIndigo.opacity(0.16), Theme.cluelyCyan.opacity(0.06), Color.clear],
                center: .top,
                startRadius: 10,
                endRadius: 240
            )
            .ignoresSafeArea()

            VStack(spacing: 10) {
                popoverHeader
                popoverTabs
                popoverFeed
                popoverComposer
                popoverFooter
            }
        }
        .frame(width: 420)
        .preferredColorScheme(.dark)
    }

    @ViewBuilder
    private var popoverHeader: some View {
        HStack(spacing: 9) {
            CluelyOrbBadge(size: 24)

            VStack(alignment: .leading, spacing: 1) {
                HStack(spacing: 6) {
                    Text("Gitamesh")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundColor(Theme.textPrimary)

                    HStack(spacing: 4) {
                        Circle()
                            .fill(store.connectionColor)
                            .frame(width: 5.5, height: 5.5)
                        Text(store.connectionLabel)
                            .font(.system(size: 9, weight: .bold, design: .monospaced))
                            .foregroundColor(store.connectionColor)
                    }
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(
                        Capsule()
                            .fill(store.connectionColor.opacity(0.14))
                            .overlay(Capsule().stroke(store.connectionColor.opacity(0.32), lineWidth: 0.8))
                    )
                }
                Text("\(store.agents.count) agents · \(store.messages.count) msgs · \(store.locks.count) locks")
                    .font(.system(size: 10, design: .monospaced))
                    .foregroundColor(Theme.textSecondary)
            }

            Spacer()

            if !store.isDaemonOnline {
                Button(action: { store.startLocalDaemon() }) {
                    Text("Start Daemon")
                        .font(.system(size: 9.5, weight: .semibold, design: .monospaced))
                        .foregroundColor(Theme.meshEmerald)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 4)
                        .background(
                            Capsule()
                                .fill(Theme.meshEmerald.opacity(0.15))
                                .overlay(Capsule().stroke(Theme.meshEmerald.opacity(0.4), lineWidth: 0.8))
                        )
                }
                .buttonStyle(.plain)
            }

            Button(action: {
                NSApp.activate(ignoringOtherApps: true)
                openWindow(id: "desktop-dashboard")
            }) {
                HStack(spacing: 4) {
                    Image(systemName: "macwindow")
                        .font(.system(size: 10, weight: .semibold))
                    Text("HUD")
                        .font(.system(size: 10, weight: .semibold, design: .monospaced))
                }
                .foregroundColor(Theme.textPrimary)
                .padding(.horizontal, 8)
                .padding(.vertical, 5)
                .background(
                    Capsule()
                        .fill(Theme.glassPill)
                        .overlay(Capsule().stroke(Theme.specularBorderGradient, lineWidth: 1))
                )
            }
            .buttonStyle(.plain)
            .help("Open Floating Desktop HUD Studio")

            Button(action: { Task { await store.refresh() } }) {
                Image(systemName: "arrow.clockwise")
                    .font(.system(size: 10.5, weight: .semibold))
                    .foregroundColor(Theme.textSecondary)
                    .frame(width: 25, height: 25)
                    .background(
                        Circle()
                            .fill(Theme.glassPill)
                            .overlay(Circle().stroke(Theme.specularBorderGradient, lineWidth: 1))
                    )
            }
            .buttonStyle(.plain)
            .help("Sync with Daemon")
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 9)
        .background(
            Capsule()
                .fill(Theme.glassSurfaceElevated)
                .overlay(Capsule().stroke(Theme.specularBorderGradient, lineWidth: 1))
        )
        .padding(.horizontal, 12)
        .padding(.top, 12)
    }

    @ViewBuilder
    private var popoverTabs: some View {
        let items: [(Int, String, String, String)] = [
            (0, "Stream", "\(store.messages.count)", "sparkles"),
            (1, "Mesh", "\(store.agents.count)", "point.3.connected.trianglepath.dotted"),
            (2, "Tasks", "\(store.tasks.count + store.locks.count)", "lock.shield"),
            (3, "Events", "\(store.events.count)", "bolt.horizontal"),
            (4, "Traces", "\(store.traces.count)", "waveform.path.ecg")
        ]
        HStack(spacing: 5) {
            ForEach(items, id: \.0) { index, title, count, icon in
                let active = store.selectedTab == index
                Button(action: {
                    withAnimation(.spring(response: 0.24, dampingFraction: 0.82)) {
                        store.selectedTab = index
                    }
                }) {
                    HStack(spacing: 5) {
                        Image(systemName: icon)
                            .font(.system(size: 10, weight: .semibold))
                        Text(title)
                            .font(.system(size: 11, weight: active ? .semibold : .medium))
                        Text(count)
                            .font(.system(size: 9.5, weight: .semibold, design: .monospaced))
                            .foregroundColor(active ? Theme.cluelyCyan : Theme.textMuted)
                            .padding(.horizontal, 5)
                            .padding(.vertical, 1)
                            .background(Capsule().fill(Color.white.opacity(active ? 0.10 : 0.04)))
                    }
                    .foregroundColor(active ? Theme.textPrimary : Theme.textSecondary)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 6)
                    .background(
                        Capsule()
                            .fill(active ? Theme.glassPillActive : Color.clear)
                            .overlay(
                                Capsule()
                                    .stroke(
                                        active ? Theme.specularBorderGradient : Theme.clearBorderGradient,
                                        lineWidth: 1
                                    )
                            )
                    )
                }
                .buttonStyle(.plain)
            }
        }
        .padding(4)
        .background(
            Capsule()
                .fill(Color.white.opacity(0.035))
                .overlay(Capsule().stroke(Theme.borderSubtle, lineWidth: 1))
        )
        .padding(.horizontal, 12)
    }

    @ViewBuilder
    private var popoverFeed: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 8) {
                if store.selectedTab == 0 {
                    if store.messages.isEmpty {
                        Text("No messages in daemon yet. Send a message below to steer your agents.")
                            .font(.system(size: 11, design: .monospaced))
                            .foregroundColor(Theme.textMuted)
                            .padding(.vertical, 24)
                            .frame(maxWidth: .infinity, alignment: .center)
                    } else {
                        ForEach(store.messages.reversed()) { msg in
                            ModernMessageCard(msg: msg, store: store, compact: true)
                        }
                    }
                } else if store.selectedTab == 1 {
                    HStack {
                        Text("MESH HYGIENE")
                            .font(.system(size: 9, weight: .bold, design: .monospaced))
                            .foregroundColor(Theme.textMuted)
                        Spacer()
                        Button {
                            Task { await store.multicastRuntimeCohort(runtime: "claude-code") }
                        } label: {
                            Text("📣 Ping Claude")
                                .font(.system(size: 9.5, weight: .semibold, design: .monospaced))
                                .foregroundColor(Theme.cluelyCyan)
                                .padding(.horizontal, 8)
                                .padding(.vertical, 3)
                                .background(Capsule().fill(Theme.cluelyCyan.opacity(0.15)))
                        }
                        .buttonStyle(.plain)
                        Button {
                            Task { await store.reconcileWorkflows() }
                        } label: {
                            Text("🔄 Reconcile")
                                .font(.system(size: 9.5, weight: .semibold, design: .monospaced))
                                .foregroundColor(Theme.meshEmerald)
                                .padding(.horizontal, 8)
                                .padding(.vertical, 3)
                                .background(Capsule().fill(Theme.meshEmerald.opacity(0.15)))
                        }
                        .buttonStyle(.plain)
                        Button {
                            Task { await store.sweepStaleAgents() }
                        } label: {
                            Text("🧹 Sweep Stale")
                                .font(.system(size: 9.5, weight: .semibold, design: .monospaced))
                                .foregroundColor(Theme.bypassOrange)
                                .padding(.horizontal, 8)
                                .padding(.vertical, 3)
                                .background(Capsule().fill(Theme.bypassOrange.opacity(0.15)))
                        }
                        .buttonStyle(.plain)
                        Button {
                            Task { await store.inspectRelayMesh() }
                        } label: {
                            Text("🌐 Cloud Relay")
                                .font(.system(size: 9.5, weight: .semibold, design: .monospaced))
                                .foregroundColor(Theme.cluelyIndigo)
                                .padding(.horizontal, 8)
                                .padding(.vertical, 3)
                                .background(Capsule().fill(Theme.cluelyIndigo.opacity(0.15)))
                        }
                        .buttonStyle(.plain)
                    }
                    LiveMeshTopologyView(store: store)
                    ForEach(store.agents) { agent in
                        popoverAgentRow(agent)
                    }
                } else if store.selectedTab == 2 {
                    HStack {
                        Text("QUEUE & WEBHOOK OPS")
                            .font(.system(size: 9, weight: .bold, design: .monospaced))
                            .foregroundColor(Theme.textMuted)
                        Spacer()
                        Button {
                            Task { await store.auditTaskDependencies() }
                        } label: {
                            Text("🩺 Audit Deps")
                                .font(.system(size: 9.5, weight: .semibold, design: .monospaced))
                                .foregroundColor(Theme.cluelyViolet)
                                .padding(.horizontal, 8)
                                .padding(.vertical, 3)
                                .background(Capsule().fill(Theme.cluelyViolet.opacity(0.15)))
                        }
                        .buttonStyle(.plain)
                        Button {
                            Task { await store.redriveAllWebhooks() }
                        } label: {
                            Text("🪝 Redrive Hooks")
                                .font(.system(size: 9.5, weight: .semibold, design: .monospaced))
                                .foregroundColor(Theme.cluelyCyan)
                                .padding(.horizontal, 8)
                                .padding(.vertical, 3)
                                .background(Capsule().fill(Theme.cluelyCyan.opacity(0.15)))
                        }
                        .buttonStyle(.plain)
                        Button {
                            Task { await store.inspectPushgateState() }
                        } label: {
                            Text("📲 Pushgate")
                                .font(.system(size: 9.5, weight: .semibold, design: .monospaced))
                                .foregroundColor(Theme.cluelyIndigo)
                                .padding(.horizontal, 8)
                                .padding(.vertical, 3)
                                .background(Capsule().fill(Theme.cluelyIndigo.opacity(0.15)))
                        }
                        .buttonStyle(.plain)
                    }
                    ForEach(store.tasks) { task in
                        popoverTaskRow(task)
                    }
                    ForEach(store.locks) { lock in
                        popoverLockRow(lock)
                    }
                } else if store.selectedTab == 3 {
                    HStack(spacing: 5) {
                        ForEach(["", "task.", "attempt.", "lock.", "agent."], id: \.self) { prefix in
                            let active = store.eventTypePrefixFilter == prefix
                            Button {
                                Task { await store.loadAuditTrail(prefix: prefix) }
                            } label: {
                                Text(prefix.isEmpty ? "All" : "\(prefix)*")
                                    .font(.system(size: 9.5, weight: .semibold, design: .monospaced))
                                    .foregroundColor(active ? Theme.cluelyCyan : Theme.textSecondary)
                                    .padding(.horizontal, 7)
                                    .padding(.vertical, 3)
                                    .background(
                                        Capsule()
                                            .fill(active ? Theme.cluelyCyan.opacity(0.16) : Color.white.opacity(0.05))
                                    )
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    ForEach((store.filteredAuditEvents ?? store.events).reversed()) { ev in
                        HStack(spacing: 6) {
                            Text("#\(ev.cursor)")
                                .font(.system(size: 10, design: .monospaced))
                                .foregroundColor(Theme.textMuted)
                            Text(ev.event_type)
                                .font(.system(size: 10.5, weight: .semibold, design: .monospaced))
                                .foregroundColor(Theme.cluelyIndigo)
                            Text("· \(ev.entitySummary)")
                                .font(.system(size: 10, design: .monospaced))
                                .foregroundColor(Theme.textSecondary)
                                .lineLimit(1)
                            Spacer()
                            Text(store.formattedTime(ev.occurred_at))
                                .font(.system(size: 9.5, design: .monospaced))
                                .foregroundColor(Theme.textMuted)
                        }
                        .padding(.horizontal, 9)
                        .padding(.vertical, 6)
                        .background(
                            RoundedRectangle(cornerRadius: 10, style: .continuous)
                                .fill(Theme.glassSurface)
                                .overlay(
                                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                                        .stroke(Theme.specularBorderGradient, lineWidth: 1)
                                )
                        )
                    }
                } else {
                    if let summary = store.analyticsSummary {
                        let p50 = summary.ack_latency?.median_ms.map { "\(Int($0.rounded()))ms" } ?? "—"
                        let p95 = summary.ack_latency?.p95_ms.map { "\(Int($0.rounded()))ms" } ?? "—"
                        let loops = store.analyticsPatterns?.temporal_handoff_loops?.loops.count ?? 0
                        VStack(alignment: .leading, spacing: 5) {
                            HStack {
                                Text("COLLABORATION GRAPH & BOTTLENECKS")
                                    .font(.system(size: 9, weight: .bold, design: .monospaced))
                                    .foregroundColor(Theme.cluelyIndigo)
                                Spacer()
                                if let sc = store.schemaStatus {
                                    Text("schema v\(sc.applied_version)/\(sc.current_version)")
                                        .font(.system(size: 9, weight: .semibold, design: .monospaced))
                                        .foregroundColor(Theme.cluelyCyan)
                                }
                            }
                            HStack(spacing: 10) {
                                Text("msgs: \(summary.coverage?.total_messages_evaluated ?? store.messages.count)")
                                Text("ack p50/p95: \(p50)/\(p95)")
                                Text("loops: \(loops)")
                            }
                            .font(.system(size: 9.5, design: .monospaced))
                            .foregroundColor(Theme.textSecondary)

                            if let topHub = store.analyticsPatterns?.bottlenecks?.agents.first {
                                Text("Top hub: \(store.displayName(for: topHub.agent_id)) (bc=\(String(format: "%.2f", topHub.betweenness_centrality)))")
                                    .font(.system(size: 9.5, design: .monospaced))
                                    .foregroundColor(topHub.is_empirical_bottleneck ? Theme.bypassOrange : Theme.meshEmerald)
                            }
                        }
                        .padding(9)
                        .background(
                            RoundedRectangle(cornerRadius: 11, style: .continuous)
                                .fill(Theme.glassSurface)
                                .overlay(
                                    RoundedRectangle(cornerRadius: 11, style: .continuous)
                                        .stroke(Theme.specularBorderGradient, lineWidth: 1)
                                )
                        )
                    }

                    if store.traces.isEmpty && store.experiments.isEmpty {
                        Text("No Catalyst traces or eval runs yet. Run an agent execution or evaluation.")
                            .font(.system(size: 11, design: .monospaced))
                            .foregroundColor(Theme.textMuted)
                            .padding(.vertical, 24)
                            .frame(maxWidth: .infinity, alignment: .center)
                    } else {
                        ForEach(store.experiments.prefix(6)) { exp in
                            let rate = Int(((exp.summary?.pass_rate ?? 0) * 100).rounded())
                            HStack(spacing: 6) {
                                Image(systemName: "checkmark.seal.fill")
                                    .font(.system(size: 10))
                                    .foregroundColor(Theme.meshEmerald)
                                Text(exp.name)
                                    .font(.system(size: 11, weight: .semibold, design: .monospaced))
                                    .foregroundColor(Theme.textPrimary)
                                    .lineLimit(1)
                                Spacer()
                                Text("\(rate)% pass")
                                    .font(.system(size: 10, weight: .bold, design: .monospaced))
                                    .foregroundColor(Theme.meshEmerald)
                            }
                            .padding(.horizontal, 9)
                            .padding(.vertical, 6)
                            .background(
                                RoundedRectangle(cornerRadius: 10, style: .continuous)
                                    .fill(Theme.glassSurface)
                                    .overlay(
                                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                                            .stroke(Theme.specularBorderGradient, lineWidth: 1)
                                    )
                            )
                        }
                        ForEach(store.traces) { tr in
                            let tint = tr.status == "completed" ? Theme.meshEmerald : (tr.status == "failed" ? Theme.dangerRed : Theme.cluelyCyan)
                            VStack(alignment: .leading, spacing: 4) {
                                HStack(spacing: 6) {
                                    Text(tr.status.uppercased())
                                        .font(.system(size: 8.5, weight: .bold, design: .monospaced))
                                        .foregroundColor(tint)
                                        .padding(.horizontal, 5)
                                        .padding(.vertical, 1.5)
                                        .background(Capsule().fill(tint.opacity(0.15)))
                                    Text(tr.name)
                                        .font(.system(size: 11, weight: .medium))
                                        .foregroundColor(Theme.textPrimary)
                                        .lineLimit(1)
                                    Spacer()
                                    if let ms = tr.duration_ms {
                                        Text("\(Int(ms))ms")
                                            .font(.system(size: 9.5, design: .monospaced))
                                            .foregroundColor(Theme.textMuted)
                                    }
                                }
                                HStack(spacing: 6) {
                                    Text(tr.trace_id)
                                        .font(.system(size: 9.5, design: .monospaced))
                                        .foregroundColor(Theme.textSecondary)
                                    if let rt = tr.runtime {
                                        Text("· \(rt)")
                                            .font(.system(size: 9.5, design: .monospaced))
                                            .foregroundColor(Theme.cluelyCyan)
                                    }
                                    Spacer()
                                    Text(store.formattedTime(tr.started_at))
                                        .font(.system(size: 9.5, design: .monospaced))
                                        .foregroundColor(Theme.textMuted)
                                }
                            }
                            .padding(9)
                            .background(
                                RoundedRectangle(cornerRadius: 11, style: .continuous)
                                    .fill(Theme.glassSurface)
                                    .overlay(
                                        RoundedRectangle(cornerRadius: 11, style: .continuous)
                                            .stroke(Theme.specularBorderGradient, lineWidth: 1)
                                    )
                            )
                        }
                    }
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 4)
        }
        .frame(height: 285)
    }

    @ViewBuilder
    private func popoverAgentRow(_ agent: AgentRecord) -> some View {
        let isBypass = agent.access_mode == "full_access"
        let pillColor = isBypass ? Theme.bypassOrange : Theme.cluelyCyan
        HStack(spacing: 10) {
            AgentAvatarBadge(agentId: agent.agent_id, displayName: agent.display_name, size: 28)
            VStack(alignment: .leading, spacing: 2) {
                Text(agent.display_name)
                    .font(.system(size: 12, weight: .semibold, design: .monospaced))
                    .foregroundColor(Theme.textPrimary)
                Text("\(agent.status) · \(agent.runtime)")
                    .font(.system(size: 10, design: .monospaced))
                    .foregroundColor(Theme.textSecondary)
            }
            Spacer()
            Button(action: { Task { await store.cycleAgentAccessMode(agent) } }) {
                Text(agent.access_mode ?? "default")
                    .font(.system(size: 10, weight: .semibold, design: .monospaced))
                    .foregroundColor(pillColor)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 3)
                    .background(Capsule().fill(pillColor.opacity(0.15)))
            }
            .buttonStyle(.plain)
            .help("Click to cycle this agent's access_mode in the daemon")
        }
        .padding(10)
        .background(
            RoundedRectangle(cornerRadius: 13, style: .continuous)
                .fill(Theme.glassSurface)
                .overlay(
                    RoundedRectangle(cornerRadius: 13, style: .continuous)
                        .stroke(Theme.specularBorderGradient, lineWidth: 1)
                )
        )
    }

    @ViewBuilder
    private func popoverTaskRow(_ task: TaskRecord) -> some View {
        let isTerminal = task.status == "completed" || task.status == "cancelled" || task.status == "dead_letter"
        let statusColor = task.status == "awaiting_approval"
            ? Theme.bypassOrange
            : (task.status == "running" ? Theme.cluelyCyan : Theme.meshEmerald)
        HStack {
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(task.status.uppercased())
                        .font(.system(size: 9, weight: .bold, design: .monospaced))
                        .foregroundColor(statusColor)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(Capsule().fill(statusColor.opacity(0.15)))
                    Text(task.title)
                        .font(.system(size: 12, weight: .medium))
                        .foregroundColor(Theme.textPrimary)
                        .lineLimit(1)
                }
                Text("id: \(task.task_id) · owner: \(task.owner?.display_name ?? "unclaimed")")
                    .font(.system(size: 10, design: .monospaced))
                    .foregroundColor(Theme.textSecondary)
            }
            Spacer()
            if !isTerminal {
                HStack(spacing: 4) {
                    if task.status == "awaiting_approval" {
                        Button(action: { Task { await store.approveTask(task) } }) {
                            Text("✓ Approve")
                                .font(.system(size: 9.5, weight: .semibold, design: .monospaced))
                                .foregroundColor(Theme.meshEmerald)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 2)
                                .background(Capsule().fill(Theme.meshEmerald.opacity(0.18)))
                        }
                        .buttonStyle(.plain)
                        .help("Approve and complete this task")

                        Button(action: { Task { await store.rejectTaskApproval(task) } }) {
                            Text("↩ Rework")
                                .font(.system(size: 9.5, weight: .semibold, design: .monospaced))
                                .foregroundColor(Theme.bypassOrange)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 2)
                                .background(Capsule().fill(Theme.bypassOrange.opacity(0.18)))
                        }
                        .buttonStyle(.plain)
                        .help("Return task to worker for rework")
                    } else {
                        Button(action: { Task { await store.runTask(task) } }) {
                            Text("▶ Run")
                                .font(.system(size: 9.5, weight: .semibold, design: .monospaced))
                                .foregroundColor(Theme.meshEmerald)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 2)
                                .background(Capsule().fill(Theme.meshEmerald.opacity(0.16)))
                        }
                        .buttonStyle(.plain)
                        .help("Claim and execute this task on a live agent CLI")

                        if task.owner == nil {
                            Button(action: { Task { await store.claimTask(task) } }) {
                                Text("Claim")
                                    .font(.system(size: 9.5, weight: .semibold, design: .monospaced))
                                    .foregroundColor(Theme.cluelyCyan)
                                    .padding(.horizontal, 6)
                                    .padding(.vertical, 2)
                                    .background(Capsule().fill(Theme.cluelyCyan.opacity(0.15)))
                            }
                            .buttonStyle(.plain)
                        }
                    }

                    Button(action: { Task { await store.cancelTask(task) } }) {
                        Text("Cancel")
                            .font(.system(size: 9.5, weight: .semibold, design: .monospaced))
                            .foregroundColor(Theme.dangerRed)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(Capsule().fill(Theme.dangerRed.opacity(0.14)))
                    }
                    .buttonStyle(.plain)
                }
            } else if task.status == "failed" || task.status == "cancelled" || task.status == "dead_letter" {
                Button(action: { Task { await store.requeueTask(task) } }) {
                    Text("↻ Requeue")
                        .font(.system(size: 9.5, weight: .semibold, design: .monospaced))
                        .foregroundColor(Theme.bypassOrange)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(Capsule().fill(Theme.bypassOrange.opacity(0.18)))
                }
                .buttonStyle(.plain)
                .help("Requeue this task and revive dead-lettered dependents")
            }
        }
        .padding(10)
        .background(
            RoundedRectangle(cornerRadius: 13, style: .continuous)
                .fill(Theme.glassSurface)
                .overlay(
                    RoundedRectangle(cornerRadius: 13, style: .continuous)
                        .stroke(Theme.specularBorderGradient, lineWidth: 1)
                )
        )
    }

    @ViewBuilder
    private func popoverLockRow(_ lock: LockRecord) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack {
                Image(systemName: "lock.fill")
                    .font(.system(size: 10))
                    .foregroundColor(Theme.bypassOrange)
                Text(store.displayName(for: lock.agent_id))
                    .font(.system(size: 11, weight: .semibold, design: .monospaced))
                    .foregroundColor(Theme.textPrimary)
                Spacer()
                Button(action: { Task { await store.releaseLock(lock) } }) {
                    Text("Release")
                        .font(.system(size: 9.5, weight: .semibold, design: .monospaced))
                        .foregroundColor(Theme.dangerRed)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(Capsule().fill(Theme.dangerRed.opacity(0.15)))
                }
                .buttonStyle(.plain)
            }
            ForEach(lock.paths, id: \.self) { p in
                Text(p)
                    .font(.system(size: 10.5, design: .monospaced))
                    .foregroundColor(Theme.cluelyCyan)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 3)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(RoundedRectangle(cornerRadius: 6).fill(Color.black.opacity(0.28)))
            }
        }
        .padding(10)
        .background(
            RoundedRectangle(cornerRadius: 13, style: .continuous)
                .fill(Theme.glassSurface)
                .overlay(
                    RoundedRectangle(cornerRadius: 13, style: .continuous)
                        .stroke(Theme.specularBorderGradient, lineWidth: 1)
                )
        )
    }

    @ViewBuilder
    private var popoverComposer: some View {
        VStack(spacing: 8) {
            HStack(spacing: 8) {
                Image(systemName: "sparkles")
                    .font(.system(size: 11))
                    .foregroundColor(Theme.cluelyIndigo)
                TextField("Steer or broadcast to live agent mesh...", text: $store.composeBody)
                    .textFieldStyle(.plain)
                    .font(.system(size: 12))
                    .foregroundColor(Theme.textPrimary)
                    .onSubmit {
                        Task { await store.sendMessage() }
                    }

                Button(action: { Task { await store.sendMessage() } }) {
                    HStack(spacing: 4) {
                        Text("Send")
                            .font(.system(size: 11, weight: .semibold))
                        Text("↵")
                            .font(.system(size: 10, design: .monospaced))
                            .opacity(0.8)
                    }
                    .foregroundColor(.white)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .background(
                        Capsule()
                            .fill(
                                LinearGradient(
                                    colors: [Theme.cluelyIndigo, Theme.cluelyViolet],
                                    startPoint: .topLeading,
                                    endPoint: .bottomTrailing
                                )
                            )
                    )
                }
                .buttonStyle(.plain)
            }
            .padding(.leading, 12)
            .padding(.trailing, 6)
            .padding(.vertical, 5)
            .background(
                Capsule()
                    .fill(Theme.glassSurfaceElevated)
                    .overlay(Capsule().stroke(Theme.specularBorderGradient, lineWidth: 1))
            )

            FullAccessBannerView(store: store)
        }
        .padding(.horizontal, 12)
    }

    @ViewBuilder
    private var popoverFooter: some View {
        HStack {
            Button(action: {
                NSApp.activate(ignoringOtherApps: true)
                openWindow(id: "desktop-dashboard")
            }) {
                HStack(spacing: 4) {
                    Image(systemName: "sparkles.rectangle.stack")
                    Text("Open HUD Studio")
                }
                .font(.system(size: 10.5, weight: .medium))
                .foregroundColor(Theme.cluelyCyan)
            }
            .buttonStyle(.plain)

            Spacer()

            Button(action: { store.chooseWorkspace() }) {
                HStack(spacing: 3) {
                    Image(systemName: "folder")
                    Text(store.workspaceDisplayName)
                        .lineLimit(1)
                        .truncationMode(.head)
                }
                .font(.system(size: 10, design: .monospaced))
                .foregroundColor(Theme.textSecondary)
                .frame(maxWidth: 135)
            }
            .buttonStyle(.plain)
            .help("Workspace: \(store.workspaceDir). Click to change.")

            Text("·")
                .foregroundColor(Theme.textMuted)

            Button("Web") {
                store.openWebMonitor()
            }
            .buttonStyle(.plain)
            .font(.system(size: 10.5))
            .foregroundColor(Theme.textSecondary)

            Text("·")
                .foregroundColor(Theme.textMuted)

            Button("Quit") {
                NSApplication.shared.terminate(nil)
            }
            .buttonStyle(.plain)
            .font(.system(size: 10.5))
            .foregroundColor(Theme.textSecondary)
        }
        .padding(.horizontal, 16)
        .padding(.bottom, 10)
    }
}

// MARK: - Cluely-Inspired Floating HUD Desktop Studio Window (Live Control Plane)

struct DesktopDashboardView: View {
    @ObservedObject var store: MonitorStore

    var filteredMessages: [MessageRecord] {
        store.messages.filter { msg in
            if store.selectedAgentFilter != "all" {
                let matchesAgent = msg.from == store.selectedAgentFilter ||
                                   msg.to == store.selectedAgentFilter ||
                                   msg.to == "all"
                if !matchesAgent { return false }
            }
            if store.messageChannelFilter == "broadcast" && msg.to != "all" {
                return false
            }
            if store.messageChannelFilter == "direct" && msg.to == "all" {
                return false
            }
            let q = store.searchQuery.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            if !q.isEmpty {
                let hay = "\(msg.body) \(msg.from) \(msg.to) \(msg.task_id ?? "")".lowercased()
                if !hay.contains(q) { return false }
            }
            return true
        }.reversed()
    }

    var body: some View {
        ZStack {
            HUDWindowConfigurator()
                .frame(width: 0, height: 0)

            VisualEffectBlur(material: .hudWindow, blendingMode: .behindWindow)
                .ignoresSafeArea()

            Theme.hudCanvas.opacity(0.74)
                .ignoresSafeArea()

            ambientBackdrop

            VStack(spacing: 12) {
                topCommandBar

                HStack(spacing: 12) {
                    leftMeshPane
                    centerStreamPane
                    rightCoordinationPane
                }
                .padding(.horizontal, 16)
                .padding(.bottom, 16)
            }
        }
        .frame(minWidth: 1120, minHeight: 710)
        .preferredColorScheme(.dark)
    }

    @ViewBuilder
    private var ambientBackdrop: some View {
        GeometryReader { geo in
            ZStack {
                Circle()
                    .fill(
                        RadialGradient(
                            colors: [Theme.cluelyIndigo.opacity(0.18), Color.clear],
                            center: .center,
                            startRadius: 10,
                            endRadius: 340
                        )
                    )
                    .frame(width: 680, height: 680)
                    .offset(x: geo.size.width * 0.18, y: -220)

                Circle()
                    .fill(
                        RadialGradient(
                            colors: [Theme.cluelyCyan.opacity(0.12), Color.clear],
                            center: .center,
                            startRadius: 10,
                            endRadius: 280
                        )
                    )
                    .frame(width: 560, height: 560)
                    .offset(x: -160, y: geo.size.height * 0.35)
            }
        }
        .ignoresSafeArea()
        .allowsHitTesting(false)
    }

    @ViewBuilder
    private var topCommandBar: some View {
        HStack(spacing: 14) {
            HStack(spacing: 10) {
                CluelyOrbBadge(size: 30)

                VStack(alignment: .leading, spacing: 1.5) {
                    HStack(spacing: 7) {
                        Text("Gitamesh Control Plane")
                            .font(.system(size: 14, weight: .semibold))
                            .foregroundColor(Theme.textPrimary)

                        HStack(spacing: 5) {
                            Circle()
                                .fill(store.connectionColor)
                                .frame(width: 6, height: 6)
                            Text(store.connectionLongLabel)
                                .font(.system(size: 9.5, weight: .bold, design: .monospaced))
                                .foregroundColor(store.connectionColor)
                        }
                        .padding(.horizontal, 8)
                        .padding(.vertical, 2.5)
                        .background(
                            Capsule()
                                .fill(store.connectionColor.opacity(0.14))
                                .overlay(
                                    Capsule().stroke(store.connectionColor.opacity(0.32), lineWidth: 0.8)
                                )
                        )

                        if let banner = store.lastActionBanner {
                            Text(banner)
                                .font(.system(size: 10, weight: .medium, design: .monospaced))
                                .foregroundColor(Theme.cluelyCyan)
                                .lineLimit(1)
                        }
                    }

                    HStack(spacing: 6) {
                        Text("Live SQLite/Postgres Engine (\(store.daemonUrl))")
                            .font(.system(size: 10.5, design: .monospaced))
                            .foregroundColor(Theme.textSecondary)

                        Text("·")
                            .foregroundColor(Theme.textMuted)

                        Button(action: { store.chooseWorkspace() }) {
                            HStack(spacing: 3.5) {
                                Image(systemName: "folder")
                                    .font(.system(size: 9.5))
                                Text(store.workspaceDisplayName)
                                    .font(.system(size: 10.5, design: .monospaced))
                                    .lineLimit(1)
                            }
                            .foregroundColor(Theme.cluelyCyan)
                        }
                        .buttonStyle(.plain)
                        .help("Workspace whose .gitamesh/config.yaml is used. Click to change.")
                    }
                }
            }

            Spacer()

            HStack(spacing: 7) {
                Image(systemName: "magnifyingglass")
                    .font(.system(size: 11))
                    .foregroundColor(Theme.textMuted)
                TextField("Filter live messages, agents, or tasks...", text: $store.searchQuery)
                    .textFieldStyle(.plain)
                    .font(.system(size: 12))
                    .foregroundColor(Theme.textPrimary)
                if !store.searchQuery.isEmpty {
                    Button(action: { store.searchQuery = "" }) {
                        Image(systemName: "xmark.circle.fill")
                            .font(.system(size: 11))
                            .foregroundColor(Theme.textMuted)
                    }
                    .buttonStyle(.plain)
                } else {
                    KeycapBadge(keys: "⌘F")
                }
            }
            .padding(.leading, 12)
            .padding(.trailing, 7)
            .padding(.vertical, 5.5)
            .frame(width: 260)
            .background(
                Capsule()
                    .fill(Color.black.opacity(0.26))
                    .overlay(Capsule().stroke(Theme.specularBorderGradient, lineWidth: 1))
            )

            if !store.isDaemonOnline {
                Button(action: { store.startLocalDaemon() }) {
                    HStack(spacing: 5) {
                        Image(systemName: "bolt.fill")
                            .font(.system(size: 9.5))
                        Text("Start Daemon")
                            .font(.system(size: 11, weight: .semibold, design: .monospaced))
                    }
                    .foregroundColor(.black)
                    .padding(.horizontal, 11)
                    .padding(.vertical, 6)
                    .background(Capsule().fill(Theme.meshEmerald))
                }
                .buttonStyle(.plain)
            } else {
                Button(action: { Task { await store.refresh() } }) {
                    HStack(spacing: 5) {
                        Image(systemName: "arrow.clockwise")
                            .font(.system(size: 9.5))
                        Text("Sync")
                            .font(.system(size: 11, weight: .medium, design: .monospaced))
                    }
                    .foregroundColor(Theme.textPrimary)
                    .padding(.horizontal, 11)
                    .padding(.vertical, 6)
                    .background(
                        Capsule()
                            .fill(Theme.glassPill)
                            .overlay(Capsule().stroke(Theme.specularBorderGradient, lineWidth: 1))
                    )
                }
                .buttonStyle(.plain)
            }

            Button(action: { store.openWebMonitor() }) {
                HStack(spacing: 5) {
                    Image(systemName: "safari")
                        .font(.system(size: 11))
                    Text("Web HUD")
                        .font(.system(size: 11, weight: .medium))
                }
                .foregroundColor(Theme.cluelyCyan)
                .padding(.horizontal, 11)
                .padding(.vertical, 6)
                .background(
                    Capsule()
                        .fill(Theme.cluelyCyan.opacity(0.12))
                        .overlay(Capsule().stroke(Theme.cluelyCyan.opacity(0.32), lineWidth: 1))
                )
            }
            .buttonStyle(.plain)
        }
        .padding(.leading, 84)
        .padding(.trailing, 16)
        .padding(.vertical, 10)
        .background(
            Capsule()
                .fill(Theme.glassSurfaceElevated)
                .overlay(Capsule().stroke(Theme.specularBorderGradient, lineWidth: 1))
                .shadow(color: Color.black.opacity(0.35), radius: 16, x: 0, y: 8)
        )
        .padding(.horizontal, 16)
        .padding(.top, 8)
    }

    @ViewBuilder
    private var leftMeshPane: some View {
        VStack(alignment: .leading, spacing: 11) {
            HStack {
                Text("LIVE MESH TOPOLOGY")
                    .font(.system(size: 10, weight: .bold, design: .monospaced))
                    .tracking(0.8)
                    .foregroundColor(Theme.textMuted)
                Spacer()
                Text("click node to isolate")
                    .font(.system(size: 9.5, design: .monospaced))
                    .foregroundColor(Theme.textMuted)
            }

            LiveMeshTopologyView(store: store)

            if !store.discoveredRuntimes.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 5) {
                        ForEach(store.discoveredRuntimes) { rt in
                            let tint = rt.installed ? Theme.meshEmerald : Theme.textMuted
                            HStack(spacing: 3.5) {
                                Circle()
                                    .fill(tint)
                                    .frame(width: 4.5, height: 4.5)
                                Text(rt.runtime)
                                    .font(.system(size: 9.5, weight: .medium, design: .monospaced))
                                    .foregroundColor(tint)
                            }
                            .padding(.horizontal, 7)
                            .padding(.vertical, 2.5)
                            .background(
                                Capsule()
                                    .fill(tint.opacity(0.12))
                                    .overlay(Capsule().stroke(tint.opacity(0.28), lineWidth: 0.8))
                            )
                            .help(rt.executable_path ?? "\(rt.binary_name) not found on PATH")
                        }
                    }
                }
            }

            // Register New Agent Steering Control
            HStack(spacing: 6) {
                Picker("", selection: $store.newAgentRuntime) {
                    Text("claude-code").tag("claude-code")
                    Text("antigravity").tag("antigravity")
                    Text("codex").tag("codex")
                    Text("gemini").tag("gemini")
                    Text("cursor").tag("cursor")
                }
                .labelsHidden()
                .frame(width: 98)

                TextField("Agent name...", text: $store.newAgentName)
                    .textFieldStyle(.plain)
                    .font(.system(size: 11, design: .monospaced))
                    .foregroundColor(Theme.textPrimary)
                    .onSubmit {
                        Task { await store.registerNewAgent() }
                    }

                Button(action: { Task { await store.registerNewAgent() } }) {
                    Image(systemName: "plus")
                        .font(.system(size: 10, weight: .bold))
                        .foregroundColor(.white)
                        .frame(width: 22, height: 22)
                        .background(Circle().fill(Theme.cluelyIndigo))
                }
                .buttonStyle(.plain)
                .help("Register new agent in live daemon")
            }
            .padding(.horizontal, 9)
            .padding(.vertical, 5)
            .background(
                Capsule()
                    .fill(Color.black.opacity(0.28))
                    .overlay(Capsule().stroke(Theme.specularBorderGradient, lineWidth: 1))
            )

            HStack {
                Text("REGISTERED AGENTS · \(store.agents.count)")
                    .font(.system(size: 10, weight: .bold, design: .monospaced))
                    .tracking(0.8)
                    .foregroundColor(Theme.textMuted)
                Spacer()
                if store.selectedAgentFilter != "all" {
                    Button("Show All") {
                        withAnimation(.spring(response: 0.25, dampingFraction: 0.8)) {
                            store.selectedAgentFilter = "all"
                        }
                    }
                    .buttonStyle(.plain)
                    .font(.system(size: 10, weight: .semibold, design: .monospaced))
                    .foregroundColor(Theme.cluelyCyan)
                }
            }

            ScrollView {
                VStack(spacing: 8) {
                    ForEach(store.agents) { agent in
                        desktopAgentCard(agent)
                    }
                }
            }
        }
        .padding(15)
        .frame(width: 305)
        .background(
            RoundedRectangle(cornerRadius: 20, style: .continuous)
                .fill(Color.white.opacity(0.03))
                .overlay(
                    RoundedRectangle(cornerRadius: 20, style: .continuous)
                        .stroke(Theme.specularBorderGradient, lineWidth: 1)
                )
        )
    }

    @ViewBuilder
    private func desktopAgentCard(_ agent: AgentRecord) -> some View {
        let isSelected = store.selectedAgentFilter == agent.agent_id
        let isBypass = agent.access_mode == "full_access"
        let modeColor = isBypass ? Theme.bypassOrange : Theme.cluelyCyan
        let agentAccent = Theme.agentColor(agent.agent_id)
        let isOnline = agent.status == "online"

        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 9) {
                Button(action: {
                    withAnimation(.spring(response: 0.28, dampingFraction: 0.8)) {
                        store.selectedAgentFilter = isSelected ? "all" : agent.agent_id
                    }
                }) {
                    HStack(spacing: 9) {
                        AgentAvatarBadge(
                            agentId: agent.agent_id,
                            displayName: agent.display_name,
                            size: 28
                        )
                        VStack(alignment: .leading, spacing: 2) {
                            Text(agent.display_name)
                                .font(.system(size: 12, weight: .semibold, design: .monospaced))
                                .foregroundColor(Theme.textPrimary)
                                .lineLimit(1)
                            Text("\(agent.runtime) · hb \(store.formattedTime(agent.last_heartbeat_at ?? ""))")
                                .font(.system(size: 9.5, design: .monospaced))
                                .foregroundColor(Theme.textSecondary)
                        }
                    }
                }
                .buttonStyle(.plain)

                Spacer()

                // Steer agent status: click to toggle online <-> draining
                Button(action: { Task { await store.toggleAgentDrain(agent) } }) {
                    HStack(spacing: 4) {
                        Circle()
                            .fill(isOnline ? Theme.meshEmerald : Theme.bypassOrange)
                            .frame(width: 5.5, height: 5.5)
                        Text(agent.status)
                            .font(.system(size: 9.5, weight: .semibold, design: .monospaced))
                    }
                    .foregroundColor(isOnline ? Theme.meshEmerald : Theme.bypassOrange)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 2.5)
                    .background(
                        Capsule()
                            .fill((isOnline ? Theme.meshEmerald : Theme.bypassOrange).opacity(0.14))
                    )
                }
                .buttonStyle(.plain)
                .help("Click to steer agent status (online ↔ draining)")
            }

            HStack(spacing: 6) {
                // Steer agent access_mode: click to cycle default/auto_edit/plan/full_access
                Button(action: { Task { await store.cycleAgentAccessMode(agent) } }) {
                    HStack(spacing: 3.5) {
                        Image(systemName: isBypass ? "exclamationmark.shield.fill" : "shield.fill")
                            .font(.system(size: 8.5))
                        Text(isBypass ? "Full access" : (agent.access_mode ?? "default"))
                            .font(.system(size: 9.5, weight: .semibold, design: .monospaced))
                    }
                    .foregroundColor(modeColor)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 2.5)
                    .background(Capsule().fill(modeColor.opacity(0.14)))
                }
                .buttonStyle(.plain)
                .help("Click to cycle this agent's permission mode in the daemon")

                Spacer()

                if let activeExec = store.activeExecutions[agent.agent_id] {
                    Button(action: { Task { await store.abortAgentExecution(agent.agent_id) } }) {
                        HStack(spacing: 3) {
                            Image(systemName: "bolt.fill")
                                .font(.system(size: 8.5))
                            Text("Abort PID \(activeExec.pid ?? 0)")
                                .font(.system(size: 9.5, weight: .bold, design: .monospaced))
                        }
                        .foregroundColor(Theme.dangerRed)
                        .padding(.horizontal, 6.5)
                        .padding(.vertical, 2)
                        .background(Capsule().fill(Theme.dangerRed.opacity(0.18)))
                    }
                    .buttonStyle(.plain)
                    .help("Running: \(activeExec.command). Click to abort.")
                }

                Button(action: {
                    store.openAgentInTerminal(agent)
                }) {
                    Text(">_ Term")
                        .font(.system(size: 9.5, weight: .medium, design: .monospaced))
                        .foregroundColor(Theme.cluelyCyan)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(Capsule().fill(Theme.cluelyCyan.opacity(0.14)))
                }
                .buttonStyle(.plain)
                .help("Launch an interactive Terminal.app session for this agent with its current Gitamesh permission mode")

                Button(action: {
                    store.composeTo = agent.agent_id
                }) {
                    Text("@steer")
                        .font(.system(size: 9.5, weight: .medium, design: .monospaced))
                        .foregroundColor(Theme.textSecondary)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(Capsule().fill(Color.white.opacity(0.06)))
                }
                .buttonStyle(.plain)
                .help("Target this agent in the steering message composer")
            }
        }
        .padding(11)
        .background(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .fill(isSelected ? Theme.glassPillActive : Theme.glassSurface)
                .overlay(
                    RoundedRectangle(cornerRadius: 14, style: .continuous)
                        .stroke(
                            isSelected ? Theme.accentBorderGradient(agentAccent) : Theme.specularBorderGradient,
                            lineWidth: isSelected ? 1.4 : 1
                        )
                )
        )
    }

    @ViewBuilder
    private var centerStreamPane: some View {
        let channels: [(String, String)] = [
            ("all", "All (\(store.messages.count))"),
            ("broadcast", "Broadcasts @all"),
            ("direct", "Direct"),
            ("events", "Events (\(store.events.count))")
        ]

        VStack(spacing: 0) {
            HStack(spacing: 8) {
                HStack(spacing: 6) {
                    Image(systemName: "sparkles")
                        .font(.system(size: 10.5))
                        .foregroundColor(Theme.cluelyIndigo)
                    Text("LIVE AGENT TELEMETRY & STEERING STREAM")
                        .font(.system(size: 10, weight: .bold, design: .monospaced))
                        .tracking(0.8)
                        .foregroundColor(Theme.textSecondary)
                }

                Spacer()

                HStack(spacing: 4) {
                    ForEach(channels, id: \.0) { key, label in
                        let active = store.messageChannelFilter == key
                        Button(action: {
                            withAnimation(.spring(response: 0.22, dampingFraction: 0.82)) {
                                store.messageChannelFilter = key
                            }
                        }) {
                            Text(label)
                                .font(.system(size: 10.5, weight: active ? .semibold : .medium, design: .monospaced))
                                .foregroundColor(active ? Theme.textPrimary : Theme.textSecondary)
                                .padding(.horizontal, 10)
                                .padding(.vertical, 4)
                                .background(
                                    Capsule()
                                        .fill(active ? Theme.glassPillActive : Color.clear)
                                        .overlay(
                                            Capsule()
                                                .stroke(
                                                    active ? Theme.specularBorderGradient : Theme.clearBorderGradient,
                                                    lineWidth: 1
                                                )
                                        )
                                )
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(3)
                .background(
                    Capsule()
                        .fill(Color.black.opacity(0.24))
                        .overlay(Capsule().stroke(Theme.borderSubtle, lineWidth: 1))
                )
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
            .overlay(Rectangle().frame(height: 1).foregroundColor(Theme.borderSubtle), alignment: .bottom)

            ScrollView {
                LazyVStack(alignment: .leading, spacing: 10) {
                    ForEach(Array(store.activeExecutions.values), id: \.execution_id) { exec in
                        HStack(spacing: 10) {
                            ProgressView()
                                .controlSize(.small)
                            VStack(alignment: .leading, spacing: 2) {
                                Text("⚡ \(store.displayName(for: exec.agent_id)) is executing live CLI (PID \(exec.pid ?? 0))")
                                    .font(.system(size: 11.5, weight: .semibold, design: .monospaced))
                                    .foregroundColor(Theme.cluelyCyan)
                                Text(exec.command)
                                    .font(.system(size: 10.5, design: .monospaced))
                                    .foregroundColor(Theme.textSecondary)
                                    .lineLimit(1)
                            }
                            Spacer()
                            Button(action: { Task { await store.abortAgentExecution(exec.agent_id) } }) {
                                Text("Abort")
                                    .font(.system(size: 10, weight: .bold, design: .monospaced))
                                    .foregroundColor(Theme.dangerRed)
                                    .padding(.horizontal, 8)
                                    .padding(.vertical, 3)
                                    .background(Capsule().fill(Theme.dangerRed.opacity(0.18)))
                            }
                            .buttonStyle(.plain)
                        }
                        .padding(12)
                        .background(
                            RoundedRectangle(cornerRadius: 14, style: .continuous)
                                .fill(Theme.cluelyIndigo.opacity(0.16))
                                .overlay(
                                    RoundedRectangle(cornerRadius: 14, style: .continuous)
                                        .stroke(Theme.cluelyCyan.opacity(0.45), lineWidth: 1)
                                )
                        )
                    }

                    if store.messageChannelFilter == "events" {
                        if store.events.isEmpty {
                            VStack(spacing: 6) {
                                Text("No coordination events recorded yet")
                                    .font(.system(size: 12, weight: .medium, design: .monospaced))
                                    .foregroundColor(Theme.textSecondary)
                                Text("Task lifecycle, lock, and agent transitions will appear here in real time.")
                                    .font(.system(size: 11, design: .monospaced))
                                    .foregroundColor(Theme.textMuted)
                            }
                            .padding(.vertical, 40)
                            .frame(maxWidth: .infinity)
                        } else {
                            ForEach(store.events.reversed()) { ev in
                                HStack(spacing: 10) {
                                    Text("#\(ev.cursor)")
                                        .font(.system(size: 10, weight: .bold, design: .monospaced))
                                        .foregroundColor(Theme.cluelyCyan)
                                        .padding(.horizontal, 6)
                                        .padding(.vertical, 2)
                                        .background(Capsule().fill(Theme.cluelyCyan.opacity(0.14)))

                                    Text(ev.event_type)
                                        .font(.system(size: 11.5, weight: .semibold, design: .monospaced))
                                        .foregroundColor(Theme.textPrimary)

                                    Text(ev.entitySummary)
                                        .font(.system(size: 11, design: .monospaced))
                                        .foregroundColor(Theme.textSecondary)

                                    if let repo = ev.repository_id {
                                        Text(repo)
                                            .font(.system(size: 9.5, design: .monospaced))
                                            .foregroundColor(Theme.cluelyIndigo)
                                            .padding(.horizontal, 6)
                                            .padding(.vertical, 2)
                                            .background(Capsule().fill(Theme.cluelyIndigo.opacity(0.14)))
                                    }

                                    Spacer()

                                    Text(store.formattedTime(ev.occurred_at))
                                        .font(.system(size: 10, design: .monospaced))
                                        .foregroundColor(Theme.textMuted)
                                }
                                .padding(.horizontal, 12)
                                .padding(.vertical, 9)
                                .background(
                                    RoundedRectangle(cornerRadius: 11, style: .continuous)
                                        .fill(Theme.glassSurface)
                                        .overlay(
                                            RoundedRectangle(cornerRadius: 11, style: .continuous)
                                                .stroke(Theme.specularBorderGradient, lineWidth: 1)
                                        )
                                )
                            }
                        }
                    } else if filteredMessages.isEmpty {
                        VStack(spacing: 6) {
                            Text("No messages matching current filter")
                                .font(.system(size: 12, weight: .medium, design: .monospaced))
                                .foregroundColor(Theme.textSecondary)
                            Text("Use the composer below to dispatch instructions to @all or a specific agent.")
                                .font(.system(size: 11, design: .monospaced))
                                .foregroundColor(Theme.textMuted)
                        }
                        .padding(.vertical, 40)
                        .frame(maxWidth: .infinity)
                    } else {
                        ForEach(filteredMessages) { msg in
                            ModernMessageCard(msg: msg, store: store, compact: false)
                        }
                    }
                }
                .padding(16)
            }

            centerComposerDock
        }
        .frame(minWidth: 450)
        .background(
            RoundedRectangle(cornerRadius: 20, style: .continuous)
                .fill(Color.white.opacity(0.03))
                .overlay(
                    RoundedRectangle(cornerRadius: 20, style: .continuous)
                        .stroke(Theme.specularBorderGradient, lineWidth: 1)
                )
        )
    }

    @ViewBuilder
    private var centerComposerDock: some View {
        VStack(spacing: 10) {
            HStack(spacing: 8) {
                Picker("From", selection: $store.composeFrom) {
                    ForEach(store.agents) { a in
                        Text("from: \(a.display_name)").tag(a.agent_id)
                    }
                }
                .frame(width: 200)

                Image(systemName: "arrow.right")
                    .font(.system(size: 9.5, weight: .bold))
                    .foregroundColor(Theme.textMuted)

                Picker("To", selection: $store.composeTo) {
                    Text("to: @all (broadcast)").tag("all")
                    ForEach(store.agents) { a in
                        Text("to: \(a.display_name)").tag(a.agent_id)
                    }
                }
                .frame(width: 190)

                HStack(spacing: 8) {
                    Image(systemName: "sparkles")
                        .font(.system(size: 11))
                        .foregroundColor(Theme.cluelyIndigo)

                    TextField("Steer agents or broadcast instruction...", text: $store.composeBody)
                        .textFieldStyle(.plain)
                        .font(.system(size: 12.5))
                        .foregroundColor(Theme.textPrimary)
                        .onSubmit {
                            Task { await store.sendMessage() }
                        }

                    Button(action: { Task { await store.sendMessage() } }) {
                        HStack(spacing: 5) {
                            Text("Send")
                                .font(.system(size: 11.5, weight: .semibold))
                            Text("↵")
                                .font(.system(size: 10, design: .monospaced))
                                .opacity(0.85)
                        }
                        .foregroundColor(.white)
                        .padding(.horizontal, 13)
                        .padding(.vertical, 6)
                        .background(
                            Capsule()
                                .fill(
                                    LinearGradient(
                                        colors: [Theme.cluelyIndigo, Theme.cluelyViolet],
                                        startPoint: .topLeading,
                                        endPoint: .bottomTrailing
                                    )
                                )
                                .overlay(Capsule().stroke(Color.white.opacity(0.28), lineWidth: 0.8))
                        )
                    }
                    .buttonStyle(.plain)
                }
                .padding(.leading, 12)
                .padding(.trailing, 5)
                .padding(.vertical, 5)
                .background(
                    Capsule()
                        .fill(Color.black.opacity(0.28))
                        .overlay(Capsule().stroke(Theme.specularBorderGradient, lineWidth: 1))
                )
            }

            FullAccessBannerView(store: store)
        }
        .padding(14)
        .background(Color.white.opacity(0.025))
        .overlay(Rectangle().frame(height: 1).foregroundColor(Theme.borderSubtle), alignment: .top)
    }

    @ViewBuilder
    private var rightCoordinationPane: some View {
        let workflowIds = Array(Set(store.tasks.map { $0.workflow_id ?? "wf_default" })).sorted()
        let filteredTasks = store.selectedWorkflowFilter == "all"
            ? store.tasks
            : store.tasks.filter { ($0.workflow_id ?? "wf_default") == store.selectedWorkflowFilter }

        VStack(alignment: .leading, spacing: 11) {
            HStack {
                Text("TASK QUEUE & STEERING · \(filteredTasks.count)")
                    .font(.system(size: 10, weight: .bold, design: .monospaced))
                    .tracking(0.8)
                    .foregroundColor(Theme.textMuted)

                Spacer()

                Button(action: { Task { await store.retryFailedTasks() } }) {
                    Text("↻ Retry Failed")
                        .font(.system(size: 9.5, weight: .semibold, design: .monospaced))
                        .foregroundColor(Theme.bypassOrange)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 2.5)
                        .background(Capsule().fill(Theme.bypassOrange.opacity(0.16)))
                }
                .buttonStyle(.plain)
                .help("Bulk requeue failed tasks in current workflow")

                Button(action: { Task { await store.autoAssignTasks() } }) {
                    Text("⚡ Auto-Assign")
                        .font(.system(size: 9.5, weight: .semibold, design: .monospaced))
                        .foregroundColor(Theme.cluelyCyan)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 2.5)
                        .background(Capsule().fill(Theme.cluelyCyan.opacity(0.16)))
                }
                .buttonStyle(.plain)
                .help("Route ready tasks across online agents by capability & load")
            }

            HStack(spacing: 6) {
                Image(systemName: "magnifyingglass")
                    .font(.system(size: 10))
                    .foregroundColor(Theme.textMuted)
                TextField("Search tasks, notes, messages, traces...", text: $store.meshSearchQuery)
                    .textFieldStyle(.plain)
                    .font(.system(size: 10.5, design: .monospaced))
                    .foregroundColor(Theme.textPrimary)
                    .onSubmit {
                        Task { await store.runMeshSearch() }
                    }
                if !store.remoteSearchHits.isEmpty || !store.meshSearchQuery.isEmpty {
                    Button("Clear") {
                        store.meshSearchQuery = ""
                        store.remoteSearchHits = []
                    }
                    .buttonStyle(.plain)
                    .font(.system(size: 9.5, design: .monospaced))
                    .foregroundColor(Theme.textMuted)
                }
            }
            .padding(.horizontal, 9)
            .padding(.vertical, 5)
            .background(
                Capsule()
                    .fill(Color.black.opacity(0.26))
                    .overlay(Capsule().stroke(Theme.specularBorderGradient, lineWidth: 1))
            )

            if !store.remoteSearchHits.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(store.remoteSearchHits.prefix(5)) { hit in
                        HStack(spacing: 6) {
                            Text(hit.entity_type.uppercased())
                                .font(.system(size: 8.5, weight: .bold, design: .monospaced))
                                .foregroundColor(Theme.cluelyCyan)
                            Text(hit.title)
                                .font(.system(size: 10, weight: .semibold))
                                .foregroundColor(Theme.textPrimary)
                                .lineLimit(1)
                            Spacer()
                            Text(String(format: "%.1f", hit.score))
                                .font(.system(size: 9, design: .monospaced))
                                .foregroundColor(Theme.textMuted)
                        }
                    }
                }
                .padding(8)
                .background(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .fill(Color.black.opacity(0.28))
                )
            }

            if workflowIds.count > 0 {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 4) {
                        Button(action: { store.selectedWorkflowFilter = "all" }) {
                            Text("All (\(store.tasks.count))")
                                .font(.system(size: 9.5, weight: .semibold, design: .monospaced))
                                .foregroundColor(store.selectedWorkflowFilter == "all" ? Theme.textPrimary : Theme.textSecondary)
                                .padding(.horizontal, 7)
                                .padding(.vertical, 3)
                                .background(
                                    Capsule().fill(store.selectedWorkflowFilter == "all" ? Theme.cluelyIndigo.opacity(0.28) : Color.white.opacity(0.05))
                                )
                        }
                        .buttonStyle(.plain)

                        ForEach(workflowIds, id: \.self) { wfId in
                            let count = store.tasks.filter { ($0.workflow_id ?? "wf_default") == wfId }.count
                            let active = store.selectedWorkflowFilter == wfId
                            Button(action: { store.selectedWorkflowFilter = active ? "all" : wfId }) {
                                Text("\(wfId) (\(count))")
                                    .font(.system(size: 9.5, weight: .semibold, design: .monospaced))
                                    .foregroundColor(active ? Theme.cluelyCyan : Theme.textSecondary)
                                    .padding(.horizontal, 7)
                                    .padding(.vertical, 3)
                                    .background(
                                        Capsule().fill(active ? Theme.cluelyCyan.opacity(0.22) : Color.white.opacity(0.05))
                                    )
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
            }

            // Create New Task Bar
            HStack(spacing: 6) {
                TextField("New task title...", text: $store.newTaskTitle)
                    .textFieldStyle(.plain)
                    .font(.system(size: 11, design: .monospaced))
                    .foregroundColor(Theme.textPrimary)
                    .onSubmit {
                        Task { await store.createTask() }
                    }

                Button(action: { Task { await store.createTask() } }) {
                    Image(systemName: "plus")
                        .font(.system(size: 10, weight: .bold))
                        .foregroundColor(.white)
                        .frame(width: 22, height: 22)
                        .background(Circle().fill(Theme.cluelyIndigo))
                }
                .buttonStyle(.plain)
                .help("Create a real task in the daemon")
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 5)
            .background(
                Capsule()
                    .fill(Color.black.opacity(0.28))
                    .overlay(Capsule().stroke(Theme.specularBorderGradient, lineWidth: 1))
            )

            ScrollView {
                VStack(alignment: .leading, spacing: 10) {
                    ForEach(filteredTasks) { task in
                        popoverTaskCard(task)
                    }

                    Divider()
                        .background(Theme.borderSubtle)
                        .padding(.vertical, 4)

                    Text("ADVISORY PATH LOCKS · \(store.locks.count)")
                        .font(.system(size: 10, weight: .bold, design: .monospaced))
                        .tracking(0.8)
                        .foregroundColor(Theme.textMuted)

                    ForEach(store.locks) { lock in
                        popoverLockCard(lock)
                    }

                    Divider()
                        .background(Theme.borderSubtle)
                        .padding(.vertical, 4)

                    if let summary = store.analyticsSummary {
                        let p50 = summary.ack_latency?.median_ms.map { "\(Int($0.rounded()))ms" } ?? "—"
                        let loops = store.analyticsPatterns?.temporal_handoff_loops?.loops.count ?? 0
                        Text("GRAPH ANALYTICS · SCHEMA v\(store.schemaStatus?.applied_version ?? 6)")
                            .font(.system(size: 10, weight: .bold, design: .monospaced))
                            .tracking(0.8)
                            .foregroundColor(Theme.textMuted)

                        VStack(alignment: .leading, spacing: 5) {
                            HStack {
                                Text("Ack p50: \(p50)")
                                Spacer()
                                Text("Loops: \(loops)")
                            }
                            .font(.system(size: 10, design: .monospaced))
                            .foregroundColor(Theme.textSecondary)

                            if let hubs = store.analyticsPatterns?.bottlenecks?.agents.prefix(2), !hubs.isEmpty {
                                ForEach(Array(hubs)) { hub in
                                    HStack {
                                        Text(store.displayName(for: hub.agent_id))
                                            .lineLimit(1)
                                        Spacer()
                                        Text("bc=\(String(format: "%.2f", hub.betweenness_centrality))")
                                            .foregroundColor(hub.is_empirical_bottleneck ? Theme.bypassOrange : Theme.cluelyCyan)
                                    }
                                    .font(.system(size: 9.5, design: .monospaced))
                                    .foregroundColor(Theme.textPrimary)
                                }
                            }
                        }
                        .padding(9)
                        .background(
                            RoundedRectangle(cornerRadius: 12, style: .continuous)
                                .fill(Theme.glassSurface)
                                .overlay(
                                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                                        .stroke(Theme.specularBorderGradient, lineWidth: 1)
                                )
                        )

                        Divider()
                            .background(Theme.borderSubtle)
                            .padding(.vertical, 4)
                    }

                    Text("CATALYST TRACES & EVALS · \(store.traces.count)")
                        .font(.system(size: 10, weight: .bold, design: .monospaced))
                        .tracking(0.8)
                        .foregroundColor(Theme.textMuted)

                    ForEach(store.traces.prefix(8)) { tr in
                        let tint = tr.status == "completed" ? Theme.meshEmerald : (tr.status == "failed" ? Theme.dangerRed : Theme.cluelyCyan)
                        VStack(alignment: .leading, spacing: 4) {
                            HStack {
                                Text(tr.status.uppercased())
                                    .font(.system(size: 8.5, weight: .bold, design: .monospaced))
                                    .foregroundColor(tint)
                                    .padding(.horizontal, 5.5)
                                    .padding(.vertical, 1.5)
                                    .background(Capsule().fill(tint.opacity(0.15)))
                                Spacer()
                                if let ms = tr.duration_ms {
                                    Text("\(Int(ms))ms")
                                        .font(.system(size: 9.5, design: .monospaced))
                                        .foregroundColor(Theme.textMuted)
                                }
                            }
                            Text(tr.name)
                                .font(.system(size: 11, weight: .medium))
                                .foregroundColor(Theme.textPrimary)
                                .lineLimit(1)
                        }
                        .padding(9)
                        .background(
                            RoundedRectangle(cornerRadius: 12, style: .continuous)
                                .fill(Theme.glassSurface)
                                .overlay(
                                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                                        .stroke(Theme.specularBorderGradient, lineWidth: 1)
                                )
                        )
                    }
                }
            }
        }
        .padding(15)
        .frame(width: 295)
        .background(
            RoundedRectangle(cornerRadius: 20, style: .continuous)
                .fill(Color.white.opacity(0.03))
                .overlay(
                    RoundedRectangle(cornerRadius: 20, style: .continuous)
                        .stroke(Theme.specularBorderGradient, lineWidth: 1)
                )
        )
    }

    @ViewBuilder
    private func popoverTaskCard(_ task: TaskRecord) -> some View {
        let isRunning = task.status == "running"
        let isTerminal = task.status == "completed" || task.status == "cancelled" || task.status == "dead_letter"
        let statusColor = task.status == "awaiting_approval"
            ? Theme.bypassOrange
            : (isRunning ? Theme.cluelyCyan : (task.status == "completed" ? Theme.meshEmerald : Theme.cluelyIndigo))

        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(task.status.uppercased())
                    .font(.system(size: 9, weight: .bold, design: .monospaced))
                    .foregroundColor(statusColor)
                    .padding(.horizontal, 6.5)
                    .padding(.vertical, 2)
                    .background(Capsule().fill(statusColor.opacity(0.15)))

                Spacer()

                HStack(spacing: 4) {
                    Button(action: { Task { await store.adjustTaskPriority(task, delta: 1) } }) {
                        Text("+")
                            .font(.system(size: 10, weight: .bold, design: .monospaced))
                            .foregroundColor(Theme.textSecondary)
                    }
                    .buttonStyle(.plain)

                    KeycapBadge(keys: "P\(Int(task.priority))")

                    Button(action: { Task { await store.adjustTaskPriority(task, delta: -1) } }) {
                        Text("−")
                            .font(.system(size: 10, weight: .bold, design: .monospaced))
                            .foregroundColor(Theme.textSecondary)
                    }
                    .buttonStyle(.plain)
                }
            }

            Text(task.title)
                .font(.system(size: 12, weight: .medium))
                .foregroundColor(Theme.textPrimary)
                .fixedSize(horizontal: false, vertical: true)

            HStack(spacing: 6) {
                Image(systemName: "person.crop.circle")
                    .font(.system(size: 9.5))
                    .foregroundColor(Theme.cluelyIndigo)
                Text(task.owner?.display_name ?? "unclaimed")
                    .font(.system(size: 10, design: .monospaced))
                    .foregroundColor(Theme.textSecondary)
                    .lineLimit(1)

                Spacer()

                if !isTerminal {
                    if task.status == "awaiting_approval" {
                        Button(action: { Task { await store.approveTask(task) } }) {
                            Text("✓ Approve")
                                .font(.system(size: 9.5, weight: .semibold, design: .monospaced))
                                .foregroundColor(Theme.meshEmerald)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 2)
                                .background(Capsule().fill(Theme.meshEmerald.opacity(0.18)))
                        }
                        .buttonStyle(.plain)

                        Button(action: { Task { await store.rejectTaskApproval(task) } }) {
                            Text("↩ Rework")
                                .font(.system(size: 9.5, weight: .semibold, design: .monospaced))
                                .foregroundColor(Theme.bypassOrange)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 2)
                                .background(Capsule().fill(Theme.bypassOrange.opacity(0.18)))
                        }
                        .buttonStyle(.plain)
                    } else {
                        Button(action: { Task { await store.runTask(task) } }) {
                            Text("▶ Run")
                                .font(.system(size: 9.5, weight: .semibold, design: .monospaced))
                                .foregroundColor(Theme.meshEmerald)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 2)
                                .background(Capsule().fill(Theme.meshEmerald.opacity(0.16)))
                        }
                        .buttonStyle(.plain)
                        .help("Claim and execute this task on a live agent CLI")

                        if task.owner == nil {
                            Button(action: { Task { await store.claimTask(task) } }) {
                                Text("Claim")
                                    .font(.system(size: 9.5, weight: .semibold, design: .monospaced))
                                    .foregroundColor(Theme.cluelyCyan)
                                    .padding(.horizontal, 6)
                                    .padding(.vertical, 2)
                                    .background(Capsule().fill(Theme.cluelyCyan.opacity(0.15)))
                            }
                            .buttonStyle(.plain)
                        }
                    }

                    Button(action: { Task { await store.cancelTask(task) } }) {
                        Text("Cancel")
                            .font(.system(size: 9.5, weight: .semibold, design: .monospaced))
                            .foregroundColor(Theme.dangerRed)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(Capsule().fill(Theme.dangerRed.opacity(0.14)))
                    }
                    .buttonStyle(.plain)
                } else if task.status == "failed" || task.status == "cancelled" || task.status == "dead_letter" {
                    Button(action: { Task { await store.requeueTask(task) } }) {
                        Text("↻ Requeue")
                            .font(.system(size: 9.5, weight: .semibold, design: .monospaced))
                            .foregroundColor(Theme.bypassOrange)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(Capsule().fill(Theme.bypassOrange.opacity(0.18)))
                    }
                    .buttonStyle(.plain)
                }
            }
        }
        .padding(11)
        .background(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .fill(Theme.glassSurface)
                .overlay(
                    RoundedRectangle(cornerRadius: 14, style: .continuous)
                        .stroke(Theme.specularBorderGradient, lineWidth: 1)
                )
        )
    }

    @ViewBuilder
    private func popoverLockCard(_ lock: LockRecord) -> some View {
        VStack(alignment: .leading, spacing: 7) {
            HStack {
                Image(systemName: "lock.shield.fill")
                    .font(.system(size: 11))
                    .foregroundColor(Theme.bypassOrange)
                Text(store.displayName(for: lock.agent_id))
                    .font(.system(size: 11, weight: .semibold, design: .monospaced))
                    .foregroundColor(Theme.textPrimary)
                    .lineLimit(1)
                Spacer()
                Button(action: { Task { await store.releaseLock(lock) } }) {
                    Text("Release")
                        .font(.system(size: 9.5, weight: .semibold, design: .monospaced))
                        .foregroundColor(Theme.dangerRed)
                        .padding(.horizontal, 6.5)
                        .padding(.vertical, 2)
                        .background(Capsule().fill(Theme.dangerRed.opacity(0.15)))
                }
                .buttonStyle(.plain)
                .help("Release this advisory path lock in the daemon")
            }

            ForEach(lock.paths, id: \.self) { pathGlob in
                Text(pathGlob)
                    .font(.system(size: 10, design: .monospaced))
                    .foregroundColor(Theme.cluelyCyan)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(
                        RoundedRectangle(cornerRadius: 7, style: .continuous)
                            .fill(Color.black.opacity(0.32))
                            .overlay(
                                RoundedRectangle(cornerRadius: 7, style: .continuous)
                                    .stroke(Color.white.opacity(0.06), lineWidth: 0.8)
                            )
                    )
            }
        }
        .padding(11)
        .background(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .fill(Theme.glassSurface)
                .overlay(
                    RoundedRectangle(cornerRadius: 14, style: .continuous)
                        .stroke(Theme.specularBorderGradient, lineWidth: 1)
                )
        )
    }
}

// MARK: - App Delegate & Main Scene

final class AppDelegate: NSObject, NSApplicationDelegate {
    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApplication.shared.setActivationPolicy(.regular)
        NSApplication.shared.appearance = NSAppearance(named: .darkAqua)
        NSApplication.shared.activate(ignoringOtherApps: true)
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        return false
    }
}

@main
struct GitameshMenuBarApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @StateObject private var store = MonitorStore()

    var body: some Scene {
        Window("Gitamesh Agent Monitor", id: "desktop-dashboard") {
            DesktopDashboardView(store: store)
        }
        .windowStyle(.hiddenTitleBar)
        .defaultSize(width: 1150, height: 740)

        MenuBarExtra {
            MenuBarPopoverView(store: store)
        } label: {
            HStack(spacing: 4) {
                Image(systemName: store.accessMode.isBypass ? "exclamationmark.shield.fill" : "point.3.connected.trianglepath.dotted")
                Text("\(store.agents.count)·\(store.messages.count)")
                    .font(.system(size: 11, design: .monospaced))
            }
        }
        .menuBarExtraStyle(.window)
    }
}
