import { type ContextName, type Failure, failure, isContextName, isLumpName, type Logger, type LumpName, type Success, success } from '@lumpcode/core';

import type { DiscoveredLine } from '../../types/BranchDiscovery';
import type { LumpExecution, LumpExecutionFile } from '../../types/LumpExecution';
import { type ExecutionQueue, newLumpExecutionId, openExecutionQueue } from '../executionQueue';
import type { ProcessOwner } from '../fileQueue';
import type { GitCommonDirLockContext } from '../gitCommonDirLock';
import type { killExecutionLeftovers } from '../killExecutionLeftovers';
import { lumpExecutionBranchSuffix } from '../lumpBranchName';
import {
  buildPlanningQueues,
  type ContextReservation,
  listLumpRemoteHeads,
  openLumpBranches,
  readReservations,
  recoverExecutionOrphans,
} from '../lumpExecutionPlanning';
import { resolveBranchPrefixForProject } from '../resolveBranchPrefix';
import { acquireContextReservationLock } from '../workerLocks';

export type PlanIndependentLumpExecutionResult =
  | { kind: 'planned'; lumpExecution: LumpExecution; notes: string[] }
  | { kind: 'nothingToDo'; message: string; notes: string[] };

function nowIso(): string {
  return new Date().toISOString();
}

function heldNote(lumpName: string, contextName: string, reservation: ContextReservation): string {
  return reservation.queued
    ? `Context "${contextName}" of lump "${lumpName}" is reserved by queued LumpExecution ${reservation.lumpExecutionId}; `
    + `run \`lumpcode cancel ${reservation.lumpExecutionId}\` to release it.`
    : `Context "${contextName}" of lump "${lumpName}" is running in LumpExecution ${reservation.lumpExecutionId}.`;
}

function notToDoMessage(lumpName: string, contextName: string, discoveryBranch: string | undefined): string {
  return `Context "${contextName}" of lump "${lumpName}" is not toDo with its dependsOnContexts finished`
    + `${discoveryBranch ? ` on ${discoveryBranch}` : ''}.`;
}

/**
 * The lines to plan from, with the notes to show: every line, noting each context a queued
 * LumpExecution holds, or with `contextName` only the lines offering that context. Returns the
 * nothingToDo message when `contextName` is reserved or not toDo.
 */
function selectCandidates(input: {
  lines: DiscoveredLine[];
  lumpName: string;
  contextName: string | undefined;
  discoveryBranch: string | undefined;
  reserved: Map<ContextName, ContextReservation>;
}): { notes: string[] } & ({ candidates: DiscoveredLine[] } | { nothingToDo: string }) {
  const { lines, lumpName, contextName, reserved } = input;
  const holderOf = (name: string) => (isContextName(name) ? reserved.get(name) : undefined);
  if (contextName === undefined) {
    const notes = lines.flatMap((line) => line.contexts).flatMap((context) => {
      const holder = holderOf(context.name);
      return holder?.queued ? [heldNote(lumpName, context.name, holder)] : [];
    });
    return { candidates: lines, notes: [...new Set(notes)] };
  }
  const holder = holderOf(contextName);
  if (holder) {
    const note = heldNote(lumpName, contextName, holder);
    return { nothingToDo: note, notes: [note] };
  }
  const candidates = lines
    .map((line) => ({ ...line, contexts: line.contexts.filter((context) => context.name === contextName) }))
    .filter((line) => line.contexts.length > 0);
  return candidates.length > 0
    ? { candidates, notes: [] }
    : { nothingToDo: notToDoMessage(lumpName, contextName, input.discoveryBranch), notes: [] };
}

/** The lump's next planning entry (undefined: nothing runnable), or a Failure naming the branch or parallel cap it meets. */
function pickEntry(input: {
  candidates: DiscoveredLine[];
  lumpName: LumpName;
  reserved: Map<ContextName, ContextReservation>;
  open: string[];
  active: string[];
}) {
  const { candidates, lumpName, reserved, open, active } = input;
  // buildPlanningQueues stops on the first cap it meets, before taking an entry.
  let capReached: string | undefined;
  const entry = buildPlanningQueues({
    lines: candidates,
    reserved: new Map([[lumpName, new Set(reserved.keys())]]),
    openBranches: new Map([[lumpName, open.length]]),
    activeRuns: new Map([[lumpName, active.length]]),
    demand: new Map([[lumpName, 1]]),
    onCap: (_lumpName, cap) => {
      capReached = `Lump "${lumpName}" has ${open.length} open branch(es) (${open.join(', ')}), `
        + `which meets or exceeds maximumNumberOfConcurrentBranches (${cap}). Merge or close one, then run again.`;
    },
    onParallelCap: (_lumpName, cap) => {
      capReached = `Lump "${lumpName}" has ${active.length} queued or running execution(s) (${active.join(', ')}), `
        + `which meets or exceeds maxParallelRuns (${cap}). Wait for one to finish, then run again.`;
    },
  }).get(lumpName)?.[0];
  return capReached === undefined ? success(entry) : failure(capReached);
}

