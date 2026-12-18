import * as path from 'node:path';

import { failure, success, type Failure, type Logger, type Success } from '@lumpcode/core';

import {
    DISCOVERY_SCAN_LOCK_HOLDER,
    ORCHESTRATOR_HEALTHY_AFTER_MS,
    ORCHESTRATOR_RESTART_BACKOFF_MAX_MS,
    ORCHESTRATOR_RESTART_BACKOFF_MS,
    SUPERVISOR_PASS_INTERVAL_MS,
    WORKER_PROCESS_EXIT_WAIT_MS,
    WORKER_RETENTION_INTERVAL_MS,
} from '../../consts';
import { assertMinimumGitVersion } from '../assertMinimumGitVersion';
import { cleanupWorkerLeftovers } from '../cleanupWorkerLeftovers';
import { openExecutionQueue } from '../executionQueue';
import { launchOrchestrator, type LaunchedOrchestrator } from '../launchOrchestrator';
import { recoverExecutionOrphans } from '../lumpExecutionPlanning';
import { countWorkerRunningLumpExecutions } from '../orchestratorDispatcher';
import { recoverDueOrphans } from '../orchestratorPlanner';
import { launchSupervisorProcess } from '../startWorker';
import { openDueQueue } from '../orchestratorTick';
import { readProjectLocalConfig } from '../readProjectLocalConfig';
import { acquireWorkerProcessLock, listLiveWorkerProcessLockHolders, stopWorkerProcesses } from '../workerLocks';
import { createWorkerLogLogger } from '../workerLog';
import { readWorkerState, resolveWorkerCapacity } from '../workerState';

/** Launches one orchestrator (default `launchOrchestrator`: the `orchestrator` internal entry, a child of the supervisor). */
export type OrchestratorLauncher = (input: {
    projectRoot: string;
    globalConfigFolderPath: string;
    projectName: string;
}) => Success<LaunchedOrchestrator> | Failure<string>;

/** Why the supervisor ended: another holds the lock, the worker is not desired, a signal, or the drain ended. */
export type SupervisorExit = 'busy' | 'notDesired' | 'signal' | 'drained';

export type RunWorkerSupervisorInput = {
    /** The main worktree. */
    projectRoot: string;
    globalConfigFolderPath: string;
    /** Aborted (SIGTERM, SIGHUP): stops the orchestrator and exits, `desired` untouched. */
    signal: AbortSignal;
    /** Also receives every line (tests). */
    logger?: Logger;
    /** Tests: the orchestrator launcher, the CLI bundle, the pass interval, the backoff, the waits, the queue watch period, the git env. */
    launchOrchestrator?: OrchestratorLauncher;
    entryScript?: string;
    passIntervalMs?: number;
    backoffMs?: number;
    backoffMaxMs?: number;
    healthyAfterMs?: number;
    processExitWaitMs?: number;
    retentionIntervalMs?: number;
    watchIntervalMs?: number;
    env?: NodeJS.ProcessEnv;
};

function tee(primary: Logger, extra: Logger | undefined): Logger {
    if (!extra) return primary;
    const both = (level: 'error' | 'warn' | 'info' | 'verbose') => (message: string) => {
        primary[level](message);
        extra[level](`[supervisor] ${message}`);
    };
    const logger: Logger = { error: both('error'), warn: both('warn'), info: both('info'), verbose: both('verbose'), child: () => logger };
    return logger;
}

function errorText(error: unknown): string {
    return error instanceof Error ? error.stack ?? error.message : String(error);
}

