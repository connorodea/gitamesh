import {
  GitameshError,
  taskNotFound,
  type JoinPolicy,
  type Task,
  type Workflow,
} from "@gitamesh/protocol";
import { dependencyState } from "./dependencies.js";
import { SETTLED_TASK_STATES } from "./orchestration.js";
import type { StorageAdapter } from "./storage-adapter.js";

const PROBLEM_BASE = "https://gitamesh.dev/problems";

export function invalidWorkflowBlueprint(
  detail: string,
  extensions?: Record<string, unknown>,
): GitameshError {
  return new GitameshError({
    type: `${PROBLEM_BASE}/invalid-workflow-blueprint`,
    title: "Invalid workflow blueprint",
    status: 422,
    detail,
    extensions,
  });
}

export interface WorkflowBlueprintStep {
  key: string;
  title: string;
  description?: string;
  priority?: number;
  required_capabilities?: string[];
  depends_on_keys?: string[];
  join_policy?: JoinPolicy;
  quorum_count?: number | null;
  branch?: string | null;
  base_sha?: string | null;
  deadline_offset_ms?: number | null;
}

export interface InstantiateWorkflowBlueprintInput {
  workflowId?: string;
  repositoryId: string;
  namespaceId?: string;
  name: string;
  version?: string;
  correlationId?: string | null;
  steps: WorkflowBlueprintStep[];
  idempotencyKey?: string;
}

export interface InstantiateWorkflowBlueprintResult {
  workflow: Workflow;
  tasks: Task[];
  step_task_ids: Record<string, string>;
  topological_order: string[];
  replayed: boolean;
}

/**
 * Validates step keys, dependency references, quorum counts, and DAG acyclicity
 * via Kahn's algorithm, returning the steps in a deterministic topological order.
 */
export function validateAndOrderBlueprintSteps(
  steps: WorkflowBlueprintStep[],
): WorkflowBlueprintStep[] {
  if (!Array.isArray(steps) || steps.length === 0) {
    throw invalidWorkflowBlueprint("Workflow blueprint must contain at least 1 step.");
  }
  if (steps.length > 200) {
    throw invalidWorkflowBlueprint(
      `Workflow blueprint exceeds maximum of 200 steps (got ${steps.length}).`,
    );
  }

  const byKey = new Map<string, WorkflowBlueprintStep>();
  for (const step of steps) {
    const key = step.key.trim();
    if (!key) {
      throw invalidWorkflowBlueprint("Every blueprint step must have a non-empty key.");
    }
    if (!step.title || !step.title.trim()) {
      throw invalidWorkflowBlueprint(`Blueprint step "${key}" must have a non-empty title.`);
    }
    if (byKey.has(key)) {
      throw invalidWorkflowBlueprint(`Duplicate blueprint step key "${key}".`, {
        duplicate_key: key,
      });
    }
    byKey.set(key, { ...step, key });
  }

  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const key of byKey.keys()) {
    inDegree.set(key, 0);
    dependents.set(key, []);
  }

  for (const [key, step] of byKey.entries()) {
    const rawDeps = step.depends_on_keys ?? [];
    const dedupedDeps = [...new Set(rawDeps)];
    for (const depKey of dedupedDeps) {
      if (depKey === key) {
        throw invalidWorkflowBlueprint(`Step "${key}" cannot depend on itself.`, {
          step_key: key,
        });
      }
      if (!byKey.has(depKey)) {
        throw invalidWorkflowBlueprint(
          `Step "${key}" depends on unknown step key "${depKey}".`,
          { step_key: key, unknown_dependency_key: depKey },
        );
      }
      inDegree.set(key, (inDegree.get(key) ?? 0) + 1);
      dependents.get(depKey)!.push(key);
    }

    const joinPolicy = step.join_policy ?? "all";
    if (joinPolicy === "quorum") {
      const qc = step.quorum_count;
      if (
        typeof qc !== "number" ||
        !Number.isInteger(qc) ||
        qc < 1 ||
        qc > dedupedDeps.length
      ) {
        throw invalidWorkflowBlueprint(
          `Step "${key}" uses join_policy="quorum" and must specify an integer quorum_count between 1 and ${dedupedDeps.length}.`,
          { step_key: key, quorum_count: qc ?? null, dependency_count: dedupedDeps.length },
        );
      }
    } else if (step.quorum_count !== undefined && step.quorum_count !== null) {
      throw invalidWorkflowBlueprint(
        `Step "${key}" specifies quorum_count=${step.quorum_count} with join_policy="${joinPolicy}" (quorum_count is only valid for join_policy="quorum").`,
        { step_key: key, join_policy: joinPolicy },
      );
    }
  }

  // Kahn's topological sort (preserving input declaration order among ready roots)
  const queue: string[] = [];
  for (const step of steps) {
    const k = step.key.trim();
    if ((inDegree.get(k) ?? 0) === 0) {
      queue.push(k);
    }
  }

  const orderedKeys: string[] = [];
  let head = 0;
  while (head < queue.length) {
    const current = queue[head++]!;
    orderedKeys.push(current);
    for (const childKey of dependents.get(current) ?? []) {
      const nextDeg = (inDegree.get(childKey) ?? 0) - 1;
      inDegree.set(childKey, nextDeg);
      if (nextDeg === 0) {
        queue.push(childKey);
      }
    }
  }

  if (orderedKeys.length !== byKey.size) {
    const cycleKeys = [...inDegree.entries()]
      .filter(([, deg]) => deg > 0)
      .map(([k]) => k);
    throw invalidWorkflowBlueprint(
      `Workflow blueprint contains a dependency cycle involving steps: ${cycleKeys.join(", ")}.`,
      { cycle_keys: cycleKeys },
    );
  }

  return orderedKeys.map((k) => byKey.get(k)!);
}

/**
 * Atomically instantiates a declarative multi-step DAG workflow blueprint into
 * a durable `Workflow` record and topologically wired `Task` records.
 */
export function instantiateWorkflowBlueprint(
  storage: StorageAdapter,
  input: InstantiateWorkflowBlueprintInput,
): InstantiateWorkflowBlueprintResult {
  const orderedSteps = validateAndOrderBlueprintSteps(input.steps);

  return storage.transaction(() => {
    if (input.idempotencyKey) {
      const cached =
        storage.lookupIdempotentResult<
          Omit<InstantiateWorkflowBlueprintResult, "replayed">
        >(`workflowBlueprint:${input.idempotencyKey}`);
      if (cached) {
        return { ...cached, replayed: true };
      }
    }

    const nowIso = storage.now();
    const nowMs = Date.parse(nowIso);
    const repo = storage.getRepository(input.repositoryId);
    const namespaceId = repo?.namespace_id ?? input.namespaceId ?? "default";

    const workflow: Workflow = {
      workflow_id: input.workflowId ?? storage.generateId("wf"),
      repository_id: input.repositoryId,
      name: input.name,
      version: input.version ?? "1.0.0",
      status: "active",
      correlation_id: input.correlationId ?? null,
      created_at: nowIso,
      completed_at: null,
    };
    storage.saveWorkflow(workflow);
    storage.appendEvent({
      schema_version: 1,
      event_type: "workflow.created",
      occurred_at: nowIso,
      namespace_id: namespaceId,
      repository_id: workflow.repository_id,
      workflow_id: workflow.workflow_id,
      task_id: null,
      attempt_id: null,
      agent_id: null,
      workspace_session_id: null,
      correlation_id: workflow.correlation_id,
      causation_id: null,
      idempotency_key: input.idempotencyKey ?? null,
      payload: {
        name: workflow.name,
        version: workflow.version,
        status: workflow.status,
        blueprint_step_count: orderedSteps.length,
      },
      metadata: {},
    });

    const stepTaskIds: Record<string, string> = {};
    const createdTasksByKey = new Map<string, Task>();

    for (const step of orderedSteps) {
      const taskId = storage.generateId("task");
      stepTaskIds[step.key] = taskId;

      const dedupedDepKeys = [...new Set(step.depends_on_keys ?? [])];
      const depTaskIds = dedupedDepKeys.map((dk) => stepTaskIds[dk]!);
      const joinPolicy = step.join_policy ?? "all";
      const deadlineAt =
        typeof step.deadline_offset_ms === "number" && step.deadline_offset_ms > 0
          ? new Date(nowMs + step.deadline_offset_ms).toISOString()
          : null;

      const task: Task = {
        task_id: taskId,
        workflow_id: workflow.workflow_id,
        repository_id: workflow.repository_id,
        parent_task_id: null,
        title: step.title.trim(),
        description: step.description ?? "",
        status: depTaskIds.length === 0 ? "queued" : "blocked",
        priority: step.priority ?? 0,
        required_capabilities: step.required_capabilities ?? [],
        dependencies: depTaskIds,
        join_policy: joinPolicy,
        ...(joinPolicy === "quorum" ? { quorum_count: step.quorum_count ?? null } : {}),
        base_sha: step.base_sha ?? null,
        branch: step.branch ?? null,
        idempotency_key: null,
        deadline_at: deadlineAt,
        created_at: nowIso,
        updated_at: nowIso,
      };

      storage.saveTask(task);
      createdTasksByKey.set(step.key, task);

      storage.appendEvent({
        schema_version: 1,
        event_type: "task.created",
        occurred_at: nowIso,
        namespace_id: namespaceId,
        repository_id: task.repository_id,
        workflow_id: task.workflow_id,
        task_id: task.task_id,
        attempt_id: null,
        agent_id: null,
        workspace_session_id: null,
        correlation_id: workflow.correlation_id,
        causation_id: null,
        idempotency_key: null,
        payload: {
          title: task.title,
          status: task.status,
          priority: task.priority,
          blueprint_key: step.key,
          dependencies: task.dependencies,
          join_policy: task.join_policy,
        },
        metadata: {},
      });
    }

    // Return tasks in topological order
    const tasks = orderedSteps.map((s) => createdTasksByKey.get(s.key)!);
    const coreResult = {
      workflow,
      tasks,
      step_task_ids: stepTaskIds,
      topological_order: orderedSteps.map((s) => s.key),
    };

    if (input.idempotencyKey) {
      storage.recordIdempotentResult(
        `workflowBlueprint:${input.idempotencyKey}`,
        coreResult,
      );
    }

    return {
      ...coreResult,
      replayed: false,
    };
  });
}

