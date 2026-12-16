import type { Agent, Task } from "@gitamesh/protocol";

let counter = 0;
function nextId(prefix: string): string {
  counter += 1;
  return `${prefix}_${counter}`;
}

export function buildTask(overrides: Partial<Task> = {}): Task {
  const id = overrides.task_id ?? nextId("task");
  const now = new Date().toISOString();
  return {
    task_id: id,
    workflow_id: overrides.workflow_id ?? nextId("workflow"),
    repository_id: overrides.repository_id ?? "repo_1",
    parent_task_id: overrides.parent_task_id ?? null,
    title: overrides.title ?? `Task ${id}`,
    description: overrides.description ?? "",
    status: overrides.status ?? "pending",
    priority: overrides.priority ?? 0,
    required_capabilities: overrides.required_capabilities ?? [],
    dependencies: overrides.dependencies ?? [],
    join_policy: overrides.join_policy ?? "all",
    ...(overrides.quorum_count !== undefined ? { quorum_count: overrides.quorum_count } : {}),
    base_sha: overrides.base_sha ?? null,
    branch: overrides.branch ?? null,
    idempotency_key: overrides.idempotency_key ?? null,
    deadline_at: overrides.deadline_at ?? null,
    created_at: overrides.created_at ?? now,
    updated_at: overrides.updated_at ?? now,
  };
}

export function buildAgent(overrides: Partial<Agent> = {}): Agent {
  const id = overrides.agent_id ?? nextId("agent");
  return {
    agent_id: id,
    namespace_id: overrides.namespace_id ?? "default",
    display_name: overrides.display_name ?? `Agent ${id}`,
    runtime: overrides.runtime ?? "custom",
    version: overrides.version ?? "0.1.0",
    capabilities: overrides.capabilities ?? [],
    status: overrides.status ?? "online",
    last_heartbeat_at: overrides.last_heartbeat_at ?? null,
    metadata: overrides.metadata ?? {},
  };
}
