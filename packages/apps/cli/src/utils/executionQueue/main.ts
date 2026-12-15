import { randomBytes } from 'node:crypto';

import type { LumpExecutionFile, LumpExecutionResult } from '../../types/LumpExecution';
import { createFileQueue, type FileQueue } from '../fileQueue';
import { workerQueueDirPath } from '../workerPaths';

export type ExecutionQueue = FileQueue<LumpExecutionFile, LumpExecutionResult>;

/** The project's execution queue, `~/.lumpcode/workers/<project>/queues/execution/`. */
export function openExecutionQueue(input: {
    globalConfigFolderPath: string;
    projectName: string;
    watchIntervalMs?: number;
}): ExecutionQueue {
    return createFileQueue<LumpExecutionFile, LumpExecutionResult>({
        queueDir: workerQueueDirPath({ ...input, queue: 'execution' }),
        ...(input.watchIntervalMs !== undefined ? { watchIntervalMs: input.watchIntervalMs } : {}),
    });
}

const ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

/** `le-<16 random [a-z0-9]>`: safe in file names, refs and branch names; `slice(3, 11)` is a branch suffix. */
export function newLumpExecutionId(): string {
    const bytes = randomBytes(16);
    let suffix = '';
    for (const byte of bytes) suffix += ID_ALPHABET[byte % ID_ALPHABET.length];
    return `le-${suffix}`;
}