export interface WorkflowDagNode {
  task_id: string;
  title: string;
  status: Task["status"];
  priority: number;
  depth: number;
  dependencies: string[];
  dependents: string[];
  join_policy: JoinPolicy;
  quorum_count: number | null;
  ready: boolean;
  waiting_on_ids: string[];
  owner_agent_id: string | null;
  overdue: boolean;
}

export interface WorkflowBottleneckNode {
  task_id: string;
  title: string;
  status: Task["status"];
  transitive_dependents_count: number;
  priority: number;
}

export interface WorkflowDagAnalysis {
  workflow: Workflow;
  analyzed_at: string;
  all_settled: boolean;
  completion_percent: number;
  max_depth: number;
  counts: {
    total: number;
    ready: number;
    blocked: number;
    running: number;
    awaiting_approval: number;
    completed: number;
    failed: number;
    cancelled: number;
    dead_letter: number;
    overdue: number;
  };
  levels: Array<{ depth: number; task_ids: string[] }>;
  remaining_critical_path: string[];
  bottleneck_tasks: WorkflowBottleneckNode[];
  nodes: WorkflowDagNode[];
}

export function analyzeWorkflowDag(
  storage: StorageAdapter,
  workflowId: string,
): WorkflowDagAnalysis {
  const storedWf = storage.getWorkflow(workflowId);
  const tasks = storage
    .listTasks()
    .filter((t) => t.workflow_id === workflowId)
    .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.task_id.localeCompare(b.task_id));

  if (!storedWf && tasks.length === 0) {
    throw new GitameshError({
      type: `${PROBLEM_BASE}/workflow-not-found`,
      title: "Workflow not found",
      status: 404,
      detail: `No workflow exists with id ${workflowId}.`,
      extensions: { workflow_id: workflowId },
    });
  }

  const nowIso = storage.now();
  const nowMs = Date.parse(nowIso);
  const workflow: Workflow =
    storedWf ?? {
      workflow_id: workflowId,
      repository_id: tasks[0]!.repository_id,
      name: workflowId,
      version: "1.0.0",
      status: "active",
      correlation_id: null,
      created_at: tasks[0]!.created_at,
      completed_at: null,
    };

  const taskById = new Map(tasks.map((t) => [t.task_id, t]));
  const dependentsById = new Map<string, string[]>();
  for (const t of tasks) dependentsById.set(t.task_id, []);
  for (const t of tasks) {
    for (const depId of t.dependencies) {
      if (dependentsById.has(depId)) {
        dependentsById.get(depId)!.push(t.task_id);
      }
    }
  }

  // Memoized topological depth (cycle-guarded just in case)
  const depthMemo = new Map<string, number>();
  const visiting = new Set<string>();
  const computeDepth = (id: string): number => {
    if (depthMemo.has(id)) return depthMemo.get(id)!;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    const t = taskById.get(id);
    let maxParent = -1;
    for (const depId of t?.dependencies ?? []) {
      if (taskById.has(depId)) {
        maxParent = Math.max(maxParent, computeDepth(depId));
      }
    }
    visiting.delete(id);
    const d = maxParent + 1;
    depthMemo.set(id, d);
    return d;
  };

  const activeOwnerByTask = new Map<string, string>();
  for (const att of storage.listActiveAttempts()) {
    activeOwnerByTask.set(att.task_id, att.agent_id);
  }

  const counts = {
    total: tasks.length,
    ready: 0,
    blocked: 0,
    running: 0,
    awaiting_approval: 0,
    completed: 0,
    failed: 0,
    cancelled: 0,
    dead_letter: 0,
    overdue: 0,
  };

  let maxDepth = 0;
  const levelBuckets = new Map<number, string[]>();
  const nodes: WorkflowDagNode[] = [];

  for (const t of tasks) {
    const depth = computeDepth(t.task_id);
    if (depth > maxDepth) maxDepth = depth;
    const bucket = levelBuckets.get(depth) ?? [];
    bucket.push(t.task_id);
    levelBuckets.set(depth, bucket);

    const depState = dependencyState(storage, t);
    const isSettled = SETTLED_TASK_STATES.has(t.status);
    const isOverdue =
      !isSettled && t.deadline_at !== null && Date.parse(t.deadline_at) <= nowMs;
    if (isOverdue) counts.overdue += 1;

    if (t.status === "completed") counts.completed += 1;
    else if (t.status === "failed") counts.failed += 1;
    else if (t.status === "cancelled") counts.cancelled += 1;
    else if (t.status === "dead_letter") counts.dead_letter += 1;
    else if (t.status === "awaiting_approval") counts.awaiting_approval += 1;
    else if (t.status === "running" || t.status === "claiming") counts.running += 1;
    else if (depState.ready) counts.ready += 1;
    else counts.blocked += 1;

    nodes.push({
      task_id: t.task_id,
      title: t.title,
      status: t.status,
      priority: t.priority,
      depth,
      dependencies: t.dependencies,
      dependents: dependentsById.get(t.task_id) ?? [],
      join_policy: t.join_policy,
      quorum_count: t.quorum_count ?? null,
      ready: !isSettled && (t.status === "queued" || t.status === "pending") && depState.ready,
      waiting_on_ids: depState.waitingOn.map((w) => w.task_id),
      owner_agent_id: activeOwnerByTask.get(t.task_id) ?? null,
      overdue: isOverdue,
    });
  }

  // Remaining critical path: longest chain among non-settled tasks
  const tailChainMemo = new Map<string, string[]>();
  const visitingChain = new Set<string>();
  const longestUnsettledChainFrom = (id: string): string[] => {
    if (tailChainMemo.has(id)) return tailChainMemo.get(id)!;
    const t = taskById.get(id);
    if (!t || SETTLED_TASK_STATES.has(t.status) || visitingChain.has(id)) return [];
    visitingChain.add(id);
    let bestSuffix: string[] = [];
    for (const childId of dependentsById.get(id) ?? []) {
      const candidate = longestUnsettledChainFrom(childId);
      if (candidate.length > bestSuffix.length) {
        bestSuffix = candidate;
      }
    }
    visitingChain.delete(id);
    const chain = [id, ...bestSuffix];
    tailChainMemo.set(id, chain);
    return chain;
  };

  let remainingCriticalPath: string[] = [];
  for (const t of tasks) {
    if (SETTLED_TASK_STATES.has(t.status)) continue;
    const chain = longestUnsettledChainFrom(t.task_id);
    if (chain.length > remainingCriticalPath.length) {
      remainingCriticalPath = chain;
    }
  }

  // Transitive unsettled downstream bottleneck ranking
  const bottleneckTasks: WorkflowBottleneckNode[] = [];
  for (const t of tasks) {
    if (SETTLED_TASK_STATES.has(t.status)) continue;
    const reachable = new Set<string>();
    const stack = [...(dependentsById.get(t.task_id) ?? [])];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      if (reachable.has(cur)) continue;
      const curTask = taskById.get(cur);
      if (!curTask || SETTLED_TASK_STATES.has(curTask.status)) continue;
      reachable.add(cur);
      for (const nxt of dependentsById.get(cur) ?? []) stack.push(nxt);
    }
    if (reachable.size > 0) {
      bottleneckTasks.push({
        task_id: t.task_id,
        title: t.title,
        status: t.status,
        transitive_dependents_count: reachable.size,
        priority: t.priority,
      });
    }
  }
  bottleneckTasks.sort(
    (a, b) =>
      b.transitive_dependents_count - a.transitive_dependents_count ||
      b.priority - a.priority ||
      a.task_id.localeCompare(b.task_id),
  );

  const levels = [...levelBuckets.entries()]
    .sort(([a], [b]) => a - b)
    .map(([depth, task_ids]) => ({ depth, task_ids }));

  const allSettled =
    tasks.length > 0 && tasks.every((t) => SETTLED_TASK_STATES.has(t.status));
  const completionPercent =
    tasks.length === 0
      ? 100
      : Math.round((counts.completed / tasks.length) * 10_000) / 100;

  return {
    workflow,
    analyzed_at: nowIso,
    all_settled: allSettled,
    completion_percent: completionPercent,
    max_depth: tasks.length === 0 ? 0 : maxDepth,
    counts,
    levels,
    remaining_critical_path: remainingCriticalPath,
    bottleneck_tasks: bottleneckTasks,
    nodes,
  };
}

