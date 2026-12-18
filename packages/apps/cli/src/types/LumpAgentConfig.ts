import type { AgentCommandModule } from './AgentCommandModule';
import type { AgentOptionsOf } from './AgentOptionsOf';
import type { CommandTag } from './CommandTag';

/** What `agent.command` takes: a tag (preset or `.lumpcode/commands/<name>`) or an imported module. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type LumpAgentCommand = CommandTag | AgentCommandModule<any>;

/** `agent.options` for a command: `Partial<AgentOptionsOf<C>>`. */
export type LumpAgentOptions<C> = Partial<AgentOptionsOf<C>>;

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
