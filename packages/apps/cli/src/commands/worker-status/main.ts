import { success } from '@lumpcode/core';
import * as z from 'zod';

import { baseCommandOptionsSchema } from '../../schemas/baseCommandOptions';
import type { Command, CommandHandlerMaker } from '../../types';
import { commandFailure, getValidatedProjectName, legacyDaemonConfigWarning, readProjectLocalConfig, readWorkerStatus, type WorkerStatus } from '../../utils';
import type { WorkerStatusLumpExecution } from '../../utils/readWorkerStatus';

const inputSchema = z.object({
  options: baseCommandOptionsSchema,
  arguments: z.object({}),
});

export type Input = z.infer<typeof inputSchema>;

export type Output = {
  messages: string[];
  data?: WorkerStatus;
};

export interface Injections {
  projectRoot: string;
  localConfigFolderPath: string;
  globalConfigFolderPath: string;
}

const STATE_LABEL: Record<WorkerStatus['state'], string> = {
  running: 'running',
  draining: 'draining (waiting for active runs to finish)',
  stopped: 'stopped',
  shouldRunButDoesNot: 'not running, but it should',
};

const shortSha = (sha: string | undefined) => (sha ? sha.slice(0, 12) : 'unknown sha');

function workerHealthLine(processes: WorkerStatus['processes']): string {
  const { supervisor, orchestrator } = processes;
  const version = supervisor.cliVersion ?? orchestrator.cliVersion;
  const versionBit = version ? `, CLI ${version}` : '';
  if (supervisor.up && orchestrator.up) return `Process: up (pid ${supervisor.pid}${versionBit})`;
  if (supervisor.up) return `Process: up (pid ${supervisor.pid}${versionBit}), restarting scheduler`;
  if (orchestrator.up) return `Process: degraded (pid ${orchestrator.pid}${versionBit})`;
  return 'Process: down';
}

function runLine(item: WorkerStatusLumpExecution): string {
  const head = item.position !== undefined ? `${item.position}.` : '-';
  const owner = item.pid === undefined
    ? ''
    : !item.ownerAlive
        ? `, pid ${item.pid} gone (orphan: the next recovery ends it)`
        : item.orphan
          ? `, its process died: the worker is cleaning it up (pid ${item.pid})`
          : `, pid ${item.pid}`;
  const since = item.startedAt ? `, since ${item.startedAt}` : '';
  const origin = item.origin === 'run' ? ' [lumpcode run]' : item.groupId ? ` [group ${item.groupId}]` : '';
  return `  ${head} ${item.id} ${item.lumpName} (${item.contextNames.join(', ')}) on ${item.discoveryBranch} -> ${item.branch}${origin}${since}${owner}`;
}

/** The human sections of `worker-status`; the first line is the one to act on when the worker should run but does not. */
export function formatWorkerStatus(status: WorkerStatus): string[] {
  const lines = [...status.notes.map((note) => (note === status.notes[0] && status.state === 'shouldRunButDoesNot' ? note : `Note: ${note}`))];
  lines.push(`Worker of "${status.projectName}": ${STATE_LABEL[status.state]}${status.desired ? ` (desired: ${status.desired})` : ''}`);

  lines.push(workerHealthLine(status.processes));

  const { capacity } = status;
  lines.push(
    `Capacity: ${capacity.running} / ${capacity.maxParallelRun} worker run(s) active, ${capacity.queued} queued`
    + (capacity.runLumpExecutions > 0 ? `; ${capacity.runLumpExecutions} lumpcode run apart (not counted)` : ''),
  );

  lines.push('Groups');
  if (status.groups.length === 0) lines.push('  none');
  for (const group of status.groups) {
    const fire = [group.nextFireAt ? `next fire ${group.nextFireAt}` : '', group.lastFiredAt ? `last fire ${group.lastFiredAt}` : ''].filter(Boolean).join(', ');
    const where = group.implicit ? `on ${group.discoveryBranch}, implicit` : `on ${group.discoveryBranch}`;
    lines.push(
      `  ${group.id} (${where}) ${group.cron.expression} ${group.cron.timezone}: ${group.state}${fire ? `, ${fire}` : ''}${group.error ? ` (${group.error})` : ''}`,
    );
  }

  lines.push('Watched branches');
  if (status.watchedBranches.length === 0) lines.push('  none read yet');
  for (const branch of status.watchedBranches) lines.push(`  ${branch.branch} at ${shortSha(branch.remoteSha)}`);

  lines.push('Discovery worktrees');
  if (status.discoveryWorktreeSlots.length === 0) lines.push('  none used yet');
  for (const slot of status.discoveryWorktreeSlots) {
    const where = slot.branch ? `${slot.branch} at ${shortSha(slot.refreshedSha)}` : 'no branch yet';
    const error = slot.lastMoveError ? `; last move to ${slot.lastMoveError.branch} failed at ${slot.lastMoveError.at}: ${slot.lastMoveError.error}` : '';
    lines.push(`  ${slot.index}${slot.index === 0 ? ' (main worktree)' : ''}: ${where}, ${slot.held ? 'held' : 'free'}${error}`);
  }

  lines.push('Waiting to plan (oldest first)');
  if (status.dueQueue.queued.length + status.dueQueue.running.length === 0) lines.push('  empty');
  for (const item of status.dueQueue.running) lines.push(`  - ${item.id} ${item.lumpName} [group ${item.groupId}] being planned${item.pid ? ` (pid ${item.pid})` : ''}`);
  for (const item of status.dueQueue.queued) lines.push(`  ${item.position}. ${item.id} ${item.lumpName} [group ${item.groupId}] due ${item.dueAt}`);

  lines.push('Runs');
  if (status.executionQueue.queued.length + status.executionQueue.running.length === 0) lines.push('  empty');
  for (const item of status.executionQueue.running) lines.push(runLine(item));
  for (const item of status.executionQueue.queued) lines.push(runLine(item));

  lines.push(`Log: ${status.logFilePath} (lumpcode worker-log)`);
  return lines;
}

/** Reads the worker's status, running or not; it never launches anything. */
const handlerMaker: CommandHandlerMaker<Injections, Input, Output> = (injections) => async () => {
  const { projectRoot, localConfigFolderPath, globalConfigFolderPath } = injections;
  const nameResult = await getValidatedProjectName({ projectRoot, localConfigFolderPath });
  if (!nameResult.success) return commandFailure(nameResult.data);
  const localConfig = await readProjectLocalConfig({ localConfigFolderPath });
  if (!localConfig.success) return commandFailure(localConfig.data);

  const status = await readWorkerStatus({ globalConfigFolderPath, projectName: nameResult.data, localConfig: localConfig.data });
  const legacyWarning = await legacyDaemonConfigWarning({ projectRoot, localConfig: localConfig.data });
  if (legacyWarning) process.stderr.write(`Warning: ${legacyWarning}\n`);
  return success({ messages: formatWorkerStatus(status), data: status });
};

export const command = {
  handlerMaker,
  name: 'worker-status',
  description:
    'Show the project\'s worker: its health, capacity, groups, watched branches, discovery worktrees, turns waiting to be planned, and queued or running runs (ids for `lumpcode cancel`). Works with the worker stopped. Pass --json for the full shape.',
  inputSchema,
} satisfies Command;
