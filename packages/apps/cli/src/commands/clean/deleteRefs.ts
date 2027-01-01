import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { execAsync, type ExecAsyncFailure, shellSingleQuote } from '@lumpcode/core';

import { executionWorktreePath } from '../../utils/executionWorktree';
import { shellBestEffort } from '../../utils/shellBestEffort';

export interface DiscoveredRefs {
  remoteBranches: string[];
  localBranches: string[];
}

type DeleteSide = 'origin' | 'local';

export type RefDeleteResult =
  | { branch: string; side: DeleteSide; ok: true }
  | { branch: string; side: DeleteSide; ok: false; error: string };

async function removeWorktreesForBranches(input: {
  executionWorkspacePath: string;
  branchNames: string[];
  branchPrefix: string;
}): Promise<void> {
  const { executionWorkspacePath, branchNames, branchPrefix } = input;
  const resolvedExecutionWorkspace = path.resolve(executionWorkspacePath);
  for (const branchName of branchNames) {
    if (!branchName.startsWith(branchPrefix)) continue;
    let absWorktreePath: string;
    try {
      absWorktreePath = executionWorktreePath({ projectRoot: resolvedExecutionWorkspace, branch: branchName });
    } catch {
      continue;
    }
    const quotedWorktree = shellSingleQuote(absWorktreePath);
    await execAsync(
      // The second --force overrides the lock of a worktree left by a dead executor.
      shellBestEffort(`git worktree remove --force --force ${quotedWorktree}`),
      { cwd: resolvedExecutionWorkspace },
    );
    try {
      await fs.rm(absWorktreePath, { recursive: true, force: true });
    } catch {
      continue;
    }
  }
}

/** Git's own stderr from an `execAsync` failure, trimmed. */
function gitDeleteError(execFailure: ExecAsyncFailure): string {
  const raw = execFailure.info.stderr;
  if (typeof raw === 'object' && raw !== null && 'stderr' in raw) {
    const stderr = String((raw as { stderr?: unknown }).stderr ?? '').trim();
    if (stderr.length > 0) return stderr;
  }
  return execFailure.message.trim();
}

async function deleteOneRef(input: {
  cwd: string;
  branch: string;
  side: DeleteSide;
}): Promise<RefDeleteResult> {
  const { cwd, branch, side } = input;
  const command = side === 'origin'
    ? `git push --delete origin ${shellSingleQuote(branch)}`
    : `git branch -D ${shellSingleQuote(branch)}`;
  const result = await execAsync(command, { cwd });
  if (result.success) {
    return { branch, side, ok: true };
  }
  return { branch, side, ok: false, error: gitDeleteError(result.data) };
}

/**
 * Deletes one ref per command. A batched `git push --delete` or `git branch -D`
 * can remove some refs and still exit non-zero, which hides which branch failed.
 */
export async function deleteRefs(input: {
  executionWorkspacePath: string;
  refs: DiscoveredRefs;
  branchPrefix: string;
}): Promise<RefDeleteResult[]> {
  const { executionWorkspacePath, refs, branchPrefix } = input;
  const remoteBranches = [...new Set(refs.remoteBranches)];
  const localBranches = [...new Set(refs.localBranches)];
  const allBranches = [...new Set([...remoteBranches, ...localBranches])];

  await removeWorktreesForBranches({ executionWorkspacePath, branchNames: allBranches, branchPrefix });

  const results: RefDeleteResult[] = [];
  for (const branch of remoteBranches) {
    results.push(await deleteOneRef({ cwd: executionWorkspacePath, branch, side: 'origin' }));
  }
  for (const branch of localBranches) {
    results.push(await deleteOneRef({ cwd: executionWorkspacePath, branch, side: 'local' }));
  }
  return results;
}

/** A branch is deleted only when every copy `clean` targeted was removed. */
export function deletedBranchNames(refs: DiscoveredRefs, results: RefDeleteResult[]): string[] {
  const ordered = [...new Set([...refs.remoteBranches, ...refs.localBranches])];
  return ordered.filter((branch) => {
    const attempts = results.filter((result) => result.branch === branch);
    return attempts.length > 0 && attempts.every((result) => result.ok);
  });
}

export function isDeleteFailure(result: RefDeleteResult): result is Extract<RefDeleteResult, { ok: false }> {
  return !result.ok;
}

export function formatDeleteFailure(result: Extract<RefDeleteResult, { ok: false }>): string {
  return `Could not delete ${result.side} branch "${result.branch}": ${result.error}`;
}
