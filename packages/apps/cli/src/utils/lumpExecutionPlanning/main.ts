import { failure, success, type Failure, type Logger, type Success } from '@lumpcode/core';

import type { DiscoveredLine } from '../../types/BranchDiscovery';
import type { PlanningQueue } from '../../types/DueItem';
import type { LumpExecutionFile } from '../../types/LumpExecution';
import { listOpenLumpBranches } from '../countOpenLumpBranches';
import type { ExecutionQueue } from '../executionQueue';
import type { GitCommonDirLockContext } from '../gitCommonDirLock';
import { killExecutionLeftovers } from '../killExecutionLeftovers';
import { listRemoteHeadRefs } from '../listRemoteHeadBranches';
import { lumpBranchGlob } from '../lumpBranchGlob';
import { lumpBranchName } from '../lumpBranchName';

/**
 * The planning pieces `lumpcode run` and the orchestrator's planner share (decision 7: the same
 * planner). Every function here runs under the context reservation lock, except
 * `listLumpRemoteHeads`, the one network call, which callers run before taking it.
 */

/** A context held by a queued or running LumpExecution. */
export type ContextReservation = { lumpExecutionId: string; queued: boolean };

export type Reservations = {
    /** By lump, the contexts of every `queued/` and `running/` LumpExecution. */
    contexts: Map<string, Map<string, ContextReservation>>;
    /** By lump, the branches of those LumpExecutions (they count toward the branch cap). */
    branches: Map<string, string[]>;
};

/** Execution queue orphans first, so every `queued/` and `running/` file left reserves (decisions 6, 10). */
export async function recoverExecutionOrphans(input: {
    queue: ExecutionQueue;
    projectRoot: string;
    gitLock: GitCommonDirLockContext;
    logger: Logger;
    killLeftovers?: typeof killExecutionLeftovers;
    /** LumpExecutions whose executor `cancel --force` killed: they end `cancelled`, not `orphaned`. */
    cancelledIds?: ReadonlySet<string>;
}): Promise<void> {
    const killLeftovers = input.killLeftovers ?? killExecutionLeftovers;
    await input.queue.recoverOrphans(async (item) => {
        if (item.leftovers) {
            await killLeftovers({ projectRoot: input.projectRoot, lumpExecutionId: item.id, leftovers: item.leftovers, gitLock: input.gitLock, logger: input.logger });
        }
        if (input.cancelledIds?.has(item.id)) {
            input.logger.info(`LumpExecution ${item.id} cancelled: executor killed by lumpcode cancel --force`);
            return { result: { status: 'cancelled', finishedAt: new Date().toISOString(), message: 'cancelled by lumpcode cancel --force: executor killed' } };
        }
        input.logger.info(`LumpExecution ${item.id} orphaned: executor died`);
        return { result: { status: 'orphaned', finishedAt: new Date().toISOString(), message: 'orphaned: executor died' } };
    });
}

export async function readReservations(queue: ExecutionQueue): Promise<Reservations> {
    const contexts = new Map<string, Map<string, ContextReservation>>();
    const branches = new Map<string, string[]>();
    for (const folder of ['queued', 'running'] as const) {
        for (const { item } of await queue.list(folder)) {
            const held = contexts.get(item.lumpName) ?? new Map<string, ContextReservation>();
            for (const name of item.contextNames) held.set(name, { lumpExecutionId: item.id, queued: folder === 'queued' });
            contexts.set(item.lumpName, held);
            branches.set(item.lumpName, [...(branches.get(item.lumpName) ?? []), lumpBranchName({ lumpName: item.lumpName, branchSuffix: item.branchSuffix })]);
        }
    }
    return { contexts, branches };
}

/** The remote `lump/<lump>/*` heads, with a timeout: run it before taking the reservation lock. */
export async function listLumpRemoteHeads(input: {
    projectRoot: string;
    lumpName: string;
    timeoutMs?: number;
}): Promise<Success<{ heads: Map<string, string>; listedAt: number }> | Failure<string>> {
    const listedAt = Date.now();
    const listed = await listRemoteHeadRefs({
        cwd: input.projectRoot,
        branchGlob: lumpBranchGlob({ lumpName: input.lumpName }),
        timeoutMillis: input.timeoutMs ?? 60_000,
    });
    if (!listed.success) return failure(`cannot list the remote branches of lump ${input.lumpName}: ${listed.data.message}`);
    return success({ heads: new Map(listed.data.map((ref) => [ref.branchName, ref.commitHash])), listedAt });
}

/**
 * The open branches decision 4 counts for `maximumNumberOfConcurrentBranches`, by name: the
 * lump's branches in the last `ls-remote` (`remoteHeads`, taken at `listedAt`), those of queued
 * and running LumpExecutions, and those of done ones that pushed after that `ls-remote`. No
 * network call.
 */
