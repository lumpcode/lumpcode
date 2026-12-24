import { execFile } from 'node:child_process';

import { type Failure, failure, type Logger, type Success, success } from '@lumpcode/core';

import { DEFAULT_GROUP_CRON, groupIdFromPath, type NormalizedGroupConfig, parseGroupConfigFile } from '../groupConfig';

const GROUPS_TREE_PATH = '.lumpcode/groups';
const LEGACY_DAEMONS_TREE_PATH = '.lumpcode/daemons';

/** Group id of the implicit default group synthesized when no group files (and no legacy daemons) exist on any watched branch. */
export const DEFAULT_IMPLICIT_GROUP_ID = 'default';

function git(cwd: string, args: string[]): Promise<Success<string> | Failure<string>> {
  return new Promise((resolve) => {
    execFile('git', args, { cwd, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      resolve(error ? failure(`git ${args.join(' ')} failed: ${String(stderr).trim() || error.message}`) : success(String(stdout)));
    });
  });
}

/** One group file kept on its branch (its `discoveryBranch` equals the branch read). */
export type BranchGroup = { id: string; path: string; config: NormalizedGroupConfig };

/** What one watched branch holds at one sha. */
export type BranchGroupsRead = {
  branch: string;
  sha: string;
  groups: BranchGroup[];
  /** Files that failed to parse or validate: reported, never run. */
  invalid: Array<{ id: string; path: string; error: string }>;
  warnings: string[];
  /** Any valid group-id file in `.lumpcode/groups/` on this branch, even an inert copy. */
  hasGroupFiles: boolean;
  /** Any entry in `.lumpcode/daemons/` on this branch (suppresses the implicit default group). */
  hasLegacyDaemons: boolean;
};

const cache = new Map<string, BranchGroupsRead>();

/**
 * Reads `.lumpcode/groups/*.{json,yml,yaml}` of one watched branch at `sha` with `git ls-tree`
 * and `git show <sha>:<path>`: no worktree, no refresh, no user code (decision 13). Cached by
 * sha. A file whose `discoveryBranch` names another branch is an inert copy (one verbose line);
 * an invalid file is reported in `invalid`, never thrown. A git failure is a Failure: the
 * caller keeps that branch's last read.
 */
export async function readBranchGroups(input: {
  projectRoot: string;
  branch: string;
  sha: string;
  logger?: Logger;
}): Promise<Success<BranchGroupsRead> | Failure<string>> {
  const { projectRoot, branch, sha, logger } = input;
  const key = `${projectRoot}\0${branch}\0${sha}`;
  const cached = cache.get(key);
  if (cached) return success(cached);

  const listed = await git(projectRoot, ['ls-tree', '--name-only', sha, `${GROUPS_TREE_PATH}/`]);
  if (!listed.success) return listed;
  const legacyDaemons = await git(projectRoot, ['ls-tree', '--name-only', sha, `${LEGACY_DAEMONS_TREE_PATH}/`]);
  if (!legacyDaemons.success) return legacyDaemons;
  const read: BranchGroupsRead = {
    branch,
    sha,
    groups: [],
    invalid: [],
    warnings: [],
    hasGroupFiles: false,
    hasLegacyDaemons: legacyDaemons.data.split('\n').some(Boolean),
  };
  for (const filePath of listed.data.split('\n').filter(Boolean).sort()) {
    const id = groupIdFromPath(filePath);
    if (id === undefined) continue;
    read.hasGroupFiles = true;
    const shown = await git(projectRoot, ['show', `${sha}:${filePath}`]);
    if (!shown.success) return shown;
    const parsed = parseGroupConfigFile({ path: filePath, text: shown.data });
    if (!parsed.success) {
      read.invalid.push({ id, path: filePath, error: parsed.data });
      continue;
    }
    if (parsed.data.config.discoveryBranch !== branch) {
      logger?.verbose(`${filePath} on ${branch} names discoveryBranch ${parsed.data.config.discoveryBranch}: inert copy, ignored`);
      continue;
    }
    read.warnings.push(...parsed.data.warnings);
    read.groups.push({ id, path: filePath, config: parsed.data.config });
  }
  cache.set(key, read);
  return success(read);
}

