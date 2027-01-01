import {
  type BranchName,
  type CommitSha,
  type Context,
  type ContextName,
  type Failure,
  failure,
  isBranchName,
  isCommitSha,
  isContextName,
  isLumpName,
  type Logger,
  type LumpName,
  type Success,
  success,
} from '@lumpcode/core';

import type { DiscoveredLine } from '../../types/BranchDiscovery';
import type { PlanningQueue } from '../../types/DueItem';
import type { LumpExecutionFile } from '../../types/LumpExecution';
import type { LumpExecutionId } from '../../types/TaggedIds';
import { listOpenLumpBranches } from '../countOpenLumpBranches';
import type { ExecutionQueue } from '../executionQueue';
import type { GitCommonDirLockContext } from '../gitCommonDirLock';
import { isLumpExecutionId } from '../isLumpExecutionId';
import { killExecutionLeftovers } from '../killExecutionLeftovers';
import { listRemoteHeadRefs } from '../listRemoteHeadBranches';
import { lumpBranchGlob } from '../lumpBranchGlob';
import { lumpBranchName } from '../lumpBranchName';
import { resolveBranchPrefixForProject } from '../resolveBranchPrefix';

/**
 * The planning pieces shared by `lumpcode run` and the orchestrator's planner. Every function
 * here runs under the context reservation lock, except `listLumpRemoteHeads`, the one network
 * call, which callers run before taking it.
 */

/** A context held by a queued or running LumpExecution. */
export type ContextReservation = { lumpExecutionId: LumpExecutionId; queued: boolean };

export type Reservations = {
  /** By lump, the contexts of every `queued/` and `running/` LumpExecution. */
  contexts: Map<LumpName, Map<ContextName, ContextReservation>>;
  /** By lump, the branches of those LumpExecutions (they count toward the branch cap). */
  branches: Map<LumpName, BranchName[]>;
};

/** Recovers execution queue orphans first, so every remaining `queued/` and `running/` file holds its reservations. */
export async function recoverExecutionOrphans(input: {
  queue: ExecutionQueue;
  projectRoot: string;
  gitLock: GitCommonDirLockContext;
  logger: Logger;
  killLeftovers?: typeof killExecutionLeftovers;
}): Promise<void> {
  const killLeftovers = input.killLeftovers ?? killExecutionLeftovers;
  await input.queue.recoverOrphans(async (item, _owner, { cancelRequested }) => {
    if (item.leftovers) {
      await killLeftovers({ projectRoot: input.projectRoot, lumpExecutionId: item.id, leftovers: item.leftovers, gitLock: input.gitLock, logger: input.logger });
    }
    if (cancelRequested) {
      input.logger.info(`LumpExecution ${item.id} cancelled: its executor died after lumpcode cancel`);
      return { result: { status: 'cancelled', finishedAt: new Date().toISOString(), message: 'cancelled by lumpcode cancel: executor killed' } };
    }
    input.logger.info(`LumpExecution ${item.id} orphaned: executor died`);
    return { result: { status: 'orphaned', finishedAt: new Date().toISOString(), message: 'orphaned: executor died' } };
  });
}

/** `branchPrefix` (default `lump/`) names the reserved work branches. */
export async function readReservations(queue: ExecutionQueue, branchPrefix?: string): Promise<Reservations> {
  const contexts = new Map<LumpName, Map<ContextName, ContextReservation>>();
  const branches = new Map<LumpName, BranchName[]>();
  const seen = new Set<LumpExecutionId>();
  for (const folder of ['queued', 'running'] as const) {
    for (const { item } of await queue.list(folder)) {
      if (!isLumpName(item.lumpName) || !isLumpExecutionId(item.id)) continue;
      const held = contexts.get(item.lumpName) ?? new Map<ContextName, ContextReservation>();
      for (const name of item.contextNames) {
        if (isContextName(name)) held.set(name, { lumpExecutionId: item.id, queued: folder === 'queued' });
      }
      contexts.set(item.lumpName, held);
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      const branch = lumpBranchName({ lumpName: item.lumpName, branchSuffix: item.branchSuffix, branchPrefix });
      if (isBranchName(branch)) {
        branches.set(item.lumpName, [...(branches.get(item.lumpName) ?? []), branch]);
      }
    }
  }
  return { contexts, branches };
}

/** The remote `<branchPrefix><lump>/*` heads, with a timeout: run it before taking the reservation lock. */
export async function listLumpRemoteHeads(input: {
  projectRoot: string;
  lumpName: string;
  timeoutMs?: number;
  branchPrefix?: string;
}): Promise<Success<{ heads: Map<BranchName, CommitSha>; listedAt: number }> | Failure<string>> {
  const branchPrefix = input.branchPrefix ?? await resolveBranchPrefixForProject({ projectRoot: input.projectRoot });
  const listedAt = Date.now();
  const listed = await listRemoteHeadRefs({
    cwd: input.projectRoot,
    branchGlob: lumpBranchGlob({ lumpName: input.lumpName, branchPrefix }),
    timeoutMillis: input.timeoutMs ?? 60_000,
  });
  if (!listed.success) return failure(`cannot list the remote branches of lump ${input.lumpName}: ${listed.data.message}`);
  const heads = new Map<BranchName, CommitSha>();
  for (const ref of listed.data) {
    if (isBranchName(ref.branchName) && isCommitSha(ref.commitHash)) {
      heads.set(ref.branchName, ref.commitHash);
    }
  }
  return success({ heads, listedAt });
}

/**
 * Open branches counted toward `maximumNumberOfConcurrentBranches`, by name: the lump's
 * branches in the last `ls-remote` (`remoteHeads`, taken at `listedAt`), those of queued and
 * running LumpExecutions, and those of done ones that pushed at or after `listedAt`. No
 * network call.
 */
