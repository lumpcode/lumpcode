import { type ContextStatus, execAsync, type Logger, shellSingleQuote } from '@lumpcode/core';

import { describeSessionRecord, spawnSessionDeletion as defaultSpawnSessionDeletion } from '../deleteSessionData';
import { openFollowupRegistry } from '../followupRegistry';
import { normalizeWorktreePath } from '../followupWorktree';
import { getContextStatuses } from '../getContextStatus';
import { isOwnerProcessLive } from '../processStartId';
import { openSessionRegistry, type SessionRecord } from '../sessionRegistry';

export type SweepReason = 'ownerDead' | 'idle' | 'contextFinished';

/** A 'context' record's `maxIdleDays` when it has none. */
export const DEFAULT_MAX_IDLE_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

const ownerKey = (owner: SessionRecord['owner']) => `${owner.pid}:${owner.startId}`;
const statusKey = (record: Pick<SessionRecord, 'lump' | 'baseBranch' | 'context'>) => JSON.stringify([record.lump, record.baseBranch, record.context]);

/** The statuses of the 'context' records, per (lump, baseBranch), on the local remote-tracking refs (no fetch). A failed group is left out. */
async function readStatuses(input: { projectRoot: string; records: SessionRecord[]; logger: Logger }): Promise<Map<string, ContextStatus>> {
  const groups = new Map<string, { lump: string; baseBranch: string; contexts: string[] }>();
  for (const record of input.records) {
    if (record.lifespan !== 'context') continue;
    const key = JSON.stringify([record.lump, record.baseBranch]);
    const group = groups.get(key) ?? { lump: record.lump, baseBranch: record.baseBranch, contexts: [] };
    group.contexts.push(record.context);
    groups.set(key, group);
  }
  const statuses = new Map<string, ContextStatus>();
  for (const { lump, baseBranch, contexts } of groups.values()) {
    try {
      const ref = await execAsync(`git rev-parse --verify --quiet ${shellSingleQuote(`refs/remotes/origin/${baseBranch}^{commit}`)}`, { cwd: input.projectRoot });
      if (!ref.success) throw new Error(`origin/${baseBranch} cannot be read`);
      const read = await getContextStatuses({ projectRoot: input.projectRoot, lumpName: lump, baseBranch, contextNames: contexts, skipRefresh: true });
      for (const [context, status] of read) statuses.set(statusKey({ lump, baseBranch, context }), status);
    } catch (error) {
      input.logger.warn(`Session sweep: statuses of ${lump} on ${baseBranch} not read, its sessions kept: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return statuses;
}

/** `(lump, context, normalized cwd)` keys of the active followups: their 'context' sessions are deleted by the followup's close. */
async function followupHeldKeys(input: { globalConfigFolderPath: string; projectName: string; logger: Logger }): Promise<Set<string>> {
  const keys = new Set<string>();
  for (const record of await openFollowupRegistry(input).list()) {
    const cwd = await normalizeWorktreePath(record.workspacePath);
    for (const entry of record.contexts) keys.add(JSON.stringify([record.lumpName, entry.context.name, cwd]));
  }
  return keys;
}

/**
 * The session sweep: reads the registry, the owners' liveness and the 'context' records' statuses,
 * then under the registry lock takes every ephemeral record with a dead owner, 'context' record
 * idle past its `maxIdleDays`, or 'context' record whose context is `finished` (unless an active
 * followup holds its lump, context and cwd: the followup's close deletes it); logs one line per
 * record and hands them to the deletion child without waiting. Loads no command module, never throws.
 */
export async function sweepSessions(input: {
  projectRoot: string;
  globalConfigFolderPath: string;
  projectName: string;
  logger: Logger;
  now?: Date;
  /** Tests inject it; default: the detached `session-deletion` child. */
  spawnSessionDeletion?: typeof defaultSpawnSessionDeletion;
}): Promise<{ taken: Array<{ record: SessionRecord; reason: SweepReason }> }> {
  const { projectRoot, globalConfigFolderPath, projectName, logger } = input;
  try {
    const now = (input.now ?? new Date()).getTime();
    const registry = openSessionRegistry({ globalConfigFolderPath, projectName, logger });
    const records = await registry.list();
    if (!registry.writable || records.length === 0) return { taken: [] };

    const deadOwners = new Set<string>();
    for (const record of records) {
      if (record.lifespan !== 'ephemeral' || deadOwners.has(ownerKey(record.owner))) continue;
      if (!(await isOwnerProcessLive(record.owner))) deadOwners.add(ownerKey(record.owner));
    }
    const statuses = await readStatuses({ projectRoot, records, logger });
    const heldKeys = await followupHeldKeys({ globalConfigFolderPath, projectName, logger });
    const heldByFollowup = new Set<string>();
    for (const record of records) {
      if (record.lifespan !== 'context' || heldKeys.size === 0) continue;
      if (heldKeys.has(JSON.stringify([record.lump, record.context, await normalizeWorktreePath(record.cwd)]))) heldByFollowup.add(record.sessionId);
    }

    const reasonOf = (record: SessionRecord): SweepReason | undefined => {
      if (record.lifespan === 'ephemeral') return deadOwners.has(ownerKey(record.owner)) ? 'ownerDead' : undefined;
      if (record.lifespan !== 'context') return undefined;
      if (statuses.get(statusKey(record)) === 'finished' && !heldByFollowup.has(record.sessionId)) return 'contextFinished';
      const idleMs = now - Date.parse(record.lastUsedAt);
      return idleMs > (record.maxIdleDays ?? DEFAULT_MAX_IDLE_DAYS) * DAY_MS ? 'idle' : undefined;
    };
    const taken: Array<{ record: SessionRecord; reason: SweepReason }> = [];
    await registry.take((record) => {
      const reason = reasonOf(record);
      if (reason !== undefined) taken.push({ record, reason });
      return reason !== undefined;
    });
    if (taken.length === 0) return { taken };

    for (const { record, reason } of taken) logger.info(`Session deleted (${reason}): ${describeSessionRecord(record)}`);
    try {
      (input.spawnSessionDeletion ?? defaultSpawnSessionDeletion)({ records: taken.map(({ record }) => record), projectRoot, globalConfigFolderPath, projectName });
    } catch (error) {
      logger.warn(`Session sweep: the deletion child did not start, agent data left: ${error instanceof Error ? error.message : String(error)}`);
    }
    return { taken };
  } catch (error) {
    logger.warn(`Session sweep failed: ${error instanceof Error ? error.message : String(error)}`);
    return { taken: [] };
  }
}
