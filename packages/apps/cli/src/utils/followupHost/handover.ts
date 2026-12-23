import { type Failure, failure, type Success, success } from '@lumpcode/core';

import { type FollowupRecord, openFollowupRegistry } from '../followupRegistry';
import type { HandoverFollowupInput } from '../runExecutor/handover';
import { spawnFollowupHost as defaultSpawnFollowupHost } from './supervise';

/**
 * The executor's default `handoverFollowup`: writes `followups/<id>.json` for the run, then
 * spawns its detached host. A spawn that throws removes the record and fails the handover (the
 * executor then removes the worktree as usual).
 */
export async function handoverToFollowup(input: HandoverFollowupInput & {
  /** Default: the detached `followup-host` internal entry. */
  spawnFollowupHost?: (input: { followupId: string }) => unknown;
}): Promise<Success<{ handedOver: boolean }> | Failure<string>> {
  const { lumpExecution, resolved, logger } = input;
  const worker = { globalConfigFolderPath: input.globalConfigFolderPath, projectName: resolved.projectName };
  const registry = openFollowupRegistry({ ...worker, logger });
  const record: FollowupRecord = {
    version: 1,
    id: lumpExecution.id,
    lumpName: lumpExecution.lumpName,
    discoveryBranch: lumpExecution.discoveryBranch,
    baseBranch: lumpExecution.baseBranch,
    workBranch: input.branch,
    pushed: input.pushed,
    workspacePath: input.worktreePath,
    lumpVariables: input.lumpVariables ?? {},
    contexts: input.contextResults.map((entry) => ({ context: entry.context, result: entry.result, pushed: entry.outcome === 'pushed' })),
    ...(input.finishResult !== undefined ? { finishResult: input.finishResult } : {}),
    startedAt: new Date().toISOString(),
    once: {},
    state: {},
    calls: [],
  };
  await registry.create(record);
  try {
    const followupId = record.id;
    if (input.spawnFollowupHost) input.spawnFollowupHost({ followupId });
    else defaultSpawnFollowupHost({ ...worker, followupId, projectRoot: input.projectRoot, ...(resolved.verbose !== undefined ? { verbose: resolved.verbose } : {}) });
  } catch (error) {
    await registry.remove(record.id);
    return failure(`cannot spawn the followup host: ${error instanceof Error ? error.message : String(error)}`);
  }
  return success({ handedOver: true });
}
