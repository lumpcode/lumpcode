import * as path from 'node:path';

import type { Logger } from '@lumpcode/core';

import { FOLLOWUP_CLOSE_POLL_INTERVAL_MS, FOLLOWUP_INIT_TIMEOUT_MS } from '../../consts';
import type { ResolvedProjectLocalConfig } from '../../types/ResolvedProjectLocalConfig';
import { createFollowupInput } from '../createFollowupInput';
import { type FollowupRecord, type FollowupRegistry, openFollowupRegistry } from '../followupRegistry';
import { ensureFollowupWorktree } from '../followupWorktree';
import { readOwnStartId } from '../processStartId';
import { readProjectLocalConfig } from '../readProjectLocalConfig';
import { acquireFollowupHostLock } from '../workerLocks';
import { createWorkerLogLogger } from '../workerLog';
import { closeFollowupCleanup, pruneFollowupHostLockDir } from './close';
import { type FollowupFn, type LoadedFollowupConfig, loadFollowupConfig } from './loadConfig';
import { trackFollowupCalls } from './trackCalls';
import { openFollowupTranscript } from './transcript';

export type FollowupHostOutcome = 'closed' | 'busy' | 'absent' | 'dormant' | 'stopped' | 'failed';

export type RunFollowupHostInput = {
  followupId: string;
  projectRoot: string;
  globalConfigFolderPath: string;
  projectName: string;
  /** `true` for the detached `followup-host` entry (own process group). */
  detached?: boolean;
  verbose?: boolean;
  /** Default: `worker.log` with the prefix `followup <id>`. */
  logger?: Logger;
  /** Where SIGTERM / SIGINT / SIGHUP / SIGUSR1 arrive. Default: `process`. */
  signals?: Pick<NodeJS.Process, 'on' | 'off'>;
  followupInitTimeoutMs?: number;
  closePollIntervalMs?: number;
};

const STOP_SIGNALS = ['SIGTERM', 'SIGINT', 'SIGHUP'] as const;

type HostContext = RunFollowupHostInput & {
  logger: Logger;
  registry: FollowupRegistry;
  worker: { globalConfigFolderPath: string; projectName: string };
  controller: AbortController;
  /** Resolves on SIGTERM / SIGINT / SIGHUP. */
  stopped: Promise<void>;
  /** Resolves once the record has a `closeRequest`. */
  closeRequested: Promise<void>;
  checkClose: () => Promise<void>;
  cleanups: Array<() => void | Promise<void>>;
};

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatDuration(ms: number): string {
  return ms >= 60_000 && ms % 60_000 === 0 ? `${ms / 60_000} minutes` : `${ms} ms`;
}

/**
 * The single lifecycle executor of one followup, under `locks/followupHosts/<id>/`: claims the
 * record, makes its worktree exist, loads the lump config from a borrowed discovery slot (released
 * before `followup` or the close runs), calls `followup` and stays alive until its record gets a
 * `closeRequest` (SIGUSR1 or a fallback poll) or a stop signal. Never calls `process.exit` and
 * never writes `backoff` (the supervisor's): the `followup-host` entry maps the outcome to an exit code.
 */
