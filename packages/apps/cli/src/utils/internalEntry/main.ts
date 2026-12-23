import * as os from 'node:os';
import * as path from 'node:path';

import type { Logger } from '@lumpcode/core';

import { deleteSessionsOutOfProcess } from '../deleteSessionData';
import { discoverBranch, inspectBranch } from '../discoverBranch';
import { type FollowupHostOutcome, runFollowupHost } from '../followupHost';
import { ignoreClosedOutputPipes } from '../ignoreClosedOutputPipes';
import { silenceConfigWarningsOnStderr } from '../readProjectLocalConfig';
import { runExecutor } from '../runExecutor';
import { runOrchestrator } from '../runOrchestrator';
import { runWorkerSupervisor } from '../runWorkerSupervisor';
import { validateCurrentLumpProjectRoot } from '../validateCurrentLumpProjectRoot';
import { createWorkerLogLogger } from '../workerLog';
import {
  BRANCH_DISCOVERY_ABORT_GRACE_MS,
  BRANCH_DISCOVERY_READING_LINE,
  BRANCH_DISCOVERY_RESULT_PREFIX,
  type BranchDiscoveryEntryInput,
  type ExecutorEntryInput,
  type FollowupHostEntryInput,
  INTERNAL_ENTRY_ENV,
  type InternalEntryName,
  type OrchestratorEntryInput,
  type SessionDeletionEntryInput,
  spawnInternalEntry,
  type SupervisorEntryInput,
  TEST_WORKER_INTERVAL_ENV,
} from './spawn';

export {
  BRANCH_DISCOVERY_ABORT_GRACE_MS,
  BRANCH_DISCOVERY_READING_LINE,
  BRANCH_DISCOVERY_RESULT_PREFIX,
  type BranchDiscoveryEntryInput,
  type ExecutorEntryInput,
  type FollowupHostEntryInput,
  INTERNAL_ENTRY_ENV,
  type InternalEntryName,
  type OrchestratorEntryInput,
  type SessionDeletionEntryInput,
  spawnInternalEntry,
  type SupervisorEntryInput,
  TEST_WORKER_INTERVAL_ENV,
};

type EntryIo = {
  /** Default: all of stdin. */
  readInput?: () => Promise<string>;
  /** Default: `process.exit`. */
  exit?: (code: number) => void;
  /** Where SIGTERM and SIGINT arrive. Default: `process`. */
  signals?: Pick<NodeJS.Process, 'on' | 'off'>;
  /** Error output. Default: stderr. */
  writeError?: (text: string) => void;
};

const LONG_LIVED_SIGNALS = ['SIGTERM', 'SIGINT', 'SIGHUP'] as const;

function testWorkerIntervalMs(): number | undefined {
  const raw = process.env[TEST_WORKER_INTERVAL_ENV];
  if (raw === undefined || !/^\d+$/.test(raw)) return undefined;
  const value = Number(raw);
  return value >= 500 ? value : undefined;
}

function readStdin(): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk: string) => (data += chunk));
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', reject);
  });
}

async function executorEntry(input: ExecutorEntryInput, io: Required<EntryIo>): Promise<number> {
  if (typeof input?.lumpExecutionId !== 'string' || typeof input.projectRoot !== 'string') {
    io.writeError('executor: input needs lumpExecutionId and projectRoot\n');
    return 2;
  }
  // A signal is the clean stop: the executor cancels its run, removes its worktree and
  // completes its file. Ctrl-C on `lumpcode run` reaches only the executor, which relays it.
  const controller = new AbortController();
  const onSignal = () => controller.abort();
  io.signals.on('SIGTERM', onSignal);
  io.signals.on('SIGINT', onSignal);
  try {
    const ran = await runExecutor({
      lumpExecutionId: input.lumpExecutionId,
      claim: true,
      projectRoot: input.projectRoot,
      globalConfigFolderPath: input.globalConfigFolderPath ?? path.join(os.homedir(), '.lumpcode'),
      signal: controller.signal,
      ...(input.verbose !== undefined ? { verbose: input.verbose } : {}),
    });
    if (!ran.success) {
      io.writeError(`${ran.data}\n`);
      return 1;
    }
    return 0;
  } finally {
    io.signals.off('SIGTERM', onSignal);
    io.signals.off('SIGINT', onSignal);
  }
}

