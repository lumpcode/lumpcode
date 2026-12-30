/** The effective work-branch prefix: `config.branchPrefix`, else `'lump/'`. */
export function resolveBranchPrefix(_config?: { branchPrefix?: string }): string {
  throw new Error('not implemented');
}

/**
 * The effective work-branch prefix of the project at `projectRoot`: `project.json` read from
 * `origin/<primaryBranch>` in dedicated mode (disk copy when absent there), from disk in shared
 * mode, `'lump/'` on any missing or unreadable config. Local git only, no fetch.
 */
export async function resolveBranchPrefixForProject(_input: { projectRoot: string }): Promise<string> {
  throw new Error('not implemented');
}