/**
 * The supervisor process body (decisions 1a, 6a, 10, 14): one per project, no user code, no
 * network. Checks git, takes `locks/supervisor/` (a second copy exits), exits at once without
 * `state.json` or with `desired: stopped`. Then: SIGTERMs a live orchestrator left by an earlier
 * supervisor and waits for it (bounded, then SIGKILL; executors are never touched), recovers
 * both queues' orphans, and loops:
 * - keeps the orchestrator alive: an exit while `desired` is `running` is a crash, relaunched
 *   after a backoff (5 s doubling to 5 min, back to 5 s once one stayed up 10 min). At each
 *   launch it computes the pool size the way the orchestrator will, for its slot cleanup;
 * - every pass, `cleanupWorkerLeftovers`;
 * - the drain: it watches `execution/running/` (fs.watch plus a periodic re-read); once
 *   `desired` is `stopped` and no worker executor is alive, it re-reads `desired` one last time
 *   (still holding its lock): still `stopped`, it stops the orchestrator, reads `desired` again
 *   and exits only if it is still `stopped`; `running` again (a `start` during the drain), it
 *   goes on (relaunching the orchestrator if it was stopped).
 * A `start` can still land between the supervisor's last read and the release of its lock (it
 * then sees a live supervisor and launches nothing): after a drained or not-desired exit, once
 * the lock is released, the supervisor reads `desired` once more and, `running` with no
 * supervisor alive, launches a new one, so `desired: running` never ends with no worker.
 * On `signal` it stops its orchestrator (bounded wait, then SIGKILL) and exits without writing
 * `desired`: only `start`, `stop` and `restart` write it.
 */
