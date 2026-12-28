import { failure, success } from '@lumpcode/core';
import * as z from 'zod';

import { globalConfigFolderPath as defaultGlobalConfigFolderPath } from '../../constants';
import { baseCommandOptionsSchema } from '../../schemas/baseCommandOptions';
import type { Command, CommandHandlerMaker } from '../../types';
import type { ContextStatusRecordItem } from '../../types/ContextStatusRecord';
import type { ResolvedProjectLocalConfig } from '../../types/ResolvedProjectLocalConfig';
import { commandFailure } from '../../utils/commandFailure';
import { contextStatusRecordPath } from '../../utils/contextStatusRecordPath';
import { createCliLogger } from '../../utils/createCliLogger';
import { getJsConfigFromLumpName } from '../../utils/getJsConfigFromLumpName';
import { readProjectLocalConfig } from '../../utils/readProjectLocalConfig';
import { refreshRemoteTrackingRefs } from '../../utils/refreshRemoteTrackingRefs';
import { resolveInspectBaseBranch } from '../../utils/resolveInspectBaseBranch';
import { resolvePrimaryBranch } from '../../utils/resolvePrimaryBranches';
import { setContextToFinishedStatus } from '../../utils/setContextToFinishedStatus';
import { type BranchInspectionRunner, inspectLumpOnDiscoveryBranch } from '../../utils/spawnBranchDiscovery';
import { updateContextStatusRecord } from '../../utils/updateContextStatusRecord';
import { validateLumpcodeProjectRoot } from '../../utils/validateLumpcodeProjectRoot';
import { writeJsonFile } from '../../utils/writeJsonFile';

const inputSchema = z.object({
  options: baseCommandOptionsSchema.extend({
    setToFinished: z
      .boolean()
      .optional()
      .describe('Create marker commit on baseBranch and push (mark context finished)'),
    discoveryBranch: z
      .string()
      .optional()
      .describe(
        'Concrete discovery branch for context filtering (must match lump discovery rules; required when rules are pattern-only)',
      ),
  }),
  arguments: z.object({
    lumpName: z.string().describe('Name of the lump containing the context'),
    contextName: z.string().describe('Name of the context to inspect or update'),
  }),
});

export type Input = z.infer<typeof inputSchema>;

export type Output = {
  messages: string[];
  data?: {
    item: ContextStatusRecordItem;
  };
};

export interface Injections {
  projectRoot: string;
  localConfigFolderPath: string;
  /** Default `~/.lumpcode`. */
  globalConfigFolderPath?: string;
  /** Dedicated mode's branch discovery inspection (unit tests inject a fake). */
  runBranchInspection?: BranchInspectionRunner;
}

/** One `context-status` call, shared by the dedicated and shared-mode readers. */
type ContextStatusRequest = {
  injections: Injections;
  localConfig: ResolvedProjectLocalConfig;
  lumpName: string;
  contextName: string;
  setToFinished: boolean;
  discoveryBranchOpt: string | undefined;
  json: boolean;
};

/**
 * Dedicated mode: the branch discovery inspection reads (and with `setToFinished` marks) the
 * context at the lump's discovery branch; the record is then written in the main worktree.
 */
async function inspectDedicatedRecord(request: ContextStatusRequest) {
  const { injections, lumpName, contextName, setToFinished, discoveryBranchOpt } = request;
  const { projectRoot } = injections;
  let primaryBranch: string;
  try {
    primaryBranch = resolvePrimaryBranch(request.localConfig);
  } catch (error) {
    return failure(error instanceof Error ? error.message : String(error));
  }
  const globalConfigFolderPath = injections.globalConfigFolderPath ?? defaultGlobalConfigFolderPath;
  const logger = createCliLogger({ json: request.json });
  const refreshed = await refreshRemoteTrackingRefs({
    projectRoot,
    gitLock: { globalConfigFolderPath, gitCwd: projectRoot, lumpName: 'context-status', lockMode: 'wait', logger },
  });
  if (!refreshed.success) return failure(`Cannot read the remote state: ${refreshed.data}`);
  const inspected = await inspectLumpOnDiscoveryBranch({
    ...(injections.runBranchInspection ? { runner: injections.runBranchInspection } : {}),
    projectRoot,
    globalConfigFolderPath,
    logger,
    primaryBranch,
    ...(discoveryBranchOpt !== undefined ? { discoveryBranchOpt } : {}),
    lumpName,
    read: { kind: 'contextStatus', contextName, setToFinished },
  });
  if (!inspected.success) return inspected;
  const record = inspected.data.record ?? {};
  const written = await writeJsonFile({ filePath: contextStatusRecordPath({ projectRoot, lumpName }), data: record, pretty: 2 });
  if (!written.success) return failure(`Failed to update context status record file: ${written.data}`);
  return success(record);
}

/** Shared mode: marks the context on the lump's base branch when asked, then rebuilds the record from the remote. */
async function refreshSharedRecord(request: ContextStatusRequest) {
  const { injections: { projectRoot, localConfigFolderPath }, lumpName, contextName } = request;
  const jsConfig = await getJsConfigFromLumpName({ lumpName, localConfigFolderPath });
  if (!jsConfig.success) return jsConfig;
  const { baseBranch } = jsConfig.data;
  if (baseBranch !== undefined && (typeof baseBranch !== 'string' || !baseBranch.trim())) {
    const got = typeof baseBranch === 'string' ? 'a blank string' : `a value of type ${typeof baseBranch}`;
    return failure(`Lump "${lumpName}" baseBranch must be a concrete branch string for context-status, not ${got}.`);
  }

  const resolvedBase = await resolveInspectBaseBranch({
    lumpName,
    lumpConfig: jsConfig.data,
    localConfig: request.localConfig,
    localConfigFolderPath,
    discoveryBranchOpt: request.discoveryBranchOpt,
  });
  if (!resolvedBase.success) return resolvedBase;

  if (request.setToFinished) {
    const finished = await setContextToFinishedStatus({ projectRoot, contextName, lumpName, baseBranch: resolvedBase.data });
    if (!finished.success) return finished;
  }

  const updated = await updateContextStatusRecord({ projectRoot, lumpName, baseBranch: resolvedBase.data });
  if (!updated.success) return failure(`Failed to refresh context status: ${updated.data}`);
  return updated;
}

const handlerMaker: CommandHandlerMaker<Injections, Input, Output> = (injections) => async (input) => {
  const { projectRoot, localConfigFolderPath } = injections;
  const { lumpName, contextName } = input.arguments;

  const validationResult = await validateLumpcodeProjectRoot({ cwd: projectRoot });
  if (!validationResult.success) return commandFailure(validationResult.data);
  const configResult = await readProjectLocalConfig({ localConfigFolderPath });
  if (!configResult.success) return commandFailure(configResult.data);

  const request: ContextStatusRequest = {
    injections,
    localConfig: configResult.data,
    lumpName,
    contextName,
    setToFinished: input.options.setToFinished ?? false,
    discoveryBranchOpt: input.options.discoveryBranch?.trim() || undefined,
    json: !!input.options.json,
  };
  const record = configResult.data.mode === 'dedicated'
    ? await inspectDedicatedRecord(request)
    : await refreshSharedRecord(request);
  if (!record.success) return commandFailure(record.data);

  const item = record.data[contextName] ?? { status: 'toDo', contextName, branchName: '', commitMessage: '' };
  return success({ messages: [JSON.stringify(item, null, 2)], data: { item } });
};

export const command = {
  handlerMaker,
  name: 'context-status',
  description: 'Inspect or update the status of a single context within a lump',
  inputSchema,
} satisfies Command;
