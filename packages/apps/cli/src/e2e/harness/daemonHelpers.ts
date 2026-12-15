import * as os from 'node:os';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import * as nodePath from 'node:path';

import {
    daemonSchedulerFiles,
    daemonsDirPath,
    isDaemonMidRun,
    pollUntil,
    pollUntilPathExists,
    readDaemonMeta,
} from '../../utils';
import type { E2eProject } from './createE2eProject';
import { e2eCliInvocation, runE2eCli } from './e2eCli';
import { waitForRemoteMarker } from './markerAssertions';
import type { RunCliResult } from './runCli';
import { subprocessEnv } from './subprocessEnv';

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

/** Foreground `start` writes its PID; `stop` signals that process — same as the harness spawn child. */
function waitForChildExitAfterStop(child: ChildProcess, timeoutMs: number): Promise<void> {
    return new Promise((resolve, reject) => {
        if (child.exitCode !== null || child.signalCode !== null) {
            resolve();
            return;
        }
        const timer = setTimeout(() => {
            if (child.exitCode === null && child.signalCode === null) {
                child.kill();
            }
            reject(
                new Error(
                    `Foreground daemon (pid ${child.pid}) did not exit within ${timeoutMs}ms after lumpcode stop`,
                ),
            );
        }, timeoutMs);
        child.once('close', () => {
            clearTimeout(timer);
            resolve();
        });
    });
}

export type ForegroundDaemonOutput = { stdout: string; stderr: string };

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

/**
 * Commits an every-minute group (`pushE2eGroup`), starts the orchestrator in the foreground,
 * waits for remote e2e markers, then stops it and waits for the spawn child to exit.
 */
export async function runForegroundUntilMarkers(input: {
    project: E2eProject;
    include?: string;
    daemonId?: string;
    /** @deprecated use include */
    lumpName?: string;
    waitFor: { lumpName: string; contextName: string }[];
}): Promise<ForegroundDaemonOutput> {
    const include = input.include ?? input.lumpName;
    pushE2eGroup({ project: input.project, ...(include ? { include } : {}) });
    const args = ['start', '--foreground'];
    const invocation = e2eCliInvocation();
    const child = spawn(invocation.executable, [...invocation.argsPrefix, ...args], {
        cwd: input.project.projectRoot,
        env: subprocessEnv(input.project.homeDir),
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk: Buffer) => { stdout += chunk.toString(); });
    child.stderr?.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
    let waitingForMarkers = true;
    const childExitedEarly = new Promise<never>((_, reject) => {
        const fail = (code: number | null, signal: NodeJS.Signals | null) => {
            if (!waitingForMarkers) {
                return;
            }
            reject(
                new Error(
                    `Foreground orchestrator exited before markers (code ${code} signal ${signal}).\nstdout:\n${stdout}\nstderr:\n${stderr}`,
                ),
            );
        };
        if (child.exitCode !== null || child.signalCode !== null) {
            fail(child.exitCode, child.signalCode);
            return;
        }
        child.once('exit', (code, signal) => {
            fail(code, signal);
        });
    });
    try {
        await Promise.race([
            Promise.all(
                input.waitFor.map((target) =>
                    waitForRemoteMarker({
                        remoteDir: input.project.remoteDir,
                        lumpName: target.lumpName,
                        contextName: target.contextName,
                        timeoutMs: 120_000,
                    }),
                ),
            ),
            childExitedEarly,
        ]);
        return { stdout, stderr };
    } finally {
        waitingForMarkers = false;
        await stopDaemonSafely({
            project: input.project,
            runCli: (stopArgs) => runE2eCli({ project: input.project, args: stopArgs }),
            lumpName: input.lumpName,
        });
        await waitForChildExitAfterStop(child, 15_000);
        if (process.platform === 'win32') {
            await new Promise((resolve) => setTimeout(resolve, 500));
        }
    }
}
