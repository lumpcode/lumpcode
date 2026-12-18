import { Context } from "./Context";
import { Failure } from "./Failure";
import { GitAndWorkspaceFnsInput } from "./GitAndWorkspaceFnsInput";
import { Maybe } from "./Maybe";
import { MaybePromise } from "./MaybePromise";
import { Success } from "./Success";

/**
 * Called after a context returned `push: false`, where its commit would run,
 * to bring the workspace back to `HEAD` before the next context.
 * Return `success(string)` for core to `execAsync`,
 * `success(null|undefined)` when done / intentional skip,
 * or `failure(msg)` to stop the branch (reason `gitDiscardFailed`, no push).
 * `headBeforeContext` is the workspace `HEAD` before the context's workflow ran
 * (undefined when core could not read it): reset to it, not to `HEAD`, so a commit
 * the workflow made itself is discarded too.
 */
export type GitDiscardFn = (
    input: Omit<GitAndWorkspaceFnsInput, 'contextList'> & {
        context: Context;
        headBeforeContext?: string;
    },
) => MaybePromise<Success<Maybe<string>> | Failure<string>>;
