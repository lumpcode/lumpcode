import type { Context } from './Context';
import type { Failure } from './Failure';
import type { GitAndWorkspaceFnsInput } from './GitAndWorkspaceFnsInput';
import type { Maybe } from './Maybe';
import type { MaybePromise } from './MaybePromise';
import type { Success } from './Success';

/**
 * Per-context add+commit. Return `success(string)` for core to `execAsync`,
 * `success(null|undefined)` when work is already done / intentional skip,
 * or `failure(msg)` to hard-fail the run.
 */
export type GitAddCommitFn = (
  input: Omit<GitAndWorkspaceFnsInput, 'contextList'> & {
    context: Context;
    commitMessage: string;
  },
) => MaybePromise<Success<Maybe<string>> | Failure<string>>;
