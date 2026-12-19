import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import type { Failure, Logger, Success } from '@lumpcode/core';

import { PASS_TWO_READY_DELAY_MS } from '../../consts';
import type { BranchDiscoveryInput, BranchDiscoveryResult, DiscoveredLine } from '../../types/BranchDiscovery';
import type { DueItemFile, DueItemResult } from '../../types/DueItem';
import type { LumpExecutionFile } from '../../types/LumpExecution';
import type { ResolvedProjectLocalConfig } from '../../types/ResolvedProjectLocalConfig';
import { discoverySlotPath, readRefreshedMarker } from '../ensureDiscoveryWorktreeLatest';
import { newLumpExecutionId, type ExecutionQueue } from '../executionQueue';
import type { ProcessOwner } from '../fileQueue';
import type { GitCommonDirLockContext } from '../gitCommonDirLock';
import { killExecutionLeftovers } from '../killExecutionLeftovers';
import { fingerprintResolvedLocalConfig } from '../localConfigFingerprint';
import { lumpExecutionBranchSuffix } from '../lumpBranchName';
import { groupCoveredLumps, type DueQueue, type TickState } from '../orchestratorTick';
import type { OrchestratorStatusHandle } from '../orchestratorStatus';
import { spawnBranchDiscovery } from '../spawnBranchDiscovery';
import { acquireContextReservationLock, listLiveWorkerLockHolders } from '../workerLocks';
import { buildPlanningQueues, openLumpBranches, readReservations, recoverExecutionOrphans } from '../lumpExecutionPlanning';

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

/** One branch discovery child; a late one outlives its batch (decision 4b). `startedAt` (ms) tells whether its read is fresh. */
type Child = { lumps: Set<string>; startedAt: number; promise: Promise<ChildOutcome>; outcome?: ChildOutcome };

/**
 * Planner state kept across batches: children by branch, late ones included, and the lumps a
 * branch gave no line for (disabled, or not one of its discovery branches), by sha and local
 * config hash, so that branch is not read again for them until it moves.
 */
export type PlannerState = {
    children: Map<string, Child>;
    noLine: Set<string>;
    /**
     * Per branch, the lumps a running child does not read: their due items stay in queued/
     * (not claimed, so they hold no capacity) until that child ends; the next batch (at most
     * the queue watch period later) claims them.
     */
    waiting: Map<string, Set<string>>;
};

export function createPlannerState(): PlannerState {
    return { children: new Map(), noLine: new Set(), waiting: new Map() };
}

/** True while a running child of some branch does not read this lump: its items wait unclaimed. */
function waitsForRunningChild(state: PlannerState, lumpName: string): boolean {
    for (const [branch, lumps] of state.waiting) {
        if (state.children.get(branch)?.outcome !== undefined || !state.children.has(branch)) {
            state.waiting.delete(branch);
            continue;
        }
        if (lumps.has(lumpName)) return true;
    }
    return false;
}

function noLineKey(input: { branch: string; sha: string; lumpName: string; localConfig: ResolvedProjectLocalConfig }): string {
    return [input.branch, input.sha, input.lumpName, fingerprintResolvedLocalConfig(input.localConfig)].join('\0');
}

export type PlannerContext = {
    projectRoot: string;
    globalConfigFolderPath: string;
    projectName: string;
    localConfig: ResolvedProjectLocalConfig;
    /** `start --maxParallelRun` or `local.json`. */
    maxParallelRun: number;
    owner: ProcessOwner;
    dueQueue: DueQueue;
    executionQueue: ExecutionQueue;
    /** The tick's last read: groups, lump names per branch, last `ls-remote`. */
    tickState: TickState;
    state: PlannerState;
    logger: Logger;
    status?: OrchestratorStatusHandle;
    /** Default `PASS_TWO_READY_DELAY_MS` (60 s); injected short in tests. */
    readyDelayMs?: number;
    runBranchDiscovery?: BranchDiscoveryRunner;
    /** Default `killExecutionLeftovers` (injected in tests). */
    killLeftovers?: typeof killExecutionLeftovers;
    /** Stops waiting for children: the claimed due items are re-queued. */
    signal?: AbortSignal;
};

export type PlanBatchResult = {
    claimed: number;
    planned: string[];
    nothingToDo: number;
    cancelled: number;
    /** Due items put back in `queued/`: their lump was not read by the branch's running child. */
    waiting: number;
    notReadyBranches: string[];
};

