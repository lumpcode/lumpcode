import type {
    CodeBasePath,
    ContextList,
    LumpTrigger,
    LumpVariables,
    MaybePromise,
} from '@lumpcode/core';

export type GetContextListFnOutput = MaybePromise<ContextList>;

/**
 * Author-facing CLI context list fn. Requires concrete `discoveryBranch`.
 * The CLI turns it into a `contexts` function (`codeBasePaths` from `files()`).
 */
export type GetContextListFnInput<V extends LumpVariables = LumpVariables> = {
    codeBasePaths: CodeBasePath[];
    lumpVariables: V;
    discoveryBranch: string;
    /** What asked for the work: a group's cron or `lumpcode run`. */
    trigger: LumpTrigger;
};

export type GetContextListFn<V extends LumpVariables = LumpVariables> = (
    params: GetContextListFnInput<V>,
) => GetContextListFnOutput;