/** Log lines on stderr, one per line, with a level the parent relays (`spawnBranchDiscovery`). */
function stderrLogger(input: { writeError: (text: string) => void; verbose: boolean }): Logger {
  const write = (level: string) => (message: string) => input.writeError(`[${level}] ${String(message).replace(/\n/g, ' ')}\n`);
  const logger: Logger = {
    error: write('error'),
    warn: write('warn'),
    info: write('info'),
    verbose: input.verbose ? write('verbose') : () => undefined,
    child: () => logger,
  };
  return logger;
}

/**
 * The branch discovery child (decisions 4, 5a, 7): loads user code (lump configs, context
 * sourcing, `refreshCommand`) so its parent never does. The result is one stdout line with
 * `BRANCH_DISCOVERY_RESULT_PREFIX`; user code that prints to stdout is moved to stderr.
 */
async function branchDiscoveryEntry(input: BranchDiscoveryEntryInput, io: Required<EntryIo>): Promise<number> {
  if (typeof input?.projectRoot !== 'string' || (input.kind !== 'discover' && input.kind !== 'inspect')) {
    io.writeError('branch-discovery: input needs projectRoot and kind (discover or inspect)\n');
    return 2;
  }
  // Its parent may exit (restart, stop, crash) mid-move: the child finishes the move anyway.
  ignoreClosedOutputPipes();
  const writeResult = process.stdout.write.bind(process.stdout);
  const toStderr = (...args: unknown[]) => io.writeError(`${args.map(String).join(' ')}\n`);
  console.log = toStderr;
  console.info = toStderr;
  console.debug = toStderr;
  // A signal (Ctrl-C reaches the whole group, or the parent's abort) stops a slot move: its
  // refreshCommand group is killed and the slot freed before exiting. User code reading
  // contexts has nothing to undo, so the child exits after a short grace either way.
  const controller = new AbortController();
  const onSignal = () => {
    controller.abort();
    setTimeout(() => process.exit(130), BRANCH_DISCOVERY_ABORT_GRACE_MS).unref();
  };
  for (const name of LONG_LIVED_SIGNALS) io.signals.on(name, onSignal);
  const ctx = {
    signal: controller.signal,
    projectRoot: input.projectRoot,
    globalConfigFolderPath: input.globalConfigFolderPath ?? path.join(os.homedir(), '.lumpcode'),
    logger: stderrLogger({ writeError: io.writeError, verbose: input.verbose ?? false }),
    ...(input.slotWaitTimeoutMs !== undefined ? { slotWaitTimeoutMs: input.slotWaitTimeoutMs } : {}),
    onReading: () => {
      writeResult(`${BRANCH_DISCOVERY_READING_LINE}\n`);
      if (input.readDeadlineMs === undefined) return;
      // User code reading contexts has nothing to undo: exiting frees the slot lock.
      setTimeout(() => {
        io.writeError(`branch discovery: the read took more than ${input.readDeadlineMs} ms, exiting\n`);
        io.exit(124);
      }, input.readDeadlineMs).unref();
    },
  };
  let result;
  try {
    result = input.kind === 'discover'
      ? await discoverBranch({ ...ctx, discovery: input.discovery })
      : await inspectBranch({ ...ctx, inspect: input.inspect });
  } finally {
    for (const name of LONG_LIVED_SIGNALS) io.signals.off(name, onSignal);
  }
  if (controller.signal.aborted) {
    io.writeError('branch discovery stopped by a signal\n');
    return 130;
  }
  if (!result.success) {
    io.writeError(`${result.data}\n`);
    return 1;
  }
  await new Promise<void>((resolve) => writeResult(`${BRANCH_DISCOVERY_RESULT_PREFIX}${JSON.stringify(result.data)}\n`, () => resolve()));
  return 0;
}