function nowIso(): string {
    return new Date().toISOString();
}

function byBatchOrder(a: DueItemFile, b: DueItemFile): number {
    return a.dueAt.localeCompare(b.dueAt) || a.groupId.localeCompare(b.groupId) || a.cyclePosition - b.cyclePosition;
}

/** `cancelled` with its reason when the item's group (tick's last read) is gone, disabled or no longer covers its lump. */
function groupCancellation(tickState: TickState, item: DueItemFile): string | undefined {
    const groups = tickState.groups.filter((group) => group.id === item.groupId);
    const group = groups.find((candidate) => candidate.state === 'ok') ?? groups[0];
    if (!group) return `group ${item.groupId} is gone`;
    if (group.state === 'disabled') return `group ${item.groupId} is disabled`;
    if (group.state !== 'ok') return `group ${item.groupId} is gone (${group.state}${group.error ? `: ${group.error}` : ''})`;
    if (!groupCoveredLumps(tickState, group).includes(item.lumpName)) return `group ${item.groupId} no longer covers lump ${item.lumpName}`;
    return undefined;
}

function defaultRunner(ctx: PlannerContext): BranchDiscoveryRunner {
    return (input) => spawnBranchDiscovery({ ...input, ...(ctx.localConfig.verbose ? { verbose: true } : {}) });
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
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

/** `git rev-parse --absolute-git-dir` of a slot, for its `lumpcode-last-read` marker. */
function slotGitDir(slotPath: string): Promise<string | undefined> {
    return new Promise((resolve) => {
        execFile('git', ['rev-parse', '--absolute-git-dir'], { cwd: slotPath }, (error, stdout) => resolve(error ? undefined : String(stdout).trim()));
    });
}

async function refreshSlotStatuses(ctx: PlannerContext, poolSize: number, moveErrors: Map<string, string>): Promise<void> {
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
            ...(error && marker ? { lastMoveError: { branch: marker.branch, at: nowIso(), error } } : {}),
        });
    }
}

/**
 * Branch discovery for a batch (decisions 4, 4b, 5a): one child per branch and at most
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
async function discoverBranches(
    ctx: PlannerContext,
    needs: Map<string, Set<string>>,
): Promise<{ lines: DiscoveredLine[]; notReady: string[]; unread: Map<string, Set<string>> }> {
    const { state, logger } = ctx;
    const readyDelayMs = ctx.readyDelayMs ?? PASS_TWO_READY_DELAY_MS;
    const poolSize = Math.max(1, Math.floor(ctx.localConfig.maxDiscoveryWorktrees ?? ctx.maxParallelRun));
    const runner = ctx.runBranchDiscovery ?? defaultRunner(ctx);
    const batchStart = Date.now();
    const lines: DiscoveredLine[] = [];
    const notReady: string[] = [];
    const unread = new Map<string, Set<string>>();
    const moveErrors = new Map<string, string>();
    let wake: () => void = () => undefined;
    const running = () => [...state.children.values()].filter((child) => child.outcome === undefined).length;

    const startChild = (branch: string, lumps: Set<string>): Child => {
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

    const isFresh = (branch: string, child: Child, outcome: ChildOutcome): boolean => {
        const { lsRemoteAt, remoteShas } = ctx.tickState;
        if (lsRemoteAt === undefined || child.startedAt > lsRemoteAt) return true;
        return outcome.success && outcome.data.ok && outcome.data.sha === remoteShas.get(branch);
    };

    const collect = (branch: string, child: Child, outcome: ChildOutcome | undefined, wanted: Set<string>) => {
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
            if (!wanted.has(line.lumpName) || line.trigger !== 'cron') continue;
            if (line.error !== undefined) logger.warn(`lump ${line.lumpName} on ${branch}: ${line.error}`);
            else lines.push(line);
        }
        for (const skipped of outcome.data.skipped ?? []) {
            state.noLine.add(noLineKey({ branch, sha: outcome.data.sha, lumpName: skipped.lumpName, localConfig: ctx.localConfig }));
            if (wanted.has(skipped.lumpName)) logger.verbose(skipped.message);
        }
    };

    const markUnread = (branch: string, lumps: string[], runningChild?: Child) => {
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
                    // The running child reads none of these lumps: waiting on it gains nothing.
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

/** A due item whose planning stopped midway: `planned` when its LumpExecution exists, else back to `queued/`. */
export async function settleDueItem(ctx: Pick<PlannerContext, 'executionQueue' | 'logger'>, item: DueItemFile): Promise<{ requeue: true } | { result: DueItemResult }> {
    const executions = [
        ...(await ctx.executionQueue.list('queued')),
        ...(await ctx.executionQueue.list('running')),
        ...(await ctx.executionQueue.list('done')),
    ];
    const filled = executions.find(({ item: execution }) => execution.dueItemId === item.id);
    if (filled) {
        ctx.logger.info(`due item ${item.id} recovered: already planned as ${filled.item.id}`);
        return { result: { status: 'planned', finishedAt: nowIso(), lumpExecutionId: filled.item.id } };
    }
    ctx.logger.info(`due item ${item.id} recovered: re-queued`);
    return { requeue: true };
}