export interface CloneWorkflowInput {
  sourceWorkflowId: string;
  newWorkflowId?: string;
  name?: string;
  version?: string;
  repositoryId?: string;
  namespaceId?: string;
  correlationId?: string | null;
  skipCompleted?: boolean;
  idempotencyKey?: string;
}

export interface CloneWorkflowResult {
  source_workflow_id: string;
  workflow: Workflow;
  tasks: Task[];
  cloned_task_map: Record<string, string>;
  skipped_task_ids: string[];
  replayed: boolean;
}

/**
 * Clones an existing workflow and its DAG of tasks into a fresh workflow.
 * When `skipCompleted: true`, already-completed source tasks are omitted,
 * downstream tasks have completed dependencies pruned (adjusting `any` and
 * `quorum` fan-in thresholds accordingly), and newly unblocked tasks start
 * immediately in `"queued"` status for fast partial workflow replay.
 */
export function cloneWorkflow(
  storage: StorageAdapter,
  input: CloneWorkflowInput,
): CloneWorkflowResult {
  const storedWf = storage.getWorkflow(input.sourceWorkflowId);
  const sourceTasks = storage
    .listTasks()
    .filter((t) => t.workflow_id === input.sourceWorkflowId)
    .sort(
      (a, b) =>
        a.created_at.localeCompare(b.created_at) ||
        a.task_id.localeCompare(b.task_id),
    );

  if (!storedWf && sourceTasks.length === 0) {
    throw new GitameshError({
      type: `${PROBLEM_BASE}/workflow-not-found`,
      title: "Workflow not found",
      status: 404,
      detail: `No workflow exists with id ${input.sourceWorkflowId}.`,
      extensions: { workflow_id: input.sourceWorkflowId },
    });
  }

  return storage.transaction(() => {
    if (input.idempotencyKey) {
      const cached =
        storage.lookupIdempotentResult<Omit<CloneWorkflowResult, "replayed">>(
          `cloneWorkflow:${input.idempotencyKey}`,
        );
      if (cached) {
        return { ...cached, replayed: true };
      }
    }

    const nowIso = storage.now();
    const targetRepoId =
      input.repositoryId ??
      storedWf?.repository_id ??
      sourceTasks[0]!.repository_id;
    const repo = storage.getRepository(targetRepoId);
    const namespaceId = repo?.namespace_id ?? input.namespaceId ?? "default";
    const skipCompleted = Boolean(input.skipCompleted);

    const completedSourceIds = new Set(
      sourceTasks.filter((t) => t.status === "completed").map((t) => t.task_id),
    );
    const skippedTaskIds = skipCompleted
      ? sourceTasks.filter((t) => t.status === "completed").map((t) => t.task_id)
      : [];
    const survivingTasks = skipCompleted
      ? sourceTasks.filter((t) => t.status !== "completed")
      : sourceTasks;

    // Topological sort surviving tasks over internal surviving edges
    const survivingById = new Map(survivingTasks.map((t) => [t.task_id, t]));
    const inDegree = new Map<string, number>();
    const dependents = new Map<string, string[]>();
    for (const t of survivingTasks) {
      inDegree.set(t.task_id, 0);
      dependents.set(t.task_id, []);
    }
    for (const t of survivingTasks) {
      for (const depId of new Set(t.dependencies)) {
        if (depId !== t.task_id && survivingById.has(depId)) {
          inDegree.set(t.task_id, (inDegree.get(t.task_id) ?? 0) + 1);
          dependents.get(depId)!.push(t.task_id);
        }
      }
    }

    const queue: string[] = [];
    for (const t of survivingTasks) {
      if ((inDegree.get(t.task_id) ?? 0) === 0) {
        queue.push(t.task_id);
      }
    }
    const orderedSourceIds: string[] = [];
    const placed = new Set<string>();
    let head = 0;
    while (head < queue.length) {
      const cur = queue[head++]!;
      if (placed.has(cur)) continue;
      placed.add(cur);
      orderedSourceIds.push(cur);
      for (const childId of dependents.get(cur) ?? []) {
        const nextDeg = (inDegree.get(childId) ?? 0) - 1;
        inDegree.set(childId, nextDeg);
        if (nextDeg === 0) {
          queue.push(childId);
        }
      }
    }
    for (const t of survivingTasks) {
      if (!placed.has(t.task_id)) {
        orderedSourceIds.push(t.task_id);
      }
    }

    const allSkippedAsCompleted =
      skipCompleted && survivingTasks.length === 0 && sourceTasks.length > 0;
    const baseName = storedWf?.name ?? input.sourceWorkflowId;
    const workflow: Workflow = {
      workflow_id: input.newWorkflowId ?? storage.generateId("wf"),
      repository_id: targetRepoId,
      name: input.name ?? `${baseName} (clone)`,
      version: input.version ?? storedWf?.version ?? "1.0.0",
      status: allSkippedAsCompleted ? "completed" : "active",
      correlation_id:
        input.correlationId !== undefined
          ? input.correlationId
          : (storedWf?.correlation_id ?? null),
      created_at: nowIso,
      completed_at: allSkippedAsCompleted ? nowIso : null,
    };

    storage.saveWorkflow(workflow);
    storage.appendEvent({
      schema_version: 1,
      event_type: "workflow.cloned",
      occurred_at: nowIso,
      namespace_id: namespaceId,
      repository_id: workflow.repository_id,
      workflow_id: workflow.workflow_id,
      task_id: null,
      attempt_id: null,
      agent_id: null,
      workspace_session_id: null,
      correlation_id: workflow.correlation_id,
      causation_id: null,
      idempotency_key: input.idempotencyKey ?? null,
      payload: {
        source_workflow_id: input.sourceWorkflowId,
        name: workflow.name,
        version: workflow.version,
        status: workflow.status,
        skip_completed: skipCompleted,
        cloned_task_count: orderedSourceIds.length,
        skipped_task_count: skippedTaskIds.length,
      },
      metadata: {},
    });

    const clonedTaskMap: Record<string, string> = {};
    for (const srcId of orderedSourceIds) {
      clonedTaskMap[srcId] = storage.generateId("task");
    }

    const clonedTasks: Task[] = [];
    for (const srcId of orderedSourceIds) {
      const src = survivingById.get(srcId)!;
      const newTaskId = clonedTaskMap[srcId]!;

      let skippedCompletedDepCount = 0;
      const remappedDeps: string[] = [];
      for (const depId of [...new Set(src.dependencies)]) {
        if (skipCompleted && completedSourceIds.has(depId)) {
          skippedCompletedDepCount += 1;
          continue;
        }
        if (clonedTaskMap[depId]) {
          remappedDeps.push(clonedTaskMap[depId]!);
        } else if (targetRepoId === src.repository_id && storage.getTask(depId)) {
          remappedDeps.push(depId);
        }
      }

      const joinPolicy = src.join_policy ?? "all";
      let effectiveDeps = remappedDeps;
      let effectiveQuorumCount: number | null | undefined =
        joinPolicy === "quorum" ? (src.quorum_count ?? null) : undefined;

      if (joinPolicy === "any" && skipCompleted && skippedCompletedDepCount > 0) {
        // At least one upstream branch already succeeded in the source workflow.
        effectiveDeps = [];
      } else if (joinPolicy === "quorum") {
        if (typeof src.quorum_count === "number" && src.quorum_count > 0) {
          const remainingNeeded = src.quorum_count - skippedCompletedDepCount;
          if (skipCompleted && remainingNeeded <= 0) {
            effectiveDeps = [];
            effectiveQuorumCount = null;
          } else if (effectiveDeps.length > 0) {
            effectiveQuorumCount = Math.min(remainingNeeded, effectiveDeps.length);
          } else {
            effectiveQuorumCount = null;
          }
        }
      }

      const newParentTaskId =
        src.parent_task_id && clonedTaskMap[src.parent_task_id]
          ? clonedTaskMap[src.parent_task_id]!
          : src.parent_task_id &&
              !skipCompleted &&
              targetRepoId === src.repository_id &&
              storage.getTask(src.parent_task_id)
            ? src.parent_task_id
            : null;

      // Preserve relative remaining deadline duration if source had a future deadline
      let clonedDeadlineAt: string | null = null;
      if (src.deadline_at) {
        const srcCreatedMs = Date.parse(src.created_at);
        const srcDeadlineMs = Date.parse(src.deadline_at);
        if (Number.isFinite(srcCreatedMs) && Number.isFinite(srcDeadlineMs) && srcDeadlineMs > srcCreatedMs) {
          clonedDeadlineAt = new Date(
            Date.parse(nowIso) + (srcDeadlineMs - srcCreatedMs),
          ).toISOString();
        }
      }

      const provisionalTask: Task = {
        task_id: newTaskId,
        workflow_id: workflow.workflow_id,
        repository_id: workflow.repository_id,
        parent_task_id: newParentTaskId,
        title: src.title,
        description: src.description,
        status: "queued",
        priority: src.priority,
        required_capabilities: [...src.required_capabilities],
        dependencies: effectiveDeps,
        join_policy: joinPolicy,
        ...(joinPolicy === "quorum"
          ? { quorum_count: effectiveQuorumCount ?? null }
          : {}),
        base_sha: src.base_sha,
        branch: src.branch,
        idempotency_key: null,
        deadline_at: clonedDeadlineAt,
        created_at: nowIso,
        updated_at: nowIso,
      };

      const depEvaluation = dependencyState(storage, provisionalTask);
      const finalTask: Task = {
        ...provisionalTask,
        status: depEvaluation.ready ? "queued" : "blocked",
      };

      storage.saveTask(finalTask);
      clonedTasks.push(finalTask);

      storage.appendEvent({
        schema_version: 1,
        event_type: "task.created",
        occurred_at: nowIso,
        namespace_id: namespaceId,
        repository_id: finalTask.repository_id,
        workflow_id: finalTask.workflow_id,
        task_id: finalTask.task_id,
        attempt_id: null,
        agent_id: null,
        workspace_session_id: null,
        correlation_id: workflow.correlation_id,
        causation_id: null,
        idempotency_key: null,
        payload: {
          title: finalTask.title,
          status: finalTask.status,
          priority: finalTask.priority,
          cloned_from_task_id: src.task_id,
          source_workflow_id: input.sourceWorkflowId,
          dependencies: finalTask.dependencies,
          join_policy: finalTask.join_policy,
        },
        metadata: {},
      });
    }

    const coreResult: Omit<CloneWorkflowResult, "replayed"> = {
      source_workflow_id: input.sourceWorkflowId,
      workflow,
      tasks: clonedTasks,
      cloned_task_map: clonedTaskMap,
      skipped_task_ids: skippedTaskIds,
    };

    if (input.idempotencyKey) {
      storage.recordIdempotentResult(
        `cloneWorkflow:${input.idempotencyKey}`,
        coreResult,
      );
    }

    return {
      ...coreResult,
      replayed: false,
    };
  });
}

