import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { type Context, type ContextResult, type JsonValue, type Logger, type LumpVariables, nodeErrnoCode } from '@lumpcode/core';

import type { ExecutorLeftovers } from '../../types/LumpExecution';
import type { ProcessOwner } from '../fileQueue';
import { acquireFollowupRecordLock } from '../workerLocks';
import { workerFollowupsDirPath, workerLocksDirPath } from '../workerPaths';
import { writeJsonFile } from '../writeJsonFile';

export type FollowupCloseReason = 'merged' | 'branchDeleted' | 'closed';

export type FollowupRecordContext = {
  context: Context;
  result: ContextResult['result'];
  pushed: boolean;
};

/** `~/.lumpcode/workers/<project>/followups/<id>.json`: the followup's desired state, a job record (not a status). */
export type FollowupRecord = {
  version: 1;
  /** Same as LumpExecution.id (`le-...`). */
  id: string;
  lumpName: string;
  discoveryBranch: string;
  baseBranch: string;
  /** Always set (`lump/<lump>/<suffix>`), even when `pushed` is false. */
  workBranch: string;
  pushed: boolean;
  workspacePath: string;
  lumpVariables: LumpVariables;
  contexts: FollowupRecordContext[];
  /** JSON value returned by `finish`, if any. */
  finishResult?: JsonValue;
  startedAt: string;
  once: Record<string, JsonValue>;
  state: Record<string, JsonValue>;
  owner?: ProcessOwner & {
    /** `true` for detached `followup-host` (own process group); `false` for inline `followup-close`. */
    detached?: boolean;
  };
  /** Written by host on start; read by `superviseFollowups` to compute uptime and backoff. */
  lastStartedAt?: string;
  calls: ExecutorLeftovers['calls'];
  closeRequest?: { reason: FollowupCloseReason; requestedAt: string };
  dormant?: { since: string; discoverySha?: string };
  /** Solely owned and updated by `superviseFollowups`. */
  backoff?: { attempts: number; nextRelaunchAt: string; lastDeadOwner?: ProcessOwner };
};

export type FollowupRegistry = {
  create(record: FollowupRecord): Promise<void>;
  /** The record (unknown fields kept), or `undefined` when missing or unreadable. */
  read(id: string): Promise<FollowupRecord | undefined>;
  /** Every readable record, by id; a corrupt one is skipped with a warning. */
  list(): Promise<FollowupRecord[]>;
  /** Read-modify-write under `locks/followups/<id>/`; `undefined` when the record is gone. */
  update(id: string, mutate: (record: FollowupRecord) => FollowupRecord | void): Promise<FollowupRecord | undefined>;
  /** Deletes the record, then prunes its empty per-id lock folders. Resumable. */
  remove(id: string): Promise<void>;
};

type WorkerScope = { globalConfigFolderPath: string; projectName: string };

function isRecord(value: unknown): value is FollowupRecord {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return typeof record.id === 'string' && typeof record.workBranch === 'string' && typeof record.workspacePath === 'string';
}

/**
 * The single owner of `followups/<id>.json` (no other module writes or deletes those files).
 * Writes are atomic (temp file then rename); updates run under the per-id record lock, a leaf lock.
 */
export function openFollowupRegistry(input: WorkerScope & { logger?: Logger }): FollowupRegistry {
  const scope = { globalConfigFolderPath: input.globalConfigFolderPath, projectName: input.projectName };
  const dir = workerFollowupsDirPath(scope);
  const filePath = (id: string) => path.join(dir, `${id}.json`);

  async function readFile(id: string): Promise<FollowupRecord | undefined> {
    let raw: string;
    try {
      raw = await fs.readFile(filePath(id), 'utf8');
    } catch (error) {
      if (nodeErrnoCode(error) === 'ENOENT') return undefined;
      throw error;
    }
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) throw new Error('not a followup record');
    return parsed;
  }

  async function write(record: FollowupRecord): Promise<void> {
    const written = await writeJsonFile({ filePath: filePath(record.id), data: record, pretty: true, trailingNewline: true, mkdir: true });
    if (!written.success) throw new Error(written.data);
  }

  async function withRecordLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const lock = await acquireFollowupRecordLock({ ...scope, id });
    if (!lock.success) throw new Error(lock.data.message);
    try {
      return await fn();
    } finally {
      await lock.data();
    }
  }

  return {
    create: (record) => withRecordLock(record.id, () => write(record)),
    async read(id) {
      try {
        return await readFile(id);
      } catch (error) {
        input.logger?.warn(`followup record ${filePath(id)} unreadable: ${error instanceof Error ? error.message : String(error)}`);
        return undefined;
      }
    },
    async list() {
      const names = await fs.readdir(dir).catch(() => [] as string[]);
      const records: FollowupRecord[] = [];
      for (const name of names.filter((entry) => !entry.startsWith('.') && entry.endsWith('.json')).sort()) {
        const id = name.slice(0, -'.json'.length);
        try {
          const record = await readFile(id);
          if (record) records.push(record);
        } catch (error) {
          input.logger?.warn(`followup record ${filePath(id)} skipped: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      return records;
    },
    update: (id, mutate) => withRecordLock(id, async () => {
      const current = await readFile(id);
      if (!current) return undefined;
      const next = mutate(current) ?? current;
      await write(next);
      return next;
    }),
    async remove(id) {
      // Under the record lock: an `update` that read the record before the delete must not write it back.
      await withRecordLock(id, () => fs.rm(filePath(id), { force: true }));
      for (const parent of ['followups', 'followupHosts']) {
        // rmdir only removes an empty folder: a live holder's file keeps it.
        await fs.rmdir(workerLocksDirPath({ ...scope, name: `${parent}/${id}` })).catch(() => undefined);
      }
    },
  };
}