/**
 * The orchestrator (decision 9): tick, planner and dispatcher loops until SIGTERM, SIGINT or
 * SIGHUP. A second copy exits on the process lock. It never loads user code itself; it reads
 * `state.json` and `local.json` at its start.
 */
async function orchestratorEntry(input: OrchestratorEntryInput, io: Required<EntryIo>): Promise<number> {
  if (typeof input?.projectRoot !== 'string') {
    io.writeError('orchestrator: input needs projectRoot\n');
    return 2;
  }
  const valid = await validateCurrentLumpProjectRoot({ cwd: input.projectRoot });
  if (!valid.success) {
    io.writeError(`orchestrator: ${valid.data}\n`);
    return 2;
  }
  const controller = new AbortController();
  const onSignal = () => controller.abort();
  for (const name of LONG_LIVED_SIGNALS) io.signals.on(name, onSignal);
  try {
    const interval = testWorkerIntervalMs();
    const ran = await runOrchestrator({
      projectRoot: input.projectRoot,
      globalConfigFolderPath: input.globalConfigFolderPath ?? path.join(os.homedir(), '.lumpcode'),
      signal: controller.signal,
      ...(input.verbose !== undefined ? { verbose: input.verbose } : {}),
      ...(interval !== undefined ? { tickIntervalMs: interval } : {}),
    });
    if (!ran.success) {
      io.writeError(`${ran.data}\n`);
      return 1;
    }
    return 0;
  } finally {
    for (const name of LONG_LIVED_SIGNALS) io.signals.off(name, onSignal);
  }
}

/**
 * The supervisor (decision 1a): keeps the orchestrator alive and cleans leftovers until
 * SIGTERM, SIGINT or SIGHUP (it then stops its orchestrator, `desired` untouched) or the end
 * of a drain. Exits at once with no `state.json` or `desired: stopped`, or when another holds its lock.
 */
async function supervisorEntry(input: SupervisorEntryInput, io: Required<EntryIo>): Promise<number> {
  if (typeof input?.projectRoot !== 'string') {
    io.writeError('supervisor: input needs projectRoot\n');
    return 2;
  }
  const valid = await validateCurrentLumpProjectRoot({ cwd: input.projectRoot });
  if (!valid.success) {
    io.writeError(`supervisor: ${valid.data}\n`);
    return 2;
  }
  const controller = new AbortController();
  const onSignal = () => controller.abort();
  for (const name of LONG_LIVED_SIGNALS) io.signals.on(name, onSignal);
  try {
    const interval = testWorkerIntervalMs();
    const ran = await runWorkerSupervisor({
      projectRoot: input.projectRoot,
      globalConfigFolderPath: input.globalConfigFolderPath ?? path.join(os.homedir(), '.lumpcode'),
      signal: controller.signal,
      ...(interval !== undefined ? { passIntervalMs: interval } : {}),
    });
    if (!ran.success) {
      io.writeError(`${ran.data}\n`);
      return 1;
    }
    return 0;
  } finally {
    for (const name of LONG_LIVED_SIGNALS) io.signals.off(name, onSignal);
  }
}

/**
 * The deletion child (D13): deletes the agent data of the records it is given (they already
 * left the registry), loading each command module as its run did, then exits. Logs to worker.log.
 */
async function sessionDeletionEntry(input: SessionDeletionEntryInput, io: Required<EntryIo>): Promise<number> {
  if (!Array.isArray(input?.records) || typeof input.projectRoot !== 'string'
    || typeof input.globalConfigFolderPath !== 'string' || typeof input.projectName !== 'string') {
    io.writeError('session-deletion: input needs records, projectRoot, globalConfigFolderPath and projectName\n');
    return 2;
  }
  const logger = createWorkerLogLogger({ globalConfigFolderPath: input.globalConfigFolderPath, projectName: input.projectName, process: 'session-deletion' });
  await deleteSessionsOutOfProcess({ ...input, logger });
  return 0;
}

