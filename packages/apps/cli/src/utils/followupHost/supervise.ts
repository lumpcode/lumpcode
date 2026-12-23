import type { ChildProcess } from 'node:child_process';

import { execAsync, type Logger, shellSingleQuote } from '@lumpcode/core';

import { FOLLOWUP_HEALTHY_AFTER_MS, FOLLOWUP_RESTART_BACKOFF_MAX_MS, FOLLOWUP_RESTART_BACKOFF_MS } from '../../consts';
import type { ProcessOwner } from '../fileQueue';
import { type FollowupRecord, type FollowupRegistry, openFollowupRegistry } from '../followupRegistry';
import { type FollowupHostEntryInput, spawnInternalEntry } from '../internalEntry/spawn';
import { killTrackedCalls } from '../killExecutionLeftovers';
import { isOwnerProcessLive } from '../processStartId';
import { listLiveWorkerLockHolders } from '../workerLocks';
import { workerLogFilePath } from '../workerPaths';

type Worker = { globalConfigFolderPath: string; projectName: string };

/** Starts the `followup-host` internal entry detached (own process group), input on stdin, output to `worker.log`. */
export function spawnFollowupHost(input: Worker & { followupId: string; projectRoot: string; verbose?: boolean; entryScript?: string }): ChildProcess {
  const entryInput: FollowupHostEntryInput = {
    followupId: input.followupId,
    projectRoot: input.projectRoot,
    globalConfigFolderPath: input.globalConfigFolderPath,
    projectName: input.projectName,
    ...(input.verbose !== undefined ? { verbose: input.verbose } : {}),
  };
  return spawnInternalEntry({
    entry: 'followup-host',
    input: entryInput,
    detached: true,
    cwd: input.projectRoot,
    logPath: workerLogFilePath(input),
    ...(input.entryScript ? { entryScript: input.entryScript } : {}),
  });
}

const sameOwner = (a: ProcessOwner | undefined, b: ProcessOwner | undefined) => a !== undefined && b !== undefined && a.pid === b.pid && a.startId === b.startId;

/** The backoff after a host death seen now: attempts reset to 1 after a healthy run, else doubled up to the max. */
function nextFollowupBackoff(input: { record: FollowupRecord; deadOwner: ProcessOwner; now: number }): NonNullable<FollowupRecord['backoff']> {
  const { record, deadOwner, now } = input;
  const uptimeMs = now - Date.parse(record.lastStartedAt ?? record.startedAt);
  const attempts = record.backoff === undefined || uptimeMs >= FOLLOWUP_HEALTHY_AFTER_MS ? 1 : record.backoff.attempts + 1;
  const delayMs = Math.min(FOLLOWUP_RESTART_BACKOFF_MS * 2 ** (attempts - 1), FOLLOWUP_RESTART_BACKOFF_MAX_MS);
  return { attempts, nextRelaunchAt: new Date(now + delayMs).toISOString(), lastDeadOwner: { pid: deadOwner.pid, startId: deadOwner.startId } };
}

/** Local `refs/remotes/origin/<branch>` (no network), `undefined` when missing. */
export async function localTrackingSha(projectRoot: string, branch: string): Promise<string | undefined> {
  const read = await execAsync(`git rev-parse --verify --quiet ${shellSingleQuote(`refs/remotes/origin/${branch}^{commit}`)}`, { cwd: projectRoot });
  return read.success ? read.data.stdout.trim() || undefined : undefined;
}

async function superviseOne(input: Worker & {
  record: FollowupRecord;
  registry: FollowupRegistry;
  projectRoot: string;
  logger: Logger;
  now: number;
  spawn: (followupId: string) => void;
}): Promise<void> {
  const { registry, logger, now, spawn } = input;
  let record = input.record;
  const { id } = record;
  if ((await listLiveWorkerLockHolders({ ...input, name: `followupHosts/${id}` })).length > 0) return;
  if (record.owner && (await isOwnerProcessLive(record.owner))) return;

  if (record.calls.length > 0) {
    await killTrackedCalls({ calls: record.calls, label: id, logger });
    // A host started since the list owns `calls` now: never wipe its live calls.
    record = (await registry.update(id, (current) => (current.owner?.pid === record.owner?.pid && current.owner?.startId === record.owner?.startId ? { ...current, calls: [] } : current))) ?? record;
  }
  if (record.closeRequest) {
    spawn(id);
    return;
  }
  if (record.dormant) {
    const sha = await localTrackingSha(input.projectRoot, record.discoveryBranch);
    if (record.dormant.discoverySha !== undefined && sha === record.dormant.discoverySha) return;
    await registry.update(id, ({ dormant: _dormant, ...current }) => current as FollowupRecord);
    logger.info(`followup ${id}: origin/${record.discoveryBranch} moved, relaunching its dormant host`);
    spawn(id);
    return;
  }
  let backoff = record.backoff;
  const deadOwner = record.owner;
  if (deadOwner && !sameOwner(deadOwner, backoff?.lastDeadOwner)) {
    const next = nextFollowupBackoff({ record, deadOwner, now });
    backoff = next;
    await registry.update(id, (current) => ({ ...current, backoff: next }));
    logger.warn(`followup ${id}: host pid ${deadOwner.pid} is dead, relaunch ${next.attempts} at ${next.nextRelaunchAt}`);
  }
  if (backoff === undefined || now >= Date.parse(backoff.nextRelaunchAt)) spawn(id);
}

/**
 * The supervisor's followup pass (no network): for each record without a live host, kills its
 * leftover calls, then relaunches its host at once for a `closeRequest`, when local
 * `origin/<discoveryBranch>` moved for a dormant one, else after the exponential backoff it alone
 * owns (5 s doubling to 5 min, reset after 10 min up), whatever killed the host.
 */
export async function superviseFollowups(input: Worker & {
  projectRoot: string;
  logger: Logger;
  now?: Date;
  /** Default: the detached `followup-host` internal entry. */
  spawnFollowupHost?: (input: { followupId: string }) => unknown;
  entryScript?: string;
}): Promise<void> {
  const { logger } = input;
  const worker = { globalConfigFolderPath: input.globalConfigFolderPath, projectName: input.projectName };
  const registry = openFollowupRegistry({ ...worker, logger });
  const spawn = (followupId: string) => {
    try {
      if (input.spawnFollowupHost) input.spawnFollowupHost({ followupId });
      else spawnFollowupHost({ ...worker, followupId, projectRoot: input.projectRoot, ...(input.entryScript ? { entryScript: input.entryScript } : {}) });
      logger.info(`followup ${followupId}: host launched`);
    } catch (error) {
      logger.error(`followup ${followupId}: host not launched: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  const now = (input.now ?? new Date()).getTime();
  for (const record of await registry.list()) {
    try {
      await superviseOne({ ...worker, record, registry, projectRoot: input.projectRoot, logger, now, spawn });
    } catch (error) {
      logger.warn(`followup ${record.id}: supervision failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
