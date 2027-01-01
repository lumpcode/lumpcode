import { LUMP_BRANCH_PREFIX } from '../../consts';

/** `<branchPrefix><lumpName>/*`, or `<branchPrefix>*` without a lump (default prefix `lump/`). */
export function lumpBranchGlob(input: { lumpName?: string | undefined; branchPrefix?: string | undefined } = {}): string {
  const { lumpName, branchPrefix = LUMP_BRANCH_PREFIX } = input;
  return lumpName ? `${branchPrefix}${lumpName}/*` : `${branchPrefix}*`;
}
