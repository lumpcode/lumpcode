import { execAsync, shellSingleQuote } from '@lumpcode/core';

import { LUMP_BRANCH_PREFIX } from '../../consts';
import { resolveBranchPrefixForProject } from '../resolveBranchPrefix';

/**
 * Remote-tracking head whose branch is outside `branchPrefix` (default `lump/`)
 * (`origin/main`, `origin/HEAD`, `upstream/dev`).
 * A name with no `/` is false.
 */
export function isNonLumpRemoteTrackingRef(refShortName: string, branchPrefix: string = LUMP_BRANCH_PREFIX): boolean {
  const slash = refShortName.indexOf('/');
  if (slash === -1) return false;
  return !refShortName.slice(slash + 1).startsWith(branchPrefix);
}

/**
 * True when `commitHash` is contained in at least one local `refs/remotes/origin/`
 * ref whose branch name does not start with `branchPrefix` (default `lump/`).
 *
 * Tip fallback for the open-branch cap: a merge commit or fast-forward onto
 * `origin/main`, `origin/dev`, `origin/feature/x`, or `origin/HEAD`. A tip
 * contained only by `origin/lump/...` does not. A missing object, a squash or
 * rebase (the marker-line check in `countOpenLumpBranches` covers those), or
 * any git failure returns false. Never throws.
 */
export async function isReachableFromNonLumpRemoteHead(input: {
  cwd: string;
  commitHash: string;
  branchPrefix?: string | undefined;
}): Promise<boolean> {
  const { cwd, commitHash } = input;
  const branchPrefix = input.branchPrefix ?? await resolveBranchPrefixForProject({ projectRoot: cwd });
  try {
    const result = await execAsync(
      `git for-each-ref --contains ${shellSingleQuote(commitHash)} --format=${shellSingleQuote('%(refname:short)')} refs/remotes/origin`,
      { cwd },
    );
    if (!result.success) return false;
    const refs = result.data.stdout
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => line.trim());
    return refs.some((ref) => isNonLumpRemoteTrackingRef(ref, branchPrefix));
  } catch {
    return false;
  }
}
