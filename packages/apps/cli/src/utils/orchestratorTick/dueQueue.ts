import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import type { DueItemFile, DueItemResult } from '../../types/DueItem';
import { createFileQueue, type FileQueue, parseRunningFileName } from '../fileQueue';
import { workerQueueDirPath } from '../workerPaths';

export type DueQueue = FileQueue<DueItemFile, DueItemResult>;

/** The project's due queue, `~/.lumpcode/workers/<project>/queues/due/`. */
export function openDueQueue(input: { globalConfigFolderPath: string; projectName: string; watchIntervalMs?: number }): DueQueue {
  return createFileQueue<DueItemFile, DueItemResult>({
    queueDir: workerQueueDirPath({ ...input, queue: 'due' }),
    ...(input.watchIntervalMs !== undefined ? { watchIntervalMs: input.watchIntervalMs } : {}),
  });
}

/** Every id in `queued/`, `running/` or `done/`, read from the file names only. */
export async function dueIdsOnDisk(queueDir: string): Promise<Set<string>> {
  const ids = new Set<string>();
  for (const folder of ['queued', 'running', 'done'] as const) {
    for (const name of await fs.readdir(path.join(queueDir, folder)).catch(() => [] as string[])) {
      if (name.startsWith('.') || !name.endsWith('.json')) continue;
      const id = folder === 'running' ? parseRunningFileName(name)?.id : name.slice(0, -'.json'.length);
      if (id) ids.add(id);
    }
  }
  return ids;
}
