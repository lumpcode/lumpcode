import { type Failure, failure, type Success, success } from '@lumpcode/core';
import * as z from 'zod';

import { EXECUTOR_FORCE_STOP_WAIT_MS } from '../../consts';
import { baseCommandOptionsSchema } from '../../schemas/baseCommandOptions';
import type { Command, CommandHandlerMaker } from '../../types';
import {
  commandFailure,
  createCliLogger,
  getProjectName,
  openDueQueue,
  openExecutionQueue,
  signalWorkerLockHolder,
  stopWorkerProcesses,
} from '../../utils';
import type { ProcessOwner, QueueListEntry } from '../../utils/fileQueue';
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

type ExecutionQueue = ReturnType<typeof openExecutionQueue>;
type DueQueue = ReturnType<typeof openDueQueue>;
type Queues = { executionQueue: ExecutionQueue; dueQueue: DueQueue };
type Selector = { lumpName: string } | { id: string };
/** A signalled executor `--force` kills if it does not stop in time. */
type KillTarget = { candidate: Candidate; owner: ProcessOwner };
type TargetResult = { outcome: CancelOutcome; killTarget?: KillTarget };

const cancelledResult = (message: string) => ({ status: 'cancelled' as const, finishedAt: new Date().toISOString(), message });

const handlerMaker: CommandHandlerMaker<Injections, Input, Output> = (injections) => async (input) => {
  const { projectRoot, localConfigFolderPath, globalConfigFolderPath } = injections;
  const { lumpName, force } = input.options;
  const logger = createCliLogger({ verbose: !!input.options.verbose, json: !!input.options.json, prefix: '[lumpcode cancel]' });

  const validationResult = await validateCurrentLumpProjectRoot({ cwd: projectRoot });
  if (!validationResult.success) return commandFailure(validationResult.data);
  const nameResult = await getProjectName({ localConfigFolderPath, projectRoot });
  if (!nameResult.success) return commandFailure(nameResult.data);
  const selectorResult = parseSelector({ id: input.arguments.id?.trim(), lumpName });
  if (!selectorResult.success) return failure({ messages: [selectorResult.data] });

  const worker = { globalConfigFolderPath, projectName: nameResult.data };
  const queues: Queues = { executionQueue: openExecutionQueue(worker), dueQueue: openDueQueue(worker) };
  const targetsResult = selectTargets({ candidates: await listCandidates(queues), selector: selectorResult.data });
  if (!targetsResult.success) return failure({ messages: [targetsResult.data] });
  if (targetsResult.data.length === 0) return success({ messages: [`Nothing queued or running for "${lumpName}".`], data: { cancelled: [] } });

  const outcomes: CancelOutcome[] = [];
  const toKill: KillTarget[] = [];
  for (const candidate of targetsResult.data) {
    const { outcome, killTarget } = await cancelTarget({ candidate, queues });
    outcomes.push(outcome);
    if (force && killTarget) toKill.push(killTarget);
  }

  if (toKill.length > 0) {
    await forceKillAndRecoverExecutors({
      toKill,
      outcomes,
      waitMs: injections.forceWaitMs ?? EXECUTOR_FORCE_STOP_WAIT_MS,
      executionQueue: queues.executionQueue,
      globalConfigFolderPath,
      projectRoot,
      projectName: worker.projectName,
      logger,
    });
  }

  const messages = [...outcomes.map((outcome) => outcome.message), STOP_FOR_GOOD_MESSAGE];
  const refusedOnly = outcomes.length > 0 && outcomes.every((outcome) => outcome.outcome === 'refused');
  if (refusedOnly) return failure({ messages, data: { cancelled: outcomes } });
  return success({ messages, data: { cancelled: outcomes } });
};

function parseSelector(input: { id: string | undefined; lumpName: string | undefined }): Success<Selector> | Failure<string> {
  const { id, lumpName } = input;
  const hasId = id !== undefined && id !== '';
  if (hasId && lumpName === undefined) return success({ id });
  if (!hasId && lumpName !== undefined) return success({ lumpName });
  return failure('Pass one LumpExecution or due item id (from `lumpcode worker-status`), or --lumpName.');
}

