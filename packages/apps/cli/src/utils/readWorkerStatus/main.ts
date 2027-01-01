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

type WorkerFolder = { globalConfigFolderPath: string; projectName: string };

async function readProcess(input: WorkerFolder & { process: LongLivedProcess }): Promise<WorkerProcessStatus> {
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

function compareLumpExecutions(a: LumpExecution, b: LumpExecution): number {
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
  return a.id < b.id ? -1 : 1;
}

function dueItemView(item: DueItem): WorkerStatusDueItem {
  return { id: item.id, groupId: item.groupId, lumpName: item.lumpName, dueAt: item.dueAt, cyclePosition: item.cyclePosition };
}

function lumpExecutionView(item: LumpExecution, branchPrefix: string | undefined): WorkerStatusLumpExecution {
  return {
    id: item.id,
    lumpName: item.lumpName,
    contextNames: item.contextNames,
    discoveryBranch: item.discoveryBranch,
    branch: lumpBranchName({ lumpName: item.lumpName, branchSuffix: item.branchSuffix, branchPrefix }),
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

/** Running LumpExecutions show `startedAt` only while their executor is alive and not orphaned. */
async function runningLumpExecutionView(
  entry: { item: LumpExecution; owner?: ProcessOwner; orphan?: boolean },
  branchPrefix: string | undefined,
): Promise<WorkerStatusLumpExecution> {
  const { item, owner, orphan } = entry;
  const view = { ...lumpExecutionView(item, branchPrefix), ...(await ownerView(owner)), ...(orphan ? { orphan: true as const } : {}) };
  const startedAt = view.ownerAlive && owner && !orphan ? await readProcessStartedAt(owner.pid) : undefined;
  return { ...view, ...(startedAt ? { startedAt } : {}) };
}

/** Queued items are numbered oldest first; running ones carry their owner. */
async function readDueQueueView(worker: WorkerFolder): Promise<WorkerStatus['dueQueue']> {
  const queue = openDueQueue(worker);
  const queued = (await queue.list('queued')).map((entry) => entry.item).sort(compareDueItems);
  const running: WorkerStatusDueItem[] = [];
  for (const { item, owner } of await queue.list('running')) running.push({ ...dueItemView(item), ...(await ownerView(owner)) });
  return { queued: queued.map((item, index) => ({ ...dueItemView(item), position: index + 1 })), running };
}

/** Queued items are numbered oldest first; running ones carry their owner and, while it is alive, `startedAt`. */
async function readExecutionQueueView(
  worker: WorkerFolder,
  branchPrefix: string | undefined,
): Promise<WorkerStatus['executionQueue']> {
  const queue = openExecutionQueue(worker);
  const queued = (await queue.list('queued')).map((entry) => entry.item).sort(compareLumpExecutions);
  const running: WorkerStatusLumpExecution[] = [];
  for (const entry of await queue.list('running')) running.push(await runningLumpExecutionView(entry, branchPrefix));
  return { queued: queued.map((item, index) => ({ ...lumpExecutionView(item, branchPrefix), position: index + 1 })), running };
}

function workerLifecycleState(supervisorUp: boolean, desired: WorkerStatus['desired']): WorkerStatus['state'] {
  if (supervisorUp) return desired === 'stopped' ? 'draining' : 'running';
  return desired === 'running' ? 'shouldRunButDoesNot' : 'stopped';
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
  /**
   * `maxParallelRun` / `maxDiscoveryWorktrees` from the project config, used when `state.json` stores none;
   * `branchPrefix` names the work branches (default `lump/`).
   */
  localConfig: Pick<ResolvedProjectLocalConfig, 'maxParallelRun' | 'maxDiscoveryWorktrees' | 'branchPrefix'>;
  now?: () => Date;
}): Promise<WorkerStatus> {
  const worker = { globalConfigFolderPath: input.globalConfigFolderPath, projectName: input.projectName };
  const stored = await readWorkerState(worker);
  const storedState = stored.success ? stored.data : undefined;
  const desired = storedState?.desired;
  const supervisor = await readProcess({ ...worker, process: 'supervisor' });
  const orchestrator = await readProcess({ ...worker, process: 'orchestrator' });
  const state = workerLifecycleState(supervisor.up, desired);

  const orchestratorStatus = await readJsonFile<OrchestratorStatus>({ filePath: orchestratorStatusPath(worker), ifMissing: 'undefined' });
  const orchestratorData = orchestratorStatus.success ? orchestratorStatus.data : undefined;
  const groups = orchestratorData?.groups ?? [];

  const dueQueue = await readDueQueueView(worker);
  const executionQueue = await readExecutionQueueView(worker, input.localConfig.branchPrefix);
  const executorRunning = executionQueue.running.filter((item) => item.ownerAlive && !item.orphan);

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
      running: executorRunning.filter((item) => item.origin === 'worker').length,
      queued: executionQueue.queued.filter((item) => item.origin === 'worker').length,
      maxParallelRun: resolveWorkerCapacity({ state: storedState, localConfig: input.localConfig }).maxParallelRun,
      runLumpExecutions: executorRunning.filter((item) => item.origin === 'run').length,
    },
    ...(orchestratorData?.updatedAt ? { orchestratorStatusAt: orchestratorData.updatedAt } : {}),
    groups,
    watchedBranches: orchestratorData?.watchedBranches ?? [],
    discoveryWorktreeSlots: orchestratorData?.discoveryWorktreeSlots ?? [],
    ...(orchestratorData?.health ? { health: orchestratorData.health } : {}),
    dueQueue,
    executionQueue,
  };
}
