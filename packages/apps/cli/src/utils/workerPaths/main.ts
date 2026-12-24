import * as path from 'node:path';

export type WorkerQueueName = 'due' | 'execution';

type WorkerDirInput = {
  /** `~/.lumpcode` (or the test's global folder). */
  globalConfigFolderPath: string;
  /** `projectName` from `project.json`. */
  projectName: string;
};

/** `~/.lumpcode/workers/<project>/`: the worker folder of one project. */
export function workerDirPath(input: WorkerDirInput): string {
  return path.join(input.globalConfigFolderPath, 'workers', input.projectName);
}

/**
 * `locks/<name>/` in the worker folder: a folder that is itself one lock (workspaceFileLock
 * folder spec). `name` is `supervisor`, `orchestrator`, `contextReservation`, `sessions`,
 * `discoveryWorktreeSlots/<index>`, `followups/<id>`, or `followupHosts/<id>`.
 */
export function workerLocksDirPath(input: WorkerDirInput & { name: string }): string {
  return path.join(workerDirPath(input), 'locks', ...input.name.split('/'));
}

/** `queues/<due|execution>/` in the worker folder, the `queueDir` of a FileQueue. */
export function workerQueueDirPath(input: WorkerDirInput & { queue: WorkerQueueName }): string {
  return path.join(workerDirPath(input), 'queues', input.queue);
}

/** `~/.lumpcode/workers/<project>/state.json`: `WorkerState`, written by `start`, `stop` and `restart` only. */
export function workerStatePath(input: WorkerDirInput): string {
  return path.join(workerDirPath(input), 'state.json');
}

/** `~/.lumpcode/workers/<project>/worker.log`: operational lines of every worker process. */
export function workerLogFilePath(input: WorkerDirInput): string {
  return path.join(workerDirPath(input), 'worker.log');
}

/** `groups/<id>.cron.json` in the worker folder: the group's `lastFiredAt`, written by the tick only. */
export function groupCronStatePath(input: WorkerDirInput & { groupId: string }): string {
  return path.join(workerDirPath(input), 'groups', `${input.groupId}.cron.json`);
}

/** `status/orchestrator.json` in the worker folder: `OrchestratorStatus`, written by the orchestrator alone. */
export function orchestratorStatusPath(input: WorkerDirInput): string {
  return path.join(workerDirPath(input), 'status', 'orchestrator.json');
}

/** `~/.lumpcode/workers/<project>/sessions.json`: the agent sessions Lumpcode created (`SessionRegistryFile`). */
export function sessionRegistryPath(input: WorkerDirInput): string {
  return path.join(workerDirPath(input), 'sessions.json');
}

/** `~/.lumpcode/workers/<project>/followups/`: one `<id>.json` record per handed-over followup. Written only by `followupRegistry`. */
export function workerFollowupsDirPath(input: WorkerDirInput): string {
  return path.join(workerDirPath(input), 'followups');
}
