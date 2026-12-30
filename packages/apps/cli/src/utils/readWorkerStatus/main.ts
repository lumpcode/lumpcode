import type { DueItem } from '../../types/DueItem';
import type { LumpExecution } from '../../types/LumpExecution';
import type { ResolvedProjectLocalConfig } from '../../types/ResolvedProjectLocalConfig';
import { openExecutionQueue } from '../executionQueue';
import type { ProcessOwner } from '../fileQueue';
import { lumpBranchName } from '../lumpBranchName';
import type { OrchestratorStatus, WorkerHealthStatus } from '../orchestratorStatus';
import { openDueQueue } from '../orchestratorTick';
import { isOwnerProcessLive, readProcessStartedAt } from '../processStartId';
import { readJsonFile } from '../readJsonFile';
import { listLiveWorkerProcessLockHolders, type LongLivedProcess } from '../workerLocks';
import { orchestratorStatusPath, workerLogFilePath } from '../workerPaths';
import { readWorkerState, resolveWorkerCapacity } from '../workerState';

export const WORKER_SHOULD_RUN_MESSAGE = 'the worker should run but does not: run `lumpcode start`';
export const NO_GROUP_MESSAGE = 'no group: the worker schedules nothing, only `lumpcode run` starts work (commit a group in `.lumpcode/groups/<id>.json`)';

export type WorkerProcessStatus = {
  up: boolean;
  pid?: number;
  startId?: string;
  cliVersion?: string;
  startedAt?: string;
};

/** A due item as `worker-status` shows it: queued ones with their position (oldest first), running ones with their planner. */
export type WorkerStatusDueItem = Pick<DueItem, 'id' | 'groupId' | 'lumpName' | 'dueAt' | 'cyclePosition'> & {
  position?: number;
  pid?: number;
  ownerAlive?: boolean;
};

/** A queued or running LumpExecution as `worker-status` shows it; finished ones are not shown. */
export type WorkerStatusLumpExecution = Pick<LumpExecution, 'id' | 'lumpName' | 'contextNames' | 'discoveryBranch' | 'trigger' | 'createdAt'> & {
  groupId?: string;
  /** The work branch, `lump/<lump>/<branchSuffix>`. */
  branch: string;
  /** `worker` (from a due item) or `run` (`lumpcode run`). */
  origin: 'worker' | 'run';
  position?: number;
  pid?: number;
  ownerAlive?: boolean;
  /** Its executor died: the worker (pid: the supervisor or the orchestrator) is cleaning it up. */
  orphan?: true;
  startedAt?: string;
};

/**
 * What `worker-status --json` prints and the dashboard renders, read from
 * `state.json`, the process locks, `status/orchestrator.json` and both queues. Never launches anything.
 */
export type WorkerStatus = {
  version: 1;
  projectName: string;
  readAt: string;
  /** Worker lifecycle state: running, draining (stop waits for executors), stopped, or should run but does not. */
  state: 'running' | 'draining' | 'stopped' | 'shouldRunButDoesNot';
  desired?: 'running' | 'stopped';
  /** One line each, the first the one an operator must act on. */
  notes: string[];
  logFilePath: string;
  processes: { supervisor: WorkerProcessStatus; orchestrator: WorkerProcessStatus };
  /** Worker LumpExecutions running against `maxParallelRun`; `lumpcode run` ones apart, never counted. */
  capacity: { running: number; queued: number; maxParallelRun: number; runLumpExecutions: number };
  /** When the orchestrator last wrote its status; absent when it never ran. */
  orchestratorStatusAt?: string;
  groups: OrchestratorStatus['groups'];
  watchedBranches: OrchestratorStatus['watchedBranches'];
  discoveryWorktreeSlots: OrchestratorStatus['discoveryWorktreeSlots'];
  /** The last recorded Git (and agent) health; absent until the orchestrator records one. */
  health?: WorkerHealthStatus;
  dueQueue: { queued: WorkerStatusDueItem[]; running: WorkerStatusDueItem[] };
  executionQueue: { queued: WorkerStatusLumpExecution[]; running: WorkerStatusLumpExecution[] };
};

async function readProcess(input: { globalConfigFolderPath: string; projectName: string; process: LongLivedProcess }): Promise<WorkerProcessStatus> {
  const [holder] = await listLiveWorkerProcessLockHolders(input);
  if (!holder) return { up: false };
  return {
    up: true,
    pid: holder.pid,
    startId: holder.startId,
    ...(holder.content?.cliVersion ? { cliVersion: holder.content.cliVersion } : {}),
    ...(holder.content?.startedAt ? { startedAt: holder.content.startedAt } : {}),
  };
}

function compareDueItems(a: DueItem, b: DueItem): number {
  if (a.dueAt !== b.dueAt) return a.dueAt < b.dueAt ? -1 : 1;
  if (a.groupId !== b.groupId) return a.groupId < b.groupId ? -1 : 1;
  return a.cyclePosition - b.cyclePosition;
}

function dueItemView(item: DueItem): WorkerStatusDueItem {
  return { id: item.id, groupId: item.groupId, lumpName: item.lumpName, dueAt: item.dueAt, cyclePosition: item.cyclePosition };
}

function lumpExecutionView(item: LumpExecution): WorkerStatusLumpExecution {
  return {
    id: item.id,
    lumpName: item.lumpName,
    contextNames: item.contextNames,
    discoveryBranch: item.discoveryBranch,
    branch: lumpBranchName({ lumpName: item.lumpName, branchSuffix: item.branchSuffix }),
    trigger: item.trigger,
    origin: item.dueItemId !== undefined ? 'worker' : 'run',
    createdAt: item.createdAt,
    ...(item.groupId !== undefined ? { groupId: item.groupId } : {}),
  };
}

