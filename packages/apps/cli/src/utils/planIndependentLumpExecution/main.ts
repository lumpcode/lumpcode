import { failure, success, type Failure, type Logger, type Success } from '@lumpcode/core';

import type { DiscoveredLine } from '../../types/BranchDiscovery';
import type { LumpExecution, LumpExecutionFile } from '../../types/LumpExecution';
import { listOpenLumpBranches } from '../countOpenLumpBranches';
import { newLumpExecutionId, openExecutionQueue, type ExecutionQueue } from '../executionQueue';
import type { ProcessOwner } from '../fileQueue';
import type { GitCommonDirLockContext } from '../gitCommonDirLock';
import { killExecutionLeftovers } from '../killExecutionLeftovers';
import { lumpBranchName, lumpExecutionBranchSuffix } from '../lumpBranchName';
import { acquireContextReservationLock } from '../workerLocks';

export type PlanIndependentLumpExecutionResult =
    | { kind: 'planned'; lumpExecution: LumpExecution; notes: string[] }
    | { kind: 'nothingToDo'; message: string; notes: string[] };

type Reservation = { lumpExecutionId: string; queued: boolean };

function nowIso(): string {
    return new Date().toISOString();
}

/** Best first: lowest best free priority, then the lump's discovery rule order, then discovery order. */
function rankLines(candidates: Array<{ line: DiscoveredLine; free: DiscoveredLine['contexts']; order: number }>) {
    return [...candidates].sort(
        (a, b) =>
            a.free[0]!.priority - b.free[0]!.priority ||
            (a.line.discoveryRuleIndex ?? Number.MAX_SAFE_INTEGER) - (b.line.discoveryRuleIndex ?? Number.MAX_SAFE_INTEGER) ||
            a.order - b.order,
    );
}

function sortByPriority(contexts: DiscoveredLine['contexts']): DiscoveredLine['contexts'] {
    return [...contexts].sort((a, b) => a.priority - b.priority);
}

function heldNote(lumpName: string, contextName: string, reservation: Reservation): string {
    return reservation.queued
        ? `Context "${contextName}" of lump "${lumpName}" is reserved by queued LumpExecution ${reservation.lumpExecutionId}; ` +
              `run \`lumpcode cancel ${reservation.lumpExecutionId}\` to release it.`
        : `Context "${contextName}" of lump "${lumpName}" is running in LumpExecution ${reservation.lumpExecutionId}.`;
}

/**
 * The reserving part of `lumpcode run` (decision 7), under the context reservation lock only:
 * recovers the execution queue's orphans (`killExecutionLeftovers`, then `done/` as orphaned),
 * excludes the contexts of every `queued/` and `running/` LumpExecution of the lump, picks the
 * `discoveryBranch` line or the best one (strict priority, ties in discovery rule order), takes
 * up to `numberOfContextsPerBranch` free contexts or the one `contextName`, checks
 * `maximumNumberOfConcurrentBranches` as decision 4 counts it (reached: Failure naming the cap
 * and the branches), and writes the LumpExecution straight into `running/` under `owner`.
 * Never writes a due item. Lines come from branch discovery; this loads no user code.
 */
