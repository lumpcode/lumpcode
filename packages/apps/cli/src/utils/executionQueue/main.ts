import { randomBytes } from 'node:crypto';

import { type Failure, failure, type Success, success } from '@lumpcode/core';

import { type LumpExecution, type LumpExecutionFile, type LumpExecutionResult, lumpExecutionSchema } from '../../types/LumpExecution';
import type { LumpExecutionId } from '../../types/TaggedIds';
import { createFileQueue, type FileQueue } from '../fileQueue';
import { isLumpExecutionId } from '../isLumpExecutionId';
import { workerQueueDirPath } from '../workerPaths';

export type ExecutionQueue = FileQueue<LumpExecutionFile, LumpExecutionResult>;

/** Validates a `LumpExecution` read from disk (queue IO boundary), including JSON `contexts`. */
export function parseLumpExecution(raw: unknown): Success<LumpExecution> | Failure<string> {
  const parsed = lumpExecutionSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = issue?.path.length ? `${issue.path.join('.')}: ` : '';
    return failure(`Invalid LumpExecution: ${field}${issue?.message ?? parsed.error.message}`);
  }
  return success(parsed.data);
}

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
export function newLumpExecutionId(): LumpExecutionId {
  const bytes = randomBytes(16);
  let suffix = '';
  for (const byte of bytes) suffix += ID_ALPHABET[byte % ID_ALPHABET.length];
  const id = `le-${suffix}`;
  if (!isLumpExecutionId(id)) {
    throw new Error(`Generated an invalid LumpExecutionId: ${id}`);
  }
  return id;
}
