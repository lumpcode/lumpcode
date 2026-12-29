import * as path from 'node:path';

import { type Failure, failure, getToDoContextList, isWorkspacePath, type Logger, type LumpTrigger, type Success, success } from '@lumpcode/core';

import type {
  BranchDiscoveryInput,
  BranchDiscoveryLines,
  BranchDiscoveryResult,
  DiscoveredLine,
} from '../../types/BranchDiscovery';
import type { LumpJsConfig } from '../../types/LumpJsConfig';
import type { ResolvedProjectLocalConfig } from '../../types/ResolvedProjectLocalConfig';
import { applyLumpConfigDefaults } from '../applyLumpConfigDefaults';
import { type DiscoveryWorktree, ensureDiscoveryWorktreeLatest } from '../ensureDiscoveryWorktreeLatest';
import { getJsConfigFromLumpName } from '../getJsConfigFromLumpName';
import { jsConfigToRunLumpInput } from '../jsConfigToRunLumpInput';
import { authoringVersionWarnings, lumpAuthoringPackages } from '../lumpAuthoringPackages';
import { readProjectLocalConfig } from '../readProjectLocalConfig';
import { discoveryRulesMatchScanBranch, normalizeDiscoveryRules } from '../resolveLumpBranches';
import { resolveLumpDisabled } from '../resolveLumpDisabled';
import { resolvePrimaryBranch } from '../resolvePrimaryBranches';

export type ChildContext = {
  projectRoot: string;
  globalConfigFolderPath: string;
  logger: Logger;
  slotWaitTimeoutMs?: number;
  /** A signal to the child: stops a slot move (its `refreshCommand` is killed) and frees the slot. */
  signal?: AbortSignal;
  /**
     * Read this tree instead of taking a discovery worktree slot, with `project.json` from its
     * disk (unit tests of the inspection commands, which have no remote).
     */
  tree?: { path: string; sha: string };
  /** Called once the slot is in place, before the read (user code) starts: the parent's read timeout starts there. */
  onReading?: () => void;
};

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Config read by a worker process: `project.json` at `origin/<primary>`, `local.json` from the main worktree. */
export async function readWorkerConfig(ctx: ChildContext): Promise<Success<ResolvedProjectLocalConfig> | Failure<string>> {
  return readProjectLocalConfig({
    localConfigFolderPath: path.join(ctx.projectRoot, '.lumpcode'),
    projectJsonSource: ctx.tree ? 'disk' : 'originPrimary',
  });
}

export type DiscoveryTree = Omit<DiscoveryWorktree, 'sha'> & { sha: string };

export async function takeSlot(ctx: ChildContext, resolved: ResolvedProjectLocalConfig, branch: string, poolSize?: number) {
  if (ctx.tree) {
    if (!isWorkspacePath(ctx.tree.path)) return failure({ stage: 'reset' as const, error: `invalid tree path: ${ctx.tree.path}` });
    return success<DiscoveryTree>({ slot: 0, path: ctx.tree.path, sha: ctx.tree.sha, moved: false, release: async () => undefined });
  }
  return ensureDiscoveryWorktreeLatest({
    projectRoot: ctx.projectRoot,
    globalConfigFolderPath: ctx.globalConfigFolderPath,
    projectName: resolved.projectName,
    branch,
    maxDiscoveryWorktrees: poolSize ?? resolved.maxDiscoveryWorktrees ?? resolved.maxParallelRun ?? 1,
    envFiles: resolved.envFiles ?? [],
    ...(resolved.refreshCommand ? { refreshCommand: resolved.refreshCommand } : {}),
    logger: ctx.logger,
    ...(ctx.slotWaitTimeoutMs !== undefined ? { slotWaitTimeoutMs: ctx.slotWaitTimeoutMs } : {}),
    ...(ctx.signal ? { signal: ctx.signal } : {}),
  });
}

type Skip = NonNullable<BranchDiscoveryLines['skipped']>[number];

export type LoadedLump = { jsConfig: LumpJsConfig; rules: string[]; disabled: boolean; slotConfigFolder: string };

export async function loadLumpAtSlot(input: {
  slot: DiscoveryTree;
  lumpName: string;
  resolved: ResolvedProjectLocalConfig;
  logger: Logger;
}): Promise<Success<LoadedLump> | Failure<string>> {
  const slotConfigFolder = path.join(input.slot.path, '.lumpcode');
  const loaded = await getJsConfigFromLumpName({ lumpName: input.lumpName, localConfigFolderPath: slotConfigFolder });
  if (!loaded.success) return loaded;
  const jsConfig = applyLumpConfigDefaults({ jsConfig: loaded.data, resolved: input.resolved });
  for (const warning of authoringVersionWarnings(lumpAuthoringPackages({ localConfigFolderPath: slotConfigFolder, lumpName: input.lumpName }))) {
    input.logger.warn(warning);
  }
  const rules = normalizeDiscoveryRules({ lumpConfig: jsConfig, primaryBranch: resolvePrimaryBranch(input.resolved) });
  if (!rules.success) return rules;
  const disabled = await resolveLumpDisabled(jsConfig.disabled);
  if (!disabled.success) return disabled;
  return success({ jsConfig, rules: rules.data, disabled: disabled.data.disabled, slotConfigFolder });
}