export async function runFollowupHost(input: RunFollowupHostInput): Promise<FollowupHostOutcome> {
  const worker = { globalConfigFolderPath: input.globalConfigFolderPath, projectName: input.projectName };
  const id = input.followupId;
  const logger = input.logger ?? createWorkerLogLogger({ ...worker, process: `followup ${id}`, verbose: input.verbose ?? false });
  const registry = openFollowupRegistry({ ...worker, logger });
  if (!(await registry.read(id))) return 'absent';
  const lock = await acquireFollowupHostLock({ ...worker, id });
  if (!lock.success) {
    logger.info(`followup ${id}: another runner holds it (${lock.data.message})`);
    return 'busy';
  }

  const signals = input.signals ?? process;
  const controller = new AbortController();
  const cleanups: HostContext['cleanups'] = [];
  let onStop = () => undefined as void;
  let onCloseSeen = () => undefined as void;
  const stopped = new Promise<void>((resolve) => (onStop = resolve));
  const closeRequested = new Promise<void>((resolve) => (onCloseSeen = resolve));
  const checkClose = async () => {
    if ((await registry.read(id))?.closeRequest) onCloseSeen();
  };
  const stop = () => {
    controller.abort();
    onStop();
  };
  const onUsr1 = () => void checkClose();
  for (const name of STOP_SIGNALS) signals.on(name, stop);
  signals.on('SIGUSR1', onUsr1);
  const poll = setInterval(() => void checkClose(), input.closePollIntervalMs ?? FOLLOWUP_CLOSE_POLL_INTERVAL_MS);
  let outcome: FollowupHostOutcome = 'failed';
  try {
    outcome = await host({ ...input, logger, registry, worker, controller, stopped, closeRequested, checkClose, cleanups });
    return outcome;
  } catch (error) {
    logger.error(`followup ${id} failed: ${errorText(error)}`);
    return 'failed';
  } finally {
    controller.abort();
    clearInterval(poll);
    for (const name of STOP_SIGNALS) signals.off(name, stop);
    for (const cleanup of cleanups.reverse()) await cleanup();
    await lock.data();
    if (outcome === 'closed') await pruneFollowupHostLockDir({ ...worker, id });
    // Last: the record still names this pid as owner, and a SIGUSR1 with no listener starts Node's inspector.
    signals.off('SIGUSR1', onUsr1);
  }
}

async function readResolvedConfig(projectRoot: string, logger: Logger): Promise<ResolvedProjectLocalConfig | undefined> {
  const read = await readProjectLocalConfig({ localConfigFolderPath: path.join(projectRoot, '.lumpcode'), projectJsonSource: 'originPrimary', logger });
  if (read.success) return read.data;
  logger.warn(`project config not read, defaults used: ${read.data}`);
  return undefined;
}

async function host(ctx: HostContext): Promise<FollowupHostOutcome> {
  const { followupId: id, registry, logger, projectRoot } = ctx;
  const owner = { pid: process.pid, startId: await readOwnStartId(), detached: ctx.detached === true };
  const record = await registry.update(id, (current) => ({ ...current, owner, lastStartedAt: new Date().toISOString(), calls: [] }));
  if (!record) return 'absent';
  const resolved = await readResolvedConfig(projectRoot, logger);
  const close = (hooks?: Parameters<typeof closeFollowupCleanup>[0]['hooks']) =>
    closeFollowupCleanup({ ...ctx.worker, id, projectRoot, registry, logger, ...(hooks ? { hooks } : {}) }).then(() => 'closed' as const);

  const ensured = await ensureFollowupWorktree({
    projectRoot,
    worktreePath: record.workspacePath,
    workBranch: record.workBranch,
    baseBranch: record.baseBranch,
    pushed: record.pushed,
    owner,
    lumpExecutionId: id,
    envFiles: resolved?.envFiles ?? [],
    ...(resolved?.refreshCommand ? { refreshCommand: resolved.refreshCommand } : {}),
    gitLock: { ...ctx.worker, gitCwd: projectRoot, lumpName: record.lumpName, lockMode: 'wait', logger },
    logger,
    signal: ctx.controller.signal,
    closing: record.closeRequest !== undefined,
  });
  if (!ensured.success) {
    if (!record.closeRequest) {
      logger.error(`followup ${id}: workspace not ready: ${ensured.data}`);
      return 'failed';
    }
    logger.warn(`followup ${id}: workspace not ready, closing anyway: ${ensured.data}`);
  }

  const loaded = await loadFollowupConfig({ ...ctx.worker, projectRoot, record, resolved, logger, signal: ctx.controller.signal });
  if (!loaded.ok || !loaded.config.followup) {
    if ((await registry.read(id))?.closeRequest) return close();
    if (!loaded.ok) {
      logger.error(`followup ${id}: lump config of ${record.lumpName} not loaded: ${loaded.error}`);
      return 'failed';
    }
    const discoverySha = loaded.config.discoverySha;
    await registry.update(id, (current) => ({ ...current, dormant: { since: new Date().toISOString(), ...(discoverySha ? { discoverySha } : {}) } }));
    logger.info(`followup ${id}: lump ${record.lumpName} has no followup, dormant until origin/${record.discoveryBranch} moves`);
    return 'dormant';
  }

  await registry.update(id, ({ dormant: _dormant, ...current }) => current as FollowupRecord);
  const tracker = trackFollowupCalls({ registry, id, logger });
  ctx.cleanups.push(async () => {
    await tracker.flush();
    tracker.dispose();
  });
  return runFollowup({ ctx, record, config: { ...loaded.config, followup: loaded.config.followup }, close });
}

