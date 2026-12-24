import { type ContextName, type Failure, failure, isContextName, isLumpName, type Logger, type Success, success } from '@lumpcode/core';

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
  // The one network call (the branch cap's ls-remote) runs before the lock, with a timeout.
  const remote = scoped.some((line) => line.maximumNumberOfConcurrentBranches !== undefined)
    ? await listLumpRemoteHeads({ projectRoot, lumpName })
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
    const reservations = await readReservations(queue);
    const reserved = reservations.contexts.get(lumpName) ?? new Map<ContextName, ContextReservation>();

    const notes: string[] = [];
    const nothing = (message: string) => success<PlanIndependentLumpExecutionResult>({ kind: 'nothingToDo', message, notes });

    let candidates = scoped;
    if (contextName !== undefined) {
      const holder = isContextName(contextName) ? reserved.get(contextName) : undefined;
      if (holder) {
        notes.push(heldNote(lumpName, contextName, holder));
        return nothing(notes[notes.length - 1]!);
      }
      candidates = scoped
        .map((line) => ({ ...line, contexts: line.contexts.filter((context) => context.name === contextName) }))
        .filter((line) => line.contexts.length > 0);
      if (candidates.length === 0) {
        return nothing(
          `Context "${contextName}" of lump "${lumpName}" is not toDo with its dependsOnContexts finished`
          + `${input.discoveryBranch ? ` on ${input.discoveryBranch}` : ''}.`,
        );
      }
    } else {
      for (const line of scoped) {
        for (const context of line.contexts) {
          const holder = isContextName(context.name) ? reserved.get(context.name) : undefined;
          if (holder?.queued) {
            const note = heldNote(lumpName, context.name, holder);
            if (!notes.includes(note)) notes.push(note);
          }
        }
      }
    }

    const open = remote
      ? await openLumpBranches({
          projectRoot,
          lumpName,
          remoteHeads: remote.data.heads,
          listedAt: remote.data.listedAt,
          reservations,
          done: (await queue.list('done')).map(({ item }) => item),
        })
      : [];
    const active = reservations.branches.get(lumpName) ?? [];
    let capped = false;
    let parallelCapped = false;
    const entry = buildPlanningQueues({
      lines: candidates,
      reserved: new Map([[lumpName, new Set(reserved.keys())]]),
      openBranches: new Map([[lumpName, open.length]]),
      activeRuns: new Map([[lumpName, active.length]]),
      demand: new Map([[lumpName, 1]]),
      onCap: () => {
        capped = true;
      },
      onParallelCap: () => {
        parallelCapped = true;
      },
    }).get(lumpName)?.[0];
    if (capped) {
      const cap = candidates.find((line) => line.maximumNumberOfConcurrentBranches !== undefined)?.maximumNumberOfConcurrentBranches;
      return failure(
        `Lump "${lumpName}" has ${open.length} open branch(es) (${open.join(', ')}), `
        + `which meets or exceeds maximumNumberOfConcurrentBranches (${cap}). Merge or close one, then run again.`,
      );
    }
    if (parallelCapped) {
      const cap = candidates.find((line) => line.maxParallelRuns !== undefined)?.maxParallelRuns;
      return failure(
        `Lump "${lumpName}" has ${active.length} queued or running execution(s) (${active.join(', ')}), `
        + `which meets or exceeds maxParallelRuns (${cap}). Wait for one to finish, then run again.`,
      );
    }
    if (!entry) {
      return nothing(
        contextName !== undefined
          ? `Context "${contextName}" of lump "${lumpName}" is not toDo with its dependsOnContexts finished`
          + `${input.discoveryBranch ? ` on ${input.discoveryBranch}` : ''}.`
          : `No toDo context to run for lump "${lumpName}".`,
      );
    }

    const id = newLumpExecutionId();
    const lumpExecution: LumpExecutionFile = {
      version: 1,
      id,
      createdAt: nowIso(),
      trigger: entry.line.trigger,
      lumpName,
      discoveryBranch: entry.line.discoveryBranch,
      plannedSha: entry.line.sha,
      baseBranch: entry.line.baseBranch,
      contextNames: entry.contextNames,
      branchSuffix: lumpExecutionBranchSuffix({ lumpExecutionId: id, contextNames: entry.contextNames }),
    };
    await queue.enqueueClaimed(lumpExecution, input.owner);
    logger.info(`planned ${id}: lump ${lumpName}, ${entry.line.discoveryBranch}, contexts ${entry.contextNames.join(', ')}`);
    return success({ kind: 'planned' as const, lumpExecution, notes });
  } finally {
    await lock.data();
  }
}
