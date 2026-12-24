# runGitCommand

## Problem / repeated pattern
Seven production utils each define the same private async git runner. It wraps `execFile('git', args, { cwd, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })` in a Promise and resolves `failure(\`git ${args...} failed: ${stderr.trim() || error.message}\`)` on error, or `success(String(stdout))` otherwise:

- `packages/apps/cli/src/utils/ensureDiscoveryWorktreeLatest/slotGit.ts:67`: exported `runGit` (12 lines), with 11 call sites in the file plus 1 in `ensureDiscoveryWorktreeLatest/main.ts:110` (imported from `./slotGit`)
- `packages/apps/cli/src/utils/pruneLocalBranches/main.ts:10`: `runGit` (7 lines, no `GIT_TERMINAL_PROMPT`)
- `packages/apps/cli/src/utils/readGroupConfigs/main.ts:13`: `git` (7 lines, no `GIT_TERMINAL_PROMPT`)
- `packages/apps/cli/src/utils/followupWorktree/main.ts:111`: `runGit` (7 lines)
- `packages/apps/cli/src/utils/executionWorktree/main.ts:32`: `runGit` (7 lines; message uses `args[0] args[1]` only)
- `packages/apps/cli/src/utils/cleanDiscoverySlots/main.ts:11`: `runGit` (7 lines, no `maxBuffer`)
- `packages/apps/cli/src/utils/orchestratorTick/branchReads.ts:50`: `git` (17 lines; also takes `timeoutMs` (with `killSignal: 'SIGKILL'`) and `signal`, and reports `git <cmd> timed out after <n> ms`)

`cli.dupes.json` reports these as its largest clone group (55 lines × 3, plus overlapping groups). They are one piece of logic: run git in a directory and turn a non-zero exit into a `Failure<string>` that carries stderr. The only differences are accidental: a missing env var or buffer size, or a shorter message prefix.

`refreshRemoteTrackingRefs` (`spawn` with stdin), `copyEnvFiles` (returns exit code and stderr), and `createFollowupInput/git.ts` (rejects) have different contracts and stay out of scope.

## Classification
util: every call site is production code.
Target file(s): `packages/apps/cli/src/utils/runGitCommand/{main.ts,index.ts,unit.test.ts}`, re-exported from `packages/apps/cli/src/utils/index.ts` (`export * from './runGitCommand';`, alphabetical).

## Fully typed definition
```typescript
import { execFile } from 'node:child_process';

import { type Failure, failure, type Success, success } from '@lumpcode/core';

const GIT_MAX_BUFFER = 16 * 1024 * 1024;

/**
 * Runs `git <args>` in `cwd` without a terminal prompt. Resolves stdout (untrimmed), or a
 * Failure carrying stderr; never rejects. `timeoutMs` SIGKILLs a hung git.
 */
export function runGitCommand(input: {
  cwd: string;
  args: string[];
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<Success<string> | Failure<string>> {
  const { cwd, args, timeoutMs, signal } = input;
  return new Promise((resolve) => {
    execFile(
      'git',
      args,
      {
        cwd,
        maxBuffer: GIT_MAX_BUFFER,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
        ...(timeoutMs !== undefined ? { timeout: timeoutMs, killSignal: 'SIGKILL' as const } : {}),
        ...(signal ? { signal } : {}),
      },
      (error, stdout, stderr) => {
        if (!error) return resolve(success(String(stdout)));
        const timedOut = timeoutMs !== undefined && (error as { killed?: boolean }).killed === true;
        resolve(failure(timedOut
          ? `git ${args[0]} timed out after ${timeoutMs} ms`
          : `git ${args.join(' ')} failed: ${String(stderr).trim() || error.message}`));
      },
    );
  });
}
```

