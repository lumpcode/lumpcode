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
  /** Called when a slot move fails at `stage: 'fetch'`. */
  onFetchFailure?: () => void;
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

/** One `discoverBranches` call: its settings, what it found, and the branches waiting for a free slot. */
function openBatch(ctx: BranchDiscoveryContext) {
  return {
    ctx,
    readyDelayMs: ctx.readyDelayMs ?? PASS_TWO_READY_DELAY_MS,
    poolSize: Math.max(1, Math.floor(ctx.localConfig.maxDiscoveryWorktrees ?? ctx.maxParallelRun)),
    runner: ctx.runBranchDiscovery ?? defaultRunner(ctx),
    startedAt: Date.now(),
    lines: [] as DiscoveredLine[],
    notReady: [] as BranchName[],
    unread: new Map<BranchName, Set<LumpName>>(),
    moveErrors: new Map<BranchName, string>(),
    /** Called when a child this batch started ends. */
    slotWaiters: new Set<() => void>(),
  };
}

type Batch = ReturnType<typeof openBatch>;

/** What the per-branch helpers of a batch share. */
type OnBranch = { batch: Batch; branch: BranchName };

/** `git rev-parse --absolute-git-dir` of a slot, for its `lumpcode-last-read` marker. */
function slotGitDir(slotPath: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile('git', ['rev-parse', '--absolute-git-dir'], { cwd: slotPath }, (error, stdout) => resolve(error ? undefined : String(stdout).trim()));
  });
}

async function refreshSlotStatuses({ ctx, poolSize, moveErrors }: Batch): Promise<void> {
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

function startChild({ batch, branch, lumps }: OnBranch & { lumps: Set<LumpName> }): Child {
  const { ctx } = batch;
  const child: Child = {
    lumps,
    startedAt: Date.now(),
    promise: batch.runner({
      projectRoot: ctx.projectRoot,
      globalConfigFolderPath: ctx.globalConfigFolderPath,
      logger: ctx.logger.child ? ctx.logger.child(`[${branch}]`) : ctx.logger,
      discovery: { branch, lumps: [...lumps].sort().map((lumpName) => ({ lumpName, triggers: ['cron'] })), maxDiscoveryWorktrees: batch.poolSize },
      ...(ctx.signal ? { signal: ctx.signal } : {}),
    }).catch((error: unknown) => ({ success: false as const, data: String(error) })),
  };
  void child.promise.then((outcome) => {
    child.outcome = outcome;
    for (const wake of batch.slotWaiters) wake();
    void refreshSlotStatuses(batch).catch(() => undefined);
  });
  ctx.state.children.set(branch, child);
  void refreshSlotStatuses(batch).catch(() => undefined);
  return child;
}

/** Resolves when a child this batch started ends, or after `ms`. */
function waitForSlot(batch: Batch, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(wake, ms);
    function wake() {
      clearTimeout(timer);
      batch.slotWaiters.delete(wake);
      resolve();
    }
    batch.slotWaiters.add(wake);
  });
}

/** Starts a child once fewer than `poolSize` run; `noSlot` when none frees up within `readyDelayMs` of the batch. */
async function startChildWhenSlotFree(input: OnBranch & { lumps: Set<LumpName> }): Promise<Child | 'aborted' | 'noSlot'> {
  const { batch, branch } = input;
  const { state, signal } = batch.ctx;
  for (;;) {
    if (signal?.aborted) return 'aborted';
    if ([...state.children.values()].filter((child) => child.outcome === undefined).length < batch.poolSize) return startChild(input);
    const left = batch.startedAt + batch.readyDelayMs - Date.now();
    if (left <= 0) return 'noSlot';
    await waitForSlot(batch, left);
    const child = state.children.get(branch);
    if (child) return child;
  }
}

/**
 * Drops a finished child's read older than the tick's last `ls-remote` (the child started before
 * it and did not read the sha it lists): `readAgain`, or `notReady` when this batch's own read is
 * stale past `readyDelayMs` of the batch. A failed own child is not a read: it is never stale.
 */
function dropStaleRead({ batch, branch, child, own }: OnBranch & { child: Child; own: boolean }): 'readAgain' | 'notReady' | undefined {
  const { lsRemoteAt, remoteShas } = batch.ctx.tickState;
  if (lsRemoteAt === undefined || child.startedAt > lsRemoteAt) return undefined;
  const sha = child.outcome?.success && child.outcome.data.ok ? child.outcome.data.sha : undefined;
  if (sha === undefined ? own : sha === remoteShas.get(branch)) return undefined;
  if (own && Date.now() - batch.startedAt >= batch.readyDelayMs) {
    batch.notReady.push(branch);
    batch.ctx.logger.warn(`branch ${branch} not ready: it moved while read (${sha?.slice(0, 12)} is older than the last ls-remote)`);
    return 'notReady';
  }
  batch.ctx.logger.info(`branch ${branch}: the ${own ? '' : 'late '}child's read (${sha?.slice(0, 12) ?? 'no sha'}) is older than the last ls-remote; dropped, read again`);
  return 'readAgain';
}

