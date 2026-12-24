import type {
  Context,
  Contexts,
  Failure,
  Logger,
  LumpTrigger,
  Success,
} from '@lumpcode/core';
import { failure, isBranchName, sourceContexts, success } from '@lumpcode/core';

import type { LumpJsConfig } from '../../types';
import type { LocalConfig } from '../../types/LocalConfig';
import { isGitRefGlob } from '../isGitRefGlob';
import { resolveLumpBaseBranch, resolveLumpDiscoveryBranch } from '../resolveLumpBranches';
import { resolvePrimaryBranch } from '../resolvePrimaryBranches';

function thrownMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The concrete discovery branch, in order: the caller's resolved one, the local config's
 * discovery/primary fallback chain, the lump's own non-glob `discoveryBranch`, the project base branch.
 */
export function resolveConcreteDiscoveryBranch({
  config,
  localConfig,
  logger,
  effectiveDiscoveryBranch,
  projectBaseBranch,
}: {
  config: LumpJsConfig;
  localConfig?: LocalConfig;
  logger: Logger;
  effectiveDiscoveryBranch?: string;
  projectBaseBranch: string;
}): Success<string> | Failure<string> {
  if (effectiveDiscoveryBranch !== undefined) return success(effectiveDiscoveryBranch);
  if (localConfig) {
    try {
      return success(resolveLumpDiscoveryBranch({
        lumpConfig: config,
        primaryBranch: resolvePrimaryBranch(localConfig, logger),
        mode: localConfig.mode,
      }));
    } catch (error) {
      return failure(thrownMessage(error));
    }
  }
  const { discoveryBranch } = config;
  if (typeof discoveryBranch === 'string' && !isGitRefGlob(discoveryBranch)) {
    return success(discoveryBranch);
  }
  return success(projectBaseBranch);
}

/**
 * The run's concrete base branch: the executor's already-resolved one, else the lump's
 * `baseBranch` resolved against the discovery branch. Contexts are sourced only for a
 * `baseBranch` function, which receives them.
 */
export async function resolveRunBaseBranch({
  resolvedBaseBranch,
  config,
  localConfig,
  logger,
  concreteDiscovery,
  contexts,
  projectRoot,
  trigger,
}: {
  resolvedBaseBranch?: string;
  config: LumpJsConfig;
  localConfig?: LocalConfig;
  logger: Logger;
  concreteDiscovery: string;
  contexts: Contexts;
  projectRoot: string;
  trigger: LumpTrigger;
}): Promise<Success<string> | Failure<string>> {
  if (resolvedBaseBranch !== undefined) return success(resolvedBaseBranch);

  let rawContexts: Context[] = [];
  if (typeof config.baseBranch === 'function') {
    const sourced = await sourceContextsForBaseBranch({
      contexts,
      projectRoot,
      discoveryBranch: concreteDiscovery,
      lumpVariables: config.lumpVariables ?? {},
      trigger,
    });
    if (!sourced.success) return sourced;
    rawContexts = sourced.data;
  }

  return resolveConcreteBaseBranch({ config, localConfig, logger, concreteDiscovery, rawContexts });
}

async function sourceContextsForBaseBranch(
  input: Parameters<typeof sourceContexts>[0],
): Promise<Success<Context[]> | Failure<string>> {
  try {
    return await sourceContexts(input);
  } catch (error) {
    return failure(thrownMessage(error));
  }
}

async function resolveConcreteBaseBranch({
  config,
  localConfig,
  logger,
  concreteDiscovery,
  rawContexts,
}: {
  config: LumpJsConfig;
  localConfig?: LocalConfig;
  logger: Logger;
  concreteDiscovery: string;
  rawContexts: Context[];
}): Promise<Success<string> | Failure<string>> {
  const { baseBranch } = config;

  if (baseBranch === undefined) {
    if (!localConfig) return success(concreteDiscovery);
    return success(resolveLumpBaseBranch({
      lumpConfig: {
        discoveryBranch: config.discoveryBranch,
        discoveryBranches: config.discoveryBranches,
      },
      primaryBranch: resolvePrimaryBranch(localConfig, logger),
      mode: localConfig.mode,
      effectiveDiscoveryBranch: concreteDiscovery,
    }));
  }

  if (typeof baseBranch === 'string') {
    if (isGitRefGlob(baseBranch)) {
      return failure(`baseBranch must be a concrete branch name, not a pattern (got "${baseBranch}")`);
    }
    return success(baseBranch);
  }

  if (!isBranchName(concreteDiscovery)) {
    return failure(`effectiveDiscoveryBranch must be a concrete branch name (got "${concreteDiscovery}")`);
  }

  const resolved = await baseBranch({
    effectiveDiscoveryBranch: concreteDiscovery,
    contexts: rawContexts,
  });
  return checkBaseBranchFnResult(resolved);
}

function checkBaseBranchFnResult(resolved: unknown): Success<string> | Failure<string> {
  if (typeof resolved !== 'string' || !resolved.trim() || isGitRefGlob(resolved)) {
    const got = typeof resolved === 'string' ? `"${resolved}"` : typeof resolved;
    return failure(
      `baseBranch function must return a non-empty concrete branch name, not a pattern (got ${got})`,
    );
  }
  return success(resolved.trim());
}