/** Re-queues the due queue's orphans, or completes one already planned (decision 10): the planner before each batch, the supervisor at its start. */
export async function recoverDueOrphans(ctx: Pick<PlannerContext, 'dueQueue' | 'executionQueue' | 'logger'>): Promise<void> {
    await ctx.dueQueue.recoverOrphans((item) => settleDueItem(ctx, item));
}

/**
 * After a batch failed: its due items this process still holds in `running/` are settled like
 * orphans. Orphan recovery never takes them (their owner, this process, is alive), and the tick
 * would coalesce their group's fires for as long as they stay there.
 */
async function releaseHeldDueItems(ctx: PlannerContext, batch: DueItemFile[]): Promise<void> {
    const ids = new Set(batch.map((item) => item.id));
    for (const { item, owner, orphan } of await ctx.dueQueue.list('running')) {
        if (orphan || !ids.has(item.id) || owner?.pid !== ctx.owner.pid || owner.startId !== ctx.owner.startId) continue;
        const settled = await settleDueItem(ctx, item);
        if ('requeue' in settled) await ctx.dueQueue.requeue(item.id, item);
        else await ctx.dueQueue.complete(item.id, settled.result);
    }
}

/** The worker's LumpExecutions queued or running (a `dueItemId`; `lumpcode run` ones are not the worker's). */
async function workerExecutionCount(queue: ExecutionQueue): Promise<number> {
    const entries = [...(await queue.list('queued')), ...(await queue.list('running'))];
    return entries.filter(({ item }) => item.dueItemId !== undefined).length;
}

/**
 * One batch of the planner (decisions 4, 4a, 4b, 6, 10, 12): recovers the due queue's orphans,
 * claims the first n due items (`dueAt`, group, `cyclePosition`), n = `maxParallelRun` minus the
 * worker's LumpExecutions queued or running; runs branch discovery for each candidate branch
 * of their lumps (the watched branches where the lump folder exists); then, under the context
 * reservation lock only, recovers the execution queue's orphans, excludes reserved contexts,
 * builds one planning queue per lump and fills: each due item in order takes the next entry of
 * its lump's queue as a LumpExecution (`dueItemId`, `branchSuffix`), else ends `nothingToDo`
 * (or goes back to `queued/` when a running child did not read its lump); right before that
 * write, one whose group (tick's last read) is gone, disabled or no longer covers its lump ends
 * `cancelled` and takes no contexts.
 */
export async function planBatch(ctx: PlannerContext): Promise<PlanBatchResult> {
    const { dueQueue, executionQueue, tickState, logger } = ctx;
    const result: PlanBatchResult = { claimed: 0, planned: [], nothingToDo: 0, cancelled: 0, waiting: 0, notReadyBranches: [] };
    if (tickState.lsRemoteAt === undefined) return result;

    await recoverDueOrphans(ctx);
    const n = ctx.maxParallelRun - (await workerExecutionCount(executionQueue));
    if (n <= 0) return result;
    const queued = (await dueQueue.list('queued')).map(({ item }) => item).sort(byBatchOrder);
    const batch: DueItemFile[] = [];
    for (const item of queued) {
        if (batch.length >= n) break;
        // Until every watched branch is read, an item whose group or lump is not seen waits:
        // it may only be unread, never cancel it for that.
        if (!tickState.readComplete && groupCancellation(tickState, item) !== undefined) continue;
        // Its lump is not read by a branch's running child: it waits unclaimed, holding no capacity.
        if (waitsForRunningChild(ctx.state, item.lumpName)) continue;
        if (await dueQueue.claim(item.id, ctx.owner)) batch.push(item);
    }
    result.claimed = batch.length;
    if (batch.length === 0) return result;
    logger.info(`batch of ${batch.length} due item(s) (capacity ${n}): ${batch.map((item) => item.id).join(', ')}`);
    try {
        return await planClaimedBatch(ctx, batch, result);
    } catch (error) {
        await releaseHeldDueItems(ctx, batch).catch((releaseError: unknown) =>
            logger.error(`batch failed and its due items could not be released: ${String(releaseError)}`),
        );
        throw error;
    }
}

