# runUnderGitLock

## Problem / repeated pattern
`withGitCommonDirLock<T>({ lock, fn })` returns `Success<T> | Failure<GitCommonDirBusyError | string>`. When `fn` itself returns `Success<U> | Failure<string>` (the usual case), every caller gets a nested result and flattens it the same way: it turns a lock failure into `failure(typeof data === 'string' ? data : data.message)` and otherwise returns the inner result.

Inline copies:
- `packages/apps/cli/src/utils/makeGatedGitFns/main.ts:36`, `:64`, `:86`: three identical 5-line `if (!locked.success) { return failure(typeof … ) }` + `return locked.data;` blocks (`gitAddCommitFn`, `gitDiscardFn`, `gitPushFn`).
- `packages/apps/cli/src/utils/pruneLocalBranches/main.ts:31` / `:55`: `if (!locked.success) return failure(typeof …); return locked.data;`.
- `packages/apps/cli/src/utils/cleanDiscoverySlots/main.ts:48` / `:73-74`: two branches (lock failure vs inner failure) that both push `slot ${index}: <message>`.
- `packages/apps/cli/src/utils/ensureDiscoveryWorktreeLatest/slotGit.ts:175` / `:203-204`: two branches that both throw `new MoveFailure('reset', <message>)`.

Private helpers that each re-implement the unwrap:
- `packages/apps/cli/src/utils/executionWorktree/main.ts:127` `lockFailure()`, used at `:159` and `:211` (after `withGitCommonDirLock` at `:143`, `:185`).
- `packages/apps/cli/src/utils/refreshRemoteTrackingRefs/main.ts:115` `lockFailureMessage()`, used at `:227` and `:259` (after `withGitCommonDirLock` at `:201`, `:241`).
- `packages/apps/cli/src/utils/followupWorktree/main.ts:126-130` `underGitLock(gitLock, projectRoot, fn)`: the same idea already written as a helper, used at `:166`, `:188`, `:233`.

All of them do the same thing: hold the git common-dir lock around a body that returns a string-failure result, and report "could not get the lock" as a plain `Failure<string>`.

## Classification
util — every call site is production code under `src/utils/`.
Target file(s): `packages/apps/cli/src/utils/runUnderGitLock/{main.ts,index.ts,unit.test.ts}`, re-exported from `packages/apps/cli/src/utils/index.ts` (`export * from './runUnderGitLock';`).

## Fully typed definition
```typescript
import { type Failure, failure, type Success } from '@lumpcode/core';

import { type GitCommonDirLockContext, withGitCommonDirLock } from '../gitCommonDirLock';

/**
 * Holds the git common-dir lock around `fn`, always releasing it. A lock that cannot be taken
 * (busy in `fail` mode, wait timeout, unresolvable common dir) becomes a `Failure` with its message.
 */
export async function runUnderGitLock<T>(input: {
  lock: GitCommonDirLockContext;
  fn: () => Promise<Success<T> | Failure<string>>;
}): Promise<Success<T> | Failure<string>> {
  const locked = await withGitCommonDirLock(input);
  if (!locked.success) return failure(typeof locked.data === 'string' ? locked.data : locked.data.message);
  return locked.data;
}
```
Callers keep building `lock` themselves (`{ ...gitLock, gitCwd: <path> }` or a ready context), exactly as they pass it to `withGitCommonDirLock` today. `withGitCommonDirLock` stays as is for callers whose body does not return a string-failure result.

## Before -> after example
```typescript
// Before (makeGatedGitFns/main.ts, gitPushFn)
const locked = await withGitCommonDirLock({
  lock: { ...gitLock, gitCwd: fnInput.workspacePath },
  fn: async (): Promise<Success<undefined> | Failure<string>> => {
    const pushResult = await execAsync(pushCmd, { cwd: fnInput.workspacePath });
    if (!pushResult.success) {
      return failure(pushResult.data.message);
    }
    return success(undefined);
  },
});
if (!locked.success) {
  return failure(
    typeof locked.data === 'string' ? locked.data : locked.data.message,
  );
}
return locked.data;

// After
return runUnderGitLock({
  lock: { ...gitLock, gitCwd: fnInput.workspacePath },
  fn: async (): Promise<Success<undefined> | Failure<string>> => {
    const pushResult = await execAsync(pushCmd, { cwd: fnInput.workspacePath });
    if (!pushResult.success) {
      return failure(pushResult.data.message);
    }
    return success(undefined);
  },
});
```