export interface ExportWorkflowBlueprintOptions {
  omitCompleted?: boolean;
}

export interface ExportedWorkflowBlueprint {
  exported_at: string;
  source_workflow_id: string;
  repository_id: string;
  name: string;
  version: string;
  correlation_id: string | null;
  task_key_map: Record<string, string>;
  omitted_task_ids: string[];
  steps: WorkflowBlueprintStep[];
}

function slugifyStepKey(title: string, fallbackIndex: number): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40);
  return slug || `step_${fallbackIndex}`;
}

/**
 * Reverse-exports any live or historical workflow DAG into a portable,
 * topologically ordered `WorkflowBlueprintStep[]` payload ready to check into
 * version control or pass directly into `instantiateWorkflowBlueprint`.
 */
export function exportWorkflowBlueprint(
  storage: StorageAdapter,
  workflowId: string,
  options: ExportWorkflowBlueprintOptions = {},
): ExportedWorkflowBlueprint {
  const storedWf = storage.getWorkflow(workflowId);
  const sourceTasks = storage
    .listTasks()
    .filter((t) => t.workflow_id === workflowId)
    .sort(
      (a, b) =>
        a.created_at.localeCompare(b.created_at) ||
        a.task_id.localeCompare(b.task_id),
    );

  if (!storedWf && sourceTasks.length === 0) {
    throw new GitameshError({
      type: `${PROBLEM_BASE}/workflow-not-found`,
      title: "Workflow not found",
      status: 404,
      detail: `No workflow exists with id ${workflowId}.`,
      extensions: { workflow_id: workflowId },
    });
  }

  const nowIso = storage.now();
  const omitCompleted = Boolean(options.omitCompleted);
  const completedSourceIds = new Set(
    sourceTasks.filter((t) => t.status === "completed").map((t) => t.task_id),
  );
  const omittedTaskIds = omitCompleted
    ? sourceTasks.filter((t) => t.status === "completed").map((t) => t.task_id)
    : [];
  const survivingTasks = omitCompleted
    ? sourceTasks.filter((t) => t.status !== "completed")
    : sourceTasks;

  const taskKeyMap: Record<string, string> = {};
  const usedKeys = new Set<string>();
  survivingTasks.forEach((t, idx) => {
    const base = slugifyStepKey(t.title, idx + 1);
    let candidate = base;
    let suffix = 2;
    while (usedKeys.has(candidate)) {
      candidate = `${base}_${suffix}`;
      suffix += 1;
    }
    usedKeys.add(candidate);
    taskKeyMap[t.task_id] = candidate;
  });

  const rawSteps: WorkflowBlueprintStep[] = survivingTasks.map((t) => {
    let skippedCompletedDepCount = 0;
    const depKeys: string[] = [];
    for (const depId of [...new Set(t.dependencies)]) {
      if (omitCompleted && completedSourceIds.has(depId)) {
        skippedCompletedDepCount += 1;
        continue;
      }
      const mappedKey = taskKeyMap[depId];
      if (mappedKey && mappedKey !== taskKeyMap[t.task_id]) {
        depKeys.push(mappedKey);
      }
    }

    let joinPolicy: JoinPolicy = t.join_policy ?? "all";
    let effectiveDepKeys = depKeys;
    let quorumCount: number | null | undefined = undefined;

    if (joinPolicy === "any" && omitCompleted && skippedCompletedDepCount > 0) {
      effectiveDepKeys = [];
    } else if (joinPolicy === "quorum") {
      if (typeof t.quorum_count === "number" && t.quorum_count > 0) {
        const remainingNeeded = t.quorum_count - skippedCompletedDepCount;
        if (omitCompleted && remainingNeeded <= 0) {
          effectiveDepKeys = [];
          joinPolicy = "all";
        } else if (effectiveDepKeys.length > 0) {
          quorumCount = Math.max(1, Math.min(remainingNeeded, effectiveDepKeys.length));
        } else {
          joinPolicy = "all";
        }
      } else {
        joinPolicy = "all";
      }
    }

    let deadlineOffsetMs: number | null = null;
    if (t.deadline_at) {
      const createdMs = Date.parse(t.created_at);
      const deadlineMs = Date.parse(t.deadline_at);
      if (Number.isFinite(createdMs) && Number.isFinite(deadlineMs) && deadlineMs > createdMs) {
        deadlineOffsetMs = deadlineMs - createdMs;
      }
    }

    return {
      key: taskKeyMap[t.task_id]!,
      title: t.title,
      ...(t.description ? { description: t.description } : {}),
      ...(t.priority !== 0 ? { priority: t.priority } : {}),
      ...(t.required_capabilities.length > 0
        ? { required_capabilities: [...t.required_capabilities] }
        : {}),
      ...(effectiveDepKeys.length > 0 ? { depends_on_keys: effectiveDepKeys } : {}),
      ...(joinPolicy !== "all" ? { join_policy: joinPolicy } : {}),
      ...(joinPolicy === "quorum" && quorumCount !== undefined
        ? { quorum_count: quorumCount }
        : {}),
      ...(t.branch ? { branch: t.branch } : {}),
      ...(t.base_sha ? { base_sha: t.base_sha } : {}),
      ...(deadlineOffsetMs !== null ? { deadline_offset_ms: deadlineOffsetMs } : {}),
    };
  });

  const orderedSteps =
    rawSteps.length > 0 ? validateAndOrderBlueprintSteps(rawSteps) : [];

  return {
    exported_at: nowIso,
    source_workflow_id: workflowId,
    repository_id: storedWf?.repository_id ?? sourceTasks[0]!.repository_id,
    name: storedWf?.name ?? workflowId,
    version: storedWf?.version ?? "1.0.0",
    correlation_id: storedWf?.correlation_id ?? null,
    task_key_map: taskKeyMap,
    omitted_task_ids: omittedTaskIds,
    steps: orderedSteps,
  };
}

export interface ReconcileWorkflowResult {
  reconciled_at: string;
  dry_run: boolean;
  changed: boolean;
  previous_status: string | null;
  workflow: Workflow;
  task_counts: {
    total: number;
    active: number;
    completed: number;
    failed: number;
    cancelled: number;
    dead_letter: number;
  };
}

export interface ReconcileWorkflowsReport {
  reconciled_at: string;
  dry_run: boolean;
  evaluated_count: number;
  changed_count: number;
  workflows: ReconcileWorkflowResult[];
}

/**
 * Reconciles a single workflow's durable `status` and `completed_at` against
 * its constituent tasks (`active` while any task is unsettled; `completed`,
 * `cancelled`, or `failed` once all tasks settle). Also promotes implicit
 * task-only `workflow_id` groups into first-class `Workflow` records.
 */
