import type { JsonObject } from '@lumpcode/core';

import type { AgentCommandModule } from './AgentCommandModule';
import type { CommandTag } from './CommandTag';
import type { PresetOptionsByTag } from './PresetOptions';

/** What `agent.command` takes: a tag (preset or `.lumpcode/commands/<name>`) or an imported module. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type LumpAgentCommand = CommandTag | AgentCommandModule<any>;

/** `agent.options` for a command: `Partial<O>` for a module, the preset's options for a built-in tag, else `JsonObject`. */
export type LumpAgentOptions<C> =
    [C] extends [AgentCommandModule<infer O>] ? Partial<O>
        : [C] extends [keyof PresetOptionsByTag] ? PresetOptionsByTag[C]
            : JsonObject;

/**
 * The lump's agent: the default command of `agent.prompt()` / `agent.session()` and the lump level
 * of the call settings (call over session over this). Project / local `command` fills in `command`.
 */
export type LumpAgentConfig<C extends LumpAgentCommand = LumpAgentCommand> = {
    command?: C;
    model?: string;
    extraArgs?: string[];
    options?: LumpAgentOptions<C>;
};