const FOLLOWUP_HOST_EXIT_CODES: Record<FollowupHostOutcome, number> = { closed: 0, busy: 0, absent: 0, dormant: 0, stopped: 0, failed: 1 };

/**
 * The detached followup host: the only place that owns its `process.exit` and crash handlers
 * (an unhandled rejection or exception in a listener is logged to `worker.log` and exits 1, for
 * the supervisor to relaunch), so `followup-close` can call `runFollowupHost` inline.
 */
async function followupHostEntry(input: FollowupHostEntryInput, io: Required<EntryIo>): Promise<number> {
  if (typeof input?.followupId !== 'string' || typeof input.projectRoot !== 'string'
    || typeof input.globalConfigFolderPath !== 'string' || typeof input.projectName !== 'string') {
    io.writeError('followup-host: input needs followupId, projectRoot, globalConfigFolderPath and projectName\n');
    return 2;
  }
  const logger = createWorkerLogLogger({
    globalConfigFolderPath: input.globalConfigFolderPath,
    projectName: input.projectName,
    process: `followup ${input.followupId}`,
    verbose: input.verbose ?? false,
  });
  const crash = (error: unknown) => {
    logger.error(`followup host crashed: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
    io.exit(1);
  };
  process.on('unhandledRejection', crash);
  process.on('uncaughtException', crash);
  try {
    const outcome = await runFollowupHost({ ...input, detached: true, logger, signals: io.signals });
    return FOLLOWUP_HOST_EXIT_CODES[outcome];
  } finally {
    process.off('unhandledRejection', crash);
    process.off('uncaughtException', crash);
  }
}

const ENTRIES: Record<InternalEntryName, (input: never, io: Required<EntryIo>) => Promise<number>> = {
  'executor': executorEntry,
  'branch-discovery': branchDiscoveryEntry,
  'orchestrator': orchestratorEntry,
  'supervisor': supervisorEntry,
  'session-deletion': sessionDeletionEntry,
  'followup-host': followupHostEntry,
};

/**
 * Runs an internal process entry: `main.ts` calls it before Commander when
 * `LUMPCODE_INTERNAL_ENTRY` is set, with the input as JSON on stdin. No command, nothing in help.
 *
 * Why processes (decision 1b): user code runs only in short-lived children, because Node never
 * drops an imported ESM module (a long-lived process would keep the first build of a lump) and a
 * crash, hang or memory blow-up in user code must kill only that child; the executor is detached
 * and must outlive the orchestrator. Why this entry: every such process re-runs the one CLI
 * bundle with this variable, which keeps one build and the bin's environment
 * (`LUMPCODE_LIBRARY_DIR`) instead of extra ncc entries or a hidden command.
 */
export async function runInternalEntry(input: { name: string } & EntryIo): Promise<void> {
  const io: Required<EntryIo> = {
    readInput: input.readInput ?? readStdin,
    exit: input.exit ?? ((code) => process.exit(code)),
    signals: input.signals ?? process,
    writeError: input.writeError ?? ((text) => process.stderr.write(text)),
  };
  // Children (agent calls, refreshCommand) must run the real CLI if they call `lumpcode`.
  delete process.env[INTERNAL_ENTRY_ENV];
  // Its stderr lands unprefixed in worker.log: config warnings go through a logger only.
  silenceConfigWarningsOnStderr();
  const entry = ENTRIES[input.name as InternalEntryName];
  if (!entry) {
    io.writeError(`unknown internal entry "${input.name}" (known: ${Object.keys(ENTRIES).join(', ')})\n`);
    io.exit(2);
    return;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(await io.readInput());
  } catch (error) {
    io.writeError(`internal entry "${input.name}": invalid JSON input: ${String(error)}\n`);
    io.exit(2);
    return;
  }
  let code: number;
  try {
    code = await entry(parsed as never, io);
  } catch (error) {
    io.writeError(`internal entry "${input.name}" failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
    code = 1;
  }
  io.exit(code);
}
