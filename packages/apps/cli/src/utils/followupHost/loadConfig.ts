import { existsSync } from 'node:fs';
import * as path from 'node:path';

import { type FollowupInput, type Logger, pathExists } from '@lumpcode/core';

import type { AgentCommandModule } from '../../types/AgentCommandModule';
import type { LumpJsConfig } from '../../types/LumpJsConfig';
import type { ResolvedProjectLocalConfig } from '../../types/ResolvedProjectLocalConfig';
import { applyLumpConfigDefaults } from '../applyLumpConfigDefaults';
import { ensureDiscoveryWorktreeLatest } from '../ensureDiscoveryWorktreeLatest';
import type { FollowupRecord } from '../followupRegistry';
import { getCommandPath } from '../getCommandPath';
import { getJsConfigFromLumpName } from '../getJsConfigFromLumpName';
import { resolveImportable } from '../resolveImportable';
import { readWorkerState, resolveWorkerCapacity } from '../workerState';

export type FollowupFn = (input: FollowupInput) => unknown;

/** A loaded lump config: its `followup` (absent: the record goes dormant), the discovery sha, the default command module. */
export type LoadedFollowupConfig = {
  jsConfig: LumpJsConfig;
  followup?: FollowupFn;
  discoverySha?: string;
  /** The lump's default `agent.command` module, loaded from the slot's tree before the slot was released. */
  defaultCommandModule?: AgentCommandModule;
};

type Worker = { globalConfigFolderPath: string; projectName: string };

async function preloadCommand(input: Worker & { command: unknown; configFolder: string; logger: Logger }): Promise<AgentCommandModule | undefined> {
  if (typeof input.command !== 'string') return undefined;
  const importPath = await getCommandPath(input.command, { localConfigFolderPath: input.configFolder, globalConfigFolderPath: input.globalConfigFolderPath });
  if (!(await pathExists(importPath))) return undefined;
  const mod = await resolveImportable<AgentCommandModule>(importPath, null);
  if (!mod.success) {
    input.logger.warn(`default command ${input.command} not preloaded: ${mod.data}`);
    return undefined;
  }
  return mod.data;
}

async function loadFrom(input: Worker & {
  configFolder: string;
  record: FollowupRecord;
  resolved: ResolvedProjectLocalConfig | undefined;
  logger: Logger;
}): Promise<{ ok: true; loaded: Omit<LoadedFollowupConfig, 'discoverySha'> } | { ok: false; error: string }> {
  try {
    return await loadFromUnsafe(input);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

async function loadFromUnsafe(input: Parameters<typeof loadFrom>[0]): Promise<Awaited<ReturnType<typeof loadFrom>>> {
  const loaded = await getJsConfigFromLumpName({ lumpName: input.record.lumpName, localConfigFolderPath: input.configFolder });
  if (!loaded.success) return { ok: false, error: loaded.data };
  const jsConfig = input.resolved ? applyLumpConfigDefaults({ jsConfig: loaded.data, resolved: input.resolved }) : loaded.data;
  const followup = (jsConfig as { followup?: unknown }).followup;
  const defaultCommandModule = await preloadCommand({ ...input, command: jsConfig.agent?.command });
  return {
    ok: true,
    loaded: {
      jsConfig,
      ...(typeof followup === 'function' ? { followup: followup.bind(jsConfig) as FollowupFn } : {}),
      ...(defaultCommandModule ? { defaultCommandModule } : {}),
    },
  };
}

/**
 * Loads the followup's lump config from a borrowed discovery worktree slot at the latest
 * `origin/<discoveryBranch>` (pool size as the worker resolves it), preloads the default
 * command, and always releases the slot before returning: the close may delete sessions, which
 * borrows a slot too. With `origin/<discoveryBranch>` deleted (a merged `feature/*`), falls back
 * to `workspacePath/.lumpcode` with a warning.
 */
export async function loadFollowupConfig(input: Worker & {
  projectRoot: string;
  record: FollowupRecord;
  resolved: ResolvedProjectLocalConfig | undefined;
  logger: Logger;
  signal?: AbortSignal;
}): Promise<{ ok: true; config: LoadedFollowupConfig } | { ok: false; error: string }> {
  const { record, resolved, logger } = input;
  const state = await readWorkerState(input);
  const { poolSize } = resolveWorkerCapacity({ state: state.success ? state.data : undefined, localConfig: resolved ?? {} });
  const slot = await ensureDiscoveryWorktreeLatest({
    projectRoot: input.projectRoot,
    globalConfigFolderPath: input.globalConfigFolderPath,
    projectName: input.projectName,
    branch: record.discoveryBranch,
    maxDiscoveryWorktrees: poolSize,
    envFiles: resolved?.envFiles ?? [],
    ...(resolved?.refreshCommand ? { refreshCommand: resolved.refreshCommand } : {}),
    logger,
    ...(input.signal ? { signal: input.signal } : {}),
  });
  if (!slot.success) {
    const fallback = path.join(record.workspacePath, '.lumpcode');
    const branchGone = slot.data.error.includes('not found on origin');
    if (!branchGone || !existsSync(fallback)) return { ok: false, error: `cannot read origin/${record.discoveryBranch}: ${slot.data.error}` };
    logger.warn(`followup ${record.id}: origin/${record.discoveryBranch} is gone, loading the lump config from ${fallback}`);
    const loaded = await loadFrom({ ...input, configFolder: fallback });
    return loaded.ok ? { ok: true, config: loaded.loaded } : loaded;
  }
  try {
    const loaded = await loadFrom({ ...input, configFolder: path.join(slot.data.path, '.lumpcode') });
    return loaded.ok ? { ok: true, config: { ...loaded.loaded, discoverySha: slot.data.sha } } : loaded;
  } finally {
    await slot.data.release();
  }
}
