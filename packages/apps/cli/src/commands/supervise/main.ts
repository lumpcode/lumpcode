import * as z from 'zod';

import { failure } from '@lumpcode/core';

import { Command, CommandHandlerMaker } from '../../types';
import { baseCommandOptionsSchema } from '../../schemas/baseCommandOptions';

const inputSchema = z.object({
    options: baseCommandOptionsSchema.extend({
        foreground: z.boolean().optional().describe('Removed: the worker\'s supervisor replaced supervise'),
        projectRoot: z.string().optional().describe('Removed: the worker\'s supervisor replaced supervise'),
    }),
    arguments: z.object({}),
});

export type Input = z.infer<typeof inputSchema>;

export type Output = { messages: string[] };

export interface Injections {
    projectRoot: string;
    localConfigFolderPath: string;
    globalConfigFolderPath: string;
}

/** Kept until `worker-commands` deletes it: `start` launches the worker's supervisor now. */
const handlerMaker: CommandHandlerMaker<Injections, Input, Output> = () => async () =>
    failure({ messages: ['The worker\'s supervisor replaced `supervise`: run `lumpcode start`.'] });

export const command = {
    handlerMaker,
    name: 'supervise',
    description: 'Removed: the worker\'s supervisor replaced it. Run `lumpcode start`.',
    inputSchema,
} satisfies Command;