/** A group as the worker sees it after merging every watched branch. */
export type WatchedGroup = {
  id: string;
  /** The branch the file was read from (its `discoveryBranch` when valid), or the primary branch when implicit. */
  discoveryBranch: string;
  path: string;
  state: 'ok' | 'disabled' | 'invalidFile' | 'duplicateId';
  /** Set when synthesized because no group files (and no legacy daemons) exist on any watched branch. */
  implicit?: true;
  /** Set unless `invalidFile`. */
  config?: NormalizedGroupConfig;
  error?: string;
};

/**
 * Merges the groups of every watched branch (decision 13): the same id kept on two branches,
 * or in two files of one branch, marks every copy `duplicateId` and none runs; a `disabled` group is listed and does not fire;
 * an invalid file is listed as `invalidFile` with its error. Pass each branch's last successful
 * read, so a branch whose fetch failed keeps its groups. When `implicitPrimaryBranch` is passed
 * (all watched branches read) and no watched branch has any group file (even inert) nor any
 * legacy `.lumpcode/daemons/` entry, returns the implicit `default` group (every lump, every 5 min).
 * Sorted by id, then branch.
 */
export function resolveWatchedGroups(reads: BranchGroupsRead[], options?: { implicitPrimaryBranch?: string }): WatchedGroup[] {
  const kept = reads.flatMap((read) => read.groups.map((group) => ({ ...group, branch: read.branch })));
  const copiesById = new Map<string, Array<{ branch: string; path: string }>>();
  for (const group of kept) copiesById.set(group.id, [...(copiesById.get(group.id) ?? []), { branch: group.branch, path: group.path }]);
  const groups: WatchedGroup[] = kept.map((group) => {
    const copies = copiesById.get(group.id)!;
    if (copies.length > 1) {
      const branches = [...new Set(copies.map((copy) => copy.branch))].sort();
      // Two branches, or two files of one branch (`g.json` and `g.yml`): they would share one cron state.
      const where = branches.length > 1 ? `on ${branches.join(' and ')}` : `twice on ${branches[0]}, in ${copies.map((copy) => copy.path).sort().join(' and ')}`;
      return {
        id: group.id,
        discoveryBranch: group.branch,
        path: group.path,
        config: group.config,
        state: 'duplicateId' as const,
        error: `group "${group.id}" is defined ${where}: ${branches.length > 1 ? 'rename one' : 'keep one'}`,
      };
    }
    return {
      id: group.id,
      discoveryBranch: group.branch,
      path: group.path,
      config: group.config,
      state: group.config.disabled ? ('disabled' as const) : ('ok' as const),
    };
  });
  for (const read of reads) {
    for (const invalid of read.invalid) {
      groups.push({ id: invalid.id, discoveryBranch: read.branch, path: invalid.path, state: 'invalidFile', error: invalid.error });
    }
  }
  if (
    groups.length === 0
    && options?.implicitPrimaryBranch !== undefined
    && reads.length > 0
    && reads.every((read) => !read.hasGroupFiles && !read.hasLegacyDaemons)
  ) {
    const discoveryBranch = options.implicitPrimaryBranch;
    return [
      {
        id: DEFAULT_IMPLICIT_GROUP_ID,
        discoveryBranch,
        path: '',
        state: 'ok',
        implicit: true,
        config: { discoveryBranch, weights: {}, cron: DEFAULT_GROUP_CRON, disabled: false },
      },
    ];
  }
  return groups.sort((a, b) => a.id.localeCompare(b.id) || a.discoveryBranch.localeCompare(b.discoveryBranch) || a.path.localeCompare(b.path));
}