function toCandidate(input: { entry: QueueListEntry<{ id: string; lumpName: string }, unknown>; kind: Candidate['kind']; folder: Candidate['folder'] }): Candidate {
  const { entry, kind, folder } = input;
  return {
    id: entry.item.id,
    kind,
    lumpName: entry.item.lumpName,
    folder,
    ...(entry.owner ? { owner: entry.owner } : {}),
    ...(entry.orphan ? { orphan: entry.orphan } : {}),
  };
}

async function listCandidates({ executionQueue, dueQueue }: Queues): Promise<Candidate[]> {
  const candidates: Candidate[] = [];
  for (const folder of ['queued', 'running'] as const) {
    for (const entry of await executionQueue.list(folder)) candidates.push(toCandidate({ entry, kind: 'lumpExecution', folder }));
    for (const entry of await dueQueue.list(folder)) candidates.push(toCandidate({ entry, kind: 'dueItem', folder }));
  }
  return candidates;
}

/** `--lumpName` skips due items being planned; an id matches exactly, else as a unique prefix. */
function selectTargets(input: { candidates: Candidate[]; selector: Selector }): Success<Candidate[]> | Failure<string> {
  const { candidates, selector } = input;
  if ('lumpName' in selector) {
    return success(candidates.filter((candidate) => candidate.lumpName === selector.lumpName && !isPlanningDueItem(candidate)));
  }
  const { id } = selector;
  const exact = candidates.filter((candidate) => candidate.id === id);
  const matches = exact.length > 0 ? exact : candidates.filter((candidate) => candidate.id.startsWith(id));
  if (matches.length === 0) {
    return failure(`No queued or running LumpExecution or due item "${id}". Ids are in \`lumpcode worker-status\`; a finished one cannot be cancelled.`);
  }
  if (matches.length > 1) {
    return failure(`"${id}" matches ${matches.length} ids (${matches.map((match) => match.id).join(', ')}): give more of the id.`);
  }
  return success(matches);
}

function isPlanningDueItem(candidate: Candidate): boolean {
  return candidate.kind === 'dueItem' && candidate.folder === 'running';
}

function outcomeFor(candidate: Candidate, outcome: CancelOutcome['outcome'], message: string): CancelOutcome {
  return { id: candidate.id, kind: candidate.kind, lumpName: candidate.lumpName, outcome, message };
}

/** A queued item is cancelled in place; one claimed meanwhile is handled as running. */
async function cancelTarget(input: { candidate: Candidate; queues: Queues }): Promise<TargetResult> {
  const { candidate, queues } = input;
  if (candidate.folder === 'running') return cancelRunning({ candidate, executionQueue: queues.executionQueue });
  const queue = candidate.kind === 'lumpExecution' ? queues.executionQueue : queues.dueQueue;
  if (await queue.cancelQueued(candidate.id, cancelledResult('cancelled by lumpcode cancel'))) {
    const isExecution = candidate.kind === 'lumpExecution';
    return {
      outcome: outcomeFor(candidate, 'cancelled', `Cancelled ${isExecution ? 'LumpExecution' : 'due item'} ${candidate.id} (${candidate.lumpName}): it will not run${isExecution ? ' and its contexts are free' : ''}.`),
    };
  }
  const claimed = await findClaimedRunningCandidate({ candidate, queues });
  if (!claimed) return { outcome: outcomeFor(candidate, 'gone', `${candidate.id} ended before it could be cancelled.`) };
  return cancelRunning({ candidate: claimed, executionQueue: queues.executionQueue });
}

async function cancelRunning(input: { candidate: Candidate; executionQueue: ExecutionQueue }): Promise<TargetResult> {
  const { candidate, executionQueue } = input;
  if (candidate.kind === 'dueItem') {
    return {
      outcome: outcomeFor(candidate, 'refused', `Due item ${candidate.id} is being planned and cannot be cancelled until its batch ends (about a minute): then cancel its LumpExecution (\`lumpcode worker-status\`).`),
    };
  }
  if (candidate.orphan) {
    return { outcome: outcomeFor(candidate, 'gone', `LumpExecution ${candidate.id}: its executor already died; the worker is cleaning it up and ends it as orphaned.`) };
  }
  const { owner } = candidate;
  if (!owner || !(await isOwnerProcessLive(owner))) {
    return { outcome: outcomeFor(candidate, 'gone', `LumpExecution ${candidate.id} has no live executor: the worker's next recovery ends it.`) };
  }
  if (!(await recordCancelIntentAndSignalExecutor({ executionQueue, executionId: candidate.id, owner }))) {
    return { outcome: outcomeFor(candidate, 'gone', `LumpExecution ${candidate.id} ended before it could be cancelled.`) };
  }
  return {
    outcome: outcomeFor(
      candidate,
      'signalled',
      `Sent SIGTERM to the executor of ${candidate.id} (${candidate.lumpName}, pid ${owner.pid}): it stops its agent and pushes nothing, or, already pushing, finishes the push and ends "cancelled after push".`,
    ),
    killTarget: { candidate, owner },
  };
}

