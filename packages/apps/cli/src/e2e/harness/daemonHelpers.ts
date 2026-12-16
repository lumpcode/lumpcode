import * as os from 'node:os';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import * as nodePath from 'node:path';

import {
    daemonSchedulerFiles,
    daemonsDirPath,
    isDaemonMidRun,
    pollUntil,
    pollUntilPathExists,
    readDaemonMeta,
    workerLogFilePath,
} from '../../utils';
import { listLiveWorkerProcessLockHolders } from '../../utils/workerLocks';
import type { E2eProject } from './createE2eProject';
import { runE2eCli } from './e2eCli';
import { waitForRemoteMarker } from './markerAssertions';
import type { RunCliResult } from './runCli';

/** PID and meta file paths for a daemon under the project's isolated HOME. */
export function daemonPathsForProject(project: E2eProject, daemonId = 'global') {
    return daemonSchedulerFiles({
        daemonsDir: daemonsDirPath({ globalConfigFolderPath: project.globalConfigFolderPath }),
        projectName: project.projectName,
        daemonId,
    });
}

/** Polls until a file exists or the timeout elapses. */
export async function waitForPath(filePath: string, timeoutMs = 60_000): Promise<void> {
    await pollUntilPathExists({ filePath, timeoutMs, intervalMs: 100 });
}

/** Guards against accidentally pointing e2e runs at the real user profile directory. */
export function assertHomeIsolated(project: E2eProject): void {
    const realHome = os.homedir();
    if (project.homeDir === realHome) {
        throw new Error('E2E homeDir must not equal os.homedir()');
    }
    if (process.env.HOME && project.homeDir === process.env.HOME) {
        throw new Error('E2E homeDir must not equal process.env.HOME');
    }
    if (process.env.USERPROFILE && project.homeDir === process.env.USERPROFILE) {
        throw new Error('E2E homeDir must not equal process.env.USERPROFILE');
    }
}

/**
 * Polls daemon meta until a lump run has started (mid-run) and then finished
 * (idle). Mid-run uses {@link isDaemonMidRun}. Avoids racing `stop` against the
 * pre-first-tick window where meta looks idle simply because work has not begun yet.
 *
 * E1 (parallel-global-daemon-worktree): mid-run via `inFlightLumpCount` with legacy `busy` fallback.
 */
export async function waitForDaemonIdle(input: {
    metaFilePath: string;
    timeoutMs?: number;
}): Promise<void> {
    let sawMidRun = false;
    await pollUntil({
        timeoutMs: input.timeoutMs ?? 120_000,
        intervalMs: 100,
        timeoutError: `Timed out waiting for daemon mid-run→idle at ${input.metaFilePath}`,
        poll: async () => {
            const metaResult = await readDaemonMeta(input.metaFilePath);
            if (!metaResult.success) return undefined;

            if (isDaemonMidRun(metaResult.data)) {
                sawMidRun = true;
                return undefined;
            }
            return sawMidRun ? true : undefined;
        },
    });
}

/** Treats `stop` responses that mean no daemon is running as success during teardown. */
function isDaemonNotRunningStop(result: RunCliResult): boolean {
    const msg = result.json.messages.join(' ');
    return /no daemon pid file|already gone|not running|invalid pid|removed stale file|stopped all lumpcode daemons/i.test(
        msg,
    );
}

/** Runs `lumpcode stop --force` and ignores "already stopped" outcomes; throws on unexpected failures. */
export async function stopDaemonSafely(input: {
    project: E2eProject;
    runCli: (args: string[]) => Promise<RunCliResult>;
    daemonId?: string;
    /** @deprecated use daemonId */
    lumpName?: string;
}): Promise<void> {
    void input.daemonId;
    void input.lumpName;
    const args = ['stop', '--json', '--force', '--all'];
    const result = await input.runCli(args);
    if (result.code === 0) return;
    if (isDaemonNotRunningStop(result)) return;
    throw new Error(
        `stop failed: ${result.json.messages.join(' ')}\n${result.stderr || result.stdout}`,
    );
}

/**
 * Commits `.lumpcode/groups/e2e.json` (every minute, `include` when given) on the project's
 * primary branch through a scratch clone, so the orchestrator fires it.
 */
