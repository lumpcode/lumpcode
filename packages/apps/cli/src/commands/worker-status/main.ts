import { success } from '@lumpcode/core';
import * as z from 'zod';

import { baseCommandOptionsSchema } from '../../schemas/baseCommandOptions';
import type { Command, CommandHandlerMaker } from '../../types';
import { commandFailure, getValidatedProjectName, legacyDaemonConfigWarning, readProjectLocalConfig, readWorkerStatus, type WorkerStatus } from '../../utils';
import type { GitProbeStatus } from '../../utils/orchestratorStatus';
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

function processLine(name: string, status: WorkerProcessStatus): string {
  if (!status.up) return `  ${name}: down`;
  return `  ${name}: up (pid ${status.pid}${status.cliVersion ? `, CLI ${status.cliVersion}` : ''})`;
}

function lumpExecutionLine(item: WorkerStatusLumpExecution): string {
  const head = item.position !== undefined ? `${item.position}.` : '-';
  const owner = item.pid === undefined
    ? ''
    : !item.ownerAlive
        ? `, pid ${item.pid} gone (orphan: the next recovery ends it)`
        : item.orphan
          ? `, its executor died: the worker is cleaning it up (pid ${item.pid})`
          : `, pid ${item.pid}`;
  const since = item.startedAt ? `, since ${item.startedAt}` : '';
  const origin = item.origin === 'run' ? ' [lumpcode run]' : item.groupId ? ` [group ${item.groupId}]` : '';
  return `  ${head} ${item.id} ${item.lumpName} (${item.contextNames.join(', ')}) on ${item.discoveryBranch} -> ${item.branch}${origin}${since}${owner}`;
}

function probeLabel(probe: GitProbeStatus | undefined): string {
  return probe ? `${probe.status} ${probe.checkedAt}` : 'not checked';
}

function failureDetail(name: string, error: string | undefined, lastOkAt: string | undefined): string {
  return `; ${name} failed: ${error ?? 'unknown error'}, ${lastOkAt ? `last ok ${lastOkAt}` : 'never ok'}`;
}

function healthLines(health: WorkerStatus['health']): string[] {
  const { git } = health ?? {};
  if (!git) return ['  git: not checked yet'];
  const failures = (['read', 'write'] as const)
    .map((check) => ({ check, probe: git[check] }))
    .filter(({ probe }) => probe?.status === 'error')
    .map(({ check, probe }) => failureDetail(check, probe?.error, probe?.lastOkAt));
  const lines = [`  git: ${git.status} (read ${probeLabel(git.read)}, write ${probeLabel(git.write)})${failures.join('')}`];
  for (const agent of health?.agents ?? []) {
    const text = agent.detail ?? agent.message;
    const failed = agent.status === 'error' ? failureDetail('check', text, agent.lastOkAt) : text ? `: ${text}` : '';
    lines.push(`  agent ${agent.command}: ${agent.status} (checked ${agent.checkedAt})${failed}`);
  }
  return lines;
}

/** The human sections of `worker-status`; the first line is the one to act on when the worker should run but does not. */
export function formatWorkerStatus(status: WorkerStatus): string[] {
  const lines = [...status.notes.map((note) => (note === status.notes[0] && status.state === 'shouldRunButDoesNot' ? note : `Note: ${note}`))];
  lines.push(`Worker of "${status.projectName}": ${STATE_LABEL[status.state]}${status.desired ? ` (desired: ${status.desired})` : ''}`);

  lines.push('Processes', processLine('supervisor', status.processes.supervisor), processLine('orchestrator', status.processes.orchestrator));
  lines.push('Health', ...healthLines(status.health));

  const { capacity } = status;
  lines.push(
    `Capacity: ${capacity.running} / ${capacity.maxParallelRun} worker LumpExecution(s) running, ${capacity.queued} queued`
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

  lines.push('Discovery worktree slots');
  if (status.discoveryWorktreeSlots.length === 0) lines.push('  none used yet');
  for (const slot of status.discoveryWorktreeSlots) {
    const where = slot.branch ? `${slot.branch} at ${shortSha(slot.refreshedSha)}` : 'no branch yet';
    const error = slot.lastMoveError ? `; last move to ${slot.lastMoveError.branch} failed at ${slot.lastMoveError.at}: ${slot.lastMoveError.error}` : '';
    lines.push(`  ${slot.index}${slot.index === 0 ? ' (main worktree)' : ''}: ${where}, ${slot.held ? 'held' : 'free'}${error}`);
  }

  lines.push('Due queue (oldest first)');
  if (status.dueQueue.queued.length + status.dueQueue.running.length === 0) lines.push('  empty');
  for (const item of status.dueQueue.running) lines.push(`  - ${item.id} ${item.lumpName} [group ${item.groupId}] being planned${item.pid ? ` (pid ${item.pid})` : ''}`);
  for (const item of status.dueQueue.queued) lines.push(`  ${item.position}. ${item.id} ${item.lumpName} [group ${item.groupId}] due ${item.dueAt}`);

  lines.push('Execution queue');
  if (status.executionQueue.queued.length + status.executionQueue.running.length === 0) lines.push('  empty');
  for (const item of status.executionQueue.running) lines.push(lumpExecutionLine(item));
  for (const item of status.executionQueue.queued) lines.push(lumpExecutionLine(item));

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
    'Show the project\'s worker: its processes, Git health, capacity, groups, watched branches, discovery worktree slots, and the due and execution queues (ids for `lumpcode cancel`). Works with the worker stopped. Pass --json for the full shape.',
  inputSchema,
} satisfies Command;