/**
 * The reserving part of `lumpcode run`, under the context reservation lock only:
 * recovers the execution queue's orphans (`killExecutionLeftovers`, then `done/` as orphaned),
 * excludes the contexts of every `queued/` and `running/` LumpExecution of the lump, picks the
 * `discoveryBranch` line or the best one (strict priority, ties in discovery rule order), takes
 * up to `numberOfContextsPerBranch` free contexts or the one `contextName`, checks
 * `maximumNumberOfConcurrentBranches` via `openLumpBranches` (unmerged remote `lump/<lump>/*`
 * heads plus queued/running LumpExecutions and executions pushed at or after the `ls-remote`;
 * reached: Failure naming the cap and the branches) and `maxParallelRuns` against the lump's
 * queued and running LumpExecutions (reached: Failure naming the cap and their branches), and
 * writes the LumpExecution straight into `running/` under `owner`. Never writes a due item.
 * Lines come from branch discovery; this loads no user code.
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
  if (!isLumpName(lumpName)) {
    return failure(`Invalid lump name: ${JSON.stringify(lumpName)}`);
  }
  const queue = input.queue ?? openExecutionQueue({ globalConfigFolderPath, projectName });
  const gitLock: GitCommonDirLockContext = { globalConfigFolderPath, gitCwd: projectRoot, lumpName, lockMode: 'wait', projectName, logger };

  const lines = input.lines.filter((line) => line.lumpName === lumpName && line.error === undefined);
  const scoped = input.discoveryBranch ? lines.filter((line) => line.discoveryBranch === input.discoveryBranch) : lines;
  const branchPrefix = await resolveBranchPrefixForProject({ projectRoot });
  // The one network call (the branch cap's ls-remote) runs before the lock, with a timeout.
  const remote = scoped.some((line) => line.maximumNumberOfConcurrentBranches !== undefined)
    ? await listLumpRemoteHeads({ projectRoot, lumpName, branchPrefix })
    : undefined;
  if (remote && !remote.success) return remote;

  const lock = await acquireContextReservationLock({
    globalConfigFolderPath,
    projectName,
    logger,
    ...(input.lockWaitTimeoutMs !== undefined ? { waitTimeoutMs: input.lockWaitTimeoutMs } : {}),
  });
  if (!lock.success) return failure(lock.data.message);
  try {
    await recoverExecutionOrphans({ queue, projectRoot, gitLock, logger, ...(input.killLeftovers ? { killLeftovers: input.killLeftovers } : {}) });
    const reservations = await readReservations(queue, branchPrefix);
    const reserved = reservations.contexts.get(lumpName) ?? new Map<ContextName, ContextReservation>();

    const selected = selectCandidates({ lines: scoped, lumpName, contextName, discoveryBranch: input.discoveryBranch, reserved });
    const { notes } = selected;
    const nothing = (message: string) => success<PlanIndependentLumpExecutionResult>({ kind: 'nothingToDo', message, notes });
    if ('nothingToDo' in selected) return nothing(selected.nothingToDo);

    const open = remote
      ? await openLumpBranches({
          projectRoot,
          lumpName,
          remoteHeads: remote.data.heads,
          listedAt: remote.data.listedAt,
          reservations,
          done: (await queue.list('done')).map(({ item }) => item),
          branchPrefix,
        })
      : [];
    const picked = pickEntry({ candidates: selected.candidates, lumpName, reserved, open, active: reservations.branches.get(lumpName) ?? [] });
    if (!picked.success) return picked;
    const entry = picked.data;
    if (!entry) {
      return nothing(
        contextName !== undefined
          ? notToDoMessage(lumpName, contextName, input.discoveryBranch)
          : `No toDo context to run for lump "${lumpName}".`,
      );
    }

    const id = newLumpExecutionId();
    const contextNames = entry.contexts.map((context) => context.name);
    const lumpExecution: LumpExecutionFile = {
      version: 1,
      id,
      createdAt: nowIso(),
      trigger: entry.line.trigger,
      lumpName,
      discoveryBranch: entry.line.discoveryBranch,
      plannedSha: entry.line.sha,
      baseBranch: entry.line.baseBranch,
      contextNames,
      contexts: entry.contexts,
      branchSuffix: lumpExecutionBranchSuffix({ lumpExecutionId: id, contextNames }),
    };
    await queue.enqueueClaimed(lumpExecution, input.owner);
    logger.info(`planned ${id}: lump ${lumpName}, ${entry.line.discoveryBranch}, contexts ${contextNames.join(', ')}`);
    return success({ kind: 'planned' as const, lumpExecution, notes });
  } finally {
    await lock.data();
  }
}