export async function openLumpBranches(input: {
  projectRoot: string;
  lumpName: LumpName;
  remoteHeads: ReadonlyMap<BranchName, CommitSha>;
  listedAt: number;
  reservations: Reservations;
  done: readonly LumpExecutionFile[];
  branchPrefix?: string;
}): Promise<string[]> {
  const { lumpName } = input;
  const branchPrefix = input.branchPrefix ?? await resolveBranchPrefixForProject({ projectRoot: input.projectRoot });
  const pushedSince = input.done
    .filter((item) => item.lumpName === lumpName && item.result?.pushedAt && Date.parse(item.result.pushedAt) >= input.listedAt)
    .map((item) => item.result?.branch ?? lumpBranchName({ lumpName, branchSuffix: item.branchSuffix, branchPrefix }));
  return listOpenLumpBranches({
    executionWorkspacePath: input.projectRoot,
    lumpName,
    branchPrefix,
    remoteHeads: input.remoteHeads,
    extraBranchNames: [...(input.reservations.branches.get(lumpName) ?? []), ...pushedSince],
  });
}

type Candidate = { line: DiscoveredLine; free: DiscoveredLine['contexts'] };

const priorityOf = (context: Context): number => context.options?.priority || 0;

/**
 * Orders candidates by lowest free-context priority first, then the lump's discovery rule
 * order, then the discovery branch name (glob matches sorted by name). Deterministic: never
 * depends on the order discovery finished in.
 */
function compareCandidates(a: Candidate, b: Candidate): number {
  return (
    priorityOf(a.free[0]!) - priorityOf(b.free[0]!)
    || (a.line.discoveryRuleIndex ?? Number.MAX_SAFE_INTEGER) - (b.line.discoveryRuleIndex ?? Number.MAX_SAFE_INTEGER)
    || (a.line.discoveryBranch < b.line.discoveryBranch ? -1 : a.line.discoveryBranch > b.line.discoveryBranch ? 1 : 0)
  );
}

/**
 * One planning queue per lump: its next LumpExecutions in order, up to
 * `demand[lump]` entries (default: as many as its free contexts give). Each entry is one line
 * and up to `numberOfContextsPerBranch` contexts, taken each time as the best free contexts
 * across the lump's lines (`compareCandidates`), so the same line can come several times in a
 * row. `reserved` contexts (by lump) are excluded and each entry reserves its own; a context
 * whose `dependsOnContexts` names a context still to do on its own line waits, so it never
 * shares a LumpExecution with its dependency. `openBranches[lump]` starts the
 * `maximumNumberOfConcurrentBranches` count and each entry adds one branch; `activeRuns[lump]`
 * (its queued and running LumpExecutions) starts the `maxParallelRuns` count the same way.
 * Whichever cap is reached first ends the lump's queue.
 */
export function buildPlanningQueues(input: {
  lines: DiscoveredLine[];
  reserved: Map<LumpName, Set<ContextName>>;
  openBranches?: Map<LumpName, number>;
  activeRuns?: Map<LumpName, number>;
  demand?: Map<LumpName, number>;
  /** Called once for a lump whose queue stopped on `maximumNumberOfConcurrentBranches`. */
  onCap?: (lumpName: LumpName, cap: number) => void;
  /** Called once for a lump whose queue stopped on `maxParallelRuns`. */
  onParallelCap?: (lumpName: LumpName, cap: number) => void;
}): Map<LumpName, PlanningQueue> {
  const byLump = new Map<LumpName, DiscoveredLine[]>();
  for (const line of input.lines) {
    if (line.error !== undefined || !isLumpName(line.lumpName)) continue;
    byLump.set(line.lumpName, [...(byLump.get(line.lumpName) ?? []), line]);
  }
  const queues = new Map<LumpName, PlanningQueue>();
  for (const [lumpName, lines] of byLump) {
    const taken = new Set<string>(input.reserved.get(lumpName) ?? []);
    // Per line: a dependency is finished or not on one base, so a context still to do on
    // another line never holds this one back.
    const pendingOn = new Map(lines.map((line) => [line, new Set(line.contexts.map((context) => context.name))]));
    const runnable = (line: DiscoveredLine) => (context: Context) =>
      !taken.has(context.name)
      && !(context.options?.dependsOnContexts ?? []).some((dependency) => pendingOn.get(line)!.has(dependency));
    let branches = input.openBranches?.get(lumpName) ?? 0;
    let activeRuns = input.activeRuns?.get(lumpName) ?? 0;
    const demand = input.demand?.get(lumpName) ?? Number.POSITIVE_INFINITY;
    const queue: PlanningQueue = [];
    while (queue.length < demand) {
      const best = lines
        .map((line) => ({
          line,
          free: [...line.contexts].filter(runnable(line)).sort((a, b) => priorityOf(a) - priorityOf(b)),
        }))
        .filter((candidate) => candidate.free.length > 0)
        .sort(compareCandidates)[0];
      if (!best) break;
      const cap = best.line.maximumNumberOfConcurrentBranches;
      if (cap !== undefined && branches >= cap) {
        input.onCap?.(lumpName, cap);
        break;
      }
      const parallelCap = best.line.maxParallelRuns;
      if (parallelCap !== undefined && activeRuns >= parallelCap) {
        input.onParallelCap?.(lumpName, parallelCap);
        break;
      }
      const contexts = best.free.slice(0, Math.max(1, best.line.numberOfContextsPerBranch ?? 1));
      for (const context of contexts) taken.add(context.name);
      queue.push({ line: best.line, contexts });
      branches++;
      activeRuns++;
    }
    queues.set(lumpName, queue);
  }
  return queues;
}
