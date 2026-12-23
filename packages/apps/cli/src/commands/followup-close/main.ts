import { type Logger, success } from '@lumpcode/core';
import * as z from 'zod';

import { FOLLOWUP_CLOSE_WAIT_MS } from '../../consts';
import { baseCommandOptionsSchema } from '../../schemas/baseCommandOptions';
import type { Command, CommandHandlerMaker } from '../../types';
import { commandFailure, createCliLogger, getProjectName } from '../../utils';
import { forceCloseFollowup, requestFollowupClose, runFollowupHost } from '../../utils/followupHost';
import { openFollowupRegistry } from '../../utils/followupRegistry';
import { isOwnerProcessLive } from '../../utils/processStartId';
import { validateCurrentLumpProjectRoot } from '../../utils/validateCurrentLumpProjectRoot';

const inputSchema = z.object({
  options: baseCommandOptionsSchema.extend({
    force: z.boolean().optional().describe('Kill the host and close now, without running its onClose handlers'),
  }),
  arguments: z.object({
    id: z.string().describe('The followup id from followup-list'),
  }),
});

export type Input = z.infer<typeof inputSchema>;

export type FollowupCloseStatus = 'closed' | 'closing' | 'forcedClosed';

export type Output = {
  messages: string[];
  data?: { id: string; status: FollowupCloseStatus };
};

export interface Injections {
  projectRoot: string;
  localConfigFolderPath: string;
  globalConfigFolderPath: string;
  /** Tests: how long to wait for a live or racing host to finish the close. */
  followupCloseWaitMs?: number;
}

const WAIT_POLL_MS = 100;

type Worker = { globalConfigFolderPath: string; projectName: string };

/**
 * Requests the close, then polls the record until it is gone (`closed`) or the wait ends
 * (`closing`). Whenever its owner is not live, runs the host inline; `busy` (another runner holds
 * the host lock) keeps polling, so a runner that dies without closing is retried within the same wait.
 */
async function closeFollowup(input: Worker & { id: string; projectRoot: string; waitMs: number; logger: Logger }): Promise<'closed' | 'closing' | 'absent' | 'failed'> {
  const { id, logger } = input;
  const worker = { globalConfigFolderPath: input.globalConfigFolderPath, projectName: input.projectName };
  if (!(await requestFollowupClose({ ...worker, id, reason: 'closed', logger }))) return 'absent';
  const registry = openFollowupRegistry({ ...worker, logger });
  const deadline = Date.now() + input.waitMs;
  for (;;) {
    const record = await registry.read(id);
    if (!record) return 'closed';
    if (!(record.owner && (await isOwnerProcessLive(record.owner)))) {
      const outcome = await runFollowupHost({ ...worker, followupId: id, projectRoot: input.projectRoot, detached: false, logger });
      if (outcome === 'closed' || outcome === 'absent') return 'closed';
      if (outcome !== 'busy') {
        logger.error(`followup ${id}: inline host ended ${outcome}`);
        return 'failed';
      }
    }
    if (Date.now() >= deadline) return 'closing';
    await new Promise((resolve) => setTimeout(resolve, WAIT_POLL_MS));
  }
}

const handlerMaker: CommandHandlerMaker<Injections, Input, Output> = (injections) => async (input) => {
  const { projectRoot, localConfigFolderPath, globalConfigFolderPath } = injections;
  const validationResult = await validateCurrentLumpProjectRoot({ cwd: projectRoot });
  if (!validationResult.success) return commandFailure(validationResult.data);
  const nameResult = await getProjectName({ localConfigFolderPath, projectRoot });
  if (!nameResult.success) return commandFailure(nameResult.data);

  const { id } = input.arguments;
  const logger = createCliLogger({ verbose: !!input.options.verbose, json: !!input.options.json });
  const scope = { globalConfigFolderPath, projectName: nameResult.data, projectRoot, id, logger };
  const notFound = commandFailure(`Followup "${id}" not found.`);

  if (input.options.force) {
    const forced = await forceCloseFollowup(scope);
    if (!forced.success) return commandFailure(forced.data);
    if (forced.data === 'absent') return notFound;
    return success({ messages: [`Force-closed followup "${id}".`], data: { id, status: 'forcedClosed' as const } });
  }

  const status = await closeFollowup({ ...scope, waitMs: injections.followupCloseWaitMs ?? FOLLOWUP_CLOSE_WAIT_MS });
  if (status === 'absent') return notFound;
  if (status === 'failed') return commandFailure(`Followup "${id}" did not close; pass --force to close it without its onClose handlers.`);
  if (status === 'closing') {
    return success({
      messages: [`Close requested for followup "${id}"; host is still finishing cleanup. Pass --force to stop immediately.`],
      data: { id, status },
    });
  }
  return success({ messages: [`Closed followup "${id}".`], data: { id, status } });
};

export const command = {
  handlerMaker,
  name: 'followup-close',
  description:
    'Close a followup: its host runs its onClose handlers, then its worktree, local branch, context sessions and record are removed. Waits up to 30 s for a live host; --force kills the host and closes without handlers.',
  inputSchema,
} satisfies Command;
