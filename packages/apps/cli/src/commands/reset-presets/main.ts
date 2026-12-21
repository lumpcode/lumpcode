import { success } from '@lumpcode/core';
import * as z from 'zod';

import { baseCommandOptionsSchema } from '../../schemas/baseCommandOptions';
import type { Command, CommandHandlerMaker } from '../../types';
import { CLI_VERSION } from '../../utils/cliVersion';
import { commandFailure } from '../../utils/commandFailure';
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
