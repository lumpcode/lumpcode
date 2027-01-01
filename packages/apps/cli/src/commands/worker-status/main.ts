import { success } from '@lumpcode/core';
import * as z from 'zod';

import { baseCommandOptionsSchema } from '../../schemas/baseCommandOptions';
import type { Command, CommandHandlerMaker } from '../../types';
import { commandFailure, getValidatedProjectName, legacyDaemonConfigWarning, readProjectLocalConfig, readWorkerStatus, resolveBranchPrefixForProject, type WorkerStatus } from '../../utils';
import type { GitProbeStatus } from '../../utils/orchestratorStatus';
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

/** A titled section: its item lines, or one indented placeholder when there are none. */
function section(title: string, emptyLabel: string, items: string[]): string[] {
  return [title, ...(items.length > 0 ? items : [`  ${emptyLabel}`])];
}

function workerHealthLine(processes: WorkerStatus['processes']): string {
  const { supervisor, orchestrator } = processes;
  const version = supervisor.cliVersion ?? orchestrator.cliVersion;
  const versionBit = version ? `, CLI ${version}` : '';
  if (supervisor.up && orchestrator.up) return `Process: up (pid ${supervisor.pid}${versionBit})`;
  if (supervisor.up) return `Process: up (pid ${supervisor.pid}${versionBit}), restarting scheduler`;
  if (orchestrator.up) return `Process: degraded (pid ${orchestrator.pid}${versionBit})`;
  return 'Process: down';
}

function capacityLine({ running, maxParallelRun, queued, runLumpExecutions }: WorkerStatus['capacity']): string {
  const apart = runLumpExecutions > 0 ? `; ${runLumpExecutions} lumpcode run apart (not counted)` : '';
  return `Capacity: ${running} / ${maxParallelRun} worker run(s) active, ${queued} queued${apart}`;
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
  if (item.orphan) return `, its process died: the worker is cleaning it up (pid ${item.pid})`;
  return `, pid ${item.pid}`;
}

function runLine(item: WorkerStatusLumpExecution): string {
  const head = item.position !== undefined ? `${item.position}.` : '-';
  const since = item.startedAt ? `, since ${item.startedAt}` : '';
  const origin = item.origin === 'run' ? ' [lumpcode run]' : item.groupId ? ` [group ${item.groupId}]` : '';
  return `  ${head} ${item.id} ${item.lumpName} (${item.contextNames.join(', ')}) on ${item.discoveryBranch} -> ${item.branch}${origin}${since}${ownerSuffix(item)}`;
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
  const { notes, state, processes, dueQueue, executionQueue } = status;
  const actionable = state === 'shouldRunButDoesNot';
  return [
    ...notes.map((note, index) => (index === 0 && actionable ? note : `Note: ${note}`)),
    `Worker of "${status.projectName}": ${STATE_LABEL[state]}${status.desired ? ` (desired: ${status.desired})` : ''}`,
    workerHealthLine(processes),
    'Health',
    ...healthLines(status.health),
    capacityLine(status.capacity),
    ...section('Groups', 'none', status.groups.map(groupLine)),
    ...section('Watched branches', 'none read yet', status.watchedBranches.map((branch) => `  ${branch.branch} at ${shortSha(branch.remoteSha)}`)),
    ...section('Discovery worktrees', 'none used yet', status.discoveryWorktreeSlots.map(slotLine)),
    ...section('Waiting to plan (oldest first)', 'empty', [
      ...dueQueue.running.map((item) => `  - ${item.id} ${item.lumpName} [group ${item.groupId}] being planned${item.pid ? ` (pid ${item.pid})` : ''}`),
      ...dueQueue.queued.map((item) => `  ${item.position}. ${item.id} ${item.lumpName} [group ${item.groupId}] due ${item.dueAt}`),
    ]),
    ...section('Runs', 'empty', [...executionQueue.running, ...executionQueue.queued].map(runLine)),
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

  const branchPrefix = await resolveBranchPrefixForProject({ projectRoot });
  const status = await readWorkerStatus({ globalConfigFolderPath, projectName: nameResult.data, localConfig: { ...localConfig.data, branchPrefix } });
  const legacyWarning = await legacyDaemonConfigWarning({ projectRoot, localConfig: localConfig.data });
  if (legacyWarning) process.stderr.write(`Warning: ${legacyWarning}\n`);
  return success({ messages: formatWorkerStatus(status), data: status });
};

export const command = {
  handlerMaker,
  name: 'worker-status',
  description:
    'Show the project\'s worker: its process and Git health, capacity, groups, watched branches, discovery worktrees, turns waiting to be planned, and queued or running runs (ids for `lumpcode cancel`). Works with the worker stopped. Pass --json for the full shape.',
  inputSchema,
} satisfies Command;
