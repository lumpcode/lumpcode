import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { type BranchName, type Failure, isLumpName, type Logger, type LumpName, type Success } from '@lumpcode/core';

import { PASS_TWO_READY_DELAY_MS } from '../../consts';
import type { BranchDiscoveryInput, BranchDiscoveryResult, DiscoveredLine } from '../../types/BranchDiscovery';
import type { ResolvedProjectLocalConfig } from '../../types/ResolvedProjectLocalConfig';
import { discoverySlotPath, readRefreshedMarker } from '../ensureDiscoveryWorktreeLatest';
import { fingerprintResolvedLocalConfig } from '../localConfigFingerprint';
import type { OrchestratorStatusHandle } from '../orchestratorStatus';
import type { TickState } from '../orchestratorTick';
import { spawnBranchDiscovery } from '../spawnBranchDiscovery';
import { listLiveWorkerLockHolders } from '../workerLocks';

/** Runs branch discovery for one branch (default: the `branch-discovery` child; tests run it in process). */
export type BranchDiscoveryRunner = (input: {
  projectRoot: string;
  globalConfigFolderPath: string;
  logger: Logger;
  discovery: BranchDiscoveryInput;
  /** Aborted on orchestrator stop: stops the slot move and lets the child exit. */
  signal?: AbortSignal;
}) => Promise<Success<BranchDiscoveryResult> | Failure<string>>;

type ChildOutcome = Success<BranchDiscoveryResult> | Failure<string>;

/** One branch discovery child; a late one outlives its batch. `startedAt` (ms) tells whether its read is fresh. */
type Child = { lumps: Set<LumpName>; startedAt: number; promise: Promise<ChildOutcome>; outcome?: ChildOutcome };

/**
 * Planner state kept across batches: children by branch, late ones included, and the lumps a
 * branch gave no line for (disabled, or not one of its discovery branches), by sha and local
 * config hash, so that branch is not read again for them until it moves. A lump a `disabled`
 * function skipped is never cached: that function runs again on every read.
 */
export type PlannerState = {
  children: Map<BranchName, Child>;
  noLine: Set<string>;
  /**
     * Per branch, the lumps a running child does not read: their due items stay in queued/
     * (not claimed, so they hold no capacity) until that child ends; the next batch (at most
     * the queue watch period later) claims them.
     */
  waiting: Map<BranchName, Set<LumpName>>;
};

export type BranchDiscoveryContext = {
  projectRoot: string;
  globalConfigFolderPath: string;
  projectName: string;
  localConfig: ResolvedProjectLocalConfig;
  maxParallelRun: number;
  tickState: TickState;
  state: PlannerState;
  logger: Logger;
  status?: OrchestratorStatusHandle;
  readyDelayMs?: number;
  runBranchDiscovery?: BranchDiscoveryRunner;
  signal?: AbortSignal;
};

export function createPlannerState(): PlannerState {
  return { children: new Map(), noLine: new Set(), waiting: new Map() };
}

/** True while a running child of some branch does not read this lump: its items wait unclaimed. */
export function waitsForRunningChild(state: PlannerState, lumpName: LumpName): boolean {
  for (const [branch, lumps] of state.waiting) {
    if (state.children.get(branch)?.outcome !== undefined || !state.children.has(branch)) {
      state.waiting.delete(branch);
      continue;
    }
    if (lumps.has(lumpName)) return true;
  }
  return false;
}

export function noLineKey(input: { branch: string; sha: string; lumpName: string; localConfig: ResolvedProjectLocalConfig }): string {
  return [input.branch, input.sha, input.lumpName, fingerprintResolvedLocalConfig(input.localConfig)].join('\0');
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    }
    signal?.addEventListener('abort', done, { once: true });
  });
}

function defaultRunner(ctx: BranchDiscoveryContext): BranchDiscoveryRunner {
  return (input) => spawnBranchDiscovery({ ...input, ...(ctx.localConfig.verbose ? { verbose: true } : {}) });
}

/** `git rev-parse --absolute-git-dir` of a slot, for its `lumpcode-last-read` marker. */
function slotGitDir(slotPath: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile('git', ['rev-parse', '--absolute-git-dir'], { cwd: slotPath }, (error, stdout) => resolve(error ? undefined : String(stdout).trim()));
  });
}

