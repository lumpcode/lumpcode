import type { CodeBasePath, Context, LumpTrigger, LumpVariables, Maybe, MaybePromise } from '@lumpcode/core';

/** The input a `contexts` function gets. The impl stage replaces it with core's `ContextsInput<LV>`. */
type ContextsInputStub<LV extends LumpVariables = LumpVariables> = {
    projectRoot: string;
    discoveryBranch: string;
    lumpVariables: LV;
    trigger: LumpTrigger;
    files(): Promise<CodeBasePath[]>;
};

/**
 * Kit helper: a `contexts` function from a path template (`{ FILE: 'src/{NAME}.ts' }`), the code
 * of `makeGetContextListFnFromTemplate`. `options(context)` sets each context's options.
 * Stub from the contexts testImpl stage: the impl stage moves the code here and types it with `ContextsFn`.
 */
export function fromPathTemplate<T extends Record<string, string>>(
    _template: T,
    _input?: { options?: (context: Omit<Context, 'options'>) => MaybePromise<Maybe<Context['options']>> },
): (input: ContextsInputStub) => Promise<Context[]> {
    throw new Error('fromPathTemplate: not implemented');
}
