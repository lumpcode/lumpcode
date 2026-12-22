import { execFile } from 'node:child_process';
import * as path from 'node:path';

import {
  type BranchName,
  type CommitSha,
  type Failure,
  failure,
  isBranchName,
  isCommitSha,
  isLumpName,
  type Logger,
  type LumpName,
  type Success,
  success,
} from '@lumpcode/core';

import type { ResolvedProjectLocalConfig } from '../../types/ResolvedProjectLocalConfig';
import { branchMatchesGitGlob } from '../branchMatchesGitGlob';
import { isGitRefGlob } from '../isGitRefGlob';
import { type BranchGroupsRead, readBranchGroups, type WatchedGroup } from '../readGroupConfigs';
import { refreshRemoteTrackingRefs } from '../refreshRemoteTrackingRefs';
import { resolvePrimaryBranch, resolvePrimaryBranches } from '../resolvePrimaryBranches';

/** What the tick knows between runs; the planner reads it (groups, lump names, last `ls-remote`). */
export type TickState = {
  /** Last successful `ls-remote --heads origin`: every head and its sha. */
  remoteShas: Map<BranchName, CommitSha>;
  /** When that `ls-remote` ran (ms): branch counting adds LumpExecutions pushed after it (decision 4). */
  lsRemoteAt?: number;
  /** `primaryBranches`, globs expanded against the last `ls-remote`; the primary first. */
  watchedBranches: BranchName[];
  /** Per watched branch, its last successful read: a failed read keeps it. */
  branchReads: Map<BranchName, { sha: CommitSha; groups: BranchGroupsRead; lumpNames: LumpName[] }>;
  groups: WatchedGroup[];
  /**
     * Every watched branch has been read at least once. Until then a group or lump missing from
     * `groups` may only be unread (a restart during a fetch outage), so nothing is cancelled for it.
     */
  readComplete: boolean;
};

export function createTickState(): TickState {
  return { remoteShas: new Map(), watchedBranches: [], branchReads: new Map(), groups: [], readComplete: false };
}

/** The tick's `ls-remote` fails after this, so a hung remote never stops the crons (decision 3). */
export const TICK_LS_REMOTE_TIMEOUT_MS = 60_000;

function git(cwd: string, args: string[], timeoutMs?: number, signal?: AbortSignal): Promise<Success<string> | Failure<string>> {
  return new Promise((resolve) => {
    execFile(
      'git',
      args,
      { cwd, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, ...(timeoutMs !== undefined ? { timeout: timeoutMs, killSignal: 'SIGKILL' as const } : {}), ...(signal ? { signal } : {}) },
      (error, stdout, stderr) => {
        const timedOut = error && (error as { killed?: boolean }).killed && timeoutMs !== undefined;
        resolve(
          error
            ? failure(timedOut ? `git ${args[0]} timed out after ${timeoutMs} ms` : `git ${args[0]} failed: ${String(stderr).trim() || error.message}`)
            : success(String(stdout)),
        );
      },
    );
  });
}

export async function lsRemoteHeads(projectRoot: string, timeoutMs: number, signal?: AbortSignal): Promise<Success<Map<BranchName, CommitSha>> | Failure<string>> {
  const listed = await git(projectRoot, ['ls-remote', '--heads', 'origin'], timeoutMs, signal);
  if (!listed.success) return listed;
  const heads = new Map<BranchName, CommitSha>();
  for (const line of listed.data.split('\n')) {
    const [sha, ref] = line.trim().split(/\s+/);
    if (!ref?.startsWith('refs/heads/')) continue;
    const branch = ref.slice(11);
    if (isCommitSha(sha) && isBranchName(branch) && !heads.has(branch)) heads.set(branch, sha);
  }
  return success(heads);
}

/** Lump folder names under `.lumpcode/lumps/` at `ref` (`git ls-tree`, no worktree). */
export async function listLumpNamesAt(input: { projectRoot: string; ref: string }): Promise<Success<LumpName[]> | Failure<string>> {
  const listed = await git(input.projectRoot, ['ls-tree', input.ref, '.lumpcode/lumps/']);
  if (!listed.success) return listed;
  const names: LumpName[] = [];
  for (const line of listed.data.split('\n')) {
    const match = /^\d+ tree [0-9a-f]+\t(.+)$/.exec(line);
    if (!match) continue;
    const name = path.posix.basename(match[1]!);
    if (isLumpName(name)) names.push(name);
  }
  return success(names.sort());
}