async function refreshSlotStatuses(ctx: BranchDiscoveryContext, poolSize: number, moveErrors: Map<string, string>): Promise<void> {
  if (!ctx.status) return;
  for (let index = 0; index < poolSize; index++) {
    const slotPath = discoverySlotPath({ projectRoot: ctx.projectRoot, index });
    const marker = await readRefreshedMarker(slotPath);
    const gitDir = index === 0 || marker ? await slotGitDir(slotPath) : undefined;
    const lastRead = gitDir ? (await fs.readFile(path.join(gitDir, 'lumpcode-last-read'), 'utf8').catch(() => '')).trim() : '';
    const held = (await listLiveWorkerLockHolders({ ...ctx, name: `discoveryWorktreeSlots/${index}` })).length > 0;
    const error = marker ? moveErrors.get(marker.branch) : undefined;
    await ctx.status.setSlot({
      index,
      held,
      ...(marker ? { branch: marker.branch, refreshedSha: marker.sha } : {}),
      ...(lastRead ? { lastReadAt: lastRead } : {}),
      ...(error && marker ? { lastMoveError: { branch: marker.branch, at: new Date().toISOString(), error } } : {}),
    });
  }
}

/**
 * Branch discovery for a batch: one child per branch and at most
 * `maxDiscoveryWorktrees` children at once, a late child of an earlier batch included. Each is
 * awaited at most `readyDelayMs` from its start (a branch that cannot start a child within
 * `readyDelayMs` of the batch is not ready either). A late child is never stopped: the next
 * batch that needs its branch awaits it instead of starting a second one, and uses its read only
 * when fresh: the child started after the tick's last `ls-remote` (it resolved the branch with a
 * newer one), or read the sha that `ls-remote` lists. A stale read, a late child's or this
 * batch's own (a tick listed a new sha while it read), is dropped (logged) and a new child reads
 * the branch; past `readyDelayMs` of the batch, a stale own read leaves the branch not ready. A read serves only the lumps it read: a lump the late child did not
 * read gets a second child once the first ends, else it is `unread` (its items wait).
 */
