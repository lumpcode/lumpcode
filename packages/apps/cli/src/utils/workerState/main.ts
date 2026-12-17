import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { randomBytes } from 'node:crypto';

import { failure, nodeErrnoCode, success, type Failure, type Success } from '@lumpcode/core';

import type { ResolvedProjectLocalConfig } from '../../types/ResolvedProjectLocalConfig';
import { workerStatePath } from '../workerPaths';

/** `state.json` in the worker folder (types.md). Written only by `start`, `stop` and `restart` (`startWorker`). */
export type WorkerState = {
    version: 1;
    /** Only `start` / `restart` launch the worker; other commands warn when `running` and no supervisor runs. */
    desired: 'running' | 'stopped';
    /** The main worktree. */
    projectRoot: string;
    /** `start --maxParallelRun`; absent: `local.json` applies. Kept by `restart`. */
    maxParallelRun?: number;
    /** `start --verbose`, passed to every process. */
    verbose?: boolean;
    startedAt: string;
    cliVersion: string;
};

type WorkerInput = { globalConfigFolderPath: string; projectName: string };

function isWorkerState(value: unknown): value is WorkerState {
    const state = value as Partial<WorkerState> | null;
    return (
        typeof state === 'object' &&
        state !== null &&
        state.version === 1 &&
        (state.desired === 'running' || state.desired === 'stopped') &&
        typeof state.projectRoot === 'string' &&
        typeof state.startedAt === 'string' &&
        typeof state.cliVersion === 'string' &&
        (state.maxParallelRun === undefined || (Number.isInteger(state.maxParallelRun) && state.maxParallelRun >= 1)) &&
        (state.verbose === undefined || typeof state.verbose === 'boolean')
    );
}

/** The project's `WorkerState`: `undefined` when there is no `state.json`, a Failure when it is not one. */
export async function readWorkerState(input: WorkerInput): Promise<Success<WorkerState | undefined> | Failure<string>> {
    const filePath = workerStatePath(input);
    let raw: string;
    try {
        raw = await fs.readFile(filePath, 'utf8');
    } catch (error) {
        if (nodeErrnoCode(error) === 'ENOENT') return success(undefined);
        return failure(`Cannot read ${filePath}: ${String(error)}`);
    }
    try {
        const parsed: unknown = JSON.parse(raw);
        if (!isWorkerState(parsed)) return failure(`${filePath} is not a worker state (version 1)`);
        return success(parsed);
    } catch (error) {
        return failure(`${filePath} is not valid JSON: ${String(error)}`);
    }
}

/** Writes `state.json` atomically: a temp file in the same folder, then a rename. */
export async function writeWorkerState(input: WorkerInput & { state: WorkerState }): Promise<void> {
    const filePath = workerStatePath(input);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    const tempPath = path.join(path.dirname(filePath), `.state.json.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
    try {
        await fs.writeFile(tempPath, `${JSON.stringify(input.state, null, 2)}\n`, 'utf8');
        await fs.rename(tempPath, filePath);
    } catch (error) {
        await fs.rm(tempPath, { force: true });
        throw error;
    }
}

/**
 * The worker's capacity, as the orchestrator reads it at its start: `maxParallelRun` from
 * `state.json`, else `local.json`, else 1; the discovery pool is `maxDiscoveryWorktrees`, else
 * that value (minimum 1). The supervisor computes the same at each launch for its slot cleanup.
 */
export function resolveWorkerCapacity(input: {
    state: WorkerState | undefined;
    localConfig: Pick<ResolvedProjectLocalConfig, 'maxParallelRun' | 'maxDiscoveryWorktrees'>;
}): { maxParallelRun: number; poolSize: number } {
    const maxParallelRun = Math.max(1, Math.floor(input.state?.maxParallelRun ?? input.localConfig.maxParallelRun ?? 1));
    const poolSize = Math.max(1, Math.floor(input.localConfig.maxDiscoveryWorktrees ?? maxParallelRun));
    return { maxParallelRun, poolSize };
}