export async function openLumpBranches(input: {
    projectRoot: string;
    lumpName: string;
    remoteHeads: ReadonlyMap<string, string>;
    listedAt: number;
    reservations: Reservations;
    done: readonly LumpExecutionFile[];
}): Promise<string[]> {
    const { lumpName } = input;
    const pushedSince = input.done
        .filter((item) => item.lumpName === lumpName && item.result?.pushedAt && Date.parse(item.result.pushedAt) >= input.listedAt)
        .map((item) => item.result?.branch ?? lumpBranchName({ lumpName, branchSuffix: item.branchSuffix }));
    return listOpenLumpBranches({
        executionWorkspacePath: input.projectRoot,
        lumpName,
        remoteHeads: input.remoteHeads,
        extraBranchNames: [...(input.reservations.branches.get(lumpName) ?? []), ...pushedSince],
    });
}

type Candidate = { line: DiscoveredLine; free: DiscoveredLine['contexts'] };

/**
 * Decision 12: best free priority first, then the lump's discovery rule order, then the branch
 * name (glob matches sorted by name). Deterministic: never the order discovery finished in.
 */
function compareCandidates(a: Candidate, b: Candidate): number {
    return (
        a.free[0]!.priority - b.free[0]!.priority ||
        (a.line.discoveryRuleIndex ?? Number.MAX_SAFE_INTEGER) - (b.line.discoveryRuleIndex ?? Number.MAX_SAFE_INTEGER) ||
        (a.line.discoveryBranch < b.line.discoveryBranch ? -1 : a.line.discoveryBranch > b.line.discoveryBranch ? 1 : 0)
    );
}

/**
 * One planning queue per lump (decisions 4, 12): its next LumpExecutions in order, up to
 * `demand[lump]` entries (default: as many as its free contexts give). Each entry is one line
 * and up to `numberOfContextsPerBranch` contexts, taken each time as the best free contexts
 * across the lump's lines (`compareCandidates`), so the same line can come several times in a
 * row. `reserved` contexts (by lump) are excluded and each entry reserves its own; a context
 * whose `dependsOnContexts` names a context still to do on its own line waits, so it never
 * shares a LumpExecution with its dependency. `openBranches[lump]` starts the
 * `maximumNumberOfConcurrentBranches` count and each entry adds one branch.
 */
export function buildPlanningQueues(input: {
    lines: DiscoveredLine[];
    reserved: Map<string, Set<string>>;
    openBranches?: Map<string, number>;
    demand?: Map<string, number>;
    /** Called once for a lump whose queue stopped on `maximumNumberOfConcurrentBranches`. */
    onCap?: (lumpName: string) => void;
}): Map<string, PlanningQueue> {
    const byLump = new Map<string, DiscoveredLine[]>();
    for (const line of input.lines) {
        if (line.error !== undefined) continue;
        byLump.set(line.lumpName, [...(byLump.get(line.lumpName) ?? []), line]);
    }
    const queues = new Map<string, PlanningQueue>();
    for (const [lumpName, lines] of byLump) {
        const taken = new Set(input.reserved.get(lumpName) ?? []);
        // Per line: a dependency is finished or not on one base, so a context still to do on
        // another line never holds this one back.
        const pendingOn = new Map(lines.map((line) => [line, new Set(line.contexts.map((context) => context.name))]));
        const runnable = (line: DiscoveredLine) => (context: DiscoveredLine['contexts'][number]) =>
            !taken.has(context.name) && !context.dependsOnContexts.some((dependency) => pendingOn.get(line)!.has(dependency));
        let branches = input.openBranches?.get(lumpName) ?? 0;
        const demand = input.demand?.get(lumpName) ?? Number.POSITIVE_INFINITY;
        const queue: PlanningQueue = [];
        while (queue.length < demand) {
            const best = lines
                .map((line) => ({ line, free: [...line.contexts].filter(runnable(line)).sort((a, b) => a.priority - b.priority) }))
                .filter((candidate) => candidate.free.length > 0)
                .sort(compareCandidates)[0];
            if (!best) break;
            const cap = best.line.maximumNumberOfConcurrentBranches;
            if (cap !== undefined && branches >= cap) {
                input.onCap?.(lumpName);
                break;
            }
            const contextNames = best.free.slice(0, Math.max(1, best.line.numberOfContextsPerBranch ?? 1)).map((context) => context.name);
            for (const name of contextNames) taken.add(name);
            queue.push({ line: best.line, contextNames });
            branches++;
        }
        queues.set(lumpName, queue);
    }
    return queues;
}
