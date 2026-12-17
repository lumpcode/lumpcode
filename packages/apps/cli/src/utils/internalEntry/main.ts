import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, openSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { runExecutor } from '../runExecutor';

/** Set on a child process to run an internal entry instead of a command. */
export const INTERNAL_ENTRY_ENV = 'LUMPCODE_INTERNAL_ENTRY';

/** Later tickets add `branch-discovery`, `orchestrator` and `supervisor`. */
export type InternalEntryName = 'executor';

export type ExecutorEntryInput = {
    lumpExecutionId: string;
    /** The main worktree. */
    projectRoot: string;
    /** Default `~/.lumpcode`. */
    globalConfigFolderPath?: string;
    verbose?: boolean;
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

const ENTRIES: Record<InternalEntryName, (input: never, io: Required<EntryIo>) => Promise<number>> = {
    executor: executorEntry,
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
}): ChildProcess {
    const entryScript = input.entryScript ?? process.argv[1];
    if (!entryScript) throw new Error('spawnInternalEntry: no CLI bundle to re-run');
    let output: 'ignore' | 'inherit' | number = input.detached ? 'ignore' : 'inherit';
    if (input.logPath) {
        mkdirSync(path.dirname(input.logPath), { recursive: true });
        output = openSync(input.logPath, 'a');
    }
    const child = spawn(process.execPath, [entryScript], {
        cwd: input.cwd ?? process.cwd(),
        env: { ...(input.env ?? process.env), [INTERNAL_ENTRY_ENV]: input.entry },
        detached: input.detached ?? false,
        stdio: ['pipe', output, output],
        windowsHide: true,
    });
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(JSON.stringify(input.input));
    if (input.detached) child.unref();
    return child;
}
