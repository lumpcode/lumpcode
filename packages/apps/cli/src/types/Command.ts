import type * as z from 'zod';

import type { CommandHandlerMaker } from './CommandHandlerMaker';
import type { CommandOutput } from './CommandOutput';

export type Command<
  // Existential defaults for `satisfies Command` (INJ is invariant across handlerMaker & defaultInjections).
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  INJ extends object = any,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  I extends object = any,
  O extends CommandOutput = CommandOutput,
  E extends CommandOutput = CommandOutput,
> = {
  name: string;
  description: string;
  inputSchema: z.ZodObject<z.ZodRawShape>;
  handlerMaker: CommandHandlerMaker<INJ, I, O, E>;
  defaultInjections?: INJ;
};
