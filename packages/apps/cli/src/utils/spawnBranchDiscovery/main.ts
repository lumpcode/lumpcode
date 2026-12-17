import { failure, success, type Failure, type Logger, type Success } from '@lumpcode/core';

import type {
    BranchDiscoveryInput,
    BranchDiscoveryResult,
    BranchInspectInput,
    BranchInspectResult,
} from '../../types/BranchDiscovery';
import { isGitRefGlob } from '../isGitRefGlob';
import {
    BRANCH_DISCOVERY_ABORT_GRACE_MS,
    BRANCH_DISCOVERY_READING_LINE,
    BRANCH_DISCOVERY_RESULT_PREFIX,
    spawnInternalEntry,
    type BranchDiscoveryEntryInput,
} from '../internalEntry';

type SpawnOptions = {
    /** The main worktree. */
    projectRoot: string;
    globalConfigFolderPath: string;
    logger: Logger;
    slotWaitTimeoutMs?: number;
    verbose?: boolean;
    /** Kills the child. */
    signal?: AbortSignal;
    /** The CLI bundle to re-run. Default: this process's script. */
    entryScript?: string;
    env?: NodeJS.ProcessEnv;
    /** How long the read (user code) may take once the slot is in place. Default `BRANCH_DISCOVERY_READ_TIMEOUT_MS`. */
    readTimeoutMs?: number;
    /** After the read timeout's SIGTERM, how long before SIGKILL. Default: the child's own abort grace, plus 5 s. */
    killGraceMs?: number;
};

/**
 * Decision 1b: a read (lump configs, `contexts`) that never ends must not hold its slot and its
 * branch until a restart. It starts once the slot is in place, so a slow move does not count.
 */
export const BRANCH_DISCOVERY_READ_TIMEOUT_MS = 15 * 60_000;

const LEVEL_LINE = /^\[(error|warn|info|verbose)\] (.*)$/;

function runChild<R>(input: SpawnOptions & { request: BranchDiscoveryEntryInput }): Promise<Success<R> | Failure<string>> {
    const { logger } = input;
    return new Promise((resolve) => {
        const readTimeoutMs = input.readTimeoutMs ?? BRANCH_DISCOVERY_READ_TIMEOUT_MS;
        const killGraceMs = input.killGraceMs ?? BRANCH_DISCOVERY_ABORT_GRACE_MS + 5_000;
        let child: ReturnType<typeof spawnInternalEntry>;
        try {
            child = spawnInternalEntry({
                entry: 'branch-discovery',
                // The child's own deadline falls after this parent's SIGKILL: it only acts when
                // this parent is gone.
                input: { ...input.request, readDeadlineMs: readTimeoutMs + killGraceMs + 5_000 },
                cwd: input.projectRoot,
                pipeOutput: true,
                ...(input.entryScript ? { entryScript: input.entryScript } : {}),
                ...(input.env ? { env: input.env } : {}),
            });
        } catch (error) {
            resolve(failure(`branch discovery could not start: ${error instanceof Error ? error.message : String(error)}`));
            return;
        }
        let stdout = '';
        let stderrBuffer = '';
        const plainStderr: string[] = [];
        const relay = (line: string) => {
            if (!line) return;
            const match = LEVEL_LINE.exec(line);
            if (!match) {
                plainStderr.push(line);
                logger.verbose(`branch discovery: ${line}`);
                return;
            }
            const [, level, message] = match as unknown as [string, 'error' | 'warn' | 'info' | 'verbose', string];
            logger[level](message);
            if (level === 'error') plainStderr.push(message);
        };
        // Decoded as streams: a UTF-8 character split across two chunks stays whole.
        child.stdout?.setEncoding('utf8');
        child.stderr?.setEncoding('utf8');
        let readTimer: NodeJS.Timeout | undefined;
        let killTimer: NodeJS.Timeout | undefined;
        let readTimedOut = false;
        const onReadTimeout = () => {
            readTimedOut = true;
            logger.warn(`branch discovery: the read took more than ${readTimeoutMs} ms, stopping it`);
            child.kill('SIGTERM');
            // User code stuck in a loop never runs the child's signal handler.
            killTimer = setTimeout(() => child.kill('SIGKILL'), killGraceMs);
        };
        child.stdout?.on('data', (chunk: string) => {
            stdout += chunk;
            if (readTimer === undefined && stdout.includes(`${BRANCH_DISCOVERY_READING_LINE}\n`)) readTimer = setTimeout(onReadTimeout, readTimeoutMs);
        });
        child.stderr?.on('data', (chunk: string) => {
            stderrBuffer += chunk;
            const lines = stderrBuffer.split('\n');
            stderrBuffer = lines.pop() ?? '';
            for (const line of lines) relay(line);
        });
        const onAbort = () => child.kill('SIGTERM');
        input.signal?.addEventListener('abort', onAbort, { once: true });
        if (input.signal?.aborted) onAbort();
        child.on('error', (error) => {
            input.signal?.removeEventListener('abort', onAbort);
            clearTimeout(readTimer);
            clearTimeout(killTimer);
            resolve(failure(`branch discovery failed: ${error.message}`));
        });
        child.on('close', (code, signal) => {
            input.signal?.removeEventListener('abort', onAbort);
            clearTimeout(readTimer);
            clearTimeout(killTimer);
            relay(stderrBuffer);
            if (readTimedOut) {
                resolve(failure(`branch discovery read timed out after ${readTimeoutMs} ms (lump configs or contexts never finished)`));
                return;
            }
            const resultLine = stdout.split('\n').reverse().find((line) => line.startsWith(BRANCH_DISCOVERY_RESULT_PREFIX));
            const detail = plainStderr.join('\n').trim();
            if (code !== 0 || resultLine === undefined) {
                const how = signal ? `killed by ${signal}` : `exit ${code}`;
                resolve(failure(`branch discovery failed (${how})${detail ? `: ${detail}` : ''}`));
                return;
            }
            try {
                resolve(success(JSON.parse(resultLine.slice(BRANCH_DISCOVERY_RESULT_PREFIX.length)) as R));
            } catch (error) {
                resolve(failure(`branch discovery gave an invalid answer: ${String(error)}${detail ? `\n${detail}` : ''}`));
            }
        });
    });
}

