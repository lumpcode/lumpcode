import { spawn, type ChildProcess } from 'node:child_process';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import type { Logger } from '@lumpcode/core';

import type { BranchDiscoveryInput, BranchInspectInput } from '../../types/BranchDiscovery';
import { deleteSessionsOutOfProcess } from '../deleteSessionData';
import { discoverBranch, inspectBranch } from '../discoverBranch';
import { ignoreClosedOutputPipes } from '../ignoreClosedOutputPipes';
import { runExecutor } from '../runExecutor';
import { silenceConfigWarningsOnStderr } from '../readProjectLocalConfig';
import { runOrchestrator } from '../runOrchestrator';
import { runWorkerSupervisor } from '../runWorkerSupervisor';
import type { SessionRecord } from '../sessionRegistry';
import { validateCurrentLumpProjectRoot } from '../validateCurrentLumpProjectRoot';
import { createWorkerLogLogger } from '../workerLog';

/** Set on a child process to run an internal entry instead of a command. */
export const INTERNAL_ENTRY_ENV = 'LUMPCODE_INTERNAL_ENTRY';

/**
 * Tests only, never documented: the orchestrator's tick and the supervisor's pass interval in
 * milliseconds (default 30 s each), so the worker E2E suites do not wait 30 s per round.
 */
export const TEST_WORKER_INTERVAL_ENV = 'LUMPCODE_TEST_WORKER_INTERVAL_MS';

function testWorkerIntervalMs(): number | undefined {
    const raw = process.env[TEST_WORKER_INTERVAL_ENV];
    if (raw === undefined || !/^\d+$/.test(raw)) return undefined;
    const value = Number(raw);
    return value >= 500 ? value : undefined;
}

export type InternalEntryName = 'executor' | 'branch-discovery' | 'orchestrator' | 'supervisor' | 'session-deletion';

/** Prefix of the one stdout line that carries a branch discovery child's JSON result. */
export const BRANCH_DISCOVERY_RESULT_PREFIX = 'LUMPCODE_BRANCH_DISCOVERY_RESULT ';
/** The stdout line a branch discovery child writes once its slot is in place: its read (user code) starts. */
export const BRANCH_DISCOVERY_READING_LINE = 'LUMPCODE_BRANCH_DISCOVERY_READING';

/** Input of the `branch-discovery` entry: a branch discovery, or a dedicated-mode inspection read. */
export type BranchDiscoveryEntryInput = {
    /** The main worktree. */
    projectRoot: string;
    /** Default `~/.lumpcode`. */
    globalConfigFolderPath?: string;
    slotWaitTimeoutMs?: number;
    verbose?: boolean;
    /**
     * Once the read starts, how long before the child exits on its own. Its parent stops a read
     * sooner; this covers a parent gone mid-read (restart, crash), so the slot is never held for good.
     */
    readDeadlineMs?: number;
} & ({ kind: 'discover'; discovery: BranchDiscoveryInput } | { kind: 'inspect'; inspect: BranchInspectInput });

export type ExecutorEntryInput = {
    lumpExecutionId: string;
    /** The main worktree. */
    projectRoot: string;
    /** Default `~/.lumpcode`. */
    globalConfigFolderPath?: string;
    verbose?: boolean;
};

export type OrchestratorEntryInput = {
    /** The main worktree. */
    projectRoot: string;
    /** Default `~/.lumpcode`. */
    globalConfigFolderPath?: string;
    verbose?: boolean;
};

/** Input of the `supervisor` entry; everything else is in `state.json`. */
export type SupervisorEntryInput = {
    /** The main worktree. */
    projectRoot: string;
    /** Default `~/.lumpcode`. */
    globalConfigFolderPath?: string;
};

/** Input of the `session-deletion` entry: the records the sweep took from the registry. */
export type SessionDeletionEntryInput = {
    records: SessionRecord[];
    /** The main worktree. */
    projectRoot: string;
    globalConfigFolderPath: string;
    projectName: string;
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

/** How long a signalled branch discovery child gets to stop its move and free its slot (its refreshCommand is killed with a grace). */
export const BRANCH_DISCOVERY_ABORT_GRACE_MS = 45_000;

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
    for (const name of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) io.signals.on(name, onSignal);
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
        for (const name of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) io.signals.off(name, onSignal);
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

const LONG_LIVED_SIGNALS = ['SIGTERM', 'SIGINT', 'SIGHUP'] as const;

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

const ENTRIES: Record<InternalEntryName, (input: never, io: Required<EntryIo>) => Promise<number>> = {
    executor: executorEntry,
    'branch-discovery': branchDiscoveryEntry,
    orchestrator: orchestratorEntry,
    supervisor: supervisorEntry,
    'session-deletion': sessionDeletionEntry,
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

/**
 * Starts an internal entry in a child: the same Node binary and CLI bundle
 * (`process.argv[1]`, or `entryScript`), `LUMPCODE_INTERNAL_ENTRY=<entry>`, the input as JSON on
 * stdin. `detached` puts it in its own process group so it outlives its parent; `logPath`
 * receives its stdout and stderr.
 */
export function spawnInternalEntry(input: {
    entry: InternalEntryName;
    input: unknown;
    detached?: boolean;
    logPath?: string;
    cwd?: string;
    /** The CLI bundle to re-run. Default: this process's script. */
    entryScript?: string;
    env?: NodeJS.ProcessEnv;
    /** Pipe stdout and stderr to the parent (branch discovery reads its result there). */
    pipeOutput?: boolean;
}): ChildProcess {
    const entryScript = input.entryScript ?? process.argv[1];
    if (!entryScript) throw new Error('spawnInternalEntry: no CLI bundle to re-run');
    let output: 'ignore' | 'inherit' | 'pipe' | number = input.pipeOutput ? 'pipe' : input.detached ? 'ignore' : 'inherit';
    if (input.logPath) {
        mkdirSync(path.dirname(input.logPath), { recursive: true });
        output = openSync(input.logPath, 'a');
    }
    let child: ChildProcess;
    try {
        child = spawn(process.execPath, [entryScript], {
            cwd: input.cwd ?? process.cwd(),
            env: { ...(input.env ?? process.env), [INTERNAL_ENTRY_ENV]: input.entry },
            detached: input.detached ?? false,
            stdio: ['pipe', output, output],
            windowsHide: true,
        });
    } finally {
        // The child holds its own copy of the log fd: the parent's, never closed, leaked one per spawn.
        if (typeof output === 'number') closeSync(output);
    }
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(JSON.stringify(input.input));
    if (input.detached) child.unref();
    return child;
}
