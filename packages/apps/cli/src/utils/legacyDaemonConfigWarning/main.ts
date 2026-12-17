import { execFile } from 'node:child_process';

import { groupIdFromPath } from '../groupConfig';
import { resolvePrimaryBranch, type PrimaryBranchConfig } from '../resolvePrimaryBranches';

/** The migration section that converts daemon files to groups (decision 17). */
export const MIGRATE_DAEMONS_TO_GROUPS_URL = 'https://www.lumpcode.com/docs/reference/migrate-0-12#daemons-become-groups';

function lsTree(projectRoot: string, ref: string, treePath: string): Promise<string[] | undefined> {
    return new Promise((resolve) => {
        execFile('git', ['ls-tree', '--name-only', ref, `${treePath}/`], { cwd: projectRoot }, (error, stdout) => {
            resolve(error ? undefined : String(stdout).split('\n').filter(Boolean));
        });
    });
}

/**
 * One warning when `origin/<primary>` (from `localConfig`) has a non-empty `.lumpcode/daemons/` and no group
 * file in `.lumpcode/groups/`, read with `git ls-tree` (never the main worktree's disk, which a
 * worker moves between branches). Daemon files are no longer read: without a group the worker
 * schedules nothing. `undefined` otherwise, or when git cannot read the ref.
 */
export async function legacyDaemonConfigWarning(input: { projectRoot: string; localConfig: PrimaryBranchConfig }): Promise<string | undefined> {
    let primaryBranch: string;
    try {
        primaryBranch = resolvePrimaryBranch(input.localConfig);
    } catch {
        return undefined;
    }
    const ref = `refs/remotes/origin/${primaryBranch}`;
    const daemons = await lsTree(input.projectRoot, ref, '.lumpcode/daemons');
    if (daemons === undefined || daemons.length === 0) return undefined;
    const groups = await lsTree(input.projectRoot, ref, '.lumpcode/groups');
    if (groups === undefined || groups.some((filePath) => groupIdFromPath(filePath) !== undefined)) return undefined;
    return (
        `origin/${primaryBranch} has daemon files in .lumpcode/daemons/ and no group: since 0.12.0 daemon files are not read, ` +
        `so the worker schedules nothing. Convert them to groups in .lumpcode/groups/: ${MIGRATE_DAEMONS_TO_GROUPS_URL}`
    );
}
