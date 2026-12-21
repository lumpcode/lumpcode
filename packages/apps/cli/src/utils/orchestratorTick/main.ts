import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { failure, success, type Failure, type Logger, type Success } from '@lumpcode/core';

import type { DueItemFile, DueItemResult } from '../../types/DueItem';
import type { ResolvedProjectLocalConfig } from '../../types/ResolvedProjectLocalConfig';
import { branchMatchesGitGlob } from '../branchMatchesGitGlob';
import { createFileQueue, parseRunningFileName, type FileQueue } from '../fileQueue';
import { filterLumpNames } from '../filterLumpNames';
import { DEFAULT_GROUP_CRON } from '../groupConfig';
import { dueCronOccurrence, dueItemId, readGroupCronState, writeGroupCronState } from '../groupCronState';
import { isGitRefGlob } from '../isGitRefGlob';
import { buildWeightedCycle } from '../orchestratorPlanner/weightedCycle';
import type { OrchestratorGroupStatus, OrchestratorStatusHandle } from '../orchestratorStatus';
import { readBranchGroups, resolveWatchedGroups, type BranchGroupsRead, type WatchedGroup } from '../readGroupConfigs';
import { refreshRemoteTrackingRefs } from '../refreshRemoteTrackingRefs';
import { resolvePrimaryBranch, resolvePrimaryBranches } from '../resolvePrimaryBranches';
import { sweepSessions as defaultSweepSessions } from '../sweepSessions';
import { groupCronStatePath, workerQueueDirPath } from '../workerPaths';

export type DueQueue = FileQueue<DueItemFile, DueItemResult>;

/** The project's due queue, `~/.lumpcode/workers/<project>/queues/due/`. */
export function openDueQueue(input: { globalConfigFolderPath: string; projectName: string; watchIntervalMs?: number }): DueQueue {
    return createFileQueue<DueItemFile, DueItemResult>({
        queueDir: workerQueueDirPath({ ...input, queue: 'due' }),
        ...(input.watchIntervalMs !== undefined ? { watchIntervalMs: input.watchIntervalMs } : {}),
    });
}

