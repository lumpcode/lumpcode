import { type Failure, failure, type Logger, type Success, success } from '@lumpcode/core';

import type { GitProbeStatus, HealthStatus, OrchestratorStatusHandle, WorkerHealthStatus } from '../orchestratorStatus';
import { runGitCommand } from '../runGitCommand';

/** At most one write probe per interval, unless read recovers or a git failure asks for one. */
export const GIT_WRITE_PROBE_INTERVAL_MS = 5 * 60_000;
export const GIT_WRITE_PROBE_TIMEOUT_MS = 60_000;

const PROBE_REF = 'refs/heads/__lumpcode_access_probe__';
/** Deleting a ref the remote does not have: receive-pack authenticated, nothing to delete. */
const PROBE_REF_MISSING = /remote ref does not exist|unable to delete/i;

/** The write probe: `git push --dry-run origin :refs/heads/__lumpcode_access_probe__` in `cwd`. */
export type GitWriteProbe = (input: { cwd: string; timeoutMs?: number; signal?: AbortSignal }) => Promise<Success<void> | Failure<string>>;

/**
 * Proves `git-receive-pack` accepts this clone's credentials without creating, updating or
 * deleting any ref: ok on exit 0 or when the remote says the probe ref does not exist; a Failure
 * with a concise stderr message on any other failure or on timeout.
 */
export const probeGitWriteAccess: GitWriteProbe = async ({ cwd, timeoutMs, signal }) => {
  const pushed = await runGitCommand({
    cwd,
    args: ['push', '--dry-run', 'origin', `:${PROBE_REF}`],
    timeoutMs: timeoutMs ?? GIT_WRITE_PROBE_TIMEOUT_MS,
    ...(signal ? { signal } : {}),
  });
  if (pushed.success || PROBE_REF_MISSING.test(pushed.data)) return success(undefined);
  return failure(pushed.data.trim());
};

/** `error` if read or write failed; `ok` when both succeeded; `unknown` until both have run. */
export function deriveGitHealthStatus(git: { read?: GitProbeStatus; write?: GitProbeStatus }): HealthStatus {
  if (git.read?.status === 'error' || git.write?.status === 'error') return 'error';
  return git.read && git.write ? 'ok' : 'unknown';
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

/** The next result of a check: `lastOkAt` is kept across errors. */
function nextProbe(previous: GitProbeStatus | undefined, result: Success<unknown> | Failure<string>, checkedAt: string): GitProbeStatus {
  if (result.success) return { status: 'ok', checkedAt, lastOkAt: checkedAt };
  return { status: 'error', checkedAt, ...(previous?.lastOkAt ? { lastOkAt: previous.lastOkAt } : {}), error: result.data };
}

function isNewError(previous: GitProbeStatus | undefined, next: GitProbeStatus | undefined): boolean {
  return next?.status === 'error' && (previous?.status !== 'error' || previous.error !== next.error);
}

/**
 * The orchestrator's health state: publishes each change with `status.setHealth` and logs only
 * transitions (first result of a check, a status change, a new error message).
 */
export function createWorkerHealthTracker(input: {
  projectRoot: string;
  logger: Logger;
  status?: OrchestratorStatusHandle;
  /** Default `probeGitWriteAccess` (tests inject it). */
  probeWrite?: GitWriteProbe;
  /** Default `GIT_WRITE_PROBE_INTERVAL_MS`. */
  writeProbeIntervalMs?: number;
  signal?: AbortSignal;
}): WorkerHealthTracker {
  const { projectRoot, logger } = input;
  const probeWrite = input.probeWrite ?? probeGitWriteAccess;
  const intervalMs = input.writeProbeIntervalMs ?? GIT_WRITE_PROBE_INTERVAL_MS;
  let health: WorkerHealthStatus = { agents: [] };
  let lastWriteCheckAt: number | undefined;
  let writeProbeRequested = false;

  async function update(git: { read?: GitProbeStatus; write?: GitProbeStatus }): Promise<void> {
    const previous = health.git;
    const next = { status: deriveGitHealthStatus(git), ...git };
    health = { ...health, git: next };
    for (const check of ['read', 'write'] as const) {
      if (isNewError(previous?.[check], next[check])) logger.warn(`git ${check} check failed: ${next[check]?.error}`);
      else if (next.status === 'error' && previous?.[check]?.status === 'error' && next[check]?.status === 'ok') logger.info(`git ${check} check ok`);
    }
    if (next.status === 'ok' && previous?.status !== 'ok') logger.info('git: ok (read + write)');
    await input.status?.setHealth(health);
  }

  /** Ticks and pushes apply one at a time, so a slow probe never overwrites a later push nor loses a request. */
  let chain: Promise<void> = Promise.resolve();
  function serialize(run: () => Promise<void>): Promise<void> {
    const mine = chain.then(run);
    chain = mine.catch(() => undefined);
    return mine;
  }

  return {
    get: () => structuredClone(health),
    recordTick: ({ lsRemote, now }) => serialize(async () => {
      const checkedAt = now.toISOString();
      const previousRead = health.git?.read;
      const read = nextProbe(previousRead, lsRemote, checkedAt);
      let write = health.git?.write;
      const recovered = previousRead?.status === 'error' && read.status === 'ok';
      const due = lastWriteCheckAt === undefined || now.getTime() - lastWriteCheckAt >= intervalMs;
      if (read.status === 'ok' && (due || recovered || writeProbeRequested)) {
        writeProbeRequested = false;
        lastWriteCheckAt = now.getTime();
        const probed = await probeWrite({ cwd: projectRoot, ...(input.signal ? { signal: input.signal } : {}) });
        if (input.signal?.aborted) return;
        write = nextProbe(write, probed, checkedAt);
      }
      await update({ read, ...(write ? { write } : {}) });
    }),
    recordPushed: (at) => serialize(async () => {
      lastWriteCheckAt = Date.parse(at);
      await update({ ...(health.git?.read ? { read: health.git.read } : {}), write: { status: 'ok', checkedAt: at, lastOkAt: at } });
    }),
    requestWriteProbe() {
      writeProbeRequested = true;
    },
  };
}