export async function runWorkerSupervisor(input: RunWorkerSupervisorInput): Promise<Success<SupervisorExit> | Failure<string>> {
    const { projectRoot, globalConfigFolderPath, signal } = input;
    const localConfigFolderPath = path.join(projectRoot, '.lumpcode');
    const onDisk = await readProjectLocalConfig({ localConfigFolderPath });
    if (!onDisk.success) return onDisk;
    const { projectName } = onDisk.data;
    const worker = { globalConfigFolderPath, projectName };
    const logger = tee(createWorkerLogLogger({ ...worker, process: 'supervisor', verbose: onDisk.data.verbose ?? false }), input.logger);

    const git = await assertMinimumGitVersion(input.env ? { env: input.env } : {});
    if (!git.success) {
        logger.error(git.data);
        return git;
    }
    const lock = await acquireWorkerProcessLock({ ...worker, process: 'supervisor' });
    if (!lock.success) {
        logger.info(`another supervisor holds the lock: exiting (${lock.data.message})`);
        return success<SupervisorExit>('busy');
    }

    const exitWaitMs = input.processExitWaitMs ?? WORKER_PROCESS_EXIT_WAIT_MS;
    const passIntervalMs = input.passIntervalMs ?? SUPERVISOR_PASS_INTERVAL_MS;
    const firstBackoffMs = input.backoffMs ?? ORCHESTRATOR_RESTART_BACKOFF_MS;
    const maxBackoffMs = input.backoffMaxMs ?? ORCHESTRATOR_RESTART_BACKOFF_MAX_MS;
    const healthyAfterMs = input.healthyAfterMs ?? ORCHESTRATOR_HEALTHY_AFTER_MS;
    const launcher: OrchestratorLauncher =
        input.launchOrchestrator ?? ((launch) => launchOrchestrator({ ...launch, ...(input.entryScript ? { entryScript: input.entryScript } : {}) }));
    const readDesired = async () => {
        const state = await readWorkerState(worker);
        if (!state.success) logger.warn(state.data);
        return state.success ? state.data : undefined;
    };

    let child: (LaunchedOrchestrator & { startedAt: number }) | undefined;
    let stoppingChild = false;
    let unwatch = () => undefined as void;
    let notify: () => void = () => undefined;
    let pending = false;
    const wake = () => {
        pending = true;
        notify();
    };
    const timers = new Set<NodeJS.Timeout>();
    const wakeAt = (ms: number) => {
        const timer = setTimeout(() => {
            timers.delete(timer);
            wake();
        }, Math.max(0, ms));
        timers.add(timer);
    };
    signal.addEventListener('abort', wake);

    async function stopChild(): Promise<void> {
        const current = child;
        if (!current) return;
        stoppingChild = true;
        logger.info(`stopping the orchestrator (pid ${current.pid})`);
        try {
            process.kill(current.pid, 'SIGTERM');
        } catch {
            // already gone
        }
        const exited = await Promise.race([current.exited.then(() => true), new Promise<false>((resolve) => setTimeout(() => resolve(false), exitWaitMs))]);
        if (!exited) {
            logger.warn(`the orchestrator (pid ${current.pid}) did not exit ${Math.round(exitWaitMs / 1000)} s after SIGTERM: killed`);
            try {
                process.kill(current.pid, 'SIGKILL');
            } catch {
                // already gone
            }
            await current.exited;
        }
        child = undefined;
    }

    // Set by a drained or not-desired exit: after releasing the lock, a `start` that raced the exit is honored.
    let checkStartAfterExit = false;
    try {
        const state = await readDesired();
        if (state?.desired !== 'running') {
            checkStartAfterExit = true;
            logger.info(state ? 'desired is stopped: exiting' : 'no state.json: exiting');
            return success<SupervisorExit>('notDesired');
        }
        logger.info(`supervisor of "${projectName}" started (pid ${process.pid}, git ${git.data})`);

        // At start, no other supervisor is alive (we hold the lock): an orchestrator left by an earlier one is stopped first.
        const leftover = await listLiveWorkerProcessLockHolders({ ...worker, process: 'orchestrator' });
        if (leftover.length > 0) {
            logger.info(`an orchestrator left by an earlier supervisor runs (pid ${leftover.map((holder) => holder.pid).join(', ')}): stopping it`);
            await stopWorkerProcesses({ owners: leftover, waitMs: exitWaitMs, logger, label: 'orchestrator' });
        }

        const watch = input.watchIntervalMs !== undefined ? { watchIntervalMs: input.watchIntervalMs } : {};
        const executionQueue = openExecutionQueue({ ...worker, ...watch });
        const dueQueue = openDueQueue({ ...worker, ...watch });
        const gitLock = { globalConfigFolderPath, gitCwd: projectRoot, lumpName: DISCOVERY_SCAN_LOCK_HOLDER, lockMode: 'wait' as const, projectName, logger };
        await recoverDueOrphans({ dueQueue, executionQueue, logger }).catch((error: unknown) => logger.error(`due queue orphan recovery failed: ${errorText(error)}`));
        await recoverExecutionOrphans({ queue: executionQueue, projectRoot, gitLock, logger }).catch((error: unknown) =>
            logger.error(`execution queue orphan recovery failed: ${errorText(error)}`),
        );
        unwatch = executionQueue.watch(wake);

        let poolSize = 1;
        let backoffMs: number | undefined;
        let relaunchAt = 0;
        let nextPassAt = 0;
        let nextRetentionAt = 0;
        let loggedDrain = false;

        const launch = async () => {
            const current = await readDesired();
            const config = await readProjectLocalConfig({ localConfigFolderPath, projectJsonSource: 'originPrimary' });
            poolSize = resolveWorkerCapacity({ state: current, localConfig: config.success ? config.data : onDisk.data }).poolSize;
            const launched = launcher({ projectRoot, globalConfigFolderPath, projectName });
            if (!launched.success) {
                logger.error(launched.data);
                onCrash(0);
                return;
            }
            const started = { ...launched.data, startedAt: Date.now() };
            child = started;
            logger.info(`orchestrator launched (pid ${started.pid}, ${poolSize} discovery worktrees)`);
            void started.exited.then(({ code, signal: exitSignal }) => {
                if (child !== started) return;
                child = undefined;
                if (stoppingChild) return;
                logger.warn(`the orchestrator (pid ${started.pid}) exited (code ${code}${exitSignal ? `, ${exitSignal}` : ''})`);
                onCrash(Date.now() - started.startedAt);
            });
        };
        const onCrash = (uptimeMs: number) => {
            backoffMs = backoffMs === undefined || uptimeMs >= healthyAfterMs ? firstBackoffMs : Math.min(backoffMs * 2, maxBackoffMs);
            relaunchAt = Date.now() + backoffMs;
            logger.info(`the orchestrator is relaunched in ${backoffMs} ms if desired is still running`);
            wakeAt(backoffMs);
        };

        let exit: SupervisorExit = 'signal';
        while (!signal.aborted) {
            pending = false;
            const current = await readDesired();
            if (current?.desired !== 'running') {
                const { count } = await countWorkerRunningLumpExecutions(executionQueue);
                if (count === 0) {
                    // The last reads, still holding the lock: a `start` during the drain wrote running again.
                    if ((await readDesired())?.desired !== 'running') {
                        logger.info('desired is stopped and no worker executor runs: stopping');
                        await stopChild();
                        // Stopping the orchestrator takes up to the exit wait: a `start` meanwhile cancels the exit.
                        if ((await readDesired())?.desired !== 'running') {
                            exit = 'drained';
                            checkStartAfterExit = true;
                            break;
                        }
                        logger.info('desired is running again: the drain is cancelled');
                        stoppingChild = false;
                        relaunchAt = 0;
                    }
                    loggedDrain = false;
                    continue;
                }
                if (!loggedDrain) logger.info(`draining: ${count} worker executor(s) running, the worker stops when they end`);
                loggedDrain = true;
            } else {
                if (loggedDrain) logger.info('desired is running again: the drain is cancelled');
                loggedDrain = false;
                if (!child) {
                    // relaunchAt keeps other wakes (queue watch, pass, start) from relaunching during the backoff;
                    // the backoff timer set in onCrash is what relaunches. That timer can fire a little before
                    // Date.now() reaches relaunchAt (timers use a monotonic clock, Date.now() the wall clock, which
                    // can also be moved back), and nothing else would wake the loop until the next pass (30 s).
                    // So when the time has not come yet, wake again for exactly what is left: never early, never late.
                    const untilRelaunchMs = relaunchAt - Date.now();
                    if (untilRelaunchMs <= 0) await launch();
                    else wakeAt(untilRelaunchMs);
                }
            }
            if (Date.now() >= nextPassAt) {
                nextPassAt = Date.now() + passIntervalMs;
                wakeAt(passIntervalMs);
                const retention = Date.now() >= nextRetentionAt;
                if (retention) nextRetentionAt = Date.now() + (input.retentionIntervalMs ?? WORKER_RETENTION_INTERVAL_MS);
                await cleanupWorkerLeftovers({
                    projectRoot,
                    globalConfigFolderPath,
                    projectName,
                    poolSize,
                    retention,
                    ...(onDisk.data.logRetention ? { logRetentionMaxAgeDays: onDisk.data.logRetention.maxAgeDays } : {}),
                    logger,
                }).catch((error: unknown) => logger.error(`cleanup failed: ${errorText(error)}`));
            }
            if (signal.aborted || pending) continue;
            await new Promise<void>((resolve) => (notify = resolve));
            notify = () => undefined;
        }
        if (exit === 'signal') logger.info('signal received: stopping');
        await stopChild();
        logger.info('supervisor stopped');
        return success(exit);
    } catch (error) {
        logger.error(`supervisor failed: ${errorText(error)}`);
        await stopChild().catch(() => undefined);
        return failure(`supervisor failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
        signal.removeEventListener('abort', wake);
        unwatch();
        for (const timer of timers) clearTimeout(timer);
        await lock.data();
        if (checkStartAfterExit) await honorStartAfterExit();
    }

    async function honorStartAfterExit(): Promise<void> {
        try {
            if ((await readDesired())?.desired !== 'running') return;
            if ((await listLiveWorkerProcessLockHolders({ ...worker, process: 'supervisor' })).length > 0) return;
            const pid = launchSupervisorProcess({
                projectRoot,
                ...worker,
                ...(input.entryScript ? { entryScript: input.entryScript } : {}),
                ...(input.env ? { env: input.env } : {}),
            });
            logger.info(`a start came during this supervisor's exit: launched a new supervisor (pid ${pid})`);
        } catch (error) {
            logger.error(`could not launch a new supervisor after a start during the exit: ${errorText(error)}`);
        }
    }
}
