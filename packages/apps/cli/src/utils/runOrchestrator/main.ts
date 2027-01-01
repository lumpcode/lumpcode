import * as path from 'node:path';

import { type Failure, failure, type Logger, type Success, success } from '@lumpcode/core';

import { ORCHESTRATOR_TICK_INTERVAL_MS } from '../../consts';
import { openExecutionQueue } from '../executionQueue';
import { type ExecutorStarter, runDispatcherLoop } from '../orchestratorDispatcher';
import { type BranchDiscoveryRunner, createPlannerState, type PlanBatchResult, runPlannerLoop } from '../orchestratorPlanner';
import { createOrchestratorStatus } from '../orchestratorStatus';
import { createTickState, openDueQueue, runOrchestratorTick, type TickState } from '../orchestratorTick';
import { readOwnStartId } from '../processStartId';
import { readProjectLocalConfig } from '../readProjectLocalConfig';
import { refreshRemoteTrackingRefs } from '../refreshRemoteTrackingRefs';
import { resolvePrimaryBranch } from '../resolvePrimaryBranches';
import { createWorkerHealthTracker, type GitWriteProbe } from '../workerHealth';
import { acquireWorkerProcessLock } from '../workerLocks';
import { createWorkerLogLogger } from '../workerLog';
import { orchestratorStatusPath } from '../workerPaths';
import { readWorkerState, resolveWorkerCapacity } from '../workerState';

export type RunOrchestratorInput = {
  /** The main worktree. */
  projectRoot: string;
  globalConfigFolderPath: string;
  /** Aborted: the loops stop and the process lock is released. */
  signal: AbortSignal;
  verbose?: boolean;
  /** Also receives every line (tests). */
  logger?: Logger;
  /** Tests: the tick period (default 30 s), branch discovery ready delay, branch discovery and executors in process, queue watch period. */
  tickIntervalMs?: number;
  readyDelayMs?: number;
  runBranchDiscovery?: BranchDiscoveryRunner;
  startExecutor?: ExecutorStarter;
  watchIntervalMs?: number;
  /** Tests: the Git write probe (default `probeGitWriteAccess`) and its interval (default 5 min). */
  probeGitWrite?: GitWriteProbe;
  gitWriteProbeIntervalMs?: number;
  /** Tests: observe the tick state and each planned batch. */
  onTick?: (state: TickState) => void;
  onBatch?: (result: PlanBatchResult) => void;
};

/** Writes to both loggers: `worker.log` always, the caller's (a terminal) too. */
function tee(primary: Logger, extra: Logger | undefined, prefix: string): Logger {
  if (!extra) return primary;
  const both = (level: 'error' | 'warn' | 'info' | 'verbose') => (message: string) => {
    primary[level](message);
    extra[level](`[${prefix}] ${message}`);
  };
  const logger: Logger = { error: both('error'), warn: both('warn'), info: both('info'), verbose: both('verbose'), child: () => logger };
  return logger;
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done, { once: true });
  });
}

/**
 * The orchestrator process body: one per project, held by the
 * `locks/orchestrator/` process lock (a second copy returns a Failure and exits). Reads
 * `project.json` at `origin/<primary>` and `local.json` once (frozen until restart), then runs
 * three loops sharing one `OrchestratorStatus`: the tick (every 30 s), the planner and the
 * dispatcher. Never loads user code: branch discovery and executors are child processes.
 * Stops when `signal` aborts: the loops end, the lock is released; running executors go on.
 */
