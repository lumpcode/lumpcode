import { Context } from "./Context";
import { LumpVariables } from "./LumpVariables";
import { MaybePromise } from "./MaybePromise";

export type BranchFn<V extends LumpVariables = LumpVariables> = (params: {
    contextList: Context[];
    lumpVariables: V;
}) => MaybePromise<string>;