export function reconcileWorkflow(
  storage: StorageAdapter,
  workflowId: string,
  options: { dryRun?: boolean } = {},
): ReconcileWorkflowResult {
  const storedWf = storage.getWorkflow(workflowId);
  const tasks = storage
    .listTasks()
    .filter((t) => t.workflow_id === workflowId)
    .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.task_id.localeCompare(b.task_id));

  if (!storedWf && tasks.length === 0) {
    throw new GitameshError({
      type: `${PROBLEM_BASE}/workflow-not-found`,
      title: "Workflow not found",
      status: 404,
      detail: `No workflow exists with id ${workflowId}.`,
      extensions: { workflow_id: workflowId },
    });
  }

  const dryRun = Boolean(options.dryRun);
  const nowIso = storage.now();
  const counts = {
    total: tasks.length,
    active: 0,
    completed: 0,
    failed: 0,
    cancelled: 0,
    dead_letter: 0,
  };
  for (const t of tasks) {
    if (t.status === "completed") counts.completed += 1;
    else if (t.status === "failed") counts.failed += 1;
    else if (t.status === "cancelled") counts.cancelled += 1;
    else if (t.status === "dead_letter") counts.dead_letter += 1;
    else counts.active += 1;
  }

  let nextStatus = storedWf?.status ?? "active";
  let nextCompletedAt: string | null = storedWf?.completed_at ?? null;

  if (tasks.length > 0) {
    if (counts.active > 0) {
      nextStatus = "active";
      nextCompletedAt = null;
    } else if (counts.completed === tasks.length) {
      nextStatus = "completed";
      nextCompletedAt = storedWf?.completed_at ?? nowIso;
    } else if (counts.cancelled === tasks.length) {
      nextStatus = "cancelled";
      nextCompletedAt = storedWf?.completed_at ?? nowIso;
    } else {
      nextStatus = "failed";
      nextCompletedAt = storedWf?.completed_at ?? nowIso;
    }
  }

  const baseWf: Workflow =
    storedWf ?? {
      workflow_id: workflowId,
      repository_id: tasks[0]!.repository_id,
      name: workflowId,
      version: "1.0.0",
      status: nextStatus,
      correlation_id: null,
      created_at: tasks[0]!.created_at,
      completed_at: nextCompletedAt,
    };

  const previousStatus = storedWf?.status ?? null;
  const changed =
    !storedWf ||
    storedWf.status !== nextStatus ||
    storedWf.completed_at !== nextCompletedAt;

  const reconciledWf: Workflow = {
    ...baseWf,
    status: nextStatus,
    completed_at: nextCompletedAt,
  };

  if (changed && !dryRun) {
    storage.transaction(() => {
      const repo = storage.getRepository(reconciledWf.repository_id);
      const namespaceId = repo?.namespace_id ?? "default";
      storage.saveWorkflow(reconciledWf);
      storage.appendEvent({
        schema_version: 1,
        event_type:
          nextStatus === "completed" && previousStatus !== "completed"
            ? "workflow.completed"
            : "workflow.reconciled",
        occurred_at: nowIso,
        namespace_id: namespaceId,
        repository_id: reconciledWf.repository_id,
        workflow_id: reconciledWf.workflow_id,
        task_id: null,
        attempt_id: null,
        agent_id: null,
        workspace_session_id: null,
        correlation_id: reconciledWf.correlation_id,
        causation_id: null,
        idempotency_key: null,
        payload: {
          previous_status: previousStatus,
          next_status: nextStatus,
          task_counts: counts,
        },
        metadata: {},
      });
    });
  }

  return {
    reconciled_at: nowIso,
    dry_run: dryRun,
    changed,
    previous_status: previousStatus,
    workflow: reconciledWf,
    task_counts: counts,
  };
}

/**
 * Reconciles all workflows (both explicit `Workflow` records and implicit
 * `workflow_id` groups on tasks), optionally scoped by `repositoryId` or
 * `authorizedRepositoryIds`.
 */
export function reconcileWorkflows(
  storage: StorageAdapter,
  options: {
    repositoryId?: string;
    authorizedRepositoryIds?: string[];
    dryRun?: boolean;
  } = {},
): ReconcileWorkflowsReport {
  const nowIso = storage.now();
  const dryRun = Boolean(options.dryRun);
  const authSet = options.authorizedRepositoryIds
    ? new Set(options.authorizedRepositoryIds)
    : null;

  const wfIds = new Set<string>();
  for (const wf of storage.listWorkflows({ repositoryId: options.repositoryId })) {
    if (authSet && !authSet.has(wf.repository_id)) continue;
    wfIds.add(wf.workflow_id);
  }
  for (const t of storage.listTasks({ repositoryId: options.repositoryId })) {
    if (authSet && !authSet.has(t.repository_id)) continue;
    wfIds.add(t.workflow_id);
  }

  const orderedIds = [...wfIds].sort();
  const results = orderedIds.map((id) => reconcileWorkflow(storage, id, { dryRun }));
  const changedCount = results.filter((r) => r.changed).length;

  return {
    reconciled_at: nowIso,
    dry_run: dryRun,
    evaluated_count: results.length,
    changed_count: changedCount,
    workflows: results,
  };
}

export type DownstreamCancellationDisposition =
  | "will_dead_letter"
  | "has_alternate_paths"
  | "already_settled";

export interface DownstreamDependentImpact {
  task_id: string;
  title: string;
  status: Task["status"];
  distance: number;
  join_policy: Task["join_policy"];
  quorum_count: number | null;
  surviving_possible_deps: number;
  total_deps: number;
  cancellation_disposition: DownstreamCancellationDisposition;
  owner_agent_id: string | null;
}

export interface TaskImpactReport {
  analyzed_at: string;
  task: Task;
  owner_agent_id: string | null;
  upstream_dependency_count: number;
  unfinished_upstream_ids: string[];
  child_subtask_ids: string[];
  direct_dependent_count: number;
  transitive_dependent_count: number;
  will_dead_letter_count: number;
  alternate_path_survivor_count: number;
  max_downstream_depth: number;
  affected_agent_ids: string[];
  active_lock_ids: string[];
  downstream_dependents: DownstreamDependentImpact[];
}

const TERMINAL_FAILED_STATES = new Set<Task["status"]>([
  "failed",
  "cancelled",
  "dead_letter",
]);

/**
 * Computes upstream blockers, child subtask hierarchy, and exact transitive
 * downstream blast radius (respecting `all`, `any`, and `quorum` fan-in
 * policies) if `taskId` fails or is cancelled (`GET /v1/tasks/:taskId/impact`).
 */
