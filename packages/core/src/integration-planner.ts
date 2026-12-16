import type { IntegrationCandidate } from "@gitamesh/protocol";
import { canonicalizePathGlob, pathGlobsOverlap } from "./path-globs.js";
import type { StorageAdapter } from "./storage-adapter.js";

export interface PlannedIntegrationItem {
  integration_id: string;
  repository_id: string;
  task_id: string;
  task_priority: number;
  source_branch: string;
  target_branch: string;
  status: IntegrationCandidate["status"];
  changed_paths: string[];
  unknown_paths: boolean;
  conflicts_with: string[];
}

export interface IntegrationConflictEdge {
  candidate_a: string;
  candidate_b: string;
  repository_id: string;
  target_branch: string;
  overlapping_paths: string[];
}

export interface IntegrationMergeWave {
  wave_index: number;
  parallelizable: boolean;
  candidate_ids: string[];
  candidates: PlannedIntegrationItem[];
}

export interface IntegrationMergePlan {
  planned_at: string;
  total_candidates: number;
  conflict_edge_count: number;
  wave_count: number;
  conflict_edges: IntegrationConflictEdge[];
  waves: IntegrationMergeWave[];
}

export interface PlanIntegrationMergeOrderOptions {
  repositoryId?: string;
  authorizedRepositoryIds?: string[];
  targetBranch?: string;
  statuses?: IntegrationCandidate["status"][];
}

const DEFAULT_ACTIVE_INTEGRATION_STATUSES: ReadonlySet<IntegrationCandidate["status"]> =
  new Set(["queued", "claimed", "verifying", "ready"]);

function safeCanonicalize(p: string): string {
  try {
    return canonicalizePathGlob(p);
  } catch {
    return p.trim();
  }
}

/**
 * Builds a deterministic path-overlap conflict graph over active
 * `IntegrationCandidate` entries and partitions them into minimal sequential
 * waves of mutually non-overlapping parallel merge batches.
 */
export function planIntegrationMergeOrder(
  storage: StorageAdapter,
  options: PlanIntegrationMergeOrderOptions = {},
): IntegrationMergePlan {
  const allowedStatuses =
    options.statuses && options.statuses.length > 0
      ? new Set(options.statuses)
      : DEFAULT_ACTIVE_INTEGRATION_STATUSES;
  const authSet =
    options.authorizedRepositoryIds !== undefined
      ? new Set(options.authorizedRepositoryIds)
      : null;

  const rawCandidates = storage
    .listIntegrationCandidates({ repositoryId: options.repositoryId })
    .filter((c) => {
      if (authSet && !authSet.has(c.repository_id)) return false;
      if (options.targetBranch && c.target_branch !== options.targetBranch) return false;
      return allowedStatuses.has(c.status);
    });

  const enriched = rawCandidates.map((c) => {
    const task = storage.getTask(c.task_id);
    const canonicalPaths = [...new Set(c.changed_paths.map(safeCanonicalize).filter(Boolean))];
    return {
      raw: c,
      taskPriority: task?.priority ?? 0,
      canonicalPaths,
      unknownPaths: canonicalPaths.length === 0,
    };
  });

  // Sort ready candidates first, then by task priority DESC, created_at ASC, integration_id ASC
  enriched.sort((a, b) => {
    const readyA = a.raw.status === "ready" ? 1 : 0;
    const readyB = b.raw.status === "ready" ? 1 : 0;
    if (readyB !== readyA) return readyB - readyA;
    if (b.taskPriority !== a.taskPriority) return b.taskPriority - a.taskPriority;
    if (a.raw.created_at !== b.raw.created_at) {
      return a.raw.created_at.localeCompare(b.raw.created_at);
    }
    return a.raw.integration_id.localeCompare(b.raw.integration_id);
  });

  const conflictsMap = new Map<string, Set<string>>();
  for (const item of enriched) {
    conflictsMap.set(item.raw.integration_id, new Set());
  }

  const conflictEdges: IntegrationConflictEdge[] = [];

  for (let i = 0; i < enriched.length; i += 1) {
    for (let j = i + 1; j < enriched.length; j += 1) {
      const a = enriched[i]!;
      const b = enriched[j]!;
      if (a.raw.repository_id !== b.raw.repository_id) continue;
      if (a.raw.target_branch !== b.raw.target_branch) continue;

      const overlaps: string[] = [];
      if (a.unknownPaths || b.unknownPaths) {
        overlaps.push("* (uninspected changed_paths)");
      } else {
        for (const pa of a.canonicalPaths) {
          for (const pb of b.canonicalPaths) {
            if (pathGlobsOverlap(pa, pb)) {
              overlaps.push(pa === pb ? pa : `${pa} <> ${pb}`);
            }
          }
        }
      }

      if (overlaps.length > 0) {
        conflictsMap.get(a.raw.integration_id)!.add(b.raw.integration_id);
        conflictsMap.get(b.raw.integration_id)!.add(a.raw.integration_id);
        conflictEdges.push({
          candidate_a: a.raw.integration_id,
          candidate_b: b.raw.integration_id,
          repository_id: a.raw.repository_id,
          target_branch: a.raw.target_branch,
          overlapping_paths: [...new Set(overlaps)],
        });
      }
    }
  }

  const plannedById = new Map<string, PlannedIntegrationItem>();
  for (const item of enriched) {
    const conflictsWith = [...(conflictsMap.get(item.raw.integration_id) ?? [])];
    plannedById.set(item.raw.integration_id, {
      integration_id: item.raw.integration_id,
      repository_id: item.raw.repository_id,
      task_id: item.raw.task_id,
      task_priority: item.taskPriority,
      source_branch: item.raw.source_branch,
      target_branch: item.raw.target_branch,
      status: item.raw.status,
      changed_paths: item.canonicalPaths,
      unknown_paths: item.unknownPaths,
      conflicts_with: conflictsWith,
    });
  }

  // Greedy first-fit independent-set wave assignment
  const waveBuckets: string[][] = [];
  for (const item of enriched) {
    const id = item.raw.integration_id;
    const conflictSet = conflictsMap.get(id)!;
    let placedWave = -1;
    for (let w = 0; w < waveBuckets.length; w += 1) {
      const hasConflictInWave = waveBuckets[w]!.some((otherId) =>
        conflictSet.has(otherId),
      );
      if (!hasConflictInWave) {
        waveBuckets[w]!.push(id);
        placedWave = w;
        break;
      }
    }
    if (placedWave === -1) {
      waveBuckets.push([id]);
    }
  }

  const waves: IntegrationMergeWave[] = waveBuckets.map((ids, idx) => ({
    wave_index: idx,
    parallelizable: ids.length > 1,
    candidate_ids: ids,
    candidates: ids.map((id) => plannedById.get(id)!),
  }));

  return {
    planned_at: storage.now(),
    total_candidates: enriched.length,
    conflict_edge_count: conflictEdges.length,
    wave_count: waves.length,
    conflict_edges: conflictEdges,
    waves,
  };
}
