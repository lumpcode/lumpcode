import * as z from 'zod';

import { success } from '@lumpcode/core';

import { Command, CommandHandlerMaker } from '../../types';
import { baseCommandOptionsSchema } from '../../schemas/baseCommandOptions';
import {
    commandFailure,
    createCliLogger,
    deleteSessionsOutOfProcess,
    describeSessionRecord,
    getProjectName,
    openSessionRegistry,
    type SessionRecord,
} from '../../utils';
import { validateCurrentLumpProjectRoot } from '../../utils/validateCurrentLumpProjectRoot';

const inputSchema = z.object({
    options: baseCommandOptionsSchema.extend({
        lump: z.string().describe('The lump whose sessions to delete'),
        context: z.string().optional().describe('Only the sessions of this context'),
        name: z.string().optional().describe('Only the sessions with this name'),
    }),
    arguments: z.object({}),
});

export type Input = z.infer<typeof inputSchema>;

export type Output = {
    messages: string[];
    data?: { deleted: SessionRecord[]; leftData: SessionRecord[] };
};

export interface Injections {
    projectRoot: string;
    localConfigFolderPath: string;
    globalConfigFolderPath: string;
}

/**
 * Takes every record matching the filters out of the registry, then deletes their agents' data
 * inline with the deletion child's body (D13): in dedicated mode a project command is loaded from a
 * discovery worktree slot at the latest `origin/<record.discoveryBranch>`, in shared mode from the
 * current checkout. A session a live process holds is
 * deleted too: that process records a new one on its next prompt.
 */
const handlerMaker: CommandHandlerMaker<Injections, Input, Output> = (injections) => async (input) => {
    const { projectRoot, localConfigFolderPath, globalConfigFolderPath } = injections;
    const validationResult = await validateCurrentLumpProjectRoot({ cwd: projectRoot });
    if (!validationResult.success) return commandFailure(validationResult.data);
    const nameResult = await getProjectName({ localConfigFolderPath, projectRoot });
    if (!nameResult.success) return commandFailure(nameResult.data);
    const projectName = nameResult.data;

    const { lump, context, name } = input.options;
    const logger = createCliLogger({ verbose: !!input.options.verbose, json: !!input.options.json });
    const registry = openSessionRegistry({ globalConfigFolderPath, projectName, logger });
    const taken = await registry.take((record) =>
        record.lump === lump && (context === undefined || record.context === context) && (name === undefined || record.name === name));
    if (taken.length === 0) return success({ messages: ['No session matches.'], data: { deleted: [], leftData: [] } });

    const result = await deleteSessionsOutOfProcess({ records: taken, projectRoot, globalConfigFolderPath, projectName, logger });
    return success({
        messages: [`Deleted ${taken.length} session(s):`, ...taken.map(describeSessionRecord)],
        data: result,
    });
};

export const command = {
    handlerMaker,
    name: 'session-delete',
    description:
        'Delete the agent sessions of a lump (the record and the agent\'s data), narrowed by --context and --name. A session a running process holds is deleted too; that process starts a new one on its next prompt.',
    inputSchema,
} satisfies Command;