export function analyzeTaskImpact(
  storage: StorageAdapter,
  taskId: string,
): TaskImpactReport {
  const rootTask = storage.getTask(taskId);
  if (!rootTask) {
    throw taskNotFound(taskId);
  }

  const nowIso = storage.now();
  const repoTasks = storage.listTasks({ repositoryId: rootTask.repository_id });
  const byId = new Map<string, Task>();
  const childrenByParent = new Map<string, Task[]>();
  const dependentsByDep = new Map<string, Task[]>();

  for (const t of repoTasks) {
    byId.set(t.task_id, t);
    if (t.parent_task_id) {
      const arr = childrenByParent.get(t.parent_task_id) ?? [];
      arr.push(t);
      childrenByParent.set(t.parent_task_id, arr);
    }
    for (const depId of t.dependencies) {
      const arr = dependentsByDep.get(depId) ?? [];
      arr.push(t);
      dependentsByDep.set(depId, arr);
    }
  }

  // Active attempts -> owner_agent_id by task_id
  const ownerByTaskId = new Map<string, string>();
  for (const att of storage.listActiveAttempts()) {
    if (
      (att.status === "leased" || att.status === "running") &&
      att.expires_at > nowIso
    ) {
      ownerByTaskId.set(att.task_id, att.agent_id);
    }
  }

  // 1. Transitive upstream dependencies
  const visitedUp = new Set<string>();
  const upQueue = [...rootTask.dependencies];
  const unfinishedUpstream: string[] = [];
  while (upQueue.length > 0) {
    const curId = upQueue.shift()!;
    if (visitedUp.has(curId)) continue;
    visitedUp.add(curId);
    const upTask = byId.get(curId) ?? storage.getTask(curId);
    if (!upTask) continue;
    if (upTask.status !== "completed") {
      unfinishedUpstream.push(upTask.task_id);
    }
    for (const nextDep of upTask.dependencies) {
      if (!visitedUp.has(nextDep)) upQueue.push(nextDep);
    }
  }
  unfinishedUpstream.sort();

  // 2. Transitive child subtasks (`parent_task_id` cascade)
  const childSubtaskIds: string[] = [];
  const childQueue = [...(childrenByParent.get(taskId) ?? [])];
  const seenChildren = new Set<string>();
  while (childQueue.length > 0) {
    const ch = childQueue.shift()!;
    if (seenChildren.has(ch.task_id)) continue;
    seenChildren.add(ch.task_id);
    childSubtaskIds.push(ch.task_id);
    for (const grand of childrenByParent.get(ch.task_id) ?? []) {
      if (!seenChildren.has(grand.task_id)) childQueue.push(grand);
    }
  }
  childSubtaskIds.sort();

  // 3. Shortest hop distance to every transitive dependent in the DAG
  const distanceByTaskId = new Map<string, number>();
  const bfs: Array<{ id: string; dist: number }> = [{ id: taskId, dist: 0 }];
  for (const chId of childSubtaskIds) {
    const chTask = byId.get(chId);
    if (chTask && chTask.status !== "completed") {
      bfs.push({ id: chId, dist: 0 });
    }
  }

  while (bfs.length > 0) {
    const { id: curId, dist } = bfs.shift()!;
    for (const depTask of dependentsByDep.get(curId) ?? []) {
      if (depTask.task_id === taskId || seenChildren.has(depTask.task_id)) continue;
      const nextDist = dist + 1;
      const prevDist = distanceByTaskId.get(depTask.task_id);
      if (prevDist === undefined || nextDist < prevDist) {
        distanceByTaskId.set(depTask.task_id, nextDist);
        bfs.push({ id: depTask.task_id, dist: nextDist });
      }
    }
  }

  // 4. Fixed-point propagation of hypothetical terminal failure across `all` | `any` | `quorum`
  const hypotheticalFailed = new Set<string>([taskId]);
  for (const chId of childSubtaskIds) {
    const chTask = byId.get(chId);
    if (chTask && chTask.status !== "completed") {
      hypotheticalFailed.add(chId);
    }
  }

  const reachableIds = [...distanceByTaskId.keys()];
  let changed = true;
  while (changed) {
    changed = false;
    for (const depId of reachableIds) {
      if (hypotheticalFailed.has(depId)) continue;
      const depTask = byId.get(depId)!;
      if (SETTLED_TASK_STATES.has(depTask.status)) continue;

      const totalDeps = depTask.dependencies.length;
      const survivingPossible = depTask.dependencies.filter((dId) => {
        if (hypotheticalFailed.has(dId)) return false;
        const dTask = byId.get(dId) ?? storage.getTask(dId);
        if (!dTask) return false;
        return !TERMINAL_FAILED_STATES.has(dTask.status);
      }).length;

      let doomed = false;
      if (depTask.join_policy === "all") {
        doomed = survivingPossible < totalDeps;
      } else if (depTask.join_policy === "any") {
        doomed = totalDeps > 0 && survivingPossible === 0;
      } else {
        const required = depTask.quorum_count ?? totalDeps;
        doomed = survivingPossible < required;
      }

      if (doomed) {
        hypotheticalFailed.add(depId);
        changed = true;
      }
    }
  }

  const downstream: DownstreamDependentImpact[] = reachableIds
    .map((depId) => {
      const depTask = byId.get(depId)!;
      const distance = distanceByTaskId.get(depId)!;
      const totalDeps = depTask.dependencies.length;
      const survivingPossible = depTask.dependencies.filter((dId) => {
        if (hypotheticalFailed.has(dId)) return false;
        const dTask = byId.get(dId) ?? storage.getTask(dId);
        if (!dTask) return false;
        return !TERMINAL_FAILED_STATES.has(dTask.status);
      }).length;

      const disposition: DownstreamCancellationDisposition = SETTLED_TASK_STATES.has(
        depTask.status,
      )
        ? "already_settled"
        : hypotheticalFailed.has(depId)
          ? "will_dead_letter"
          : "has_alternate_paths";

      return {
        task_id: depTask.task_id,
        title: depTask.title,
        status: depTask.status,
        distance,
        join_policy: depTask.join_policy,
        quorum_count: depTask.quorum_count ?? null,
        surviving_possible_deps: survivingPossible,
        total_deps: totalDeps,
        cancellation_disposition: disposition,
        owner_agent_id: ownerByTaskId.get(depTask.task_id) ?? null,
      };
    })
    .sort((a, b) =>
      a.distance !== b.distance
        ? a.distance - b.distance
        : a.task_id.localeCompare(b.task_id),
    );

  const scopeTaskIds = new Set<string>([
    taskId,
    ...childSubtaskIds,
    ...reachableIds,
  ]);
  const affectedAgents = new Set<string>();
  for (const tid of scopeTaskIds) {
    const owner = ownerByTaskId.get(tid);
    if (owner) affectedAgents.add(owner);
  }

  const activeLockIds: string[] = [];
  for (const lock of storage.listUnreleasedPathLocks(rootTask.repository_id)) {
    if (lock.released_at !== null || lock.expires_at <= nowIso) continue;
    if (lock.task_id && scopeTaskIds.has(lock.task_id)) {
      activeLockIds.push(lock.lock_id);
      affectedAgents.add(lock.agent_id);
    }
  }
  activeLockIds.sort();

  const maxDepth = downstream.reduce((m, d) => Math.max(m, d.distance), 0);

  return {
    analyzed_at: nowIso,
    task: rootTask,
    owner_agent_id: ownerByTaskId.get(taskId) ?? null,
    upstream_dependency_count: visitedUp.size,
    unfinished_upstream_ids: unfinishedUpstream,
    child_subtask_ids: childSubtaskIds,
    direct_dependent_count: downstream.filter((d) => d.distance === 1).length,
    transitive_dependent_count: downstream.length,
    will_dead_letter_count: downstream.filter(
      (d) => d.cancellation_disposition === "will_dead_letter",
    ).length,
    alternate_path_survivor_count: downstream.filter(
      (d) => d.cancellation_disposition === "has_alternate_paths",
    ).length,
    max_downstream_depth: maxDepth,
    affected_agent_ids: [...affectedAgents].sort(),
    active_lock_ids: activeLockIds,
    downstream_dependents: downstream,
  };
}

export interface WorkflowTaskScheduleNode {
  task_id: string;
  title: string;
  status: Task["status"];
  priority: number;
  join_policy: JoinPolicy;
  quorum_count: number | null;
  ready: boolean;
  settled: boolean;
  owner_agent_id: string | null;
  waiting_on_ids: string[];
  remaining_weight: number;
  earliest_start: number;
  earliest_finish: number;
  latest_start: number;
  latest_finish: number;
  total_slack: number;
  free_slack: number;
  is_on_critical_path: boolean;
  direct_unsettled_dependents: number;
  transitive_unsettled_dependents: number;
  bottleneck_score: number;
}

export interface WorkflowBottleneckAnalysis {
  analyzed_at: string;
  workflow: Workflow;
  all_settled: boolean;
  project_remaining_span: number;
  critical_path_task_ids: string[];
  ready_critical_task_ids: string[];
  parallelism_width: number;
  top_bottlenecks: WorkflowTaskScheduleNode[];
  schedule: WorkflowTaskScheduleNode[];
}

/**
 * Computes Critical Path Method (CPM) forward/backward passes (`earliest_start`,
 * `earliest_finish`, `latest_start`, `latest_finish`, `total_slack`, `free_slack`)
 * and ranks workflow bottlenecks by critical-path membership, transitive
 * downstream fan-out reach, and priority.
 */
