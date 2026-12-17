import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

import { isProcessAlive } from '@lumpcode/core';

import { listLiveWorkerProcessLockHolders } from '../utils/workerLocks';
import { readWorkerState } from '../utils/workerState';

/** The fixture script: pass it as `entryScript` to stand in for the CLI bundle. */
export const WORKER_PROCESS_FIXTURE = fileURLToPath(new URL('./workerProcessFixture.cjs', import.meta.url));

export type WorkerFixtureMode = 'stay' | 'exit' | 'ignore-term';

export type SpawnedWorkerFixture = { pid: number; startId: string; child: ChildProcess; exited: Promise<number | null> };

/**
 * Spawns `workerProcessFixture.cjs` as a supervisor or orchestrator holding its worker process
 * lock (or, with `legacy`, a 0.11 daemon or supervisor with its pid and meta files) and waits
 * until it holds it. `detached` puts it in its own process group, as a real worker process.
 */
export async function spawnWorkerProcessFixture(input: {
    process: 'supervisor' | 'orchestrator';
    globalConfigFolderPath: string;
    projectName: string;
    mode?: WorkerFixtureMode;
    legacy?: 'daemon' | 'supervisor';
    detached?: boolean;
    cwd?: string;
}): Promise<SpawnedWorkerFixture> {
    const readyDir = await fs.mkdtemp(path.join(os.tmpdir(), 'worker-fixture-'));
    const ready = path.join(readyDir, 'ready.json');
    const args = [
        WORKER_PROCESS_FIXTURE,
        '--process', input.process,
        '--globalConfigFolderPath', input.globalConfigFolderPath,
        '--projectName', input.projectName,
        '--mode', input.mode ?? 'stay',
        '--ready', ready,
        ...(input.legacy ? ['--legacy', input.legacy] : []),
    ];
    const child = spawn(process.execPath, args, { stdio: 'ignore', detached: input.detached ?? false, cwd: input.cwd ?? process.cwd() });
    const exited = new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code)));
    if (input.detached) child.unref();
    try {
        const deadline = Date.now() + 10_000;
        while (Date.now() < deadline) {
            const raw = await fs.readFile(ready, 'utf8').catch(() => undefined);
            if (raw) {
                const parsed = JSON.parse(raw) as { pid: number; startId: string };
                return { pid: parsed.pid, startId: parsed.startId, child, exited };
            }
            if (child.exitCode !== null) throw new Error(`worker fixture exited (${child.exitCode}) before holding its lock`);
            await new Promise((resolve) => setTimeout(resolve, 20));
        }
        throw new Error('worker fixture did not hold its lock within 10 s');
    } finally {
        await fs.rm(readyDir, { recursive: true, force: true });
    }
}

/** SIGKILLs each pid still alive (test teardown). */
export function killFixtures(pids: Array<number | undefined>): void {
    for (const pid of pids) {
        if (pid === undefined || !isProcessAlive(pid, { onProbeError: 'dead' })) continue;
        try {
            process.kill(pid, 'SIGKILL');
        } catch {
            // gone
        }
    }
}

/**
 * Every worker folder under `globalConfigFolderPath`: its `state.json` desired (if any) and its live
 * supervisor lock holders. For tests that do not know the project name a command inferred.
 */
export async function workerSnapshot(globalConfigFolderPath: string): Promise<Array<{ projectName: string; desired?: string; supervisors: number[] }>> {
    const names = await fs.readdir(path.join(globalConfigFolderPath, 'workers')).catch(() => [] as string[]);
    const snapshot = [];
    for (const projectName of names.sort()) {
        const state = await readWorkerState({ globalConfigFolderPath, projectName });
        const holders = await listLiveWorkerProcessLockHolders({ globalConfigFolderPath, projectName, process: 'supervisor' });
        snapshot.push({ projectName, ...(state.success && state.data ? { desired: state.data.desired } : {}), supervisors: holders.map((holder) => holder.pid) });
    }
    return snapshot;
}

/** Kills every live supervisor fixture under `globalConfigFolderPath` (test teardown). */
export async function killWorkerFixtures(globalConfigFolderPath: string): Promise<void> {
    killFixtures((await workerSnapshot(globalConfigFolderPath)).flatMap((worker) => worker.supervisors));
}