async function planClaimedBatch(ctx: PlannerContext, batch: DueItemFile[], result: PlanBatchResult): Promise<PlanBatchResult> {
    const { dueQueue, executionQueue, tickState, logger } = ctx;
    const complete = (item: DueItemFile, done: Omit<DueItemResult, 'finishedAt'>) => dueQueue.complete(item.id, { ...done, finishedAt: nowIso() });

    // The group is checked at the fill, right before each LumpExecution is written (decision 4).
    const live = batch;

    // Candidate branches per lump: the watched branches where its folder exists (ls-tree, cached by sha).
    const needs = new Map<string, Set<string>>();
    const candidates = new Map<string, string[]>();
    for (const lumpName of new Set(live.map((item) => item.lumpName))) {
        const branches = tickState.watchedBranches.filter((branch) => {
            const read = tickState.branchReads.get(branch);
            if (!read?.lumpNames.includes(lumpName)) return false;
            return !ctx.state.noLine.has(noLineKey({ branch, sha: read.sha, lumpName, localConfig: ctx.localConfig }));
        });
        candidates.set(lumpName, branches);
        for (const branch of branches) needs.set(branch, (needs.get(branch) ?? new Set()).add(lumpName));
    }
    const discovered = await discoverBranches(ctx, needs);
    result.notReadyBranches = discovered.notReady;

    if (ctx.signal?.aborted) {
        for (const item of live) await dueQueue.requeue(item.id, item);
        return result;
    }

    const lock = await acquireContextReservationLock({ globalConfigFolderPath: ctx.globalConfigFolderPath, projectName: ctx.projectName, logger });
    if (!lock.success) {
        logger.error(`context reservation lock: ${lock.data.message}; due items re-queued`);
        for (const item of live) await dueQueue.requeue(item.id, item);
        return result;
    }
    try {
        const gitLock: GitCommonDirLockContext = {
            globalConfigFolderPath: ctx.globalConfigFolderPath,
            gitCwd: ctx.projectRoot,
            lumpName: '__orchestrator__',
            lockMode: 'wait',
            projectName: ctx.projectName,
            logger,
        };
        await recoverExecutionOrphans({ queue: executionQueue, projectRoot: ctx.projectRoot, gitLock, logger, ...(ctx.killLeftovers ? { killLeftovers: ctx.killLeftovers } : {}) });
        const reservations = await readReservations(executionQueue);
        const reserved = new Map([...reservations.contexts].map(([lumpName, held]) => [lumpName, new Set(held.keys())]));
        const demand = new Map<string, number>();
        for (const item of live) demand.set(item.lumpName, (demand.get(item.lumpName) ?? 0) + 1);

        // Branch cap (decision 4), counted from the tick's last ls-remote: no network call under the lock.
        const openBranches = new Map<string, number>();
        const done = (await executionQueue.list('done')).map(({ item }) => item);
        for (const lumpName of demand.keys()) {
            if (!discovered.lines.some((line) => line.lumpName === lumpName && line.maximumNumberOfConcurrentBranches !== undefined)) continue;
            const open = await openLumpBranches({
                projectRoot: ctx.projectRoot,
                lumpName,
                remoteHeads: tickState.remoteShas,
                listedAt: tickState.lsRemoteAt ?? 0,
                reservations,
                done,
            });
            openBranches.set(lumpName, open.length);
        }

        const capped = new Set<string>();
        const queues = buildPlanningQueues({ lines: discovered.lines, reserved, openBranches, demand, onCap: (lumpName) => capped.add(lumpName) });

        for (const item of live) {
            // The tick's last read, at most one tick old: a group changed during branch discovery is seen here.
            const reason = groupCancellation(tickState, item);
            if (reason !== undefined) {
                if (!tickState.readComplete) {
                    await dueQueue.requeue(item.id, item);
                    continue;
                }
                // Its planning queue entry is not taken: those contexts stay free for the next item of the lump.
                await complete(item, { status: 'cancelled', message: reason });
                result.cancelled++;
                logger.info(`due item ${item.id} cancelled: ${reason}`);
                continue;
            }
            const entry = queues.get(item.lumpName)?.shift();
            const notReadBy = (candidates.get(item.lumpName) ?? []).filter((branch) => discovered.unread.get(branch)?.has(item.lumpName));
            if (!entry && notReadBy.length > 0) {
                await dueQueue.requeue(item.id, item);
                result.waiting++;
                logger.info(`due item ${item.id}: not ready, lump ${item.lumpName} not read by the running child (${notReadBy.join(', ')}); back in queued/`);
                continue;
            }
            if (!entry) {
                const lumpLines = discovered.lines.filter((line) => line.lumpName === item.lumpName);
                const notReady = (candidates.get(item.lumpName) ?? []).filter((branch) => discovered.notReady.includes(branch));
                const message = capped.has(item.lumpName)
                    ? `maximumNumberOfConcurrentBranches reached for lump ${item.lumpName}`
                    : lumpLines.length === 0 && notReady.length > 0
                      ? `no ready line for lump ${item.lumpName} (${notReady.join(', ')} not ready)`
                      : `no free context for lump ${item.lumpName}`;
                await complete(item, { status: 'nothingToDo', message });
                result.nothingToDo++;
                logger.info(`due item ${item.id}: nothing to do (${message})`);
                continue;
            }
            const id = newLumpExecutionId();
            const lumpExecution: LumpExecutionFile = {
                version: 1,
                id,
                createdAt: nowIso(),
                dueItemId: item.id,
                trigger: 'cron',
                groupId: item.groupId,
                lumpName: item.lumpName,
                discoveryBranch: entry.line.discoveryBranch,
                plannedSha: entry.line.sha,
                baseBranch: entry.line.baseBranch,
                contextNames: entry.contextNames,
                branchSuffix: lumpExecutionBranchSuffix({ lumpExecutionId: id, contextNames: entry.contextNames }),
            };
            // The LumpExecution first: a crash before the due item completes is resolved by orphan recovery.
            await executionQueue.enqueue(lumpExecution);
            await complete(item, { status: 'planned', lumpExecutionId: id });
            result.planned.push(id);
            logger.info(`due item ${item.id}: planned ${id} (lump ${item.lumpName}, ${entry.line.discoveryBranch}, contexts ${entry.contextNames.join(', ')})`);
        }
    } finally {
        await lock.data();
    }
    return result;
}

