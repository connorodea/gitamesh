import { promises as fs } from "node:fs";
import * as path from "node:path";

import { invalidResourceKey } from "@gitamesh/protocol";
import { validateResourceKey } from "@gitamesh/core";

/**
 * Combines `packages/core`'s pure, lexical `validateResourceKey` with the
 * real filesystem check that module explicitly defers to this package:
 * resolving the (already lexically-canonicalized) key against the actual
 * repository root on disk and verifying the REAL, symlink-resolved path
 * still lives inside the repository root.
 *
 * This is invariant #7 from the spec: "Absolute paths, NUL bytes,
 * traversal, repository escape, and symlink escape are rejected." The
 * lexical layer (`validateResourceKey`) already rejects the first three;
 * this function adds the last two, which require touching a real
 * checkout: a resource key can be lexically perfect (`vendor/lib.ts`) and
 * still resolve, via a symlink planted somewhere along that path, to a
 * location outside `repoRoot` entirely.
 *
 * Returns the resolved, canonical, repo-relative resource key (using
 * forward slashes) on success; throws the same `invalidResourceKey`
 * problem-details error `packages/core` uses, so callers get one uniform
 * error shape regardless of which layer rejected the key.
 */
const MAX_SYMLINK_DEPTH = 40;

export async function resolveAndValidateResourceKey(
  repoRoot: string,
  resourceKey: string,
): Promise<string> {
  const canonicalKey = validateResourceKey(resourceKey);

  const realRepoRoot = await fs.realpath(repoRoot);
  const candidatePath = path.join(realRepoRoot, canonicalKey);

  const realResolvedPath = await realpathAllowingMissingLeaf(candidatePath, resourceKey, 0);

  const relative = path.relative(realRepoRoot, realResolvedPath);
  const escapesRoot =
    relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);

  if (escapesRoot) {
    throw invalidResourceKey({
      resourceKey,
      reason: "resolves (after symlink resolution) to a path outside the repository root",
    });
  }

  return canonicalKey;
}

/**
 * Like `resolveAndValidateResourceKey`, and additionally returns the physical
 * symlink-resolved repo-relative path (using forward slashes) so two in-repo
 * symlink aliases pointing to the same file normalize to one resource key.
 */
export async function resolveCanonicalResourceKey(
  repoRoot: string,
  resourceKey: string,
): Promise<string> {
  const canonicalKey = validateResourceKey(resourceKey);
  const realRepoRoot = await fs.realpath(repoRoot);
  const candidatePath = path.join(realRepoRoot, canonicalKey);
  const realResolvedPath = await realpathAllowingMissingLeaf(candidatePath, resourceKey, 0);

  const relative = path.relative(realRepoRoot, realResolvedPath);
  const escapesRoot =
    relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);

  if (escapesRoot) {
    throw invalidResourceKey({
      resourceKey,
      reason: "resolves (after symlink resolution) to a path outside the repository root",
    });
  }

  return relative.split(path.sep).join("/");
}

/**
 * Resolves symlinks along `candidatePath`, tolerating path segments that
 * genuinely do not yet exist on disk (e.g. a file to be created by the task)
 * while still following DANGLING symlinks via `lstat` + `readlink` so a
 * symlink pointing at a non-existent path outside `repoRoot` cannot bypass
 * validation.
 */
async function realpathAllowingMissingLeaf(
  candidatePath: string,
  originalResourceKey: string,
  depth: number,
): Promise<string> {
  if (depth > MAX_SYMLINK_DEPTH) {
    throw invalidResourceKey({
      resourceKey: originalResourceKey,
      reason: "exceeded maximum symbolic link resolution depth (possible symlink loop)",
    });
  }

  try {
    return await fs.realpath(candidatePath);
  } catch (error) {
    if (!isNotFoundError(error)) {
      if (isLoopError(error)) {
        throw invalidResourceKey({
          resourceKey: originalResourceKey,
          reason: "symbolic link loop detected",
        });
      }
      throw error;
    }
  }

  // `realpath` failed with ENOENT: check via `lstat` whether `candidatePath`
  // itself is a dangling symlink (exists as a link, target missing).
  try {
    const stat = await fs.lstat(candidatePath);
    if (stat.isSymbolicLink()) {
      const linkTarget = await fs.readlink(candidatePath);
      const nextCandidate = path.resolve(path.dirname(candidatePath), linkTarget);
      return await realpathAllowingMissingLeaf(nextCandidate, originalResourceKey, depth + 1);
    }
  } catch (error) {
    if (!isNotFoundError(error)) {
      throw error;
    }
  }

  const parent = path.dirname(candidatePath);
  if (parent === candidatePath) {
    // Reached filesystem root without finding an existing ancestor.
    return candidatePath;
  }

  const realParent = await realpathAllowingMissingLeaf(parent, originalResourceKey, depth);
  const combined = path.join(realParent, path.basename(candidatePath));
  // If `realParent` redirected into another directory that actually contains a
  // symlink named `basename(candidatePath)`, check that joined path too!
  if (combined !== candidatePath) {
    return await realpathAllowingMissingLeaf(combined, originalResourceKey, depth + 1);
  }
  return combined;
}

function isNotFoundError(error: unknown): error is NodeJS.ErrnoException {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}

function isLoopError(error: unknown): error is NodeJS.ErrnoException {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "ELOOP"
  );
}
