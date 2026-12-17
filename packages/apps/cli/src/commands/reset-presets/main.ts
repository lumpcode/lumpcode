import * as z from 'zod';

import { success } from '@lumpcode/core';

import { Command, CommandHandlerMaker } from '../../types';
import { baseCommandOptionsSchema } from '../../schemas/baseCommandOptions';
import { commandFailure } from '../../utils/commandFailure';
import { CLI_VERSION } from '../../utils/cliVersion';
import { ensurePresetCommandsInstalled, resolveInstalledPresetsDir } from '../../utils/ensurePresetCommandsInstalled';

const inputSchema = z.object({
    options: baseCommandOptionsSchema,
    arguments: z.object({}),
});

export type Input = z.infer<typeof inputSchema>;

export type Output = {
    messages: string[];
};

export interface Injections {
    globalConfigFolderPath: string;
}

const handlerMaker: CommandHandlerMaker<Injections, Input, Output> = (injections) => async () => {
    const result = await ensurePresetCommandsInstalled({
        globalConfigFolderPath: injections.globalConfigFolderPath,
        overwrite: true,
    });

    if (!result.success) {
        return commandFailure(result.data);
    }

    const presetsDir = resolveInstalledPresetsDir({ globalConfigFolderPath: injections.globalConfigFolderPath, version: CLI_VERSION });
    return success({
        messages: [`Reinstalled shipped preset command modules into ${presetsDir}.`],
    });
};

export const command = {
    handlerMaker,
    name: 'reset-presets',
    description: 'Reinstall shipped preset command modules into ~/.lumpcode/commands/presets/<version>/.',
    inputSchema,
} satisfies Command;
