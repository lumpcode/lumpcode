import type * as z from 'zod';

import type { CommandHandlerMaker } from './CommandHandlerMaker';
import type { CommandOutput } from './CommandOutput';

export type Command<
  INJ extends object = any,
  I extends object = any,
  O extends CommandOutput = CommandOutput,
  E extends CommandOutput = CommandOutput,
> = {
  name: string;
  description: string;
  inputSchema: z.ZodObject<any>;
  handlerMaker: CommandHandlerMaker<INJ, I, O, E>;
  defaultInjections?: INJ;
};
