/**
 * Dedicated project whose committed `project.json` sets `"branchPrefix": "auto/"`: runs, plans,
 * open-branch counting, `clean` and worktree removal all use `auto/` and never touch other branches.
 */
import { runLump, shellSingleQuote } from '@lumpcode/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { command as cleanCommand } from '../../commands/clean';
import { expectSuccess } from '../../testing';
import { createExecutorProject, EXECUTOR_TEST_PROJECT, writingLumpConfig } from '../../testing/executorProject';
import type { LumpJsConfig } from '../../types';
import { execGit } from '../execGit';
import { executionWorktreePath, removeExecutionWorktree } from '../executionWorktree';
import type { GitCommonDirLockContext } from '../gitCommonDirLock';
import { jsConfigToRunLumpInput } from '../jsConfigToRunLumpInput';
import { noopLogger } from '../noopLogger';
import { planLumpFromJsConfig } from '../planLumpFromJsConfig';
import { readProjectLocalConfig } from '../readProjectLocalConfig';

const LUMP = 'prefixed';

describe('custom branchPrefix (dedicated project, real git)', () => {
  let project: Awaited<ReturnType<typeof createExecutorProject>>;
  let gitLock: GitCommonDirLockContext;

  beforeEach(async () => {
    project = await createExecutorProject({ prefix: 'lump-custom-prefix-', projectJson: { branchPrefix: 'auto/' } });
    gitLock = { globalConfigFolderPath: project.globalConfigFolderPath, gitCwd: project.projectRoot, lumpName: LUMP, lockMode: 'wait', projectName: EXECUTOR_TEST_PROJECT };
  });

  afterEach(async () => {
    await project.cleanup();
  });

  const plan = () => planLumpFromJsConfig({
    lumpName: LUMP,
    localConfigFolderPath: project.localConfigFolderPath,
    globalConfigFolderPath: project.globalConfigFolderPath,
    projectRoot: project.projectRoot,
    depth: 'plan',
  });

  async function runContextA(): Promise<void> {
    const localConfig = await readProjectLocalConfig({ localConfigFolderPath: project.localConfigFolderPath, projectJsonSource: 'originPrimary' });
    expectSuccess(localConfig);
    const resolved = await jsConfigToRunLumpInput({
      config: {
        contexts: [{ name: 'ctx-a', variables: {} }],
        workflow: async ({ shell }) => { await shell('echo a > a.txt'); },
      } as LumpJsConfig,
      lumpName: LUMP,
      localConfigFolderPath: project.localConfigFolderPath,
      globalConfigFolderPath: project.globalConfigFolderPath,
      projectBaseBranch: 'main',
      executionWorkspacePath: project.projectRoot,
      localConfig: localConfig.data,
      logger: noopLogger,
    });
    if (!resolved.success) throw new Error(resolved.data);
    const run = await runLump({
      ...resolved.data,
      setupWorkspaceFn: async ({ branchName }) => ({
        command: `git checkout -q -B ${shellSingleQuote(branchName)} origin/main`,
        workspacePath: project.projectRoot,
      }),
      teardownWorkspaceFn: async () => 'git checkout -q main',
    });
    expect(run.success, JSON.stringify(run.data)).toBe(true);
  }

  it.skip('plans, pushes, counts and cleans auto/<lump>/<context> branches, sparing feature/*', async () => {
    await project.writeLump(LUMP, writingLumpConfig({
      contexts: [{ name: 'ctx-a' }, { name: 'ctx-b' }],
      extra: '  maximumNumberOfConcurrentBranches: 1,\n',
    }));
    execGit('push -q origin main:feature/keep', project.projectRoot);

    const before = await plan();
    expectSuccess(before);
    expect(before.data.plan?.branchName).toBe(`auto/${LUMP}/ctx-a`);

    await runContextA();
    expect(project.remoteBranches().sort()).toEqual([`auto/${LUMP}/ctx-a`, 'feature/keep', 'main']);

    const capped = await plan();
    expectSuccess(capped);
    expect(capped.data.plan?.skipped).toMatchObject({ reason: 'tooManyOpenBranches', openBranchCount: 1 });

    const cleaned = await cleanCommand.handlerMaker({ projectRoot: project.projectRoot, globalConfigFolderPath: project.globalConfigFolderPath })({ options: {}, arguments: {} });
    expectSuccess(cleaned);
    expect(cleaned.data.data?.deletedBranches).toEqual([`auto/${LUMP}/ctx-a`]);
    expect(project.remoteBranches().sort()).toEqual(['feature/keep', 'main']);
    expect(project.localBranches()).toEqual(['main']);
  });

  it.skip('removeExecutionWorktree resolves branchPrefix from project.json: deletes the auto/ branch, keeps a lump/ one', async () => {
    const worktreePath = executionWorktreePath({ projectRoot: project.projectRoot, branch: `auto/${LUMP}/x` });
    execGit(`worktree add -q -b auto/${LUMP}/x "${worktreePath}" HEAD`, project.projectRoot);
    execGit(`branch lump/${LUMP}/y`, project.projectRoot);

    const removed = await removeExecutionWorktree({ projectRoot: project.projectRoot, worktreePath, gitLock, branch: `lump/${LUMP}/y` });

    expect(removed).toEqual({ success: true, data: 'removed' });
    expect(project.localBranches().sort()).toEqual([`lump/${LUMP}/y`, 'main']);
  });
});
