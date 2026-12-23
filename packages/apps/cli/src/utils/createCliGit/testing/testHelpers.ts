import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import type { BranchName, Logger, LumpName, ProjectRoot, WorkspacePath } from '@lumpcode/core';

import { createTempTestDirs, removeTempTestDirs } from '../../createTempTestDirs';
import { execGit } from '../../execGit';
import { acquireGitCommonDirLock, type GitCommonDirLockContext } from '../../gitCommonDirLock';
import { initBareRemoteAndCheckout } from '../../initBareRemoteAndCheckout';
import { createCliGit, type CreateCliGitInput } from '../main';

export const LUMP_NAME = 'my-lump' as LumpName;
export const WORK_BRANCH = 'lump/my-lump/ctx' as BranchName;

export type GitFixture = {
  projectRoot: string;
  remoteDir: string;
  /** Second clone of `origin`, used to move remote branches behind the fixture's back. */
  otherClone: string;
  globalConfigFolderPath: string;
  gitLock: GitCommonDirLockContext;
  warnings: string[];
  logger: Logger;
  cleanup: () => Promise<void>;
};

/** Bare `origin` + checkout on `WORK_BRANCH` (pushed), plus a second clone. All under `os.tmpdir()`. */
export async function createGitFixture(prefix: string): Promise<GitFixture> {
  const dirs = await createTempTestDirs({ prefix, mkdirLocalConfig: false });
  const { projectRoot, remoteDir, globalConfigFolderPath } = dirs;
  initBareRemoteAndCheckout({ projectRoot, remoteDir });
  execGit(`checkout -q -b ${WORK_BRANCH}`, projectRoot);
  execGit(`push -q origin ${WORK_BRANCH}`, projectRoot);
  const otherClone = await fs.mkdtemp(path.join(os.tmpdir(), `${prefix}other-`));
  execGit(`clone -q ${remoteDir} .`, otherClone);
  execGit('config user.email t@t.t', otherClone);
  execGit('config user.name T', otherClone);
  const warnings: string[] = [];
  const logger: Logger = {
    error: () => {},
    warn: (message) => warnings.push(message),
    info: () => {},
    verbose: () => {},
    child: () => logger,
  };
  return {
    projectRoot,
    remoteDir,
    otherClone,
    globalConfigFolderPath,
    gitLock: {
      globalConfigFolderPath,
      gitCwd: projectRoot,
      lumpName: LUMP_NAME,
      lockMode: 'wait',
      waitTimeoutMs: 500,
      waitLogIntervalMs: 60_000,
    },
    warnings,
    logger,
    cleanup: async () => {
      await removeTempTestDirs({ projectRoot, remoteDir, globalConfigFolderPath });
      await fs.rm(otherClone, { recursive: true, force: true });
    },
  };
}

export function makeGit<C = never>(
  fixture: GitFixture,
  overrides: Partial<CreateCliGitInput<C>> = {},
) {
  return createCliGit<C>({
    projectRoot: fixture.projectRoot as ProjectRoot,
    workspacePath: fixture.projectRoot as WorkspacePath,
    gitLock: fixture.gitLock,
    lumpName: LUMP_NAME,
    mode: 'dedicated',
    logger: fixture.logger,
    role: 'workflow',
    workBranch: WORK_BRANCH,
    ...overrides,
  });
}

export function rev(ref: string, cwd: string): string | undefined {
  try {
    return execGit(`rev-parse --verify -q ${ref}`, cwd);
  } catch {
    return undefined;
  }
}

export function lastSubject(cwd: string, ref = 'HEAD'): string {
  return execGit(`log -1 --format=%s ${ref}`, cwd);
}

/** Commits on `branch` in the other clone and pushes it; returns the pushed sha. */
export function pushFromOther(fixture: GitFixture, branch: string, base = 'origin/main'): string {
  execGit('fetch -q origin', fixture.otherClone);
  execGit(`checkout -q -B ${branch} ${base}`, fixture.otherClone);
  execGit(`commit -q --allow-empty -m "${branch}-${Date.now()}"`, fixture.otherClone);
  execGit(`push -q -f origin ${branch}`, fixture.otherClone);
  return rev('HEAD', fixture.otherClone)!;
}

/** True when the git common dir lock can be taken right now (and releases it). */
export async function gitLockIsFree(fixture: GitFixture): Promise<boolean> {
  const acquired = await acquireGitCommonDirLock({ ...fixture.gitLock, lockMode: 'fail' });
  if (!acquired.success) return false;
  await acquired.data();
  return true;
}

/** Holds the git common dir lock until the returned release is called. */
export async function holdGitLock(fixture: GitFixture): Promise<() => Promise<void>> {
  const acquired = await acquireGitCommonDirLock({ ...fixture.gitLock, lumpName: 'holder' });
  if (!acquired.success) throw new Error('could not hold the git lock');
  return acquired.data;
}

export async function writeFile(fixture: GitFixture, name: string, content = `${name}\n`): Promise<void> {
  await fs.writeFile(path.join(fixture.projectRoot, name), content);
}