function baseRequest(input: SpawnOptions) {
    return {
        projectRoot: input.projectRoot,
        globalConfigFolderPath: input.globalConfigFolderPath,
        ...(input.slotWaitTimeoutMs !== undefined ? { slotWaitTimeoutMs: input.slotWaitTimeoutMs } : {}),
        ...(input.verbose !== undefined ? { verbose: input.verbose } : {}),
    };
}

/**
 * Runs branch discovery in a child process (the same CLI bundle with
 * `LUMPCODE_INTERNAL_ENTRY=branch-discovery`, the input as JSON on stdin), so the caller loads
 * no user code. The child's log lines are relayed to `logger`; a crash, a non-zero exit or a
 * missing or non-JSON answer is a Failure carrying the child's error output.
 */
export function spawnBranchDiscovery(
    input: SpawnOptions & { discovery: BranchDiscoveryInput },
): Promise<Success<BranchDiscoveryResult> | Failure<string>> {
    return runChild<BranchDiscoveryResult>({ ...input, request: { ...baseRequest(input), kind: 'discover', discovery: input.discovery } });
}

/**
 * A dedicated-mode inspection read (`lump-plan`, `lump-status`, `context-status`) in the branch
 * discovery child, at the lump's discovery branch: when the child answers `redirect` (no
 * `--discoveryBranch`, and the lump's first discovery branch is another one), it asks once more
 * there.
 */
export async function spawnBranchInspection(
    input: SpawnOptions & { inspect: BranchInspectInput },
): Promise<Success<BranchInspectResult> | Failure<string>> {
    const first = await runChild<BranchInspectResult>({ ...input, request: { ...baseRequest(input), kind: 'inspect', inspect: input.inspect } });
    if (!first.success || !first.data.ok || !('redirect' in first.data)) return first;
    const inspect: BranchInspectInput = { ...input.inspect, branch: first.data.redirect, explicitBranch: true };
    return runChild<BranchInspectResult>({ ...input, request: { ...baseRequest(input), kind: 'inspect', inspect } });
}

/** The runner inspection commands take (injected in their unit tests). */
export type BranchInspectionRunner = typeof spawnBranchInspection;

/**
 * One dedicated-mode inspection read of `lumpName`, for `lump-plan`, `lump-status` and
 * `context-status`: at `--discoveryBranch` when given, else at the lump's first discovery
 * branch (the child redirects from the primary branch). Never reads the main worktree's tree.
 */
export async function inspectLumpOnDiscoveryBranch(input: {
    runner?: BranchInspectionRunner;
    projectRoot: string;
    globalConfigFolderPath: string;
    logger: Logger;
    primaryBranch: string;
    discoveryBranchOpt?: string;
    lumpName: string;
    read: BranchInspectInput['read'];
}): Promise<
    | Success<{
          branch: string;
          sha: string;
          plan?: unknown;
          authoringPackages?: Extract<BranchInspectResult, { record?: unknown }>['authoringPackages'];
          record?: Extract<BranchInspectResult, { record?: unknown }>['record'];
      }>
    | Failure<string>
> {
    if (input.discoveryBranchOpt !== undefined && isGitRefGlob(input.discoveryBranchOpt)) {
        return failure(`--discoveryBranch must be a concrete branch name, not a pattern (got "${input.discoveryBranchOpt}")`);
    }
    const runner = input.runner ?? spawnBranchInspection;
    const inspected = await runner({
        projectRoot: input.projectRoot,
        globalConfigFolderPath: input.globalConfigFolderPath,
        logger: input.logger,
        inspect: {
            branch: input.discoveryBranchOpt ?? input.primaryBranch,
            explicitBranch: input.discoveryBranchOpt !== undefined,
            lumpName: input.lumpName,
            read: input.read,
        },
    });
    if (!inspected.success) return inspected;
    const data = inspected.data;
    if (!data.ok) return failure(`Cannot bring a discovery worktree to ${data.branch}: ${data.stage} failed: ${data.error}`);
    if ('redirect' in data) return failure(`Lump "${input.lumpName}" moved its discovery branch to ${data.redirect} while reading; try again.`);
    if (data.error !== undefined) return failure(data.error);
    return success({
        branch: data.branch,
        sha: data.sha,
        ...(data.plan !== undefined ? { plan: data.plan } : {}),
        ...(data.authoringPackages !== undefined ? { authoringPackages: data.authoringPackages } : {}),
        ...(data.record !== undefined ? { record: data.record } : {}),
    });
}
