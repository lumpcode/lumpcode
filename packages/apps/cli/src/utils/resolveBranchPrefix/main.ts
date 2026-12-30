import * as path from 'node:path';

import { LUMP_BRANCH_PREFIX } from '../../consts';
import { readProjectLocalConfig } from '../readProjectLocalConfig';

/** The effective work-branch prefix: `config.branchPrefix`, else `'lump/'`. */
export function resolveBranchPrefix(config?: { branchPrefix?: string | undefined }): string {
  return config?.branchPrefix ?? LUMP_BRANCH_PREFIX;
}

/**
 * The effective work-branch prefix of the project at `projectRoot`: `project.json` read from
 * `origin/<primaryBranch>` in dedicated mode (disk copy when absent there), from disk in shared
 * mode, `'lump/'` on any missing or unreadable config. Local git only, no fetch.
 */
export async function resolveBranchPrefixForProject(input: { projectRoot: string }): Promise<string> {
  const localConfigFolderPath = path.join(input.projectRoot, '.lumpcode');
  const onDisk = await readProjectLocalConfig({ localConfigFolderPath });
  if (!onDisk.success) return LUMP_BRANCH_PREFIX;
  if (onDisk.data.mode !== 'dedicated') return resolveBranchPrefix(onDisk.data);
  const committed = await readProjectLocalConfig({ localConfigFolderPath, projectJsonSource: 'originPrimary' });
  return resolveBranchPrefix(committed.success ? committed.data : onDisk.data);
}
