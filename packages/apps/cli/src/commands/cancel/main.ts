import * as z from 'zod';

import { failure, success } from '@lumpcode/core';

import { EXECUTOR_FORCE_STOP_WAIT_MS } from '../../consts';
import { Command, CommandHandlerMaker } from '../../types';
import { baseCommandOptionsSchema } from '../../schemas/baseCommandOptions';
import {
    commandFailure,
    createCliLogger,
    getProjectName,
    openDueQueue,
    openExecutionQueue,
    signalWorkerLockHolder,
    stopWorkerProcesses,
} from '../../utils';
import type { ProcessOwner } from '../../utils/fileQueue';
import { recoverExecutionOrphans } from '../../utils/lumpExecutionPlanning';
import { pollUntil } from '../../utils/pollUntil';
import { isOwnerProcessLive } from '../../utils/processStartId';
import { validateCurrentLumpProjectRoot } from '../../utils/validateCurrentLumpProjectRoot';

const inputSchema = z.object({
    options: baseCommandOptionsSchema.extend({
        lumpName: z.string().optional().describe('Cancel every queued due item and every queued or running LumpExecution of this lump'),
        force: z.boolean().optional().describe('SIGKILL a running executor that does not stop in time, then stop its agents, remove its worktree and free its contexts'),
    }),
    arguments: z.object({
        id: z.string().optional().describe('LumpExecution or due item id from worker-status (a unique prefix is enough)'),
    }),
});

export type Input = z.infer<typeof inputSchema>;

/** What happened to one id. */
export type CancelOutcome = {
    id: string;
    kind: 'lumpExecution' | 'dueItem';
    lumpName: string;
    outcome: 'cancelled' | 'signalled' | 'killed' | 'refused' | 'gone';
    message: string;
};

export type Output = {
    messages: string[];
    data?: { cancelled: CancelOutcome[] };
};

export interface Injections {
    projectRoot: string;
    localConfigFolderPath: string;
    globalConfigFolderPath: string;
    /** Tests: how long `--force` waits after SIGTERM before SIGKILL. */
    forceWaitMs?: number;
}

export const STOP_FOR_GOOD_MESSAGE =
    'Cancelling does not remove the work: a later batch can plan it again. To stop for good, disable the lump, or finish the context with `lumpcode context-status --setToFinished`.';

type Candidate = {
    id: string;
    kind: CancelOutcome['kind'];
    lumpName: string;
    folder: 'queued' | 'running';
    owner?: ProcessOwner;
    /** Its executor died: its owner is the supervisor or the orchestrator cleaning it up. */
    orphan?: true;
};

const cancelledResult = (message: string) => ({ status: 'cancelled' as const, finishedAt: new Date().toISOString(), message });

