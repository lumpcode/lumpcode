import * as z from 'zod';

import { failure, success } from '@lumpcode/core';

import { Command, CommandHandlerMaker } from '../../types';
import { baseCommandOptionsSchema } from '../../schemas/baseCommandOptions';
import type { ContextStatusRecordItem } from '../../types/ContextStatusRecord';
import { commandFailure } from '../../utils/commandFailure';
import { getJsConfigFromLumpName } from '../../utils/getJsConfigFromLumpName';
import { readProjectLocalConfig } from '../../utils/readProjectLocalConfig';
import { resolveInspectBaseBranch } from '../../utils/resolveInspectBaseBranch';
import { setContextToFinishedStatus } from '../../utils/setContextToFinishedStatus';
import { updateContextStatusRecord } from '../../utils/updateContextStatusRecord';
import { validateCurrentLumpProjectRoot } from '../../utils/validateCurrentLumpProjectRoot';
import { contextStatusRecordPath } from '../../utils/contextStatusRecordPath';
import { createCliLogger } from '../../utils/createCliLogger';
import { resolvePrimaryBranch } from '../../utils/resolvePrimaryBranches';
import { refreshRemoteTrackingRefs } from '../../utils/refreshRemoteTrackingRefs';
import { inspectLumpOnDiscoveryBranch, type BranchInspectionRunner } from '../../utils/spawnBranchDiscovery';
import { writeJsonFile } from '../../utils/writeJsonFile';
import { globalConfigFolderPath as defaultGlobalConfigFolderPath } from '../../constants';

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

function itemFromRecord(record: Record<string, ContextStatusRecordItem>, contextName: string): ContextStatusRecordItem {
    return record[contextName] || {
        status: 'toDo',
        contextName,
        branchName: '',
        commitMessage: '',
    };
}


const handlerMaker: CommandHandlerMaker<Injections, Input, Output> = (injections) => async (input) => {
    const { projectRoot, localConfigFolderPath } = injections;
    const { lumpName, contextName } = input.arguments;
    const setToFinished = input.options.setToFinished ?? false;
    const discoveryBranchOpt = input.options.discoveryBranch?.trim() || undefined;

    const validationResult = await validateCurrentLumpProjectRoot({ cwd: projectRoot });
    if (!validationResult.success) return commandFailure(validationResult.data);

    const configResult = await readProjectLocalConfig({ localConfigFolderPath });
    if (!configResult.success) return commandFailure(configResult.data);
    if (configResult.data.mode === 'dedicated') {
        // Dedicated mode: status (and --setToFinished) in the branch discovery child, on a
        // discovery worktree slot at the lump's discovery branch (decision 7).
        let primaryBranch: string;
        try {
            primaryBranch = resolvePrimaryBranch(configResult.data);
        } catch (error) {
            return commandFailure(error instanceof Error ? error.message : String(error));
        }
        const globalConfigFolderPath = injections.globalConfigFolderPath ?? defaultGlobalConfigFolderPath;
        const logger = createCliLogger({ json: !!input.options.json });
        // Like lump-status: the child reads project.json and statuses from the tracking refs.
        const refreshed = await refreshRemoteTrackingRefs({
            projectRoot,
            gitLock: { globalConfigFolderPath, gitCwd: projectRoot, lumpName: 'context-status', lockMode: 'wait', logger },
        });
        if (!refreshed.success) return commandFailure(`Cannot read the remote state: ${refreshed.data}`);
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
        if (!inspected.success) return commandFailure(inspected.data);
        const record = inspected.data.record ?? {};
        const written = await writeJsonFile({ filePath: contextStatusRecordPath({ projectRoot, lumpName }), data: record, pretty: 2 });
        if (!written.success) return commandFailure(`Failed to update context status record file: ${written.data}`);
        const item = itemFromRecord(record, contextName);
        return success({ messages: [JSON.stringify(item, null, 2)], data: { item } });
    }

    const jsConfResult = await getJsConfigFromLumpName({ lumpName, localConfigFolderPath });
    if (!jsConfResult.success) return commandFailure(jsConfResult.data);
    const jsConfig = jsConfResult.data;
    const baseBranchRaw = jsConfig.baseBranch;
    if (baseBranchRaw !== undefined && (typeof baseBranchRaw !== 'string' || !baseBranchRaw.trim())) {
        return failure({
            messages: [
                `Lump "${lumpName}" baseBranch must be a concrete branch string for context-status.`,
            ],
        });
    }

    const localConfigResult = configResult;

    const baseResult = await resolveInspectBaseBranch({
        lumpName,
        lumpConfig: jsConfig,
        localConfig: localConfigResult.data,
        localConfigFolderPath,
        discoveryBranchOpt,
    });
    if (!baseResult.success) return commandFailure(baseResult.data);
    const baseBranch = baseResult.data;

    if (setToFinished) {
        const finishResult = await setContextToFinishedStatus({
            projectRoot,
            contextName,
            lumpName,
            baseBranch,
        });
        if (!finishResult.success) return commandFailure(finishResult.data);
    }

    const updateResult = await updateContextStatusRecord({
        projectRoot,
        lumpName,
        baseBranch,
    });
    if (!updateResult.success) {
        const err = updateResult.data;
        const message =
            typeof err === 'string' ? err : 'message' in err ? String(err.message) : JSON.stringify(err);
        return failure({
            messages: [`Failed to refresh context status: ${message}`],
        });
    }

    const record = updateResult.data;
    const recordItem = itemFromRecord(record, contextName);

    const jsonLine = JSON.stringify(recordItem, null, 2);
    const messages = [jsonLine];

    return success({
        messages,
        data: { item: recordItem },
    });
};

export const command = {
    handlerMaker,
    name: 'context-status',
    description: 'Inspect or update the status of a single context within a lump',
    inputSchema,
} satisfies Command;
