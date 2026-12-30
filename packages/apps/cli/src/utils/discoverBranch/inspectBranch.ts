import { type Failure, failure, type Logger, type Success, success } from '@lumpcode/core';

import type { BranchInspectInput, BranchInspectResult, BranchMoveFailure } from '../../types/BranchDiscovery';
import type { ResolvedProjectLocalConfig } from '../../types/ResolvedProjectLocalConfig';
import { buildContextStatusRecord } from '../buildContextStatusRecord';
import { lumpAuthoringPackages } from '../lumpAuthoringPackages';
import { planLumpFromJsConfig } from '../planLumpFromJsConfig';
import { resolveInspectBaseBranch } from '../resolveInspectBaseBranch';
import { firstExactDiscoveryRule } from '../resolveLumpBranches';
import { setContextToFinishedStatus } from '../setContextToFinishedStatus';
import { type ChildContext, type DiscoveryTree, errorMessage, type LoadedLump, loadLumpAtSlot, readWorkerConfig, takeSlot } from './main';

type InspectFields = Omit<Exclude<BranchInspectResult, BranchMoveFailure | { redirect: string }>, 'ok' | 'branch' | 'sha'>;
type PlanRead = Extract<BranchInspectInput['read'], { kind: 'plan' }>;
type StatusRead = Exclude<BranchInspectInput['read'], PlanRead>;
type AtSlot = {
  ctx: ChildContext & { inspect: BranchInspectInput };
  resolved: ResolvedProjectLocalConfig;
  slot: DiscoveryTree;
  lump: LoadedLump;
};

/**
 * Dedicated-mode inspection on a slot at the lump's discovery branch: `lump-plan`
 * (`planLumpFromJsConfig`), `lump-status` (`buildContextStatusRecord`) and `context-status`
 * (`setContextToFinishedStatus`, then the record). With `explicitBranch: false`, a lump whose
 * first discovery branch is another one gets `redirect` back. The slot lock is released on
 * every path.
 */
export async function inspectBranch(
  input: ChildContext & { inspect: BranchInspectInput },
): Promise<Success<BranchInspectResult> | Failure<string>> {
  const { branch } = input.inspect;
  const config = await readWorkerConfig(input);
  if (!config.success) return config;

  const slot = await takeSlot(input, config.data, branch);
  if (!slot.success) return success({ ok: false as const, branch, ...slot.data });
  input.onReading?.();
  try {
    const fields = await inspectAtSlot({ ctx: input, resolved: config.data, slot: slot.data });
    return success({ ok: true as const, branch, sha: slot.data.sha, ...fields });
  } catch (error) {
    return failure(errorMessage(error));
  } finally {
    await slot.data.release();
  }
}

async function inspectAtSlot(at: Omit<AtSlot, 'lump'>): Promise<InspectFields | { redirect: string }> {
  const { inspect } = at.ctx;
  const { read } = inspect;
  const collected = collectWarnings(at.ctx.logger, { forward: read.kind !== 'plan' });
  const lump = await loadLumpAtSlot({ slot: at.slot, lumpName: inspect.lumpName, resolved: at.resolved, logger: collected.logger });
  if (!lump.success) {
    return { error: read.kind === 'plan' ? [...collected.warnings, lump.data].join('\n') : `Lump "${inspect.lumpName}": ${lump.data}` };
  }
  if (!inspect.explicitBranch) {
    const first = firstExactDiscoveryRule(lump.data.rules);
    if (first === undefined) {
      return { error: `Lump "${inspect.lumpName}" discovery rules are pattern-only; pass --discoveryBranch <concrete branch>` };
    }
    if (first !== inspect.branch) return { redirect: first };
  }
  const atLump = { ...at, lump: lump.data };
  return read.kind === 'plan'
    ? planAtSlot({ ...atLump, read, loadWarnings: collected.warnings })
    : statusAtSlot({ ...atLump, read });
}

/**
 * Config warnings print once per process: a plan keeps them for its output, as an in-process plan
 * does; the other reads also log them.
 */
function collectWarnings(logger: Logger, { forward }: { forward: boolean }) {
  const warnings: string[] = [];
  const collecting: Logger = {
    ...logger,
    warn: (message) => {
      warnings.push(message);
      if (forward) logger.warn(message);
    },
    child: () => collecting,
  };
  return { warnings, logger: collecting };
}

async function planAtSlot({ ctx, resolved, slot, lump, read, loadWarnings }: AtSlot & { read: PlanRead; loadWarnings: string[] }): Promise<InspectFields> {
  const { lumpName, branch } = ctx.inspect;
  const planned = await planLumpFromJsConfig({
    lumpName,
    localConfigFolderPath: lump.slotConfigFolder,
    globalConfigFolderPath: ctx.globalConfigFolderPath,
    projectRoot: slot.path,
    localConfig: resolved,
    depth: read.depth,
    ...(read.todoOnly !== undefined ? { todoOnly: read.todoOnly } : {}),
    ...(read.contextName !== undefined ? { contextName: read.contextName } : {}),
    discoveryBranchOpt: branch,
  });
  if (!planned.success) {
    return { error: [...loadWarnings.filter((warning) => !planned.data.includes(warning)), planned.data].join('\n') };
  }
  const warnings = [...new Set([...loadWarnings, ...(planned.data.warnings ?? [])])];
  return {
    plan: { ...planned.data, ...(warnings.length > 0 ? { warnings } : {}) },
    authoringPackages: lumpAuthoringPackages({ localConfigFolderPath: lump.slotConfigFolder, lumpName }),
  };
}

/** The base branch the status record reads; `context-status` refuses a `baseBranch` that is not a concrete branch string. */
async function statusBaseBranch({ ctx, resolved, lump, read }: Omit<AtSlot, 'slot'> & { read: StatusRead }): Promise<Success<string> | Failure<string>> {
  const { lumpName, branch } = ctx.inspect;
  const rawBase = lump.jsConfig.baseBranch;
  if (read.kind === 'contextStatus' && rawBase !== undefined && (typeof rawBase !== 'string' || !rawBase.trim())) {
    return failure(`Lump "${lumpName}" baseBranch must be a concrete branch string for context-status.`);
  }
  return resolveInspectBaseBranch({
    lumpName,
    lumpConfig: lump.jsConfig,
    localConfig: resolved,
    localConfigFolderPath: lump.slotConfigFolder,
    discoveryBranchOpt: branch,
  });
}

/** `lump-status` and `context-status`: the lump's status record, after `--setToFinished` when asked. */
async function statusAtSlot({ ctx, resolved, slot, lump, read }: AtSlot & { read: StatusRead }): Promise<InspectFields> {
  const { lumpName } = ctx.inspect;
  const baseBranch = await statusBaseBranch({ ctx, resolved, lump, read });
  if (!baseBranch.success) return { error: baseBranch.data };
  if (read.kind === 'contextStatus' && read.setToFinished) {
    const finished = await setContextToFinishedStatus({
      projectRoot: slot.path,
      contextName: read.contextName,
      lumpName,
      baseBranch: baseBranch.data,
      gitLock: {
        globalConfigFolderPath: ctx.globalConfigFolderPath,
        gitCwd: slot.path,
        lumpName,
        lockMode: 'wait',
        projectName: resolved.projectName,
        logger: ctx.logger,
      },
    });
    if (!finished.success) return { error: finished.data };
  }
  const record = await buildContextStatusRecord({
    projectRoot: slot.path,
    lumpName,
    baseBranch: baseBranch.data,
    globalConfigFolderPath: ctx.globalConfigFolderPath,
  });
  return record.success ? { record: record.data } : { error: record.data };
}
