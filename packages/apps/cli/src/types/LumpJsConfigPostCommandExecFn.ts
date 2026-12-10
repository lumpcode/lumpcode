import type {
    LumpVariables,
    MaybePromise,
    PostCommandExecFn,
    StepVariables,
} from "@lumpcode/core";
import type { LumpJsConfigStep } from "./LumpJsConfigStep";

export type LumpJsConfigPostCommandExecFn<
    V extends LumpVariables = LumpVariables,
    SV extends StepVariables = StepVariables,
> = (
    input: Parameters<PostCommandExecFn<V, SV>>[0],
) => MaybePromise<LumpJsConfigStep<V, SV> | LumpJsConfigStep<V, SV>[] | null | undefined | void>;