/** Adds a finished child's lines for `wanted`; a failed child or a failed slot move leaves the branch not ready. */
function collect({ batch, branch, outcome, wanted }: OnBranch & { outcome: ChildOutcome; wanted: Set<LumpName> }): void {
  const { state, logger, localConfig } = batch.ctx;
  if (!outcome.success) {
    batch.notReady.push(branch);
    logger.warn(`branch discovery of ${branch} failed: ${outcome.data}`);
    return;
  }
  if (!outcome.data.ok) {
    batch.notReady.push(branch);
    batch.moveErrors.set(branch, `${outcome.data.stage}: ${outcome.data.error}`);
    if (outcome.data.stage === 'fetch') batch.ctx.onFetchFailure?.();
    logger.warn(`branch ${branch} not ready: ${outcome.data.stage} failed: ${outcome.data.error}`);
    return;
  }
  for (const line of outcome.data.lines) {
    if (!isLumpName(line.lumpName) || !wanted.has(line.lumpName) || line.trigger !== 'cron') continue;
    if (line.error !== undefined) logger.warn(`lump ${line.lumpName} on ${branch}: ${line.error}`);
    else batch.lines.push(line);
  }
  for (const skipped of outcome.data.skipped ?? []) {
    if (!skipped.dynamic) state.noLine.add(noLineKey({ branch, sha: outcome.data.sha, lumpName: skipped.lumpName, localConfig }));
    if (isLumpName(skipped.lumpName) && wanted.has(skipped.lumpName)) logger.verbose(skipped.message);
  }
}

/** Lumps a running child does not read: `unread` for this batch, and their items wait while that child runs. */
function markUnread({ batch, branch, lumps, runningChild }: OnBranch & { lumps: LumpName[]; runningChild?: Child }): void {
  if (lumps.length === 0) return;
  const { state, logger } = batch.ctx;
  batch.unread.set(branch, new Set([...(batch.unread.get(branch) ?? []), ...lumps]));
  if (runningChild && runningChild.outcome === undefined && state.children.get(branch) === runningChild) {
    state.waiting.set(branch, new Set([...(state.waiting.get(branch) ?? []), ...lumps]));
  }
  logger.info(`branch ${branch}: lumps ${lumps.join(', ')} not read by the running child; their due items wait`);
}

/**
 * The child's outcome, awaited at most `readyDelayMs`. While it still runs, the lumps it does not
 * read wait, and the branch is not ready for the lumps it reads.
 */
async function awaitOutcome(input: OnBranch & { child: Child; reads: LumpName[]; notRead: LumpName[] }): Promise<ChildOutcome | undefined> {
  const { batch, branch, child, reads } = input;
  if (child.outcome === undefined && reads.length > 0) await Promise.race([child.promise, sleep(batch.readyDelayMs, batch.ctx.signal)]);
  if (child.outcome !== undefined) return child.outcome;
  markUnread({ batch, branch, lumps: input.notRead, runningChild: child });
  if (reads.length > 0) {
    batch.notReady.push(branch);
    batch.ctx.logger.warn(`branch ${branch} not ready after ${Math.round(batch.readyDelayMs / 1000)} s (lumps ${reads.sort().join(', ')}): its lines are skipped this batch`);
  }
  return undefined;
}

/**
 * Reads `wanted` on one branch into the batch: awaits its late child or starts one, drops a stale
 * read and reads again, and starts a new child for the lumps a late child did not read.
 */
async function readBranch({ batch, branch, wanted }: OnBranch & { wanted: Set<LumpName> }): Promise<void> {
  const { state, logger } = batch.ctx;
  let toRead = new Set(wanted);
  while (toRead.size > 0) {
    const late = state.children.get(branch);
    const child = late ?? (await startChildWhenSlotFree({ batch, branch, lumps: toRead }));
    if (child === 'aborted') return;
    if (child === 'noSlot') {
      batch.notReady.push(branch);
      logger.warn(`branch ${branch} not ready: no discovery worktree slot free within ${Math.round(batch.readyDelayMs / 1000)} s`);
      if (toRead.size < wanted.size) markUnread({ batch, branch, lumps: [...toRead] });
      return;
    }
    const reads = [...toRead].filter((lumpName) => child.lumps.has(lumpName));
    const notRead = [...toRead].filter((lumpName) => !child.lumps.has(lumpName));
    const outcome = await awaitOutcome({ batch, branch, child, reads, notRead });
    if (outcome === undefined) return;
    if (state.children.get(branch) === child) state.children.delete(branch);
    const stale = dropStaleRead({ batch, branch, child, own: late === undefined });
    if (stale === 'notReady') return;
    if (stale === 'readAgain') continue;
    collect({ batch, branch, outcome, wanted: new Set(reads) });
    toRead = new Set(notRead);
    if (toRead.size > 0) logger.info(`branch ${branch}: lumps ${notRead.join(', ')} not read by the late child; a new child reads them`);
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
  const batch = openBatch(ctx);
  await Promise.all([...needs].map(([branch, wanted]) => readBranch({ batch, branch, wanted })));
  // A late child's read is for the next batch that needs its branch; older reads are dropped.
  for (const [branch, child] of ctx.state.children) if (child.outcome !== undefined && !needs.has(branch)) ctx.state.children.delete(branch);
  await refreshSlotStatuses(batch).catch(() => undefined);
  return { lines: batch.lines, notReady: batch.notReady, unread: batch.unread };
}
