import { execFile } from 'node:child_process';

import type { BranchName, CreateGitInput, Git } from '../../types';
import { isBranchName } from '../../utils';

/** Throws unless the trimmed commit message is non-empty. */
export function assertGitCommitMessage(message: string): void {
  if (message.trim().length === 0) throw new Error('git.commit requires a non-empty message');
}

/** Throws unless `to` is a valid branch name. */
export function assertGitPushBranch(to: string): asserts to is BranchName {
  if (!isBranchName(to)) throw new Error(`git.push: invalid branch name ${JSON.stringify(to)}`);
}

/** The `workflow` role's push target: `to` is required, valid, and never the run's own work branch. */
export function resolveWorkflowPushTarget(input: { to: string | undefined; workBranch: string | undefined }): BranchName {
  const { to, workBranch } = input;
  if (to === undefined) throw new Error('git.push requires "to" in a workflow');
  assertGitPushBranch(to);
  if (to === workBranch) throw new Error(`git.push cannot push the run's own work branch "${workBranch}"`);
  return to;
}

/** `git fetch` arguments refreshing `refs/remotes/origin/*` (only `refs` when given). */
export function gitFetchArgs(refs: string[] | undefined): string[] {
  const refspecs = (refs ?? []).map((ref) => `+refs/heads/${ref}:refs/remotes/origin/${ref}`);
  return ['fetch', '--prune', '--no-write-fetch-head', 'origin', ...refspecs];
}

/** `git push` arguments sending `HEAD` to `origin/<to>`. */
export function gitPushArgs(input: { to: BranchName; force?: boolean }): string[] {
  return ['push', ...(input.force === true ? ['--force'] : []), 'origin', `HEAD:refs/heads/${input.to}`];
}

function runGit(input: { cwd: string; args: string[]; timeoutMs?: number }): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      input.args,
      {
        cwd: input.cwd,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
        ...(input.timeoutMs !== undefined ? { timeout: input.timeoutMs } : {}),
      },
      (error, _stdout, stderr) => {
        if (!error) return resolve({ code: 0, stderr: String(stderr) });
        if (typeof error.code === 'number') return resolve({ code: error.code, stderr: String(stderr) });
        reject(new Error(`git ${input.args[0]} failed: ${error.message}`));
      },
    );
  });
}

export async function runGitOrThrow(input: { cwd: string; args: string[]; timeoutMs?: number }): Promise<void> {
  const { code, stderr } = await runGit(input);
  if (code !== 0) throw new Error(`git ${input.args.join(' ')} failed (exit ${code}): ${stderr.trim()}`);
}

/** `git add -A`, then `git commit` when the staged diff is non-empty. */
export async function addAllAndCommit(input: { cwd: string; message: string }): Promise<{ committed: boolean }> {
  await runGitOrThrow({ cwd: input.cwd, args: ['add', '-A'] });
  const diff = await runGit({ cwd: input.cwd, args: ['diff', '--cached', '--quiet'] });
  if (diff.code === 0) return { committed: false };
  if (diff.code !== 1) throw new Error(`git diff --cached failed (exit ${diff.code}): ${diff.stderr.trim()}`);
  await runGitOrThrow({ cwd: input.cwd, args: ['commit', '-q', '-m', input.message] });
  return { committed: true };
}

/** Core's `WorkflowInput.git` when the host passes no `createGit`: no lock, same validation and shapes. */
export function createUnlockedGit(input: CreateGitInput): Git<never> {
  const cwd = input.workspacePath;
  return {
    fetch: async (refs) => {
      if (refs?.length === 0) return;
      await runGitOrThrow({ cwd, args: gitFetchArgs(refs) });
    },
    commit: async ({ message }) => {
      assertGitCommitMessage(message);
      return addAllAndCommit({ cwd, message });
    },
    push: async (pushInput) => {
      const to = resolveWorkflowPushTarget({ to: pushInput?.to, workBranch: input.workBranch });
      await runGitOrThrow({ cwd, args: gitPushArgs({ to, force: pushInput?.force }) });
    },
  };
}
