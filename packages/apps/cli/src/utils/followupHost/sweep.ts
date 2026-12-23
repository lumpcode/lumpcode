import type { Logger } from '@lumpcode/core';

import { openFollowupRegistry } from '../followupRegistry';
import { getContextStatuses } from '../getContextStatus';
import { refreshRemoteTrackingRefs } from '../refreshRemoteTrackingRefs';
import { requestFollowupClose } from './close';
import { localTrackingSha } from './supervise';

type Worker = { globalConfigFolderPath: string; projectName: string };

/**
 * The orchestrator tick's closed-branch sweep, on the tick's `ls-remote` snapshot: a pushed
 * followup whose pushed contexts are all `finished` on `origin/<baseBranch>` is closed as
 * `merged`; else one whose work branch left the snapshot is closed as `branchDeleted`, unless the
 * record was created at or after the `ls-remote` started (its push may postdate the snapshot).
 * Refreshes a base branch only when its remote sha moved.
 */
export async function sweepClosedFollowups(input: Worker & {
  projectRoot: string;
  logger: Logger;
  remoteHeads: ReadonlyMap<string, string>;
  lsRemoteStartedAt: number;
}): Promise<void> {
  const { projectRoot, logger, remoteHeads } = input;
  const worker = { globalConfigFolderPath: input.globalConfigFolderPath, projectName: input.projectName };
  const records = (await openFollowupRegistry({ ...worker, logger }).list()).filter((record) => record.pushed && !record.closeRequest);
  if (records.length === 0) return;

  const unreadBases = new Set<string>();
  for (const baseBranch of new Set(records.map((record) => record.baseBranch))) {
    const remoteSha = remoteHeads.get(baseBranch);
    if (remoteSha !== undefined && remoteSha === (await localTrackingSha(projectRoot, baseBranch))) continue;
    const refreshed = await refreshRemoteTrackingRefs({
      projectRoot,
      branches: [baseBranch],
      gitLock: { ...worker, gitCwd: projectRoot, lumpName: records[0]!.lumpName, lockMode: 'wait', logger },
    });
    if (!refreshed.success) {
      logger.warn(`followup sweep: cannot refresh origin/${baseBranch}, its followups are skipped: ${refreshed.data}`);
      unreadBases.add(baseBranch);
    }
  }

  for (const record of records) {
    if (unreadBases.has(record.baseBranch)) continue;
    const pushedContexts = record.contexts.filter((entry) => entry.pushed).map((entry) => entry.context.name);
    const statuses = pushedContexts.length === 0
      ? new Map()
      : await getContextStatuses({ projectRoot, lumpName: record.lumpName, baseBranch: record.baseBranch, contextNames: pushedContexts, skipRefresh: true });
    const merged = pushedContexts.length > 0 && pushedContexts.every((name) => statuses.get(name) === 'finished');
    if (merged) {
      await requestFollowupClose({ ...worker, id: record.id, reason: 'merged', logger });
      continue;
    }
    if (!remoteHeads.has(record.workBranch) && Date.parse(record.startedAt) < input.lsRemoteStartedAt) {
      await requestFollowupClose({ ...worker, id: record.id, reason: 'branchDeleted', logger });
    }
  }
}
