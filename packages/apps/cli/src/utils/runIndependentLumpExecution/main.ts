import { execFile } from 'node:child_process';
import * as path from 'node:path';

import { failure, success, type Failure, type Logger, type Success } from '@lumpcode/core';

import type { DiscoveredLine } from '../../types/BranchDiscovery';
import type { LumpExecution, LumpExecutionResult } from '../../types/LumpExecution';
import type { ResolvedProjectLocalConfig } from '../../types/ResolvedProjectLocalConfig';
import { expandPrimaryBranches } from '../expandPrimaryBranches';
import type { ProcessOwner } from '../fileQueue';
import { isGitRefGlob } from '../isGitRefGlob';
import { planIndependentLumpExecution } from '../planIndependentLumpExecution';
import { readProcessStartId } from '../processStartId';
import { readProjectLocalConfig } from '../readProjectLocalConfig';
import { refreshRemoteTrackingRefs } from '../refreshRemoteTrackingRefs';
import { resolvePrimaryBranches } from '../resolvePrimaryBranches';
import { runExecutor } from '../runExecutor';
import { spawnBranchDiscovery } from '../spawnBranchDiscovery';
import { validateLumpDiscoveryBranchAllowlist } from '../validateLumpDiscoveryBranchAllowlist';

export type RunIndependentLumpExecutionOutput =
    | { kind: 'executed'; lumpExecution: LumpExecution; result: LumpExecutionResult; notes: string[] }
    | { kind: 'nothingToDo'; message: string; notes: string[] }
    | { kind: 'disabled'; message: string };

export type RunIndependentLumpExecutionInput = {
    lumpName: string;
    /** The main worktree. */
    projectRoot: string;
    globalConfigFolderPath: string;
    logger: Logger;
    /** `--discoveryBranch`: plan only that line. */
    discoveryBranch?: string;
    /** `--contextName`: the one context to run. */
    contextName?: string;
    /** Ctrl-C, SIGTERM, SIGHUP: the LumpExecution ends cancelled, its worktree removed. */
    signal?: AbortSignal;
    /** Live agent output (the terminal), besides the transcript file. */
    liveStepWrite?: (text: string) => void;
    verbose?: boolean;
    /** Branch discovery child: the CLI bundle and environment (tests). */
    entryScript?: string;
    env?: NodeJS.ProcessEnv;
};

function gitOk(cwd: string, args: string[]): Promise<string | undefined> {
    return new Promise((resolve) => {
        execFile('git', args, { cwd }, (error, stdout) => resolve(error ? undefined : String(stdout)));
    });
}

/** Watched branches (`primaryBranches`, globs expanded) where `.lumpcode/lumps/<lump>` exists at `origin/<b>`. */
async function candidateBranches(input: {
    projectRoot: string;
    lumpName: string;
    localConfig: ResolvedProjectLocalConfig;
}): Promise<Success<string[]> | Failure<string>> {
    const expanded = await expandPrimaryBranches({ localConfig: input.localConfig, cwd: input.projectRoot });
    if (!expanded.success) return expanded;
    const branches: string[] = [];
    for (const branch of expanded.data) {
        const listed = await gitOk(input.projectRoot, ['ls-tree', '--name-only', `refs/remotes/origin/${branch}`, `.lumpcode/lumps/${input.lumpName}`]);
        if (listed?.trim()) branches.push(branch);
    }
    return success(branches);
}

/**
 * `lumpcode run` in dedicated mode, independent of the worker (decision 7), and `setup`'s first
 * run. Without the context reservation lock: refreshes the remote-tracking refs, then runs
 * branch discovery in a child for each candidate discovery branch (trigger `'run'`), so this
 * process loads no user code. Then `planIndependentLumpExecution` (under the lock: orphan
 * recovery with `killExecutionLeftovers` of dead runs, exclusion, the branch cap, `enqueueClaimed`
 * under this process), and the lock released, it executes the LumpExecution itself as an
 * executor, operational lines on `logger`, the transcript live. Never writes a due item.
 */