/** What the tick knows between runs; the planner reads it (groups, lump names, last `ls-remote`). */
export type TickState = {
    /** Last successful `ls-remote --heads origin`: every head and its sha. */
    remoteShas: Map<string, string>;
    /** When that `ls-remote` ran (ms): branch counting adds LumpExecutions pushed after it (decision 4). */
    lsRemoteAt?: number;
    /** `primaryBranches`, globs expanded against the last `ls-remote`; the primary first. */
    watchedBranches: string[];
    /** Per watched branch, its last successful read: a failed read keeps it. */
    branchReads: Map<string, { sha: string; groups: BranchGroupsRead; lumpNames: string[] }>;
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

async function lsRemoteHeads(projectRoot: string, timeoutMs: number, signal?: AbortSignal): Promise<Success<Map<string, string>> | Failure<string>> {
    const listed = await git(projectRoot, ['ls-remote', '--heads', 'origin'], timeoutMs, signal);
    if (!listed.success) return listed;
    const heads = new Map<string, string>();
    for (const line of listed.data.split('\n')) {
        const [sha, ref] = line.trim().split(/\s+/);
        if (sha && ref?.startsWith('refs/heads/') && !heads.has(ref.slice(11))) heads.set(ref.slice(11), sha);
    }
    return success(heads);
}

/** Lump folder names under `.lumpcode/lumps/` at `ref` (`git ls-tree`, no worktree). */
export async function listLumpNamesAt(input: { projectRoot: string; ref: string }): Promise<Success<string[]> | Failure<string>> {
    const listed = await git(input.projectRoot, ['ls-tree', input.ref, '.lumpcode/lumps/']);
    if (!listed.success) return listed;
    const names: string[] = [];
    for (const line of listed.data.split('\n')) {
        const match = /^\d+ tree [0-9a-f]+\t(.+)$/.exec(line);
        if (match) names.push(path.posix.basename(match[1]!));
    }
    return success(names.sort());
}

function expandWatchedBranches(localConfig: ResolvedProjectLocalConfig, heads: Map<string, string>): string[] {
    const primary = resolvePrimaryBranch(localConfig);
    const watched: string[] = [];
    for (const entry of resolvePrimaryBranches(localConfig)) {
        const matches = isGitRefGlob(entry)
            ? [...heads.keys()].filter((branch) => branchMatchesGitGlob({ pattern: entry, branch })).sort()
            : [entry];
        for (const branch of matches) if (!watched.includes(branch)) watched.push(branch);
    }
    return [primary, ...watched.filter((branch) => branch !== primary)];
}

/** Whether `branch` matches a `primaryBranches` entry (a name or a glob). */
function isWatchedBranchName(localConfig: ResolvedProjectLocalConfig, branch: string): boolean {
    return resolvePrimaryBranches(localConfig).some((entry) => (isGitRefGlob(entry) ? branchMatchesGitGlob({ pattern: entry, branch }) : entry === branch));
}

/** The branches with a local `refs/remotes/origin/<branch>` tracking ref (`origin/HEAD` aside). */
async function listTrackedBranches(projectRoot: string): Promise<string[]> {
    const listed = await git(projectRoot, ['for-each-ref', '--format=%(refname)', 'refs/remotes/origin/']);
    if (!listed.success) return [];
    const prefix = 'refs/remotes/origin/';
    return listed.data
        .split('\n')
        .filter((ref) => ref.startsWith(prefix))
        .map((ref) => ref.slice(prefix.length))
        .filter((branch) => branch !== 'HEAD');
}

/** The lumps a group covers: the union of lump folders on every watched branch, filtered by include / exclude. */
export function groupCoveredLumps(state: TickState, group: Pick<WatchedGroup, 'config'>): string[] {
    const all = new Set<string>();
    for (const read of state.branchReads.values()) for (const name of read.lumpNames) all.add(name);
    return filterLumpNames({ names: [...all].sort(), include: group.config?.include, exclude: group.config?.exclude });
}

/** Every id in `queued/`, `running/` or `done/`, read from the file names only. */
async function dueIdsOnDisk(queueDir: string): Promise<Set<string>> {
    const ids = new Set<string>();
    for (const folder of ['queued', 'running', 'done'] as const) {
        for (const name of await fs.readdir(path.join(queueDir, folder)).catch(() => [] as string[])) {
            if (name.startsWith('.') || !name.endsWith('.json')) continue;
            const id = folder === 'running' ? parseRunningFileName(name)?.id : name.slice(0, -'.json'.length);
            if (id) ids.add(id);
        }
    }
    return ids;
}

/**
 * A group that cannot fire (`disabled`, invalid, `duplicateId`) has its `lastFiredAt` moved to
 * now at each tick, and a group whose file is gone has its cron state deleted (decision 3): a
 * group that is `ok` again fires at its next occurrence, never at once, after a restart too.
 * Deletion waits for every watched branch to be read (unseen is not gone).
 */
async function advanceIdleGroups(input: { globalConfigFolderPath: string; projectName: string; state: TickState; now: Date; logger: Logger }): Promise<void> {
    const { state, now } = input;
    const ok = new Set(state.groups.filter((group) => group.state === 'ok').map((group) => group.id));
    for (const id of new Set(state.groups.map((group) => group.id))) {
        if (!ok.has(id)) await writeGroupCronState({ ...input, groupId: id, lastFiredAt: now.toISOString() });
    }
    if (!state.readComplete) return;
    const known = new Set(state.groups.map((group) => group.id));
    const groupsDir = path.dirname(groupCronStatePath({ ...input, groupId: 'x' }));
    for (const name of await fs.readdir(groupsDir).catch(() => [] as string[])) {
        if (!name.endsWith('.cron.json') || known.has(name.slice(0, -'.cron.json'.length))) continue;
        await fs.rm(path.join(groupsDir, name), { force: true });
        input.logger.info(`group ${name.slice(0, -'.cron.json'.length)}: file gone, its cron state deleted`);
    }
}

/** Refreshes the watched branches whose sha changed, then reads their groups and lump names; no worktree. */
async function readChangedBranches(input: {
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
    // A watched branch gone on the remote whose tracking ref is still here is refreshed too: its
    // tracking ref is deleted, so the supervisor's cleanup sees its local branch's upstream gone
    // (decision 6a). Read from the refs, not from the last reads, so a branch deleted while no
    // orchestrator ran, or whose refresh failed, is retried at the next tick.
    const gone = (await listTrackedBranches(projectRoot)).filter(
        (branch) => !state.remoteShas.has(branch) && isWatchedBranchName(input.localConfig, branch),
    );
    for (const branch of [...state.branchReads.keys()]) {
        if (!state.watchedBranches.includes(branch) || !state.remoteShas.has(branch)) state.branchReads.delete(branch);
    }
    if (changed.length === 0 && gone.length === 0) return;
    const refreshed = await refreshRemoteTrackingRefs({
        projectRoot,
        branches: [...changed, ...gone],
        gitLock: { globalConfigFolderPath: input.globalConfigFolderPath, gitCwd: projectRoot, lumpName: '__orchestrator__', lockMode: 'wait', projectName: input.projectName, logger },
        ...(input.networkTimeoutMs !== undefined ? { networkTimeoutMs: input.networkTimeoutMs } : {}),
        ...(input.signal ? { signal: input.signal } : {}),
    });
    let toRead = changed;
    if (!refreshed.success) {
        // A branch never read (a restart) is read at its local tracking ref, the last one fetched,
        // rather than not at all; a branch read before keeps that read.
        toRead = changed.filter((branch) => !state.branchReads.has(branch));
        logger.warn(
            `ref refresh of ${[...changed, ...gone].join(', ')} failed, keeping their last groups` +
                `${toRead.length > 0 ? ` (${toRead.join(', ')} read at their local tracking refs)` : ''}: ${refreshed.data}`,
        );
    }
    for (const branch of toRead) {
        const sha = await git(projectRoot, ['rev-parse', '--verify', `refs/remotes/origin/${branch}^{commit}`]);
        if (!sha.success) {
            logger.warn(`origin/${branch} cannot be read, keeping its last groups: ${sha.data}`);
            continue;
        }
        const at = sha.data.trim();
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

/**
 * One tick of the orchestrator (decision 3), every 30 s: one `git ls-remote --heads origin`
 * without a lock (a failure keeps the last shas); the watched branches whose sha changed get
 * their refs refreshed (5f), then their groups (`git show`) and lump names (`git ls-tree`) read.
 * No worktree, no slot move, no user code. Each due group either writes its cycle to the due
 * queue (one item per lump × weight, ids from the occurrence, ids already on disk skipped) then
 * its `lastFiredAt`, or, while it still has items queued or running, writes the missing
 * positions of that half-written cycle, if any, and advances `lastFiredAt` (coalesced). A group
 * that cannot fire starts at now (`advanceIdleGroups`). Returns how many due items it wrote.
 */
export async function runOrchestratorTick(input: {
    projectRoot: string;
    globalConfigFolderPath: string;
    projectName: string;
    localConfig: ResolvedProjectLocalConfig;
    state: TickState;
    dueQueue: DueQueue;
    logger: Logger;
    now?: Date;
    status?: OrchestratorStatusHandle;
    /** Timeout of the tick's `ls-remote` and of its ref refresh (tests shorten it). */
    networkTimeoutMs?: number;
    /** The orchestrator stopping: kills the tick's network calls, which then fail as a network failure does. */
    signal?: AbortSignal;
    /** The session sweep (tests inject it). */
    sweepSessions?: typeof defaultSweepSessions;
}): Promise<{ written: number }> {
    const { projectRoot, globalConfigFolderPath, projectName, state, dueQueue, logger } = input;
    const now = input.now ?? new Date();

    const heads = await lsRemoteHeads(projectRoot, input.networkTimeoutMs ?? TICK_LS_REMOTE_TIMEOUT_MS, input.signal);
    if (heads.success) {
        state.remoteShas = heads.data;
        state.lsRemoteAt = now.getTime();
        state.watchedBranches = expandWatchedBranches(input.localConfig, heads.data);
        await readChangedBranches({
            projectRoot,
            localConfig: input.localConfig,
            globalConfigFolderPath,
            projectName,
            state,
            logger,
            ...(input.networkTimeoutMs !== undefined ? { networkTimeoutMs: input.networkTimeoutMs } : {}),
            ...(input.signal ? { signal: input.signal } : {}),
        });
    } else {
        logger.warn(`ls-remote failed, keeping the last shas: ${heads.data}`);
    }
    // Once per tick, whatever else is due: it hands what it takes to a child and never throws.
    await (input.sweepSessions ?? defaultSweepSessions)({ projectRoot, globalConfigFolderPath, projectName, logger, now }).catch((error: unknown) =>
        logger.warn(`Session sweep failed: ${error instanceof Error ? error.message : String(error)}`));
    state.groups = resolveWatchedGroups([...state.branchReads.values()].map((read) => read.groups));
    state.readComplete = state.lsRemoteAt !== undefined && state.watchedBranches.every((branch) => state.branchReads.has(branch));
    if (!state.readComplete) {
        const unread = state.watchedBranches.filter((branch) => !state.branchReads.has(branch));
        logger.warn(`not every watched branch is read yet (${unread.join(', ') || 'no ls-remote'}): no due item is cancelled for a group or lump not seen`);
    }

    const queueDir = workerQueueDirPath({ globalConfigFolderPath, projectName, queue: 'due' });
    const cronInput = { globalConfigFolderPath, projectName };
    await advanceIdleGroups({ ...cronInput, state, now, logger });
    let written = 0;
    const statuses: OrchestratorGroupStatus[] = [];
    for (const group of state.groups) {
        const cron = group.config?.cron ?? DEFAULT_GROUP_CRON;
        const groupStatus: OrchestratorGroupStatus = {
            id: group.id,
            discoveryBranch: group.discoveryBranch,
            cron,
            state: group.state,
            ...(group.error !== undefined ? { error: group.error } : {}),
        };
        statuses.push(groupStatus);
        if (group.state !== 'ok' || !group.config) continue;

        const cronState = await readGroupCronState({ ...cronInput, groupId: group.id });
        const lastFiredAt = cronState ? new Date(cronState.lastFiredAt) : undefined;
        const occurrence = dueCronOccurrence({ cron, now, ...(lastFiredAt ? { lastFiredAt } : {}) });
        if (occurrence.nextFireAt) groupStatus.nextFireAt = occurrence.nextFireAt.toISOString();
        groupStatus.lastFiredAt = occurrence.lastFiredAt.toISOString();
        if (!occurrence.due) {
            if (cronState?.lastFiredAt !== occurrence.lastFiredAt.toISOString()) {
                await writeGroupCronState({ ...cronInput, groupId: group.id, lastFiredAt: occurrence.lastFiredAt.toISOString() });
            }
            continue;
        }

        const due = occurrence.due;
        const covered = groupCoveredLumps(state, group);
        const cycle = buildWeightedCycle(Object.fromEntries(covered.map((name) => [name, group.config!.weights[name] ?? 1])));
        const write = async (dueAt: Date) => {
            const existing = await dueIdsOnDisk(queueDir);
            const ids: string[] = [];
            for (const [cyclePosition, lumpName] of cycle.entries()) {
                const id = dueItemId(group.id, dueAt, cyclePosition);
                if (existing.has(id)) continue;
                await dueQueue.enqueue({ version: 1, id, createdAt: now.toISOString(), trigger: 'cron', dueAt: dueAt.toISOString(), groupId: group.id, lumpName, cyclePosition });
                ids.push(id);
            }
            written += ids.length;
            return ids;
        };
        // Items of this same occurrence are a cycle a crash cut short: completing it is not a new fire.
        const pending = [...(await dueQueue.list('queued')), ...(await dueQueue.list('running'))].filter(
            ({ item }) => item.groupId === group.id && item.dueAt !== due.toISOString(),
        );
        if (pending.length > 0) {
            // A crash between the due items of the pending occurrence: its missing positions first, so no lump loses its turn.
            // Half-written means its lastFiredAt was never written; a cycle that completed stays as written (a lump
            // added since, or a new weight, waits for the next fire, and a sibling trimmed from done/ is not written again).
            const unfinished = pending.map(({ item }) => item.dueAt).filter((dueAt) => !lastFiredAt || new Date(dueAt) > lastFiredAt);
            for (const dueAt of new Set(unfinished)) {
                const resumed = await write(new Date(dueAt));
                if (resumed.length > 0) logger.info(`group ${group.id}: cycle of ${dueAt} was half-written, ${resumed.length} missing due item(s) written`);
            }
            logger.info(`group ${group.id}: fire at ${due.toISOString()} coalesced (${pending.length} due item(s) of its last cycle still queued or running)`);
        } else {
            for (const name of Object.keys(group.config.weights)) {
                if (!covered.includes(name)) logger.warn(`group ${group.id}: weight for "${name}", a lump the group does not cover`);
            }
            const ids = await write(due);
            logger.info(
                cycle.length === 0
                    ? `group ${group.id}: fired at ${due.toISOString()}, no lump to cover`
                    : `group ${group.id}: fired at ${due.toISOString()}, ${ids.length} due item(s) [${cycle.join(', ')}]${ids.length < cycle.length ? `, ${cycle.length - ids.length} already written` : ''}`,
            );
        }
        await writeGroupCronState({ ...cronInput, groupId: group.id, lastFiredAt: due.toISOString() });
        groupStatus.lastFiredAt = due.toISOString();
    }

    if (input.status) {
        await input.status.setBranches(
            state.watchedBranches.map((branch) => ({ branch, ...(state.remoteShas.has(branch) ? { remoteSha: state.remoteShas.get(branch)! } : {}) })),
        );
        await input.status.setGroups(statuses);
    }
    return { written };
}
