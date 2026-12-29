import { success } from '@lumpcode/core';
import * as z from 'zod';

import { baseCommandOptionsSchema } from '../../schemas/baseCommandOptions';
import type { Command, CommandHandlerMaker } from '../../types';
import { commandFailure, getValidatedProjectName, legacyDaemonConfigWarning, readProjectLocalConfig, readWorkerStatus, type WorkerStatus } from '../../utils';
import type { WorkerProcessStatus, WorkerStatusLumpExecution } from '../../utils/readWorkerStatus';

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
  draining: 'draining (stop waits for its executors)',
  stopped: 'stopped',
  shouldRunButDoesNot: 'not running, but it should',
};

const shortSha = (sha: string | undefined) => (sha ? sha.slice(0, 12) : 'unknown sha');

/** A titled section: its item lines, or one indented placeholder when there are none. */
function section(title: string, emptyLabel: string, items: string[]): string[] {
  return [title, ...(items.length > 0 ? items : [`  ${emptyLabel}`])];
}

function processLine(name: string, status: WorkerProcessStatus): string {
  if (!status.up) return `  ${name}: down`;
  return `  ${name}: up (pid ${status.pid}${status.cliVersion ? `, CLI ${status.cliVersion}` : ''})`;
}

function capacityLine({ running, maxParallelRun, queued, runLumpExecutions }: WorkerStatus['capacity']): string {
  const apart = runLumpExecutions > 0 ? `; ${runLumpExecutions} lumpcode run apart (not counted)` : '';
  return `Capacity: ${running} / ${maxParallelRun} worker LumpExecution(s) running, ${queued} queued${apart}`;
}

function groupLine(group: WorkerStatus['groups'][number]): string {
  const fire = [group.nextFireAt ? `next fire ${group.nextFireAt}` : '', group.lastFiredAt ? `last fire ${group.lastFiredAt}` : ''].filter(Boolean).join(', ');
  const where = group.implicit ? `on ${group.discoveryBranch}, implicit` : `on ${group.discoveryBranch}`;
  return `  ${group.id} (${where}) ${group.cron.expression} ${group.cron.timezone}: ${group.state}${fire ? `, ${fire}` : ''}${group.error ? ` (${group.error})` : ''}`;
}

function slotLine(slot: WorkerStatus['discoveryWorktreeSlots'][number]): string {
  const where = slot.branch ? `${slot.branch} at ${shortSha(slot.refreshedSha)}` : 'no branch yet';
  const error = slot.lastMoveError ? `; last move to ${slot.lastMoveError.branch} failed at ${slot.lastMoveError.at}: ${slot.lastMoveError.error}` : '';
  return `  ${slot.index}${slot.index === 0 ? ' (main worktree)' : ''}: ${where}, ${slot.held ? 'held' : 'free'}${error}`;
}

function ownerSuffix(item: WorkerStatusLumpExecution): string {
  if (item.pid === undefined) return '';
  if (!item.ownerAlive) return `, pid ${item.pid} gone (orphan: the next recovery ends it)`;
  if (item.orphan) return `, its executor died: the worker is cleaning it up (pid ${item.pid})`;
  return `, pid ${item.pid}`;
}

function lumpExecutionLine(item: WorkerStatusLumpExecution): string {
  const head = item.position !== undefined ? `${item.position}.` : '-';
  const since = item.startedAt ? `, since ${item.startedAt}` : '';
  const origin = item.origin === 'run' ? ' [lumpcode run]' : item.groupId ? ` [group ${item.groupId}]` : '';
  return `  ${head} ${item.id} ${item.lumpName} (${item.contextNames.join(', ')}) on ${item.discoveryBranch} -> ${item.branch}${origin}${since}${ownerSuffix(item)}`;
}

/** The human sections of `worker-status`; the first line is the one to act on when the worker should run but does not. */
export function formatWorkerStatus(status: WorkerStatus): string[] {
  const { notes, state, processes, dueQueue, executionQueue } = status;
  const actionable = state === 'shouldRunButDoesNot';
  return [
    ...notes.map((note, index) => (index === 0 && actionable ? note : `Note: ${note}`)),
    `Worker of "${status.projectName}": ${STATE_LABEL[state]}${status.desired ? ` (desired: ${status.desired})` : ''}`,
    'Processes',
    processLine('supervisor', processes.supervisor),
    processLine('orchestrator', processes.orchestrator),
    capacityLine(status.capacity),
    ...section('Groups', 'none', status.groups.map(groupLine)),
    ...section('Watched branches', 'none read yet', status.watchedBranches.map((branch) => `  ${branch.branch} at ${shortSha(branch.remoteSha)}`)),
    ...section('Discovery worktree slots', 'none used yet', status.discoveryWorktreeSlots.map(slotLine)),
    ...section('Due queue (oldest first)', 'empty', [
      ...dueQueue.running.map((item) => `  - ${item.id} ${item.lumpName} [group ${item.groupId}] being planned${item.pid ? ` (pid ${item.pid})` : ''}`),
      ...dueQueue.queued.map((item) => `  ${item.position}. ${item.id} ${item.lumpName} [group ${item.groupId}] due ${item.dueAt}`),
    ]),
    ...section('Execution queue', 'empty', [...executionQueue.running, ...executionQueue.queued].map(lumpExecutionLine)),
    `Log: ${status.logFilePath} (lumpcode worker-log)`,
  ];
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
    'Show the project\'s worker: its processes, capacity, groups, watched branches, discovery worktree slots, and the due and execution queues (ids for `lumpcode cancel`). Works with the worker stopped. Pass --json for the full shape.',
  inputSchema,
} satisfies Command;