export function pushE2eGroup(input: { project: E2eProject; include?: string }): void {
    const local = JSON.parse(readFileSync(nodePath.join(input.project.projectRoot, '.lumpcode', 'local.json'), 'utf8')) as {
        primaryBranch?: string;
        primaryBranches?: string[];
    };
    const primary = local.primaryBranches?.find((branch) => !/[*?]/.test(branch)) ?? local.primaryBranch ?? 'main';
    const clone = mkdtempSync(nodePath.join(os.tmpdir(), 'lump-e2e-group-'));
    const git = (...args: string[]) => execFileSync('git', args, { cwd: clone, stdio: 'pipe' });
    try {
        git('clone', '-q', '--branch', primary, input.project.remoteDir, '.');
        git('config', 'user.email', 'e2e@example.com');
        git('config', 'user.name', 'e2e');
        mkdirSync(nodePath.join(clone, '.lumpcode', 'groups'), { recursive: true });
        const group = { discoveryBranch: primary, cron: '* * * * *', ...(input.include ? { include: input.include.split(',') } : {}) };
        writeFileSync(nodePath.join(clone, '.lumpcode', 'groups', 'e2e.json'), JSON.stringify(group));
        git('add', '-A');
        git('commit', '-q', '-m', 'e2e group');
        git('push', '-q', 'origin', primary);
    } finally {
        rmSync(clone, { recursive: true, force: true });
    }
}

/** Polls until no supervisor and no orchestrator holds its worker process lock. */
export async function waitForWorkerGone(project: E2eProject, timeoutMs = 45_000): Promise<void> {
    const worker = { globalConfigFolderPath: project.globalConfigFolderPath, projectName: project.projectName };
    await pollUntil({
        timeoutMs,
        intervalMs: 200,
        timeoutError: `The worker of ${project.projectName} did not exit within ${timeoutMs} ms after lumpcode stop`,
        poll: async () => {
            const live = [
                ...(await listLiveWorkerProcessLockHolders({ ...worker, process: 'supervisor' })),
                ...(await listLiveWorkerProcessLockHolders({ ...worker, process: 'orchestrator' })),
            ];
            return live.length === 0 ? true : undefined;
        },
    });
}

export type DetachedWorkerOutput = { workerLog: string };

/**
 * Commits an every-minute group (`pushE2eGroup`), starts the worker detached (`lumpcode start`,
 * as an operator does), waits for remote e2e markers, then stops it (`stop --force`) and waits
 * for the supervisor and the orchestrator to exit. Returns `worker.log`.
 */
export async function runWorkerUntilMarkers(input: {
    project: E2eProject;
    include?: string;
    daemonId?: string;
    /** @deprecated use include */
    lumpName?: string;
    waitFor: { lumpName: string; contextName: string }[];
}): Promise<DetachedWorkerOutput> {
    const include = input.include ?? input.lumpName;
    pushE2eGroup({ project: input.project, ...(include ? { include } : {}) });
    const logPath = workerLogFilePath({ globalConfigFolderPath: input.project.globalConfigFolderPath, projectName: input.project.projectName });
    const readLog = () => (existsSync(logPath) ? readFileSync(logPath, 'utf8') : '');
    const started = await runE2eCli({ project: input.project, args: ['start', '--json'] });
    if (started.code !== 0) {
        throw new Error(`start failed: ${started.json.messages.join(' ')}\n${started.stderr || started.stdout}`);
    }
    try {
        await Promise.all(
            input.waitFor.map((target) =>
                waitForRemoteMarker({
                    remoteDir: input.project.remoteDir,
                    lumpName: target.lumpName,
                    contextName: target.contextName,
                    timeoutMs: 120_000,
                }),
            ),
        ).catch((error: unknown) => {
            throw new Error(`${error instanceof Error ? error.message : String(error)}\nworker.log:\n${readLog()}`);
        });
        return { workerLog: readLog() };
    } finally {
        await stopDaemonSafely({
            project: input.project,
            runCli: (stopArgs) => runE2eCli({ project: input.project, args: stopArgs }),
        });
        await waitForWorkerGone(input.project);
    }
}