## Before -> after example
```typescript
// Before (pruneLocalBranches/main.ts)
import { execFile } from 'node:child_process';

function runGit(cwd: string, args: string[]): Promise<Success<string> | Failure<string>> {
  return new Promise((resolve) => {
    execFile('git', args, { cwd, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      resolve(error ? failure(`git ${args.join(' ')} failed: ${String(stderr).trim() || error.message}`) : success(String(stdout)));
    });
  });
}
// ...
const removed = await runGit(projectRoot, ['branch', '-D', branch]);

// After
import { runGitCommand } from '../runGitCommand';
// ...
const removed = await runGitCommand({ cwd: projectRoot, args: ['branch', '-D', branch] });
```

```typescript
// Before (orchestratorTick/branchReads.ts)
const listed = await git(projectRoot, ['ls-remote', '--heads', 'origin'], timeoutMs, signal);
// After
const listed = await runGitCommand({ cwd: projectRoot, args: ['ls-remote', '--heads', 'origin'], timeoutMs, signal });
```

## Affected call sites
- `utils/ensureDiscoveryWorktreeLatest/slotGit.ts:67`: delete exported `runGit`, then rewrite its 11 call sites as `runGitCommand({ cwd, args })`. Drop the `execFile` import, and drop `success` if it is no longer used.
- `utils/ensureDiscoveryWorktreeLatest/main.ts:24,110`: drop `runGit` from the `./slotGit` import and call `runGitCommand` (from `../runGitCommand`)
- `utils/pruneLocalBranches/main.ts:10`: delete `runGit` and rewrite 2 calls
- `utils/readGroupConfigs/main.ts:13`: delete `git` and rewrite 3 calls
- `utils/followupWorktree/main.ts:111`: delete `runGit` and rewrite 6 calls
- `utils/executionWorktree/main.ts:32`: delete `runGit` and rewrite 5 calls. Messages now include every arg (`git worktree add -B … failed: …`).
- `utils/cleanDiscoverySlots/main.ts:11`: delete `runGit` and rewrite 5 calls
- `utils/orchestratorTick/branchReads.ts:50`: delete `git` and rewrite 4 calls. `lsRemoteHeads` passes `timeoutMs` and `signal` through, so the timeout message stays the same.

In each file, remove the `execFile` import and any `success`/`failure` imports that are no longer used.

## Estimated lines saved
About 64 lines of local runners plus about 7 `execFile` import lines are removed, so roughly 71 lines in all. The new `main.ts` (about 33) and `index.ts` (1) add about 34. Net ≈ **−37 lines**, and seven divergent copies become one, which also fixes the missing `GIT_TERMINAL_PROMPT=0` and `maxBuffer` in three of them.

## Non-goals
- Not migrating `refreshRemoteTrackingRefs` (spawn + stdin), `copyEnvFiles` (exit-code result), `createFollowupInput/git.ts` (rejecting runner), or the "undefined on error" one-offs (`legacyDaemonConfigWarning`, `runIndependentLumpExecution`, `orchestratorPlanner/branchDiscovery.ts:102`, `commands/lump-status` `committedLumpNames`). A follow-up may move these later.
- Not changing the sync `execGit` util.
- No changes outside `packages/apps/cli`.

## Acceptance criteria
- [ ] `utils/runGitCommand/{main.ts,index.ts}` exist and are exported from `utils/index.ts`
- [ ] All 7 local runners above are deleted and their call sites use `runGitCommand`. `slotGit.ts` no longer exports `runGit`
- [ ] No `execFile('git'` remains in the 7 listed files
- [ ] Meaningful net line reduction across call sites
- [ ] `utils/runGitCommand/unit.test.ts` runs against a real temp repo (under `os.tmpdir()`) and covers: success returns stdout; a failing command returns `Failure` whose message starts with `git <args> failed:` and includes stderr; `timeoutMs` returns a `timed out after` Failure; an aborted `signal` returns a Failure
- [ ] `npm run build -w=@lumpcode/cli && npm run test -w=@lumpcode/cli` pass; only packages/apps/cli touched
