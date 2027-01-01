import type { Failure, Logger, Success } from '@lumpcode/core';
import { failure, success } from '@lumpcode/core';

import type { LocalConfig } from '../../types/LocalConfig';
import { getJsConfigFromLumpName } from '../getJsConfigFromLumpName';
import { isGitRefGlob } from '../isGitRefGlob';
import {
  discoveryRulesMatchScanBranch,
  firstExactDiscoveryRule,
  normalizeDiscoveryRules,
} from '../resolveLumpBranches';
import { resolvePrimaryBranch, resolvePrimaryBranches } from '../resolvePrimaryBranches';
import { validateLumpDiscoveryBranchAllowlist } from '../validateLumpDiscoveryBranchAllowlist';

type DiscoveryContext = {
  lumpName: string;
  localConfigFolderPath: string;
  mode: LocalConfig['mode'];
  primaryBranch: string;
  primaryBranches: string[];
};

/**
 * The concrete branch a lump discovers on. Shared mode returns the primary branch (a
 * `--discoveryBranch` flag is ignored unless `honorDiscoveryBranchOptInShared`). Otherwise a
 * concrete flag must match the lump's discovery rules, and without a flag the first exact rule
 * is used; dedicated mode also requires the branch to be allowed by `primaryBranches`.
 */
export async function resolveEffectiveDiscoveryBranch(input: {
  discoveryBranchOpt?: string;
  lumpName: string;
  localConfigFolderPath: string;
  localConfig: LocalConfig;
  logger?: Logger;
  /** When true, log once if discoveryBranchOpt is ignored in shared mode. */
  warnSharedDiscoveryBranchIgnored?: boolean;
  /** Inspect commands: honor concrete `--discoveryBranch` in shared (no checkout). */
  honorDiscoveryBranchOptInShared?: boolean;
}): Promise<Success<string> | Failure<string>> {
  const { localConfig, logger } = input;
  let primaryBranch: string;
  try {
    primaryBranch = resolvePrimaryBranch(localConfig, logger);
  } catch (err) {
    return failure(err instanceof Error ? err.message : String(err));
  }

  const flag = input.discoveryBranchOpt?.trim() || undefined;
  if (localConfig.mode === 'shared' && !(flag && input.honorDiscoveryBranchOptInShared)) {
    if (flag && input.warnSharedDiscoveryBranchIgnored) {
      logger?.info(
        '--discoveryBranch is ignored in shared mode; discovery workspace state is operator-managed.',
      );
    }
    return success(primaryBranch);
  }

  const context: DiscoveryContext = {
    lumpName: input.lumpName,
    localConfigFolderPath: input.localConfigFolderPath,
    mode: localConfig.mode,
    primaryBranch,
    primaryBranches: resolvePrimaryBranches(localConfig, logger),
  };
  return flag === undefined ? resolveFromLumpRules(context) : resolveFromFlag(context, flag);
}

/** A concrete `--discoveryBranch`: allowlisted first, then checked against the lump's rules. */
async function resolveFromFlag(
  context: DiscoveryContext,
  flag: string,
): Promise<Success<string> | Failure<string>> {
  if (isGitRefGlob(flag)) {
    return failure(
      `--discoveryBranch must be a concrete branch name, not a pattern (got "${flag}")`,
    );
  }
  const allowed = checkAllowlist(context, flag);
  if (!allowed.success) return allowed;

  const rules = await loadDiscoveryRules(context);
  if (!rules.success) return rules;
  if (!discoveryRulesMatchScanBranch({ rules: rules.data, scanBranch: flag })) {
    return failure(
      `Lump "${context.lumpName}" discovery rules [${rules.data.join(', ')}] `
      + `do not match --discoveryBranch "${flag}"`,
    );
  }
  return success(flag);
}

/** No flag: the lump's first exact discovery rule, which must pass the allowlist. */
async function resolveFromLumpRules(
  context: DiscoveryContext,
): Promise<Success<string> | Failure<string>> {
  const rules = await loadDiscoveryRules(context);
  if (!rules.success) return rules;
  const firstExact = firstExactDiscoveryRule(rules.data);
  if (firstExact === undefined) {
    return failure(
      `Lump "${context.lumpName}" discovery rules are pattern-only; `
      + 'pass --discoveryBranch <concrete branch>',
    );
  }
  const allowed = checkAllowlist(context, firstExact);
  if (!allowed.success) return allowed;
  return success(firstExact);
}

async function loadDiscoveryRules({
  lumpName,
  localConfigFolderPath,
  primaryBranch,
}: DiscoveryContext): Promise<Success<string[]> | Failure<string>> {
  const jsConfig = await getJsConfigFromLumpName({ lumpName, localConfigFolderPath });
  if (!jsConfig.success) return jsConfig;
  return normalizeDiscoveryRules({ lumpConfig: jsConfig.data, primaryBranch });
}

function checkAllowlist(context: DiscoveryContext, branch: string) {
  return validateLumpDiscoveryBranchAllowlist({
    mode: context.mode,
    lumpName: context.lumpName,
    resolvedDiscoveryBranch: branch,
    effectivePrimaryBranches: context.primaryBranches,
  });
}
