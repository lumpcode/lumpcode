import * as path from 'node:path';

import { LUMP_BRANCH_PREFIX } from '../../consts';
import { readProjectLocalConfig } from '../readProjectLocalConfig';
import { resolveGitCommonDir } from '../resolveGitCommonDir';

/** The effective work-branch prefix: `config.branchPrefix`, else `'lump/'`. */
export function resolveBranchPrefix(config?: { branchPrefix?: string | undefined }): string {
  return config?.branchPrefix ?? LUMP_BRANCH_PREFIX;
}

async function resolveFromRoot(projectRoot: string): Promise<string | undefined> {
  const localConfigFolderPath = path.join(projectRoot, '.lumpcode');
  const onDisk = await readProjectLocalConfig({ localConfigFolderPath });
  if (!onDisk.success) return undefined;
  if (onDisk.data.mode !== 'dedicated') return resolveBranchPrefix(onDisk.data);
  const committed = await readProjectLocalConfig({ localConfigFolderPath, projectJsonSource: 'originPrimary' });
  return resolveBranchPrefix(committed.success ? committed.data : onDisk.data);
}

/**
 * The effective work-branch prefix of the project at `projectRoot` (or a linked worktree of it):
 * `project.json` read from `origin/<primaryBranch>` in dedicated mode (disk copy when absent
 * there), from disk in shared mode, `'lump/'` on any missing or unreadable config. Local git
 * only, no fetch.
 */
export async function resolveBranchPrefixForProject(input: { projectRoot: string }): Promise<string> {
  const direct = await resolveFromRoot(input.projectRoot);
  if (direct !== undefined) return direct;

  const commonDir = await resolveGitCommonDir({ cwd: input.projectRoot });
  if (commonDir.success && path.basename(commonDir.data) === '.git') {
    const mainRoot = path.dirname(commonDir.data);
    if (mainRoot !== path.resolve(input.projectRoot)) {
      const fromMain = await resolveFromRoot(mainRoot);
      if (fromMain !== undefined) return fromMain;
    }
  }

  return LUMP_BRANCH_PREFIX;
}
