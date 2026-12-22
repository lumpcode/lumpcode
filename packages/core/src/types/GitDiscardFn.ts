import type { Context } from './Context';
import type { Failure } from './Failure';
import type { GitAndWorkspaceFnsInput } from './GitAndWorkspaceFnsInput';
import type { Maybe } from './Maybe';
import type { MaybePromise } from './MaybePromise';
import type { Success } from './Success';
import type { CommitSha } from './Tagged';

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
    headBeforeContext?: CommitSha;
  },
) => MaybePromise<Success<Maybe<string>> | Failure<string>>;
