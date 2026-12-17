import * as path from 'node:path';

import { failure, type Failure, type Logger, success, type Success } from '@lumpcode/core';

import type { LocalJsonConfig } from '../../types/LocalJsonConfig';
import type { ProjectJsonConfig } from '../../types/ProjectJsonConfig';
import type { ResolvedProjectLocalConfig } from '../../types/ResolvedProjectLocalConfig';
import {
    formatZodIssues,
    resolvedProjectLocalConfigSchema,
} from '../projectLocalConfigSchema';
import { readLocalConfig } from '../readLocalConfig';
import { readCommittedProjectJson } from '../readCommittedProjectJson';
import { readProjectJson } from '../readProjectJson';
import { resolvePrimaryBranch } from '../resolvePrimaryBranches';
import { MIGRATE_0_12_DOCS_URL } from '../validateLumpJsConfigFields';

export { resolvedProjectLocalConfigSchema } from '../projectLocalConfigSchema';

const SHARED_KEYS = [
    'primaryBranch',
    'primaryBranches',
    'projectBaseBranch',
    'command',
    'maximumNumberOfConcurrentBranches',
    'keepHistory',
    'writeTranscripts',
    'refreshCommand',
    'envFiles',
] as const satisfies ReadonlyArray<keyof ProjectJsonConfig & keyof LocalJsonConfig>;

export const WORKSPACE_STRATEGY_REMOVED_WARNING =
    `local.json workspaceStrategy was removed in 0.12.0 and is ignored: on a worker every LumpExecution has its own execution worktree. Delete the key. See ${MIGRATE_0_12_DOCS_URL}`;

/** Config folders already warned about `workspaceStrategy` in this process. */
const warnedWorkspaceStrategy = new Set<string>();

/** False in a worker process: see `silenceConfigWarningsOnStderr`. */
let warnOnStderr = true;

/**
 * Called by every worker process (internal entry): its stderr is appended to worker.log
 * unprefixed, once per executor and branch discovery child. Without a logger, the
 * `workspaceStrategy` warning is then dropped; the orchestrator logs it once with its logger.
 */
export function silenceConfigWarningsOnStderr(): void {
    warnOnStderr = false;
}

/** Test-only: forget which config folders were warned, and warn on stderr again. */
export function resetWorkspaceStrategyWarnings(): void {
    warnedWorkspaceStrategy.clear();
    warnOnStderr = true;
}

/**
 * Per-key merge: local wins for every key present on both layers.
 * Keys only on one layer use that layer.
 */
export function mergeProjectAndLocalConfig(input: {
    project: ProjectJsonConfig;
    local: LocalJsonConfig;
}): Success<ResolvedProjectLocalConfig> | Failure<string> {
    const { project, local } = input;

    const merged: Record<string, unknown> = {
        projectName: project.projectName,
        mode: local.mode,
    };

    if (local.disabled !== undefined) merged.disabled = local.disabled;
    if (local.maxParallelRun !== undefined) merged.maxParallelRun = local.maxParallelRun;
    if (local.maxDiscoveryWorktrees !== undefined) merged.maxDiscoveryWorktrees = local.maxDiscoveryWorktrees;
    if (local.verbose !== undefined) merged.verbose = local.verbose;
    if (local.logRetention !== undefined) merged.logRetention = local.logRetention;

    for (const key of SHARED_KEYS) {
        if (local[key] !== undefined) {
            merged[key] = local[key];
        } else if (project[key] !== undefined) {
            merged[key] = project[key];
        }
    }

    const validated = resolvedProjectLocalConfigSchema.safeParse(merged);
    if (!validated.success) {
        return failure(`Invalid merged project/local config: ${formatZodIssues(validated.error)}`);
    }

    return success(validated.data);
}

/**
 * Merge project.json + local.json (local wins), validate resolved primary. A `workspaceStrategy`
 * in local.json is ignored with one warning per process (to `logger`, else stderr; a worker process
 * without a logger stays silent: the orchestrator logs it to worker.log).
 *
 * `projectJsonSource`: `'disk'` (default: shared mode, setup) reads the main worktree's file;
 * `'originPrimary'` (worker processes and dedicated `run`) reads it with
 * `git show origin/<primary>:.lumpcode/project.json`, `<primary>` from the disk copy merged with
 * `local.json`, so the branch the main worktree holds never changes the committed config.
 */
export async function readProjectLocalConfig(input: {
    localConfigFolderPath: string;
    projectJsonSource?: 'disk' | 'originPrimary';
    logger?: Logger;
}): Promise<Success<ResolvedProjectLocalConfig> | Failure<string>> {
    const projectResult = await readProjectJson({
        localConfigFolderPath: input.localConfigFolderPath,
    });
    if (!projectResult.success) {
        return projectResult;
    }

    const localResult = await readLocalConfig({
        localConfigFolderPath: input.localConfigFolderPath,
        onIgnoredKey: () => {
            const key = path.resolve(input.localConfigFolderPath);
            if (warnedWorkspaceStrategy.has(key)) return;
            if (input.logger) {
                input.logger.warn(WORKSPACE_STRATEGY_REMOVED_WARNING);
            } else if (!warnOnStderr) {
                return;
            } else {
                process.stderr.write(`Warning: ${WORKSPACE_STRATEGY_REMOVED_WARNING}\n`);
            }
            warnedWorkspaceStrategy.add(key);
        },
    });
    if (!localResult.success) {
        return localResult;
    }

    const fromDisk = mergeProjectAndLocalConfig({
        project: projectResult.data,
        local: localResult.data,
    });
    if (!fromDisk.success || input.projectJsonSource !== 'originPrimary') return fromDisk;

    let primaryBranch: string;
    try {
        primaryBranch = resolvePrimaryBranch(fromDisk.data);
    } catch (error) {
        return failure(error instanceof Error ? error.message : String(error));
    }
    const committed = await readCommittedProjectJson({
        projectRoot: path.dirname(input.localConfigFolderPath),
        primaryBranch,
    });
    if (!committed.success) return committed;
    return mergeProjectAndLocalConfig({ project: committed.data, local: localResult.data });
}