export function analyzeWorkflowBottlenecks(
  storage: StorageAdapter,
  workflowId: string,
): WorkflowBottleneckAnalysis {
  const storedWf = storage.getWorkflow(workflowId);
  const tasks = storage
    .listTasks()
    .filter((t) => t.workflow_id === workflowId)
    .sort(
      (a, b) =>
        a.created_at.localeCompare(b.created_at) ||
        a.task_id.localeCompare(b.task_id),
    );

  if (!storedWf && tasks.length === 0) {
    throw new GitameshError({
      type: `${PROBLEM_BASE}/workflow-not-found`,
      title: "Workflow not found",
      status: 404,
      detail: `No workflow exists with id ${workflowId}.`,
      extensions: { workflow_id: workflowId },
    });
  }

  const nowIso = storage.now();
  const workflow: Workflow =
    storedWf ?? {
      workflow_id: workflowId,
      repository_id: tasks[0]!.repository_id,
      name: workflowId,
      version: "1.0.0",
      status: "active",
      correlation_id: null,
      created_at: tasks[0]!.created_at,
      completed_at: null,
    };

  const taskById = new Map(tasks.map((t) => [t.task_id, t]));
  const intraDepsById = new Map<string, string[]>();
  const intraDependentsById = new Map<string, string[]>();
  for (const t of tasks) {
    intraDepsById.set(t.task_id, []);
    intraDependentsById.set(t.task_id, []);
  }
  for (const t of tasks) {
    const seen = new Set<string>();
    for (const depId of t.dependencies) {
      if (depId === t.task_id || seen.has(depId) || !taskById.has(depId)) continue;
      seen.add(depId);
      intraDepsById.get(t.task_id)!.push(depId);
      intraDependentsById.get(depId)!.push(t.task_id);
    }
  }

  // Kahn's topological ordering (with fallback for any unexpected cycle)
  const inDegree = new Map<string, number>();
  for (const t of tasks) {
    inDegree.set(t.task_id, intraDepsById.get(t.task_id)!.length);
  }
  const queue: string[] = tasks
    .filter((t) => (inDegree.get(t.task_id) ?? 0) === 0)
    .map((t) => t.task_id);
  const topoOrder: string[] = [];
  const visitedTopo = new Set<string>();

  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (visitedTopo.has(cur)) continue;
    visitedTopo.add(cur);
    topoOrder.push(cur);
    for (const childId of intraDependentsById.get(cur) ?? []) {
      const nextDeg = (inDegree.get(childId) ?? 1) - 1;
      inDegree.set(childId, nextDeg);
      if (nextDeg <= 0 && !visitedTopo.has(childId)) {
        queue.push(childId);
      }
    }
  }
  for (const t of tasks) {
    if (!visitedTopo.has(t.task_id)) {
      topoOrder.push(t.task_id);
    }
  }

  const weightById = new Map<string, number>();
  for (const t of tasks) {
    weightById.set(t.task_id, SETTLED_TASK_STATES.has(t.status) ? 0 : 1);
  }

  // Forward pass: earliest_start (ES) and earliest_finish (EF)
  const esById = new Map<string, number>();
  const efById = new Map<string, number>();
  let projectRemainingSpan = 0;

  for (const id of topoOrder) {
    const deps = intraDepsById.get(id) ?? [];
    let es = 0;
    for (const depId of deps) {
      es = Math.max(es, efById.get(depId) ?? 0);
    }
    const w = weightById.get(id) ?? 0;
    const ef = es + w;
    esById.set(id, es);
    efById.set(id, ef);
    if (ef > projectRemainingSpan) {
      projectRemainingSpan = ef;
    }
  }

  // Backward pass: latest_finish (LF) and latest_start (LS)
  const lfById = new Map<string, number>();
  const lsById = new Map<string, number>();

  for (let i = topoOrder.length - 1; i >= 0; i -= 1) {
    const id = topoOrder[i]!;
    const children = (intraDependentsById.get(id) ?? []).filter((cid) => {
      const ct = taskById.get(cid);
      return ct && !SETTLED_TASK_STATES.has(ct.status);
    });
    let lf = projectRemainingSpan;
    if (children.length > 0) {
      lf = Math.min(...children.map((cid) => lsById.get(cid) ?? projectRemainingSpan));
    }
    const w = weightById.get(id) ?? 0;
    const ls = Math.max(0, lf - w);
    lfById.set(id, lf);
    lsById.set(id, ls);
  }

  const activeOwnerByTask = new Map<string, string>();
  for (const att of storage.listActiveAttempts()) {
    activeOwnerByTask.set(att.task_id, att.agent_id);
  }

  const levelUnsettledCounts = new Map<number, number>();
  const schedule: WorkflowTaskScheduleNode[] = [];

  for (const id of topoOrder) {
    const t = taskById.get(id)!;
    const settled = SETTLED_TASK_STATES.has(t.status);
    const depState = dependencyState(storage, t);
    const ready =
      !settled &&
      (t.status === "queued" || t.status === "pending") &&
      depState.ready;
    const w = weightById.get(id) ?? 0;
    const es = esById.get(id) ?? 0;
    const ef = efById.get(id) ?? 0;
    const ls = lsById.get(id) ?? 0;
    const lf = lfById.get(id) ?? 0;
    const totalSlack = settled ? 0 : Math.max(0, ls - es);

    const unsettledChildren = (intraDependentsById.get(id) ?? []).filter((cid) => {
      const ct = taskById.get(cid);
      return ct && !SETTLED_TASK_STATES.has(ct.status);
    });
    const freeSlack = settled
      ? 0
      : unsettledChildren.length > 0
        ? Math.max(
            0,
            Math.min(...unsettledChildren.map((cid) => esById.get(cid) ?? ef)) - ef,
          )
        : Math.max(0, projectRemainingSpan - ef);

    // Transitive unsettled downstream reach
    const reachableUnsettled = new Set<string>();
    if (!settled) {
      const stack = [...unsettledChildren];
      while (stack.length > 0) {
        const cur = stack.pop()!;
        if (reachableUnsettled.has(cur)) continue;
        const ct = taskById.get(cur);
        if (!ct || SETTLED_TASK_STATES.has(ct.status)) continue;
        reachableUnsettled.add(cur);
        for (const nxt of intraDependentsById.get(cur) ?? []) {
          stack.push(nxt);
        }
      }
      levelUnsettledCounts.set(es, (levelUnsettledCounts.get(es) ?? 0) + 1);
    }

    const isOnCriticalPath = !settled && totalSlack === 0 && projectRemainingSpan > 0;
    const directUnsettled = unsettledChildren.length;
    const transitiveUnsettled = reachableUnsettled.size;
    const bottleneckScore = settled
      ? 0
      : (isOnCriticalPath ? 100 : 0) +
        transitiveUnsettled * 10 +
        directUnsettled * 3 +
        (ready || t.status === "running" ? 5 : 0) +
        Math.max(0, t.priority);

    schedule.push({
      task_id: t.task_id,
      title: t.title,
      status: t.status,
      priority: t.priority,
      join_policy: t.join_policy,
      quorum_count: t.quorum_count ?? null,
      ready,
      settled,
      owner_agent_id: activeOwnerByTask.get(t.task_id) ?? null,
      waiting_on_ids: depState.waitingOn.map((wItem) => wItem.task_id),
      remaining_weight: w,
      earliest_start: es,
      earliest_finish: ef,
      latest_start: ls,
      latest_finish: lf,
      total_slack: totalSlack,
      free_slack: freeSlack,
      is_on_critical_path: isOnCriticalPath,
      direct_unsettled_dependents: directUnsettled,
      transitive_unsettled_dependents: transitiveUnsettled,
      bottleneck_score: bottleneckScore,
    });
  }

  const criticalPathTaskIds = schedule
    .filter((n) => n.is_on_critical_path)
    .map((n) => n.task_id);
  const readyCriticalTaskIds = schedule
    .filter(
      (n) =>
        n.is_on_critical_path &&
        (n.ready || n.status === "running" || n.status === "claiming"),
    )
    .map((n) => n.task_id);

  let parallelismWidth = 0;
  for (const c of levelUnsettledCounts.values()) {
    if (c > parallelismWidth) parallelismWidth = c;
  }

  const topBottlenecks = schedule
    .filter((n) => !n.settled)
    .sort(
      (a, b) =>
        b.bottleneck_score - a.bottleneck_score ||
        a.total_slack - b.total_slack ||
        b.transitive_unsettled_dependents - a.transitive_unsettled_dependents ||
        b.priority - a.priority ||
        a.task_id.localeCompare(b.task_id),
    );

  const allSettled =
    tasks.length > 0 && tasks.every((t) => SETTLED_TASK_STATES.has(t.status));

  return {
    analyzed_at: nowIso,
    workflow,
    all_settled: allSettled,
    project_remaining_span: projectRemainingSpan,
    critical_path_task_ids: criticalPathTaskIds,
    ready_critical_task_ids: readyCriticalTaskIds,
    parallelism_width: parallelismWidth,
    top_bottlenecks: topBottlenecks,
    schedule,
  };
}

export type TaskDependencyIssueKind =
  | "self_dependency"
  | "dangling_dependency"
  | "circular_dependency"
  | "invalid_quorum_threshold"
  | "stranded_ready_blocked"
  | "stranded_doomed_blocked";

export interface TaskDependencyIssue {
  task_id: string;
  workflow_id: string;
  repository_id: string;
  title: string;
  status: Task["status"];
  kind: TaskDependencyIssueKind;
  detail: string;
  related_task_ids: string[];
  auto_repairable: boolean;
  repaired: boolean;
  new_status: Task["status"] | null;
}

export interface AuditTaskDependenciesOptions {
  repositoryId?: string;
  workflowId?: string;
  autoRepair?: boolean;
  dryRun?: boolean;
  authorizedRepositoryIds?: string[];
  idempotencyKey?: string;
}

export interface AuditTaskDependenciesReport {
  audited_at: string;
  healthy: boolean;
  auto_repair: boolean;
  dry_run: boolean;
  scanned_task_count: number;
  issue_count: number;
  repaired_count: number;
  counts_by_kind: Record<TaskDependencyIssueKind, number>;
  cycle_chains: string[][];
  issues: TaskDependencyIssue[];
  replayed: boolean;
}

/**
 * Audits task dependency graphs for circular dependencies (`A -> B -> A`),
 * self-dependencies, dangling missing upstream task IDs, invalid `quorum_count`
 * thresholds, and stranded `blocked` tasks whose `join_policy` is already
 * satisfied (`ready: true`) or doomed (`doomed: true`), with optional
 * transactional `autoRepair` and `dryRun` preview (`POST /v1/tasks/audit-dependencies`).
 */
