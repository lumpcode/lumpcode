import type { LumpJsConfig } from '../../types';
import type { ResolvedProjectLocalConfig } from '../../types/ResolvedProjectLocalConfig';
import { countOpenLumpBranches } from '../countOpenLumpBranches';
import { resolveBranchPrefix } from '../resolveBranchPrefix';
/** `lump-plan`'s skip when the lump's open branches reach `maximumNumberOfConcurrentBranches`. */
export type TooManyOpenBranchesSkip = {
  skipped: true;
  reason: 'tooManyOpenBranches';
  reasonDetail: string;
  openBranchCount: number;
  maximumNumberOfConcurrentBranches: number;
};

export async function evaluateTooManyOpenBranchesSkip(input: {
  jsConfig: LumpJsConfig;
  lumpName: string;
  executionWorkspacePath: string;
  localConfig: Pick<ResolvedProjectLocalConfig, 'mode' | 'branchPrefix'>;
}): Promise<TooManyOpenBranchesSkip | null> {
  const { jsConfig, lumpName, executionWorkspacePath, localConfig } = input;
  if (localConfig.mode === 'shared') {
    return null;
  }

  const { maximumNumberOfConcurrentBranches } = jsConfig;
  if (
    typeof maximumNumberOfConcurrentBranches !== 'number'
    || maximumNumberOfConcurrentBranches < 0
  ) {
    return null;
  }

  const openBranchCount = await countOpenLumpBranches({
    executionWorkspacePath,
    lumpName,
    branchPrefix: resolveBranchPrefix(localConfig),
  });
  if (openBranchCount < maximumNumberOfConcurrentBranches) {
    return null;
  }

  return {
    skipped: true,
    openBranchCount,
    maximumNumberOfConcurrentBranches,
    reason: 'tooManyOpenBranches',
    reasonDetail:
      `Lump "${lumpName}" has ${openBranchCount} open branch(es), `
      + `which meets or exceeds the configured `
      + `maximumNumberOfConcurrentBranches (${maximumNumberOfConcurrentBranches}). `
      + `Skipping run.`,
  };
}