const handlerMaker: CommandHandlerMaker<Injections, Input, Output> = (injections) => async (input) => {
    const { projectRoot, localConfigFolderPath, globalConfigFolderPath } = injections;
    const { lumpName, force } = input.options;
    const id = input.arguments.id?.trim();
    const logger = createCliLogger({ verbose: !!input.options.verbose, json: !!input.options.json, prefix: '[lumpcode cancel]' });

    const validationResult = await validateCurrentLumpProjectRoot({ cwd: projectRoot });
    if (!validationResult.success) return commandFailure(validationResult.data);
    const nameResult = await getProjectName({ localConfigFolderPath, projectRoot });
    if (!nameResult.success) return commandFailure(nameResult.data);
    if ((id === undefined || id === '') === (lumpName === undefined)) {
        return failure({ messages: ['Pass one LumpExecution or due item id (from `lumpcode worker-status`), or --lumpName.'] });
    }

    const worker = { globalConfigFolderPath, projectName: nameResult.data };
    const executionQueue = openExecutionQueue(worker);
    const dueQueue = openDueQueue(worker);
    const candidates: Candidate[] = [];
    for (const folder of ['queued', 'running'] as const) {
        for (const { item, owner, orphan } of await executionQueue.list(folder)) {
            candidates.push({ id: item.id, kind: 'lumpExecution', lumpName: item.lumpName, folder, ...(owner ? { owner } : {}), ...(orphan ? { orphan } : {}) });
        }
        for (const { item, owner } of await dueQueue.list(folder)) {
            candidates.push({ id: item.id, kind: 'dueItem', lumpName: item.lumpName, folder, ...(owner ? { owner } : {}) });
        }
    }

    let targets: Candidate[];
    if (lumpName !== undefined) {
        // A running due item is being planned: its LumpExecution is cancelled once it exists.
        targets = candidates.filter((candidate) => candidate.lumpName === lumpName && !(candidate.kind === 'dueItem' && candidate.folder === 'running'));
        if (targets.length === 0) return success({ messages: [`Nothing queued or running for "${lumpName}".`], data: { cancelled: [] } });
    } else {
        const exact = candidates.filter((candidate) => candidate.id === id);
        const matches = exact.length > 0 ? exact : candidates.filter((candidate) => candidate.id.startsWith(id!));
        if (matches.length === 0) {
            return failure({ messages: [`No queued or running LumpExecution or due item "${id}". Ids are in \`lumpcode worker-status\`; a finished one cannot be cancelled.`] });
        }
        if (matches.length > 1) {
            return failure({ messages: [`"${id}" matches ${matches.length} ids (${matches.map((match) => match.id).join(', ')}): give more of the id.`] });
        }
        targets = matches;
    }

    const outcomes: CancelOutcome[] = [];
    const toKill: Array<{ candidate: Candidate; owner: ProcessOwner }> = [];
    for (const listed of targets) {
        let candidate = listed;
        const base = { id: candidate.id, kind: candidate.kind, lumpName: candidate.lumpName };
        if (candidate.folder === 'queued') {
            const cancelled = candidate.kind === 'lumpExecution'
                ? await executionQueue.cancelQueued(candidate.id, cancelledResult('cancelled by lumpcode cancel'))
                : await dueQueue.cancelQueued(candidate.id, cancelledResult('cancelled by lumpcode cancel'));
            if (cancelled) {
                outcomes.push({ ...base, outcome: 'cancelled', message: `Cancelled ${candidate.kind === 'lumpExecution' ? 'LumpExecution' : 'due item'} ${candidate.id} (${candidate.lumpName}): it will not run${candidate.kind === 'lumpExecution' ? ' and its contexts are free' : ''}.` });
                continue;
            }
            // Claimed between the listing and the cancel (an executor, or the planner for a due
            // item): it is running now, so it is cancelled as a running one.
            const running = candidate.kind === 'lumpExecution' ? await executionQueue.list('running') : await dueQueue.list('running');
            const claimed = running.find((entry) => entry.item.id === candidate.id);
            if (!claimed) {
                outcomes.push({ ...base, outcome: 'gone', message: `${candidate.id} ended before it could be cancelled.` });
                continue;
            }
            candidate = { ...candidate, folder: 'running', ...(claimed.owner ? { owner: claimed.owner } : {}), ...(claimed.orphan ? { orphan: claimed.orphan } : {}) };
        }
        if (candidate.kind === 'dueItem') {
            outcomes.push({
                ...base,
                outcome: 'refused',
                message: `Due item ${candidate.id} is being planned and cannot be cancelled until its batch ends (about a minute): then cancel its LumpExecution (\`lumpcode worker-status\`).`,
            });
            continue;
        }
        const owner = candidate.owner;
        if (candidate.orphan) {
            // Signalling the recoverer would stop the supervisor or the orchestrator.
            outcomes.push({ ...base, outcome: 'gone', message: `LumpExecution ${candidate.id}: its executor already died; the worker is cleaning it up and ends it as orphaned.` });
            continue;
        }
        if (!owner || !(await isOwnerProcessLive(owner))) {
            outcomes.push({ ...base, outcome: 'gone', message: `LumpExecution ${candidate.id} has no live executor: the worker's next recovery ends it.` });
            continue;
        }
        // On disk before any signal: whichever process recovers a killed executor ends it cancelled.
        await executionQueue.requestCancel(candidate.id);
        if (!(await signalWorkerLockHolder(owner, 'SIGTERM'))) {
            outcomes.push({ ...base, outcome: 'gone', message: `LumpExecution ${candidate.id} ended before it could be cancelled.` });
            continue;
        }
        outcomes.push({
            ...base,
            outcome: 'signalled',
            message: `Sent SIGTERM to the executor of ${candidate.id} (${candidate.lumpName}, pid ${owner.pid}): it stops its agent and pushes nothing, or, already pushing, finishes the push and ends "cancelled after push".`,
        });
        if (force) toKill.push({ candidate, owner });
    }

    if (toKill.length > 0) {
        // SIGTERM again is harmless; stopWorkerProcesses waits, then SIGKILLs the ones left.
        const { killed } = await stopWorkerProcesses({ owners: toKill.map((entry) => entry.owner), waitMs: injections.forceWaitMs ?? EXECUTOR_FORCE_STOP_WAIT_MS, logger, label: 'executor' });
        const killedEntries = toKill.filter((entry) => killed.includes(entry.owner.pid));
        if (killedEntries.length > 0) {
            // The killed executors' agents may still run: cancel cleans up at once (agents, worktree,
            // contexts) instead of leaving it to the worker's next recovery. A killed process can
            // show as live until its parent reaps it.
            await pollUntil({
                timeoutMs: 5_000,
                poll: async () => {
                    for (const entry of killedEntries) if (await isOwnerProcessLive(entry.owner)) return false;
                    return true;
                },
            });
            const gitLock = { globalConfigFolderPath, gitCwd: projectRoot, lumpName: 'cancel', lockMode: 'wait' as const, projectName: worker.projectName, logger };
            await recoverExecutionOrphans({ queue: executionQueue, projectRoot, gitLock, logger }).catch((error: unknown) => logger.warn(`cleanup after the kill failed, the worker's next recovery does it: ${error instanceof Error ? error.message : String(error)}`));
        }
        // The worker's dispatcher may have recovered it first: report what is in done/, not what cancel did.
        const done = new Set((await executionQueue.list('done')).map((entry) => entry.item.id));
        for (const entry of killedEntries) {
            const outcome = outcomes.find((candidate) => candidate.id === entry.candidate.id)!;
            outcome.outcome = 'killed';
            outcome.message = done.has(entry.candidate.id)
                ? `Killed the executor of ${entry.candidate.id} (pid ${entry.owner.pid}) after the wait; its agents are stopped, its worktree removed and its contexts freed.`
                : `Killed the executor of ${entry.candidate.id} (pid ${entry.owner.pid}) after the wait; the worker is cleaning it up and ends it cancelled.`;
        }
    }

    const messages = [...outcomes.map((outcome) => outcome.message), STOP_FOR_GOOD_MESSAGE];
    const refusedOnly = outcomes.length > 0 && outcomes.every((outcome) => outcome.outcome === 'refused');
    if (refusedOnly) return failure({ messages, data: { cancelled: outcomes } });
    return success({ messages, data: { cancelled: outcomes } });
};

export const command = {
    handlerMaker,
    name: 'cancel',
    description:
        'Cancel a queued or running LumpExecution or a queued due item by id (from worker-status; a unique prefix is enough), or everything of --lumpName. A running LumpExecution stops its agent and pushes nothing; --force kills an executor that does not stop.',
    inputSchema,
} satisfies Command;
