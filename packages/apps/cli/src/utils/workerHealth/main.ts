import type { Failure, Logger, Success } from '@lumpcode/core';

import type { GitProbeStatus, HealthStatus, OrchestratorStatusHandle, WorkerHealthStatus } from '../orchestratorStatus';

/** At most one write probe per interval, unless read recovers or a git failure asks for one. */
export const GIT_WRITE_PROBE_INTERVAL_MS = 5 * 60_000;
export const GIT_WRITE_PROBE_TIMEOUT_MS = 60_000;

/** The write probe: `git push --dry-run origin :refs/heads/__lumpcode_access_probe__` in `cwd`. */
export type GitWriteProbe = (input: { cwd: string; timeoutMs?: number; signal?: AbortSignal }) => Promise<Success<void> | Failure<string>>;

/**
 * Proves `git-receive-pack` accepts this clone's credentials without creating, updating or
 * deleting any ref: ok on exit 0 or when the remote says the probe ref does not exist; a Failure
 * with a concise stderr message on any other failure or on timeout.
 */
export const probeGitWriteAccess: GitWriteProbe = () => {
  throw new Error('not implemented');
};

/** `error` if read or write failed; `ok` when both succeeded; `unknown` until both have run. */
export function deriveGitHealthStatus(_git: { read?: GitProbeStatus; write?: GitProbeStatus }): HealthStatus {
  throw new Error('not implemented');
}

export type WorkerHealthTracker = {
  get(): WorkerHealthStatus;
  /**
   * Records the tick's `ls-remote` as the read check, then runs the write probe when due: on the
   * first tick, once the interval elapsed since the last write check, when read recovers, or after
   * `requestWriteProbe`. Never after a failed `ls-remote`.
   */
  recordTick(input: { lsRemote: Success<unknown> | Failure<string>; now: Date }): Promise<void>;
  /** An executor pushed: write ok at `at` (checkedAt and lastOkAt), and the interval restarts from it. */
  recordPushed(at: string): Promise<void>;
  /** An executor failed or a slot fetch failed: the next tick runs the write probe. */
  requestWriteProbe(): void;
};

/**
 * The orchestrator's health state: publishes each change with `status.setHealth` and logs only
 * transitions (first result of a check, a status change, a new error message).
 */
export function createWorkerHealthTracker(_input: {
  projectRoot: string;
  logger: Logger;
  status?: OrchestratorStatusHandle;
  /** Default `probeGitWriteAccess` (tests inject it). */
  probeWrite?: GitWriteProbe;
  /** Default `GIT_WRITE_PROBE_INTERVAL_MS`. */
  writeProbeIntervalMs?: number;
  signal?: AbortSignal;
}): WorkerHealthTracker {
  throw new Error('not implemented');
}