async function runFollowup(input: {
  ctx: HostContext;
  record: FollowupRecord;
  config: LoadedFollowupConfig & { followup: FollowupFn };
  close: (hooks?: Parameters<typeof closeFollowupCleanup>[0]['hooks']) => Promise<'closed'>;
}): Promise<FollowupHostOutcome> {
  const { ctx, record, config } = input;
  const { followupId: id, logger, registry } = ctx;
  const scopeEnds: Array<() => unknown> = [];
  const liveStepWrite = await openFollowupTranscript({ projectRoot: ctx.projectRoot, record, jsConfig: config.jsConfig, logger });
  const created = createFollowupInput({
    record,
    registry,
    projectRoot: ctx.projectRoot,
    ...ctx.worker,
    jsConfig: config.jsConfig,
    ...(config.defaultCommandModule ? { defaultCommandModule: config.defaultCommandModule } : {}),
    logger,
    signal: ctx.controller.signal,
    scopeEnds,
    scheduleClose: () => void ctx.checkClose(),
    ...(liveStepWrite ? { liveStepWrite } : {}),
  });
  const hooks = { markClosed: created.markClosed, drain: created.drain, onClose: created.onClose, scopeEnds };
  void ctx.closeRequested.then(hooks.markClosed);
  const followup = config.followup;
  const followupInput = created.input;

  const timeoutMs = ctx.followupInitTimeoutMs ?? FOLLOWUP_INIT_TIMEOUT_MS;
  let timer: NodeJS.Timeout | undefined;
  const started = await Promise.race([
    Promise.resolve().then(() => followup(followupInput)).then(() => ({ kind: 'returned' as const }), (error: unknown) => ({ kind: 'threw' as const, error })),
    new Promise<{ kind: 'timeout' }>((resolve) => (timer = setTimeout(() => resolve({ kind: 'timeout' }), timeoutMs))),
    ctx.stopped.then(() => ({ kind: 'stopped' as const })),
  ]);
  clearTimeout(timer);

  if (started.kind === 'stopped') return stopped(id, logger);
  if (started.kind === 'timeout') {
    ctx.controller.abort();
    logger.error(`followup ${id}: followup() did not return within ${formatDuration(timeoutMs)}; register listeners and return`);
    return 'failed';
  }
  if (started.kind === 'threw') {
    if ((await registry.read(id))?.closeRequest) {
      logger.warn(`followup ${id}: followup() threw while a close is requested, closing: ${errorText(started.error)}`);
      return input.close(hooks);
    }
    logger.error(`followup ${id}: followup() threw: ${errorText(started.error)}`);
    return 'failed';
  }

  void ctx.checkClose();
  const next = await Promise.race([ctx.closeRequested.then(() => 'close' as const), ctx.stopped.then(() => 'stop' as const)]);
  if (next === 'stop') return stopped(id, logger);
  hooks.markClosed();
  return input.close(hooks);
}

function stopped(id: string, logger: Logger): 'stopped' {
  logger.info(`followup ${id}: stopped by a signal, kept for its next start`);
  return 'stopped';
}
