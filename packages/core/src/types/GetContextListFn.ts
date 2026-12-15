import { CodeBasePath } from "./CodeBasePath";
import { ContextList } from "./ContextList";
import { LumpVariables } from "./LumpVariables";
import { MaybePromise } from "./MaybePromise";

/** What asked for the work: a group's cron or `lumpcode run`. */
export type LumpTrigger = 'cron' | 'run';

export interface GetContextListFnInput<V extends LumpVariables = LumpVariables> {
    codeBasePaths: CodeBasePath[];
    lumpVariables: V;
    trigger: LumpTrigger;
}

export type GetContextListFnOutput = MaybePromise<ContextList>;

export type GetContextListFn<V extends LumpVariables = LumpVariables> = (
    params: GetContextListFnInput<V>,
) => GetContextListFnOutput;
