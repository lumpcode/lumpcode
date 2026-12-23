import type { Failure } from './Failure';
import type { GitAndWorkspaceFnsInput } from './GitAndWorkspaceFnsInput';
import type { Maybe } from './Maybe';
import type { MaybePromise } from './MaybePromise';
import type { Success } from './Success';

/**
 * Once-per-branch push. Return `success(string)` for core to `execAsync`,
 * `success(null|undefined)` when work is already done / intentional skip,
 * or `failure(msg)` (fails the run with `gitPushFailed`).
 */
export type GitPushFn = (
  input: GitAndWorkspaceFnsInput,
) => MaybePromise<Success<Maybe<string>> | Failure<string>>;
