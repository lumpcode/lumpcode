import type { Context, Failure, Logger, LumpTrigger, LumpVariables, Success } from '../../types';

/**
 * The one sourcing path: builds the `ContextsInput` (`files()` lazy and cached), takes the list
 * or awaits the function, and returns `validateContexts`' result.
 * Stub from the contexts testImpl stage: the impl stage writes it and types `contexts` as
 * `Contexts<CV, LV>` (`types/Contexts.ts`).
 */
export async function sourceContexts(_input: {
    contexts: unknown;
    projectRoot: string;
    discoveryBranch: string;
    lumpVariables: LumpVariables;
    trigger: LumpTrigger;
    logger?: Logger;
}): Promise<Success<Context[]> | Failure<string>> {
    throw new Error('sourceContexts: not implemented');
}