export async function discoverBranches(
  ctx: BranchDiscoveryContext,
  needs: Map<BranchName, Set<LumpName>>,
): Promise<{ lines: DiscoveredLine[]; notReady: BranchName[]; unread: Map<BranchName, Set<LumpName>> }> {
  const { state, logger } = ctx;
  const readyDelayMs = ctx.readyDelayMs ?? PASS_TWO_READY_DELAY_MS;
  const poolSize = Math.max(1, Math.floor(ctx.localConfig.maxDiscoveryWorktrees ?? ctx.maxParallelRun));
  const runner = ctx.runBranchDiscovery ?? defaultRunner(ctx);
  const batchStart = Date.now();
  const lines: DiscoveredLine[] = [];
  const notReady: BranchName[] = [];
  const unread = new Map<BranchName, Set<LumpName>>();
  const moveErrors = new Map<BranchName, string>();
  let wake: () => void = () => undefined;
  const running = () => [...state.children.values()].filter((child) => child.outcome === undefined).length;

  const startChild = (branch: BranchName, lumps: Set<LumpName>): Child => {
    const child: Child = {
      lumps,
      startedAt: Date.now(),
      promise: runner({
        projectRoot: ctx.projectRoot,
        globalConfigFolderPath: ctx.globalConfigFolderPath,
        logger: logger.child ? logger.child(`[${branch}]`) : logger,
        discovery: { branch, lumps: [...lumps].sort().map((lumpName) => ({ lumpName, triggers: ['cron'] })), maxDiscoveryWorktrees: poolSize },
        ...(ctx.signal ? { signal: ctx.signal } : {}),
      }).catch((error: unknown) => ({ success: false as const, data: String(error) })),
    };
    void child.promise.then((outcome) => {
      child.outcome = outcome;
      wake();
      void refreshSlotStatuses(ctx, poolSize, moveErrors).catch(() => undefined);
    });
    state.children.set(branch, child);
    void refreshSlotStatuses(ctx, poolSize, moveErrors).catch(() => undefined);
    return child;
  };

  const isFresh = (branch: BranchName, child: Child, outcome: ChildOutcome): boolean => {
    const { lsRemoteAt, remoteShas } = ctx.tickState;
    if (lsRemoteAt === undefined || child.startedAt > lsRemoteAt) return true;
    return outcome.success && outcome.data.ok && outcome.data.sha === remoteShas.get(branch);
  };

  const collect = (branch: BranchName, child: Child, outcome: ChildOutcome | undefined, wanted: Set<LumpName>) => {
    if (!outcome) {
      notReady.push(branch);
      logger.warn(`branch ${branch} not ready after ${Math.round(readyDelayMs / 1000)} s (lumps ${[...wanted].sort().join(', ')}): its lines are skipped this batch`);
      return;
    }
    if (state.children.get(branch) === child) state.children.delete(branch);
    if (!outcome.success) {
      notReady.push(branch);
      logger.warn(`branch discovery of ${branch} failed: ${outcome.data}`);
      return;
    }
    if (!outcome.data.ok) {
      notReady.push(branch);
      moveErrors.set(branch, `${outcome.data.stage}: ${outcome.data.error}`);
      logger.warn(`branch ${branch} not ready: ${outcome.data.stage} failed: ${outcome.data.error}`);
      return;
    }
    for (const line of outcome.data.lines) {
      if (!isLumpName(line.lumpName) || !wanted.has(line.lumpName) || line.trigger !== 'cron') continue;
      if (line.error !== undefined) logger.warn(`lump ${line.lumpName} on ${branch}: ${line.error}`);
      else lines.push(line);
    }
    for (const skipped of outcome.data.skipped ?? []) {
      if (!skipped.dynamic) state.noLine.add(noLineKey({ branch, sha: outcome.data.sha, lumpName: skipped.lumpName, localConfig: ctx.localConfig }));
      if (isLumpName(skipped.lumpName) && wanted.has(skipped.lumpName)) logger.verbose(skipped.message);
    }
  };

  const markUnread = (branch: BranchName, lumps: LumpName[], runningChild?: Child) => {
    if (lumps.length === 0) return;
    unread.set(branch, new Set([...(unread.get(branch) ?? []), ...lumps]));
    if (runningChild && runningChild.outcome === undefined && state.children.get(branch) === runningChild) {
      state.waiting.set(branch, new Set([...(state.waiting.get(branch) ?? []), ...lumps]));
    }
    logger.info(`branch ${branch}: lumps ${lumps.join(', ')} not read by the running child; their due items wait`);
  };

  await Promise.all(
    [...needs].map(async ([branch, wanted]) => {
      // The lumps still to read on this branch: a late child may have read only some of them.
      let toRead = new Set(wanted);
      while (toRead.size > 0) {
        let child = state.children.get(branch);
        const own = child === undefined;
        while (!child) {
          if (ctx.signal?.aborted) return;
          if (running() < poolSize) {
            child = startChild(branch, toRead);
            break;
          }
          const left = batchStart + readyDelayMs - Date.now();
          if (left <= 0) {
            notReady.push(branch);
            logger.warn(`branch ${branch} not ready: no discovery worktree slot free within ${Math.round(readyDelayMs / 1000)} s`);
            if (toRead.size < wanted.size) markUnread(branch, [...toRead]);
            return;
          }
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, left);
            const previous = wake;
            wake = () => {
              clearTimeout(timer);
              previous();
              resolve();
            };
          });
          child = state.children.get(branch);
        }
        const reads = [...toRead].filter((lumpName) => child.lumps.has(lumpName));
        const notRead = [...toRead].filter((lumpName) => !child.lumps.has(lumpName));
        if (child.outcome === undefined && reads.length === 0) {
          markUnread(branch, notRead, child);
          return;
        }
        if (child.outcome === undefined) {
          let settled = false;
          await Promise.race([child.promise.then(() => (settled = true)), sleep(readyDelayMs, ctx.signal)]);
          if (!settled) {
            markUnread(branch, notRead, child);
            if (reads.length > 0) collect(branch, child, undefined, new Set(reads));
            return;
          }
        }
        const outcome = child.outcome!;
        const read = outcome.success && outcome.data.ok ? outcome.data : undefined;
        // A late child of an earlier batch, or this batch's own child when a tick listed a new sha while it read
        // (a failed own child is not a read: it stays not ready).
        if ((!own || read) && !isFresh(branch, child, outcome)) {
          if (state.children.get(branch) === child) state.children.delete(branch);
          if (own && Date.now() - batchStart >= readyDelayMs) {
            notReady.push(branch);
            logger.warn(`branch ${branch} not ready: it moved while read (${read!.sha.slice(0, 12)} is older than the last ls-remote)`);
            return;
          }
          logger.info(`branch ${branch}: the ${own ? '' : 'late '}child's read (${read ? read.sha.slice(0, 12) : 'no sha'}) is older than the last ls-remote; dropped, read again`);
          continue;
        }
        collect(branch, child, outcome, new Set(reads));
        toRead = new Set(notRead);
        if (toRead.size > 0) logger.info(`branch ${branch}: lumps ${notRead.join(', ')} not read by the late child; a new child reads them`);
      }
    }),
  );
  // A late child's read is for the next batch that needs its branch; older reads are dropped.
  for (const [branch, child] of state.children) if (child.outcome !== undefined && !needs.has(branch)) state.children.delete(branch);
  await refreshSlotStatuses(ctx, poolSize, moveErrors).catch(() => undefined);
  return { lines, notReady, unread };
}