## Affected call sites
- `utils/makeGatedGitFns/main.ts:36`, `:64`, `:86`: `const locked = await withGitCommonDirLock(…)` + 6-line unwrap → `return runUnderGitLock(…)`.
- `utils/executionWorktree/main.ts:143` → `const added = await runUnderGitLock(…); return added.success ? success(undefined) : added;`. `:185` → `return runUnderGitLock(…)`. Delete `lockFailure` (`:127-129`).
- `utils/followupWorktree/main.ts:126-130`: delete `underGitLock`; its callers at `:166`, `:188`, `:233` call `runUnderGitLock({ lock: { ...gitLock, gitCwd: projectRoot }, fn })`.
- `utils/pruneLocalBranches/main.ts:31` / `:55-56` → `return runUnderGitLock(…)`.
- `utils/refreshRemoteTrackingRefs/main.ts:201` / `:227` → `return await runUnderGitLock(…)` (keep `await`: it sits inside a `try/finally` that reads `committed`). `:241` / `:259` → `return runUnderGitLock(…)`. Delete `lockFailureMessage` (`:115-117`).
- `utils/cleanDiscoverySlots/main.ts:48` / `:73-74` → `if (!done.success) errors.push(\`slot ${index}: ${done.data}\`);` (one branch instead of two).
- `utils/ensureDiscoveryWorktreeLatest/slotGit.ts:175` / `:203-204` → `if (!moved.success) throw new MoveFailure('reset', moved.data);` (one throw instead of two), then read `moved.data.takenBy`.
- Drop `withGitCommonDirLock` / `failure` imports that become unused in those files.

## Estimated lines saved
About 38 lines removed across call sites: makeGatedGitFns 18, followupWorktree 6, executionWorktree 6, refreshRemoteTrackingRefs 4, pruneLocalBranches 2, cleanDiscoverySlots 1, slotGit 1. Minus about 14 new non-test lines (`main.ts` + `index.ts` + barrel line): **net ≈ 24 lines**, plus 3 private helpers and 5 inline copies of the same unwrap removed.

## Non-goals
- Changing `withGitCommonDirLock`, `acquireGitCommonDirLock`, or the lock semantics (modes, wait timeout, logging).
- Call sites whose body does not return `Success<T> | Failure<string>`: `createCliGit/main.ts:53` (`underLock` throws, generic `T`), `makeLumpWorkspaceFns/main.ts:95` (throws, body returns an `execAsync` result), `setContextToFinishedStatus/main.ts:59` (adds a `git lock:` prefix around an `execAsync` result). Leave them on `withGitCommonDirLock`.
- Changing any error message text that reaches operators, beyond the unwrap now being shared (a lock failure still surfaces as its message).
- Anything outside `packages/apps/cli`.

## Acceptance criteria
- [ ] `packages/apps/cli/src/utils/runUnderGitLock/{main.ts,index.ts}` exist and `utils/index.ts` re-exports it
- [ ] All listed call sites refactored; `lockFailure`, `lockFailureMessage`, `underGitLock` deleted; no `typeof … === 'string' ? … : ….message` unwrap of a `withGitCommonDirLock` result left in those files
- [ ] Meaningful net line reduction across call sites
- [ ] `utils/runUnderGitLock/unit.test.ts` against a real git repo in `os.tmpdir()` (`createTempTestDirs` / `initLocalGitRepo`): the body's `Success` comes back flat; the body's `Failure<string>` comes back unchanged; with the lock already held and `lockMode: 'fail'`, the result is a `Failure<string>` and the body never runs; the lock is released after the body resolves (a second call can take it)
- [ ] `npm run build -w=@lumpcode/cli && npm run test -w=@lumpcode/cli` pass; only packages/apps/cli touched
