import type { SessionId } from "./SessionId";
import { StepVariables } from "./StepVariables";
import { Context } from "./Context";
import { ContextRunState } from "./ContextRunState";
import { LumpVariables } from "./LumpVariables";
import { MaybePromise } from "./MaybePromise";

export type CommandDescriptor = {
    executable: string;
    args: string[];
    env?: Record<string, string>;
};

export type CommandFn<
    V extends LumpVariables = LumpVariables,
    SV extends StepVariables = StepVariables,
> = ((params: {
    context: Context;
    prompt: string;
    contextRunState: ContextRunState;
    lumpVariables: V;
    stepVariables?: SV;
    projectRoot: string;
    workspacePath: string;
    /** The prompt's agent session. */
    sessionId?: SessionId;
}) => MaybePromise<CommandDescriptor | null | undefined | void>) & {
    commandName?: string;
};