export function auditTaskDependencies(
  storage: StorageAdapter,
  options: AuditTaskDependenciesOptions = {},
): AuditTaskDependenciesReport {
  if (options.idempotencyKey && !options.dryRun) {
    const cached = storage.lookupIdempotentResult<
      Omit<AuditTaskDependenciesReport, "replayed">
    >(`auditTaskDependencies:${options.idempotencyKey}`);
    if (cached) {
      return { ...cached, replayed: true };
    }
  }

  const nowIso = storage.now();
  const autoRepair = Boolean(options.autoRepair);
  const dryRun = Boolean(options.dryRun);
  const allowedRepos =
    options.authorizedRepositoryIds !== undefined
      ? new Set(options.authorizedRepositoryIds)
      : null;

  const allTasks = storage.listTasks();
  const globalById = new Map(allTasks.map((t) => [t.task_id, t]));

  const scopedTasks = allTasks
    .filter((t) => {
      if (options.repositoryId && t.repository_id !== options.repositoryId) return false;
      if (options.workflowId && t.workflow_id !== options.workflowId) return false;
      if (allowedRepos && !allowedRepos.has(t.repository_id)) return false;
      return true;
    })
    .sort((a, b) => a.task_id.localeCompare(b.task_id));

  const scopedIds = new Set(scopedTasks.map((t) => t.task_id));

  // 1. Detect directed dependency cycles via 3-color DFS
  const color = new Map<string, 0 | 1 | 2>(); // 0=unvisited, 1=visiting, 2=done
  const stack: string[] = [];
  const cycleTaskIds = new Set<string>();
  const cycleChains: string[][] = [];
  const seenCycleKeys = new Set<string>();

  const dfs = (u: string): void => {
    color.set(u, 1);
    stack.push(u);
    const task = globalById.get(u);
    for (const depId of task?.dependencies ?? []) {
      if (depId === u) continue; // handled as self_dependency
      if (!globalById.has(depId)) continue;
      const depColor = color.get(depId) ?? 0;
      if (depColor === 1) {
        const idx = stack.indexOf(depId);
        if (idx >= 0) {
          const chain = [...stack.slice(idx), depId];
          for (const cid of chain) cycleTaskIds.add(cid);
          const normKey = [...new Set(chain)].sort().join("->");
          if (!seenCycleKeys.has(normKey)) {
            seenCycleKeys.add(normKey);
            cycleChains.push(chain);
          }
        }
      } else if (depColor === 0) {
        dfs(depId);
      }
    }
    stack.pop();
    color.set(u, 2);
  };

  for (const t of scopedTasks) {
    if ((color.get(t.task_id) ?? 0) === 0) {
      dfs(t.task_id);
    }
  }

  const countsByKind: Record<TaskDependencyIssueKind, number> = {
    self_dependency: 0,
    dangling_dependency: 0,
    circular_dependency: 0,
    invalid_quorum_threshold: 0,
    stranded_ready_blocked: 0,
    stranded_doomed_blocked: 0,
  };

  const issues: TaskDependencyIssue[] = [];
  let repairedCount = 0;

  const mutations: Array<() => void> = [];

  for (const t of scopedTasks) {
    let workingDeps = [...t.dependencies];
    let workingJoinPolicy = t.join_policy;
    let workingQuorumCount = t.quorum_count ?? null;
    let workingStatus = t.status;
    let taskMutated = false;

    // A: self_dependency
    if (workingDeps.includes(t.task_id)) {
      const willRepair = autoRepair && !dryRun;
      countsByKind.self_dependency += 1;
      if (autoRepair) {
        workingDeps = workingDeps.filter((d) => d !== t.task_id);
        taskMutated = true;
        repairedCount += 1;
      }
      issues.push({
        task_id: t.task_id,
        workflow_id: t.workflow_id,
        repository_id: t.repository_id,
        title: t.title,
        status: t.status,
        kind: "self_dependency",
        detail: `Task ${t.task_id} lists itself in dependencies[].`,
        related_task_ids: [t.task_id],
        auto_repairable: true,
        repaired: willRepair,
        new_status: null,
      });
    }

    // B: dangling_dependency
    const missingDeps = workingDeps.filter((d) => !globalById.has(d));
    if (missingDeps.length > 0) {
      countsByKind.dangling_dependency += 1;
      issues.push({
        task_id: t.task_id,
        workflow_id: t.workflow_id,
        repository_id: t.repository_id,
        title: t.title,
        status: t.status,
        kind: "dangling_dependency",
        detail: `Task ${t.task_id} depends on ${missingDeps.length} missing task ID(s): ${missingDeps.join(", ")}.`,
        related_task_ids: missingDeps,
        auto_repairable: false,
        repaired: false,
        new_status: null,
      });
    }

    // C: circular_dependency
    if (cycleTaskIds.has(t.task_id) && scopedIds.has(t.task_id)) {
      const matchingChain =
        cycleChains.find((ch) => ch.includes(t.task_id)) ?? [t.task_id];
      countsByKind.circular_dependency += 1;
      issues.push({
        task_id: t.task_id,
        workflow_id: t.workflow_id,
        repository_id: t.repository_id,
        title: t.title,
        status: t.status,
        kind: "circular_dependency",
        detail: `Task ${t.task_id} participates in a dependency cycle (${matchingChain.join(" -> ")}).`,
        related_task_ids: matchingChain,
        auto_repairable: false,
        repaired: false,
        new_status: null,
      });
    }

    // D: invalid_quorum_threshold
    if (
      workingJoinPolicy === "quorum" &&
      (workingQuorumCount === null ||
        workingQuorumCount < 1 ||
        workingQuorumCount > workingDeps.length)
    ) {
      const willRepair = autoRepair && !dryRun;
      countsByKind.invalid_quorum_threshold += 1;
      if (autoRepair) {
        if (workingDeps.length === 0) {
          workingJoinPolicy = "all";
          workingQuorumCount = null;
        } else {
          workingQuorumCount = Math.max(
            1,
            Math.min(workingQuorumCount ?? workingDeps.length, workingDeps.length),
          );
        }
        taskMutated = true;
        repairedCount += 1;
      }
      issues.push({
        task_id: t.task_id,
        workflow_id: t.workflow_id,
        repository_id: t.repository_id,
        title: t.title,
        status: t.status,
        kind: "invalid_quorum_threshold",
        detail: `Task ${t.task_id} has join_policy="quorum" with quorum_count=${String(t.quorum_count)} across ${workingDeps.length} dependency(ies).`,
        related_task_ids: workingDeps,
        auto_repairable: true,
        repaired: willRepair,
        new_status: null,
      });
    }

    // E & F: stranded_ready_blocked and stranded_doomed_blocked (only if not in a cycle or dangling)
    if (!cycleTaskIds.has(t.task_id) && missingDeps.length === 0) {
      const candidateTask: Task = {
        ...t,
        dependencies: workingDeps,
        join_policy: workingJoinPolicy,
        ...(workingJoinPolicy === "quorum" ? { quorum_count: workingQuorumCount } : {}),
      };
      const depState = dependencyState(storage, candidateTask);
      const failedOn = depState.waitingOn.filter((w) =>
        TERMINAL_FAILED_STATES.has(w.status as Task["status"]),
      );
      const maxPossibleCompletions = workingDeps.length - failedOn.length;
      const isDoomed =
        !depState.ready &&
        (workingJoinPolicy === "all"
          ? failedOn.length > 0
          : workingJoinPolicy === "any"
            ? workingDeps.length > 0 && maxPossibleCompletions === 0
            : maxPossibleCompletions < (workingQuorumCount ?? workingDeps.length));

      if (workingStatus === "blocked" && depState.ready) {
        const willRepair = autoRepair && !dryRun;
        countsByKind.stranded_ready_blocked += 1;
        if (autoRepair) {
          workingStatus = "queued";
          taskMutated = true;
          repairedCount += 1;
        }
        issues.push({
          task_id: t.task_id,
          workflow_id: t.workflow_id,
          repository_id: t.repository_id,
          title: t.title,
          status: t.status,
          kind: "stranded_ready_blocked",
          detail: `Task ${t.task_id} is in status "blocked" even though its "${workingJoinPolicy}" dependency gate is satisfied.`,
          related_task_ids: workingDeps,
          auto_repairable: true,
          repaired: willRepair,
          new_status: autoRepair ? "queued" : null,
        });
      } else if (
        (workingStatus === "blocked" ||
          workingStatus === "queued" ||
          workingStatus === "pending") &&
        isDoomed
      ) {
        const willRepair = autoRepair && !dryRun;
        countsByKind.stranded_doomed_blocked += 1;
        if (autoRepair) {
          workingStatus = "dead_letter";
          taskMutated = true;
          repairedCount += 1;
        }
        issues.push({
          task_id: t.task_id,
          workflow_id: t.workflow_id,
          repository_id: t.repository_id,
          title: t.title,
          status: t.status,
          kind: "stranded_doomed_blocked",
          detail: `Task ${t.task_id} (${workingStatus}) has a doomed "${workingJoinPolicy}" dependency gate (${failedOn.length} failed/cancelled upstream).`,
          related_task_ids: failedOn.map((f) => f.task_id),
          auto_repairable: true,
          repaired: willRepair,
          new_status: autoRepair ? "dead_letter" : null,
        });
      }
    }

    if (taskMutated && autoRepair && !dryRun) {
      const updatedTask: Task = {
        ...t,
        dependencies: workingDeps,
        join_policy: workingJoinPolicy,
        ...(workingJoinPolicy === "quorum"
          ? { quorum_count: workingQuorumCount }
          : { quorum_count: undefined }),
        status: workingStatus,
        updated_at: nowIso,
      };
      const repoNs = storage.getRepository(t.repository_id)?.namespace_id ?? "default";
      mutations.push(() => {
        storage.saveTask(updatedTask);
        if (workingStatus !== t.status) {
          storage.appendEvent({
            schema_version: 1,
            event_type:
              workingStatus === "queued" ? "task.unblocked" : "task.dead_lettered",
            occurred_at: nowIso,
            namespace_id: repoNs,
            repository_id: t.repository_id,
            workflow_id: t.workflow_id,
            task_id: t.task_id,
            attempt_id: null,
            agent_id: null,
            workspace_session_id: null,
            correlation_id: null,
            causation_id: null,
            idempotency_key: null,
            payload: {
              previous_status: t.status,
              status: workingStatus,
              reason: "auto_repaired_by_dependency_audit",
            },
            metadata: {},
          });
        }
      });
    }
  }

  if (mutations.length > 0 && !dryRun) {
    storage.transaction(() => {
      for (const fn of mutations) fn();
    });
  }

  const coreResult: Omit<AuditTaskDependenciesReport, "replayed"> = {
    audited_at: nowIso,
    healthy: issues.length === 0,
    auto_repair: autoRepair,
    dry_run: dryRun,
    scanned_task_count: scopedTasks.length,
    issue_count: issues.length,
    repaired_count: repairedCount,
    counts_by_kind: countsByKind,
    cycle_chains: cycleChains,
    issues,
  };

  if (options.idempotencyKey && !dryRun) {
    storage.recordIdempotentResult(
      `auditTaskDependencies:${options.idempotencyKey}`,
      coreResult,
    );
  }

  return {
    ...coreResult,
    replayed: false,
  };
}
