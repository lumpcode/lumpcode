import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { isProcessAlive, type Logger } from '@lumpcode/core';

import { readOwnStartId, readProcessStartId, UNKNOWN_START_ID } from '../processStartId';
import {
  parseLockHolder,
  type WorkspaceFileLockSpec,
  type WorkspaceLockHolder,
} from './messages';

const LOCK_FILE_NAME = /^([0-9a-f]{64})\.(\d+)\.([^.]+)\.([^.]+)\.lock$/;
/** A spec with `locksDirPath`: the folder is the lock, so the name carries no path hash. */
const FOLDER_LOCK_FILE_NAME = /^(\d+)\.([^.]+)\.([^.]+)\.lock$/;
/**
 * Start ids are cached this long so a waiting contender does not spawn `ps` on every check
 * (macOS). A cached id is only trusted to confirm liveness; a mismatch is re-read.
 */
const START_ID_CACHE_MS = 1_000;

/**
 * Tokens of acquisitions in flight or held by this process. Its concurrent acquisitions share one pid, so a
 * same-pid lock file is live only while its token is here. A token is added before its file is
 * created and removed after the file is deleted; the set dies with the process.
 */
export const heldTokens = new Set<string>();

export const ownStartId = readOwnStartId;

const startIdCache = new Map<number, { startId: string | undefined; readAt: number }>();

async function readStartIdCached(pid: number, input: { fresh: boolean }): Promise<string | undefined> {
  const cached = startIdCache.get(pid);
  if (!input.fresh && cached && Date.now() - cached.readAt < START_ID_CACHE_MS) return cached.startId;
  const startId = await readProcessStartId(pid);
  startIdCache.set(pid, { startId, readAt: Date.now() });
  return startId;
}

export type LockOwner = { pid: number; startId: string; token: string };

export type OwnerLiveness = { live: true } | { live: false; reason: string };

export async function ownerLiveness(owner: LockOwner): Promise<OwnerLiveness> {
  if (owner.pid === process.pid && owner.startId === (await ownStartId())) {
    return heldTokens.has(owner.token)
      ? { live: true }
      : { live: false, reason: `pid ${owner.pid} no longer holds it` };
  }
  if (!isProcessAlive(owner.pid, { onProbeError: 'alive' })) {
    return { live: false, reason: `pid ${owner.pid} is not running` };
  }
  if (owner.startId === UNKNOWN_START_ID) {
    return { live: true };
  }
  // A cached id may belong to a process that died and whose pid was reused within the cache
  // window, so a mismatch is confirmed with a fresh read before the owner is called stale.
  const cachedStartId = await readStartIdCached(owner.pid, { fresh: false });
  const currentStartId =
    cachedStartId === undefined || cachedStartId === owner.startId
      ? cachedStartId
      : await readStartIdCached(owner.pid, { fresh: true });
  if (currentStartId !== undefined && currentStartId !== owner.startId) {
    return { live: false, reason: `pid ${owner.pid} now belongs to another process` };
  }
  return { live: true };
}

/**
 * Parses a lock file of `pathHash` (a path lock) or, with `pathHash` undefined, of a folder lock.
 * `undefined` for any other file.
 */
export function parseLockFileName(fileName: string, pathHash: string | undefined): LockOwner | undefined {
  if (pathHash === undefined) {
    const match = FOLDER_LOCK_FILE_NAME.exec(fileName);
    if (!match) return undefined;
    const [, pidRaw, startId, token] = match as unknown as [string, string, string, string];
    return { pid: Number(pidRaw), startId, token };
  }
  const match = LOCK_FILE_NAME.exec(fileName);
  if (!match || match[1] !== pathHash) return undefined;
  const [, , pidRaw, startId, token] = match as unknown as [string, string, string, string, string];
  return { pid: Number(pidRaw), startId, token };
}

export function anyLockFileOwner(fileName: string): LockOwner | undefined {
  return parseLockFileName(fileName, LOCK_FILE_NAME.exec(fileName)?.[1]);
}

/** Holder details for busy and wait messages only; the pid comes from the file name. */
async function readHolderForMessages(filePath: string, pid: number): Promise<WorkspaceLockHolder> {
  const raw = await fs.readFile(filePath, 'utf8').catch(() => '');
  return { ...parseLockHolder(raw), pid } as WorkspaceLockHolder;
}

/**
 * Returns a live holder of the path other than `ownFileName`, deleting dead lock files by name
 * on the way. `undefined` when the caller's file is the only live one.
 */
export async function findOtherLiveHolder(input: {
  locksDir: string;
  pathHash: string | undefined;
  ownFileName: string;
  spec: WorkspaceFileLockSpec;
  logger?: Logger;
}): Promise<{ holder: WorkspaceLockHolder } | undefined> {
  const { locksDir, pathHash, ownFileName, spec, logger } = input;
  for (const fileName of await fs.readdir(locksDir)) {
    const owner = parseLockFileName(fileName, pathHash);
    if (!owner || fileName === ownFileName) continue;
    const filePath = path.join(locksDir, fileName);
    const liveness = await ownerLiveness(owner);
    if (liveness.live) {
      return { holder: await readHolderForMessages(filePath, owner.pid) };
    }
    logger?.warn(`Removing stale ${spec.staleLogNoun} at "${filePath}" (${liveness.reason})`);
    await fs.unlink(filePath).catch(() => {});
  }
  return undefined;
}
