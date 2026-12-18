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
 * Kit helper: a `contexts` function that walks `input.files()` in order and keeps what `match`
 * returns. Same name: variables and options merge shallowly, the later match wins, the first
 * match fixes the order.
 * Stub from the contexts testImpl stage: the impl stage writes it and types it with `ContextsFn`.
 */
export function matchFiles<LV extends LumpVariables = LumpVariables>(
    _match: (file: CodeBasePath, input: ContextsInputStub<LV>) => MaybePromise<Maybe<Context>>,
): (input: ContextsInputStub<LV>) => Promise<Context[]> {
    throw new Error('matchFiles: not implemented');
}