export async function runIndependentLumpExecution(
    input: RunIndependentLumpExecutionInput,
): Promise<Success<RunIndependentLumpExecutionOutput> | Failure<string>> {
    const { lumpName, projectRoot, globalConfigFolderPath, logger, signal } = input;
    const localConfigFolderPath = path.join(projectRoot, '.lumpcode');

    const onDisk = await readProjectLocalConfig({ localConfigFolderPath });
    if (!onDisk.success) return onDisk;
    const refreshed = await refreshRemoteTrackingRefs({
        projectRoot,
        gitLock: { globalConfigFolderPath, gitCwd: projectRoot, lumpName, lockMode: 'wait', projectName: onDisk.data.projectName, logger },
    });
    if (!refreshed.success) return failure(`Cannot read the remote state: ${refreshed.data}`);
    const configResult = await readProjectLocalConfig({ localConfigFolderPath, projectJsonSource: 'originPrimary' });
    if (!configResult.success) return configResult;
    const localConfig = configResult.data;

    let branches: string[];
    if (input.discoveryBranch !== undefined) {
        if (isGitRefGlob(input.discoveryBranch)) {
            return failure(`--discoveryBranch must be a concrete branch name, not a pattern (got "${input.discoveryBranch}")`);
        }
        const allowed = validateLumpDiscoveryBranchAllowlist({
            mode: localConfig.mode,
            lumpName,
            resolvedDiscoveryBranch: input.discoveryBranch,
            effectivePrimaryBranches: resolvePrimaryBranches(localConfig),
        });
        if (!allowed.success) return allowed;
        branches = [input.discoveryBranch];
    } else {
        const candidates = await candidateBranches({ projectRoot, lumpName, localConfig });
        if (!candidates.success) return candidates;
        branches = candidates.data;
        if (branches.length === 0) {
            return failure(`No lump named "${lumpName}" on any primary branch at origin (looked for .lumpcode/lumps/${lumpName}).`);
        }
    }

    const lines: DiscoveredLine[] = [];
    const errors: string[] = [];
    const skipped: Array<{ reason: string; message: string }> = [];
    for (const branch of branches) {
        if (signal?.aborted) return failure('cancelled before planning');
        const discovered = await spawnBranchDiscovery({
            projectRoot,
            globalConfigFolderPath,
            logger,
            discovery: { branch, lumps: [{ lumpName, triggers: ['run'] }] },
            ...(input.verbose !== undefined ? { verbose: input.verbose } : {}),
            ...(signal ? { signal } : {}),
            ...(input.entryScript ? { entryScript: input.entryScript } : {}),
            ...(input.env ? { env: input.env } : {}),
        });
        if (!discovered.success) return failure(`Lump "${lumpName}" on ${branch}: ${discovered.data}`);
        if (!discovered.data.ok) {
            errors.push(`${branch}: ${discovered.data.stage} failed: ${discovered.data.error}`);
            continue;
        }
        for (const line of discovered.data.lines) {
            if (line.error !== undefined) errors.push(`Lump "${lumpName}" on ${branch}: ${line.error}`);
            else lines.push(line);
        }
        skipped.push(...(discovered.data.skipped ?? []).filter((entry) => entry.lumpName === lumpName));
    }
    for (const error of errors) logger.warn(error);
    if (lines.length === 0) {
        if (errors.length > 0) return failure(errors.join('\n'));
        const disabled = skipped.find((entry) => entry.reason === 'disabled');
        if (disabled) return success({ kind: 'disabled' as const, message: disabled.message });
        if (skipped.length > 0) return failure(skipped.map((entry) => entry.message).join('\n'));
        return failure(`Lump "${lumpName}" gave no line on ${branches.join(', ')}.`);
    }

    const owner: ProcessOwner = { pid: process.pid, startId: (await readProcessStartId(process.pid)) ?? 'x' };
    const planned = await planIndependentLumpExecution({
        projectRoot,
        globalConfigFolderPath,
        projectName: localConfig.projectName,
        lumpName,
        lines,
        owner,
        logger,
        ...(input.discoveryBranch !== undefined ? { discoveryBranch: input.discoveryBranch } : {}),
        ...(input.contextName !== undefined ? { contextName: input.contextName } : {}),
    });
    if (!planned.success) return planned;
    for (const note of planned.data.notes) logger.warn(note);
    if (planned.data.kind === 'nothingToDo') return success(planned.data);

    const ran = await runExecutor({
        lumpExecutionId: planned.data.lumpExecution.id,
        claim: false,
        globalConfigFolderPath,
        projectRoot,
        logger,
        ...(signal ? { signal } : {}),
        ...(input.liveStepWrite ? { liveStepWrite: input.liveStepWrite } : {}),
        ...(input.verbose !== undefined ? { verbose: input.verbose } : {}),
    });
    if (!ran.success) return ran;
    return success({ kind: 'executed' as const, ...ran.data, notes: planned.data.notes });
}

/** The injected runner `run` and `setup` call (unit tests replace it). */
export type RunIndependentLumpExecutionFn = typeof runIndependentLumpExecution;