async function readLine(input: {
  ctx: ChildContext;
  slot: DiscoveryTree;
  branch: string;
  lump: LoadedLump;
  lumpName: string;
  trigger: LumpTrigger;
  resolved: ResolvedProjectLocalConfig;
}): Promise<DiscoveredLine> {
  const { ctx, slot, branch, lump, lumpName, trigger, resolved } = input;
  const base = { lumpName, discoveryBranch: branch, sha: slot.sha, trigger };
  const runInput = await jsConfigToRunLumpInput({
    config: lump.jsConfig,
    lumpName,
    localConfigFolderPath: lump.slotConfigFolder,
    globalConfigFolderPath: ctx.globalConfigFolderPath,
    projectBaseBranch: resolvePrimaryBranch(resolved),
    executionWorkspacePath: slot.path,
    trigger,
    localConfig: resolved,
    effectiveDiscoveryBranch: branch,
    logger: ctx.logger,
  });
  if (!runInput.success) return { ...base, baseBranch: branch, contexts: [], error: runInput.data };
  const todo = await getToDoContextList({
    contexts: runInput.data.contexts,
    discoveryBranch: runInput.data.discoveryBranch,
    lumpVariables: runInput.data.lumpVariables ?? {},
    trigger,
    gitCommitMessageFn: runInput.data.gitCommitMessageFn!,
    projectRoot: slot.path,
    baseBranch: runInput.data.baseBranch,
    logger: ctx.logger,
    // The caller refreshed the tracking refs before branch discovery; the move refreshed this branch.
    refreshRemoteTrackingRefsFn: async () => success(undefined),
  });
  if (!todo.success) return { ...base, baseBranch: runInput.data.baseBranch, contexts: [], error: todo.data.message };
  const ruleIndex = lump.rules.findIndex((rule) => discoveryRulesMatchScanBranch({ rules: [rule], scanBranch: branch }));
  return {
    ...base,
    baseBranch: runInput.data.baseBranch,
    contexts: todo.data,
    discoveryRuleIndex: ruleIndex,
    numberOfContextsPerBranch: runInput.data.numberOfContextsPerBranch ?? 1,
    ...(lump.jsConfig.maximumNumberOfConcurrentBranches !== undefined
      ? { maximumNumberOfConcurrentBranches: lump.jsConfig.maximumNumberOfConcurrentBranches }
      : {}),
    ...(lump.jsConfig.maxParallelRuns !== undefined ? { maxParallelRuns: lump.jsConfig.maxParallelRuns } : {}),
  };
}

/** A line whose lump or contexts could not be read: no contexts, the error instead. */
function failedLine(line: { lumpName: string; branch: string; sha: string; trigger: LumpTrigger }, error: string): DiscoveredLine {
  return { lumpName: line.lumpName, discoveryBranch: line.branch, sha: line.sha, trigger: line.trigger, baseBranch: line.branch, contexts: [], error };
}

/** Why a loaded lump gives no line on this branch: disabled, or the branch is not one of its discovery branches. */
function lumpSkip({ lump, lumpName, branch }: { lump: LoadedLump; lumpName: string; branch: string }): Skip | undefined {
  if (lump.disabled) {
    return {
      lumpName,
      reason: 'disabled',
      message: `Lump "${lumpName}" is disabled; skipping run.`,
      ...(typeof lump.jsConfig.disabled === 'function' ? { dynamic: true as const } : {}),
    };
  }
  if (!discoveryRulesMatchScanBranch({ rules: lump.rules, scanBranch: branch })) {
    return {
      lumpName,
      reason: 'notDiscoveryBranch',
      message: `Lump "${lumpName}" discovery rules [${lump.rules.join(', ')}] do not match ${branch}`,
    };
  }
  return undefined;
}

/**
 * The branch discovery child's body: brings a discovery worktree slot to the
 * branch's latest sha (`ensureDiscoveryWorktreeLatest`, which takes the slot lock), then with the
 * slot as the tree the configs load from, reads each lump once per trigger: config, disabled,
 * discovery rules, context sourcing with the trigger, statuses, the `toDo` contexts whose
 * `dependsOnContexts` are finished. A config or contexts error becomes that line's `error`; the
 * other lumps still read. The slot lock is released on every path.
 */
export async function discoverBranch(
  input: ChildContext & { discovery: BranchDiscoveryInput },
): Promise<Success<BranchDiscoveryResult> | Failure<string>> {
  const { discovery: { branch }, logger } = input;
  const config = await readWorkerConfig(input);
  if (!config.success) return config;
  const resolved = config.data;

  const slot = await takeSlot(input, resolved, branch, input.discovery.maxDiscoveryWorktrees);
  if (!slot.success) return success({ ok: false as const, branch, ...slot.data });
  input.onReading?.();
  try {
    const { sha } = slot.data;
    const result: BranchDiscoveryLines = { ok: true, branch, sha, moved: slot.data.moved, lines: [] };
    const skip = (skipped: Skip) => (result.skipped ??= []).push(skipped);
    for (const { lumpName, triggers } of input.discovery.lumps) {
      const loaded = await loadLumpAtSlot({ slot: slot.data, lumpName, resolved, logger }).catch((error: unknown) => failure(errorMessage(error)));
      if (!loaded.success) {
        result.lines.push(...triggers.map((trigger) => failedLine({ lumpName, branch, sha, trigger }, loaded.data)));
        continue;
      }
      const lump = loaded.data;
      const skipped = lumpSkip({ lump, lumpName, branch });
      if (skipped) {
        skip(skipped);
        continue;
      }
      for (const trigger of triggers) {
        // local.json `disabled` pauses the worker's scheduled work; a manual `run` is unaffected.
        if (resolved.disabled === true && trigger !== 'run') {
          skip({ lumpName, reason: 'disabled', message: `Lumps are disabled on this machine (local.json); skipping ${trigger}.` });
          continue;
        }
        result.lines.push(
          await readLine({ ctx: input, slot: slot.data, branch, lump, lumpName, trigger, resolved })
            .catch((error: unknown) => failedLine({ lumpName, branch, sha, trigger }, errorMessage(error))),
        );
      }
    }
    return success(result);
  } finally {
    await slot.data.release();
  }
}