export async function runOrchestrator(input: RunOrchestratorInput): Promise<Success<void> | Failure<string>> {
  const { projectRoot, globalConfigFolderPath, signal } = input;
  const localConfigFolderPath = path.join(projectRoot, '.lumpcode');
  const onDisk = await readProjectLocalConfig({ localConfigFolderPath });
  if (!onDisk.success) return onDisk;
  const { projectName } = onDisk.data;
  const stateRead = await readWorkerState({ globalConfigFolderPath, projectName });
  const state = stateRead.success ? stateRead.data : undefined;
  const verbose = input.verbose ?? state?.verbose ?? onDisk.data.verbose ?? false;
  const log = (process: string) => tee(createWorkerLogLogger({ globalConfigFolderPath, projectName, process, verbose }), input.logger, process);
  const logger = log('orchestrator');

  const lock = await acquireWorkerProcessLock({ globalConfigFolderPath, projectName, logger, process: 'orchestrator' });
  if (!lock.success) return failure(`Another orchestrator is running for "${projectName}": ${lock.data.message}`);
  try {
    const gitLock = { globalConfigFolderPath, gitCwd: projectRoot, lumpName: '__orchestrator__', lockMode: 'wait' as const, projectName, logger };
    const primary = resolvePrimaryBranch(onDisk.data);
    const refreshed = await refreshRemoteTrackingRefs({ projectRoot, branches: [primary], gitLock, signal });
    if (signal.aborted) return success(undefined);
    if (!refreshed.success) logger.warn(`ref refresh of ${primary} failed, reading the last origin/${primary}: ${refreshed.data}`);
    const config = await readProjectLocalConfig({ localConfigFolderPath, projectJsonSource: 'originPrimary', logger });
    if (!config.success) return config;
    const localConfig = config.data;
    if (!stateRead.success) logger.warn(`${stateRead.data}: local.json applies`);
    const { maxParallelRun, poolSize } = resolveWorkerCapacity({ state, localConfig });
    const owner = { pid: process.pid, startId: await readOwnStartId() };
    const watch = input.watchIntervalMs !== undefined ? { watchIntervalMs: input.watchIntervalMs } : {};
    const dueQueue = openDueQueue({ globalConfigFolderPath, projectName, ...watch });
    const executionQueue = openExecutionQueue({ globalConfigFolderPath, projectName, ...watch });
    const status = createOrchestratorStatus({ filePath: orchestratorStatusPath({ globalConfigFolderPath, projectName }) });
    const tickState = createTickState();
    const tickLogger = log('orchestrator:tick');
    const health = createWorkerHealthTracker({
      projectRoot,
      logger: log('orchestrator:health'),
      status,
      signal,
      ...(input.probeGitWrite ? { probeWrite: input.probeGitWrite } : {}),
      ...(input.gitWriteProbeIntervalMs !== undefined ? { writeProbeIntervalMs: input.gitWriteProbeIntervalMs } : {}),
    });
    logger.info(`orchestrator of "${projectName}" started (pid ${process.pid}, maxParallelRun ${maxParallelRun}, ${poolSize} discovery worktrees, primary ${primary})`);

    const tick = async () => {
      try {
        const ran = await runOrchestratorTick({ projectRoot, globalConfigFolderPath, projectName, localConfig, state: tickState, dueQueue, logger: tickLogger, status, health, signal });
        input.onTick?.(tickState);
        return ran.written;
      } catch (error) {
        tickLogger.error(`tick failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
        return 0;
      }
    };
    await tick();
    if (signal.aborted) return success(undefined);

    const planner = runPlannerLoop({
      projectRoot,
      globalConfigFolderPath,
      projectName,
      localConfig: { ...localConfig, maxDiscoveryWorktrees: poolSize },
      maxParallelRun,
      owner,
      dueQueue,
      executionQueue,
      tickState,
      state: createPlannerState(),
      logger: log('orchestrator:planner'),
      status,
      signal,
      onFetchFailure: () => health.requestWriteProbe(),
      ...(input.readyDelayMs !== undefined ? { readyDelayMs: input.readyDelayMs } : {}),
      ...(input.runBranchDiscovery ? { runBranchDiscovery: input.runBranchDiscovery } : {}),
      ...(input.onBatch ? { onBatch: input.onBatch } : {}),
    });
    const dispatcher = runDispatcherLoop({
      projectRoot,
      globalConfigFolderPath,
      projectName,
      executionQueue,
      maxParallelRun,
      logger: log('orchestrator:dispatcher'),
      verbose,
      onExecutionDone: (result) => {
        if (result.status === 'pushed') void health.recordPushed(result.pushedAt ?? new Date().toISOString()).catch(() => undefined);
        else if (result.status === 'failed') health.requestWriteProbe();
      },
      ...(input.startExecutor ? { startExecutor: input.startExecutor } : {}),
    });

    while (!signal.aborted) {
      await wait(input.tickIntervalMs ?? ORCHESTRATOR_TICK_INTERVAL_MS, signal);
      if (signal.aborted) break;
      if ((await tick()) > 0) planner.wake();
    }
    await planner.stop();
    await dispatcher.stop();
    await status.write().catch(() => undefined);
    logger.info('orchestrator stopped');
    return success(undefined);
  } finally {
    await lock.data();
  }
}