async function ownerView(owner: ProcessOwner | undefined): Promise<{ pid?: number; ownerAlive?: boolean }> {
  if (!owner) return {};
  return { pid: owner.pid, ownerAlive: await isOwnerProcessLive(owner) };
}

/** One note per failing check: the Git read check before the write one, then each agent. */
function healthNotes(health: WorkerHealthStatus | undefined): string[] {
  const notes: string[] = [];
  const git = health?.git;
  if (git?.status === 'error') {
    const failed = git.read?.status === 'error' ? { check: 'read', probe: git.read } : git.write?.status === 'error' ? { check: 'write', probe: git.write } : undefined;
    if (failed) notes.push(`git ${failed.check} check failed: ${failed.probe.error ?? 'unknown error'}`);
  }
  for (const agent of health?.agents ?? []) {
    if (agent.status === 'error') notes.push(`agent ${agent.command} check failed: ${agent.message ?? agent.detail ?? 'unknown error'}`);
  }
  return notes;
}

/** The worker's status (see `WorkerStatus`), with the worker running or not. */
export async function readWorkerStatus(input: {
  globalConfigFolderPath: string;
  projectName: string;
  /** `maxParallelRun` / `maxDiscoveryWorktrees` from the project config, used when `state.json` stores none. */
  localConfig: Pick<ResolvedProjectLocalConfig, 'maxParallelRun' | 'maxDiscoveryWorktrees'>;
  now?: () => Date;
}): Promise<WorkerStatus> {
  const worker = { globalConfigFolderPath: input.globalConfigFolderPath, projectName: input.projectName };
  const stored = await readWorkerState(worker);
  const desired = stored.success ? stored.data?.desired : undefined;
  const supervisor = await readProcess({ ...worker, process: 'supervisor' });
  const orchestrator = await readProcess({ ...worker, process: 'orchestrator' });

  const state: WorkerStatus['state'] = supervisor.up
    ? desired === 'stopped' ? 'draining' : 'running'
    : desired === 'running' ? 'shouldRunButDoesNot' : 'stopped';

  const orchestratorStatus = await readJsonFile<OrchestratorStatus>({ filePath: orchestratorStatusPath(worker), ifMissing: 'undefined' });
  const orchestratorData = orchestratorStatus.success ? orchestratorStatus.data : undefined;

  const dueQueue = openDueQueue(worker);
  const dueQueued = (await dueQueue.list('queued')).map((entry) => entry.item).sort(compareDueItems);
  const dueRunning: WorkerStatusDueItem[] = [];
  for (const { item, owner } of await dueQueue.list('running')) dueRunning.push({ ...dueItemView(item), ...(await ownerView(owner)) });

  const executionQueue = openExecutionQueue(worker);
  const executionQueued = (await executionQueue.list('queued'))
    .map((entry) => entry.item)
    .sort((a, b) => (a.createdAt === b.createdAt ? (a.id < b.id ? -1 : 1) : a.createdAt < b.createdAt ? -1 : 1));
  const executionRunning: WorkerStatusLumpExecution[] = [];
  for (const { item, owner, orphan } of await executionQueue.list('running')) {
    const view = { ...lumpExecutionView(item), ...(await ownerView(owner)), ...(orphan ? { orphan } : {}) };
    const startedAt = view.ownerAlive && owner && !orphan ? await readProcessStartedAt(owner.pid) : undefined;
    executionRunning.push({ ...view, ...(startedAt ? { startedAt } : {}) });
  }

  const { maxParallelRun } = resolveWorkerCapacity({ state: stored.success ? stored.data : undefined, localConfig: input.localConfig });
  const executorRunning = executionRunning.filter((item) => item.ownerAlive && !item.orphan);
  const workerRunning = executorRunning.filter((item) => item.origin === 'worker');
  const groups = orchestratorData?.groups ?? [];

  const notes: string[] = [];
  if (state === 'shouldRunButDoesNot') notes.push(WORKER_SHOULD_RUN_MESSAGE);
  notes.push(...healthNotes(orchestratorData?.health));
  if (!stored.success) notes.push(stored.data);
  if (orchestratorData !== undefined && groups.length === 0) notes.push(NO_GROUP_MESSAGE);

  return {
    version: 1,
    projectName: input.projectName,
    readAt: (input.now?.() ?? new Date()).toISOString(),
    state,
    ...(desired !== undefined ? { desired } : {}),
    notes,
    logFilePath: workerLogFilePath(worker),
    processes: { supervisor, orchestrator },
    capacity: {
      running: workerRunning.length,
      queued: executionQueued.filter((item) => item.dueItemId !== undefined).length,
      maxParallelRun,
      runLumpExecutions: executorRunning.filter((item) => item.origin === 'run').length,
    },
    ...(orchestratorData?.updatedAt ? { orchestratorStatusAt: orchestratorData.updatedAt } : {}),
    groups,
    watchedBranches: orchestratorData?.watchedBranches ?? [],
    discoveryWorktreeSlots: orchestratorData?.discoveryWorktreeSlots ?? [],
    ...(orchestratorData?.health ? { health: orchestratorData.health } : {}),
    dueQueue: { queued: dueQueued.map((item, index) => ({ ...dueItemView(item), position: index + 1 })), running: dueRunning },
    executionQueue: {
      queued: executionQueued.map((item, index) => ({ ...lumpExecutionView(item), position: index + 1 })),
      running: executionRunning,
    },
  };
}