export async function planIndependentLumpExecution(input: {
    projectRoot: string;
    globalConfigFolderPath: string;
    projectName: string;
    lumpName: string;
    lines: DiscoveredLine[];
    owner: ProcessOwner;
    logger: Logger;
    discoveryBranch?: string;
    contextName?: string;
    queue?: ExecutionQueue;
    /** Default: `killExecutionLeftovers` (injected in tests). */
    killLeftovers?: typeof killExecutionLeftovers;
    lockWaitTimeoutMs?: number;
}): Promise<Success<PlanIndependentLumpExecutionResult> | Failure<string>> {
    const { projectRoot, globalConfigFolderPath, projectName, lumpName, logger, contextName } = input;
    const queue = input.queue ?? openExecutionQueue({ globalConfigFolderPath, projectName });
    const killLeftovers = input.killLeftovers ?? killExecutionLeftovers;
    const gitLock: GitCommonDirLockContext = { globalConfigFolderPath, gitCwd: projectRoot, lumpName, lockMode: 'wait', projectName, logger };

    const lock = await acquireContextReservationLock({
        globalConfigFolderPath,
        projectName,
        logger,
        ...(input.lockWaitTimeoutMs !== undefined ? { waitTimeoutMs: input.lockWaitTimeoutMs } : {}),
    });
    if (!lock.success) return failure(lock.data.message);
    try {
        // Orphans first, so every queued/ and running/ file left reserves (decisions 6, 10).
        await queue.recoverOrphans(async (item) => {
            if (item.leftovers) {
                await killLeftovers({ projectRoot, lumpExecutionId: item.id, leftovers: item.leftovers, gitLock, logger });
            }
            logger.info(`LumpExecution ${item.id} orphaned: executor died`);
            return { result: { status: 'orphaned', finishedAt: nowIso(), message: 'orphaned: executor died' } };
        });

        const reserved = new Map<string, Reservation>();
        const liveBranches: string[] = [];
        for (const folder of ['queued', 'running'] as const) {
            for (const { item } of await queue.list(folder)) {
                if (item.lumpName !== lumpName) continue;
                liveBranches.push(lumpBranchName({ lumpName, branchSuffix: item.branchSuffix }));
                for (const name of item.contextNames) reserved.set(name, { lumpExecutionId: item.id, queued: folder === 'queued' });
            }
        }

        const notes: string[] = [];
        const lines = input.lines.filter((line) => line.lumpName === lumpName && line.error === undefined);
        const scoped = input.discoveryBranch ? lines.filter((line) => line.discoveryBranch === input.discoveryBranch) : lines;
        const nothing = (message: string) => success<PlanIndependentLumpExecutionResult>({ kind: 'nothingToDo', message, notes });

        let chosen: { line: DiscoveredLine; contextNames: string[] } | undefined;
        if (contextName !== undefined) {
            const holder = reserved.get(contextName);
            if (holder) {
                notes.push(heldNote(lumpName, contextName, holder));
                return nothing(notes[notes.length - 1]!);
            }
            const line = rankLines(
                scoped
                    .map((candidate, order) => ({ line: candidate, free: candidate.contexts.filter((c) => c.name === contextName), order }))
                    .filter((candidate) => candidate.free.length > 0),
            )[0]?.line;
            if (!line) {
                return nothing(
                    `Context "${contextName}" of lump "${lumpName}" is not toDo with its dependsOnContexts finished` +
                        `${input.discoveryBranch ? ` on ${input.discoveryBranch}` : ''}.`,
                );
            }
            chosen = { line, contextNames: [contextName] };
        } else {
            for (const line of scoped) {
                for (const context of line.contexts) {
                    const holder = reserved.get(context.name);
                    if (holder?.queued) {
                        const note = heldNote(lumpName, context.name, holder);
                        if (!notes.includes(note)) notes.push(note);
                    }
                }
            }
            const best = rankLines(
                scoped
                    .map((line, order) => ({ line, free: sortByPriority(line.contexts.filter((c) => !reserved.has(c.name))), order }))
                    .filter((candidate) => candidate.free.length > 0),
            )[0];
            if (!best) return nothing(`No toDo context to run for lump "${lumpName}".`);
            const take = Math.max(1, best.line.numberOfContextsPerBranch ?? 1);
            chosen = { line: best.line, contextNames: best.free.slice(0, take).map((c) => c.name) };
        }

        const cap = chosen.line.maximumNumberOfConcurrentBranches;
        if (cap !== undefined) {
            const lsRemoteAt = Date.now();
            const pushedSince = (await queue.list('done'))
                .filter(({ item }) => item.lumpName === lumpName && item.result?.pushedAt && Date.parse(item.result.pushedAt) >= lsRemoteAt - 1_000)
                .map(({ item }) => item.result?.branch ?? lumpBranchName({ lumpName, branchSuffix: item.branchSuffix }));
            const open = await listOpenLumpBranches({
                executionWorkspacePath: projectRoot,
                lumpName,
                extraBranchNames: [...liveBranches, ...pushedSince],
            });
            if (open.length >= cap) {
                return failure(
                    `Lump "${lumpName}" has ${open.length} open branch(es) (${open.join(', ')}), ` +
                        `which meets or exceeds maximumNumberOfConcurrentBranches (${cap}). Merge or close one, then run again.`,
                );
            }
        }

        const id = newLumpExecutionId();
        const lumpExecution: LumpExecutionFile = {
            version: 1,
            id,
            createdAt: nowIso(),
            trigger: chosen.line.trigger,
            lumpName,
            discoveryBranch: chosen.line.discoveryBranch,
            plannedSha: chosen.line.sha,
            baseBranch: chosen.line.baseBranch,
            contextNames: chosen.contextNames,
            branchSuffix: lumpExecutionBranchSuffix({ lumpExecutionId: id, contextNames: chosen.contextNames }),
        };
        await queue.enqueueClaimed(lumpExecution, input.owner);
        logger.info(`planned ${id}: lump ${lumpName}, ${chosen.line.discoveryBranch}, contexts ${chosen.contextNames.join(', ')}`);
        return success({ kind: 'planned' as const, lumpExecution, notes });
    } finally {
        await lock.data();
    }
}
