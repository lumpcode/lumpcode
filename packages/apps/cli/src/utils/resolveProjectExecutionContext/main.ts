import { failure, type Failure, success, type Success } from '@lumpcode/core';

import type { Mode } from '../../types/Mode';
import type { ResolvedProjectLocalConfig } from '../../types/ResolvedProjectLocalConfig';
import type { WorkspaceStrategy } from '../../types/WorkspaceStrategy';
import { getExecutionWorkspacePath } from '../getExecutionWorkspacePath';
import { readProjectLocalConfig } from '../readProjectLocalConfig';
import { resolvePrimaryBranch } from '../resolvePrimaryBranches';

export interface ResolveProjectExecutionContextInput {
    sourceProjectRoot: string;
    localConfigFolderPath: string;
    globalConfigFolderPath: string;
    /** Already resolved (a discovery worktree slot has no `local.json`). Default: read. */
    localConfig?: ResolvedProjectLocalConfig;
}

export interface ResolveProjectExecutionContextOutput {
    executionWorkspacePath: string;
    projectBaseBranch: string;
    mode: Mode;
    workspaceStrategy: WorkspaceStrategy;
}

/**
 * Resolves execution workspace path and project/local settings without running
 * destructive pre-flight (no copy creation, fetch, or reset).
 */
export async function resolveProjectExecutionContext(
    input: ResolveProjectExecutionContextInput,
): Promise<Success<ResolveProjectExecutionContextOutput> | Failure<string>> {
    const { sourceProjectRoot, localConfigFolderPath, globalConfigFolderPath } = input;

    const resolvedResult = input.localConfig
        ? success(input.localConfig)
        : await readProjectLocalConfig({ localConfigFolderPath });
    if (!resolvedResult.success) return resolvedResult;
    const { mode, workspaceStrategy, projectName } = resolvedResult.data;
    const projectBaseBranch = resolvePrimaryBranch(resolvedResult.data);

    const executionWorkspacePath = getExecutionWorkspacePath({
        mode,
        sourceProjectRoot,
        globalConfigFolderPath,
        projectName,
    });

    return success({
        executionWorkspacePath,
        projectBaseBranch,
        mode,
        workspaceStrategy,
    });
}
