import type { Context } from './Context';
import type { JsonObject } from './Json';
import type { LumpVariables } from './LumpVariables';
import type { MaybePromise } from './MaybePromise';
import type { SessionId } from './SessionId';

export type CommandDescriptor = {
    executable: string;
    args: string[];
    env?: Record<string, string>;
};

/** What an agent adapter's `command` gets for one prompt call. */
export interface AgentCommandInput<Options extends JsonObject = JsonObject> {
    prompt: string;
    /** The prompt's agent session. Always given. */
    sessionId: SessionId;
    /** Layered: the call, then the session, then the host's lump level. */
    model?: string;
    /** Layered like model. */
    extraArgs?: string[];
    /** Layered per top-level key. `{}` when none is set. */
    options: Partial<Options>;
    context: Context;
    lumpVariables: LumpVariables;
    projectRoot: string;
    workspacePath: string;
}

/** An agent adapter's `command`: builds the process for one prompt, or null to skip it. */
export type AgentCommandFn<Options extends JsonObject = JsonObject> = ((
    input: AgentCommandInput<Options>,
) => MaybePromise<CommandDescriptor | null | undefined | void>) & {
    commandName?: string;
};