async function findClaimedRunningCandidate(input: { candidate: Candidate; queues: Queues }): Promise<Candidate | undefined> {
  const { candidate, queues } = input;
  const running = candidate.kind === 'lumpExecution'
    ? await queues.executionQueue.list('running')
    : await queues.dueQueue.list('running');
  const claimed = running.find((entry) => entry.item.id === candidate.id);
  return claimed ? toCandidate({ entry: claimed, kind: candidate.kind, folder: 'running' }) : undefined;
}

async function recordCancelIntentAndSignalExecutor(input: {
  executionQueue: ExecutionQueue;
  executionId: string;
  owner: ProcessOwner;
}): Promise<boolean> {
  await input.executionQueue.requestCancel(input.executionId);
  return signalWorkerLockHolder(input.owner, 'SIGTERM');
}

async function waitForKilledProcessesToExit(owners: ProcessOwner[]): Promise<void> {
  await pollUntil({
    timeoutMs: 5_000,
    poll: async () => {
      for (const owner of owners) {
        if (await isOwnerProcessLive(owner)) return false;
      }
      return true;
    },
  });
}

async function forceKillAndRecoverExecutors(input: {
  toKill: KillTarget[];
  outcomes: CancelOutcome[];
  waitMs: number;
  executionQueue: ExecutionQueue;
  globalConfigFolderPath: string;
  projectRoot: string;
  projectName: string;
  logger: ReturnType<typeof createCliLogger>;
}): Promise<void> {
  const { toKill, outcomes, waitMs, executionQueue, globalConfigFolderPath, projectRoot, projectName, logger } = input;
  const { killed } = await stopWorkerProcesses({
    owners: toKill.map((entry) => entry.owner),
    waitMs,
    logger,
    label: 'executor',
  });
  const killedEntries = toKill.filter((entry) => killed.includes(entry.owner.pid));
  if (killedEntries.length > 0) {
    await waitForKilledProcessesToExit(killedEntries.map((entry) => entry.owner));
    const gitLock = { globalConfigFolderPath, gitCwd: projectRoot, lumpName: 'cancel', lockMode: 'wait' as const, projectName, logger };
    await recoverExecutionOrphans({ queue: executionQueue, projectRoot, gitLock, logger }).catch(
      (error: unknown) => logger.warn(`cleanup after the kill failed, the worker's next recovery does it: ${error instanceof Error ? error.message : String(error)}`),
    );
  }
  const doneIdsAfterRecovery = new Set((await executionQueue.list('done')).map((entry) => entry.item.id));
  for (const entry of killedEntries) {
    const outcome = outcomes.find((candidate) => candidate.id === entry.candidate.id)!;
    outcome.outcome = 'killed';
    outcome.message = doneIdsAfterRecovery.has(entry.candidate.id)
      ? `Killed the executor of ${entry.candidate.id} (pid ${entry.owner.pid}) after the wait; its agents are stopped, its worktree removed and its contexts freed.`
      : `Killed the executor of ${entry.candidate.id} (pid ${entry.owner.pid}) after the wait; the worker is cleaning it up and ends it cancelled.`;
  }
}

export const command = {
  handlerMaker,
  name: 'cancel',
  description:
    'Cancel a queued or running LumpExecution or a queued due item by id (from worker-status; a unique prefix is enough), or everything of --lumpName. A running LumpExecution stops its agent and pushes nothing; --force kills an executor that does not stop.',
  inputSchema,
} satisfies Command;
