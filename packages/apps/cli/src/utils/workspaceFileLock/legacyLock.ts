import * as crypto from 'node:crypto';
import * as fsSync from 'node:fs';
import * as fs from 'node:fs/promises';

import { type Logger, nodeErrnoCode } from '@lumpcode/core';

import { UNKNOWN_START_ID } from '../processStartId';
import { ownerLiveness } from './liveness';
import {
  parseLockHolder,
  type WorkspaceFileLockSpec,
  type WorkspaceLockHolder,
} from './messages';

export const LEGACY_LOCK_FILE_NAME = /^[0-9a-f]{64}\.lock\.json$/;

/** An unreadable legacy file younger than this may be a v0.10.x process mid-write. */
const LEGACY_UNREADABLE_GRACE_MS = 10_000;
const LINK_UNSUPPORTED = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV']);

export type LegacyLockState =
  | { state: 'absent' }
  | { state: 'live'; holder?: WorkspaceLockHolder }
  | { state: 'stale'; holder?: WorkspaceLockHolder; reason: string };

export async function readLegacyLockState(legacyPath: string): Promise<LegacyLockState> {
  let raw: string;
  try {
    raw = await fs.readFile(legacyPath, 'utf8');
  } catch (e) {
    if (nodeErrnoCode(e) === 'ENOENT') return { state: 'absent' };
    raw = '';
  }
  const holder = parseLockHolder(raw);
  if (!holder) {
    const stat = await fs.stat(legacyPath).catch(() => undefined);
    const old = stat !== undefined && Date.now() - stat.mtimeMs >= LEGACY_UNREADABLE_GRACE_MS;
    return old ? { state: 'stale', reason: 'holder unreadable' } : { state: 'live' };
  }
  if (holder.pid === process.pid && typeof holder.token !== 'string') {
    // A v0.10.x file whose pid this process now has: this process never wrote it.
    return { state: 'stale', holder, reason: `pid ${holder.pid} no longer holds it` };
  }
  const liveness = await ownerLiveness({
    pid: holder.pid,
    startId: typeof holder.startId === 'string' ? holder.startId : UNKNOWN_START_ID,
    token: typeof holder.token === 'string' ? holder.token : '',
  });
  return liveness.live ? { state: 'live', holder } : { state: 'stale', holder, reason: liveness.reason };
}

/**
 * Called once the caller is the only live holder. Also holds `<pathHash>.lock.json` so v0.10.x
 * processes, which only know that file, see the path as busy. New-protocol processes only touch
 * it while they are the sole holder, so they never race each other on it.
 */
export async function claimLegacyLock(input: {
  legacyPath: string;
  content: string;
  spec: WorkspaceFileLockSpec;
  logger?: Logger;
}): Promise<{ claimed: true } | { claimed: false; holder?: WorkspaceLockHolder }> {
  const { legacyPath, content, spec, logger } = input;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (await createLegacyLockFile({ legacyPath, content })) {
      return { claimed: true };
    }
    const legacy = await readLegacyLockState(legacyPath);
    if (legacy.state === 'live') return { claimed: false, holder: legacy.holder };
    if (legacy.state === 'stale') {
      logger?.warn(`Removing stale ${spec.staleLogNoun} at "${legacyPath}" (${legacy.reason})`);
      await fs.unlink(legacyPath).catch(() => {});
    }
  }
  return { claimed: false };
}

/**
 * Creates the legacy file with its content already in it (temp file + `link`), because a v0.10.x
 * reader that sees an empty legacy file deletes it as stale. Falls back to a plain `wx` create on
 * filesystems without hard links. Returns false when the file already exists.
 */
async function createLegacyLockFile(input: { legacyPath: string; content: string }): Promise<boolean> {
  const { legacyPath, content } = input;
  const tempPath = `${legacyPath}.${crypto.randomUUID()}.tmp`;
  await fs.writeFile(tempPath, content, 'utf8');
  try {
    await fs.link(tempPath, legacyPath);
    return true;
  } catch (e) {
    const code = nodeErrnoCode(e);
    if (code === 'EEXIST') return false;
    if (code === undefined || !LINK_UNSUPPORTED.has(code)) throw e;
  } finally {
    await fs.unlink(tempPath).catch(() => {});
  }
  try {
    await fs.writeFile(legacyPath, content, { encoding: 'utf8', flag: 'wx' });
    return true;
  } catch (e) {
    if (nodeErrnoCode(e) === 'EEXIST') return false;
    throw e;
  }
}

export function releaseLegacyLockSync(legacyPath: string, token: string): void {
  try {
    if (parseLockHolder(fsSync.readFileSync(legacyPath, 'utf8'))?.token === token) {
      fsSync.unlinkSync(legacyPath);
    }
  } catch {
    return;
  }
}

export async function releaseLegacyLock(legacyPath: string, token: string): Promise<void> {
  const raw = await fs.readFile(legacyPath, 'utf8').catch(() => '');
  if (parseLockHolder(raw)?.token === token) {
    await fs.unlink(legacyPath).catch(() => {});
  }
}