export function expandWatchedBranches(localConfig: ResolvedProjectLocalConfig, heads: Map<BranchName, CommitSha>): BranchName[] {
  const primary = resolvePrimaryBranch(localConfig);
  const watched: BranchName[] = [];
  for (const entry of resolvePrimaryBranches(localConfig)) {
    const matches = isGitRefGlob(entry)
      ? [...heads.keys()].filter((branch) => branchMatchesGitGlob({ pattern: entry, branch })).sort()
      : isBranchName(entry) ? [entry] : [];
    for (const branch of matches) if (!watched.includes(branch)) watched.push(branch);
  }
  return isBranchName(primary) ? [primary, ...watched.filter((branch) => branch !== primary)] : watched;
}

/** Whether `branch` matches a `primaryBranches` entry (a name or a glob). */
function isWatchedBranchName(localConfig: ResolvedProjectLocalConfig, branch: string): boolean {
  return resolvePrimaryBranches(localConfig).some((entry) => (isGitRefGlob(entry) ? branchMatchesGitGlob({ pattern: entry, branch }) : entry === branch));
}

/** The branches with a local `refs/remotes/origin/<branch>` tracking ref (`origin/HEAD` aside). */
async function listTrackedBranches(projectRoot: string): Promise<BranchName[]> {
  const listed = await git(projectRoot, ['for-each-ref', '--format=%(refname)', 'refs/remotes/origin/']);
  if (!listed.success) return [];
  const prefix = 'refs/remotes/origin/';
  return listed.data
    .split('\n')
    .filter((ref) => ref.startsWith(prefix))
    .map((ref) => ref.slice(prefix.length))
    .filter((branch): branch is BranchName => branch !== 'HEAD' && isBranchName(branch));
}

/** Refreshes the watched branches whose sha changed, then reads their groups and lump names; no worktree. */
export async function readChangedBranches(input: {
  projectRoot: string;
  localConfig: ResolvedProjectLocalConfig;
  globalConfigFolderPath: string;
  projectName: string;
  state: TickState;
  logger: Logger;
  networkTimeoutMs?: number;
  signal?: AbortSignal;
}): Promise<void> {
  const { projectRoot, state, logger } = input;
  const changed = state.watchedBranches.filter((branch) => {
    const remote = state.remoteShas.get(branch);
    return remote !== undefined && state.branchReads.get(branch)?.sha !== remote;
  });
  const deletedWatchedBranches = (await listTrackedBranches(projectRoot)).filter(
    (branch) => !state.remoteShas.has(branch) && isWatchedBranchName(input.localConfig, branch),
  );
  for (const branch of [...state.branchReads.keys()]) {
    if (!state.watchedBranches.includes(branch) || !state.remoteShas.has(branch)) state.branchReads.delete(branch);
  }
  if (changed.length === 0 && deletedWatchedBranches.length === 0) return;
  const refreshed = await refreshRemoteTrackingRefs({
    projectRoot,
    branches: [...changed, ...deletedWatchedBranches],
    gitLock: { globalConfigFolderPath: input.globalConfigFolderPath, gitCwd: projectRoot, lumpName: '__orchestrator__', lockMode: 'wait', projectName: input.projectName, logger },
    ...(input.networkTimeoutMs !== undefined ? { networkTimeoutMs: input.networkTimeoutMs } : {}),
    ...(input.signal ? { signal: input.signal } : {}),
  });
  let toRead = changed;
  if (!refreshed.success) {
    toRead = changed.filter((branch) => !state.branchReads.has(branch));
    logger.warn(
      `ref refresh of ${[...changed, ...deletedWatchedBranches].join(', ')} failed, keeping their last groups`
      + `${toRead.length > 0 ? ` (${toRead.join(', ')} read at their local tracking refs)` : ''}: ${refreshed.data}`,
    );
  }
  for (const branch of toRead) {
    const sha = await git(projectRoot, ['rev-parse', '--verify', `refs/remotes/origin/${branch}^{commit}`]);
    if (!sha.success) {
      logger.warn(`origin/${branch} cannot be read, keeping its last groups: ${sha.data}`);
      continue;
    }
    const at = sha.data.trim();
    if (!isCommitSha(at)) {
      logger.warn(`origin/${branch} returned an invalid commit sha (${JSON.stringify(at)}), keeping its last groups`);
      continue;
    }
    const groups = await readBranchGroups({ projectRoot, branch, sha: at, logger });
    const lumpNames = await listLumpNamesAt({ projectRoot, ref: at });
    if (!groups.success || !lumpNames.success) {
      logger.warn(`groups of ${branch} cannot be read, keeping its last groups: ${!groups.success ? groups.data : (lumpNames as Failure<string>).data}`);
      continue;
    }
    for (const warning of groups.data.warnings) logger.warn(warning);
    for (const invalid of groups.data.invalid) logger.warn(`group file skipped: ${invalid.error}`);
    state.branchReads.set(branch, { sha: at, groups: groups.data, lumpNames: lumpNames.data });
    logger.verbose(`read ${branch} at ${at.slice(0, 12)}: ${groups.data.groups.length} group(s), ${lumpNames.data.length} lump(s)`);
  }
}
