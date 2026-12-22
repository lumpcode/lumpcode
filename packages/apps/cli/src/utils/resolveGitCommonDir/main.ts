import * as path from 'node:path';

import { execAsync, type Failure, failure, type Success, success } from '@lumpcode/core';

async function resolveRelativeGitCommonDir(cwd: string): Promise<Success<string> | Failure<string>> {
  const fallback = await execAsync('git rev-parse --git-common-dir', { cwd });
  if (!fallback.success) {
    return failure(`Failed to resolve git common dir: ${fallback.data.message}`);
  }
  return success(path.resolve(cwd, fallback.data.stdout.trim()));
}

/**
 * Resolves the absolute git common directory for a worktree or main checkout
 * (`git rev-parse --git-common-dir`).
 */
export async function resolveGitCommonDir(input: {
  cwd: string;
}): Promise<Success<string> | Failure<string>> {
  const { cwd } = input;
  const result = await execAsync('git rev-parse --path-format=absolute --git-common-dir', { cwd });
  if (!result.success) {
    return resolveRelativeGitCommonDir(cwd);
  }
  return success(path.resolve(result.data.stdout.trim()));
}
