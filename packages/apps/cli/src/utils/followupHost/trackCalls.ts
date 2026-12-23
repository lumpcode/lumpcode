import { listLiveStepIsolation, type LiveStepIsolation, type Logger, onLiveStepIsolationChange } from '@lumpcode/core';

import type { ExecutorLeftovers } from '../../types/LumpExecution';
import type { FollowupRegistry } from '../followupRegistry';
import { readProcessStartId } from '../processStartId';

/**
 * Keeps `record.calls` equal to the host's live agent and `shell` calls through
 * `registry.update` (never a whole-file overwrite), one write at a time, so a dead host's calls
 * can be killed by the supervisor or a forced close.
 */
export function trackFollowupCalls(input: { registry: FollowupRegistry; id: string; logger: Logger }): { flush: () => Promise<void>; dispose: () => void } {
  const startIds = new Map<number, Promise<string | undefined>>();
  let disposed = false;
  let chain: Promise<void> = Promise.resolve();
  const startIdOf = (pgid: number) => {
    let known = startIds.get(pgid);
    if (!known) {
      known = readProcessStartId(pgid);
      startIds.set(pgid, known);
    }
    return known;
  };
  const write = (live: LiveStepIsolation) => {
    const groups = live.processGroups.map((pgid) => ({ pgid, startId: startIdOf(pgid) }));
    chain = chain.then(async () => {
      if (disposed) return;
      const calls: ExecutorLeftovers['calls'] = [];
      for (const group of groups) {
        const startId = await group.startId;
        if (startId !== undefined) calls.push({ pgid: group.pgid, startId });
      }
      for (const scope of live.systemdScopes) calls.push({ scope });
      try {
        await input.registry.update(input.id, (record) => ({ ...record, calls }));
      } catch (error) {
        input.logger.warn(`followup ${input.id}: calls not written: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
  };
  const stop = onLiveStepIsolationChange(write);
  write(listLiveStepIsolation());
  return {
    flush: () => chain,
    dispose: () => {
      disposed = true;
      stop();
    },
  };
}