export type PlannerLoop = {
    /** Asks for a batch (the due queue's watch, an executor's end, the tick). */
    wake(): void;
    /** Aborts the loop and in-flight branch discovery, and resolves once they ended. */
    stop(): Promise<void>;
};

/**
 * The planner loop (decision 4): woken by the due queue's watch, a change in the execution
 * queue (an executor's end) or `wake()`; after a batch that claimed items it plans again at once.
 * A batch is planned once: a late branch discovery child ending wakes nothing.
 */
export function runPlannerLoop(ctx: PlannerContext & { onBatch?: (result: PlanBatchResult) => void; watchIntervalMs?: number }): PlannerLoop {
    const controller = new AbortController();
    const signal = ctx.signal ? AbortSignal.any([ctx.signal, controller.signal]) : controller.signal;
    let pending = true;
    let notify: () => void = () => undefined;
    const wake = () => {
        pending = true;
        notify();
    };
    const unwatch = [ctx.dueQueue.watch(wake), ctx.executionQueue.watch(wake)];
    signal.addEventListener('abort', () => notify(), { once: true });
    const loop = (async () => {
        while (!signal.aborted) {
            if (!pending) {
                await new Promise<void>((resolve) => (notify = resolve));
                notify = () => undefined;
                continue;
            }
            pending = false;
            try {
                const batch = await planBatch({ ...ctx, signal });
                ctx.onBatch?.(batch);
                if (batch.claimed > 0) pending = true;
            } catch (error) {
                ctx.logger.error(`batch failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
                await sleep(1_000, signal);
            }
        }
    })();
    return {
        wake,
        async stop() {
            controller.abort();
            for (const stopWatching of unwatch) stopWatching();
            await loop;
            // The abort above signals the children too: wait for them to exit before the
            // orchestrator releases its lock, so no slot move outlives a stop.
            await Promise.allSettled(
                [...ctx.state.children.values()]
                    .filter((child) => child.outcome === undefined)
                    .map((child) => child.promise),
            );
        },
    };
}
