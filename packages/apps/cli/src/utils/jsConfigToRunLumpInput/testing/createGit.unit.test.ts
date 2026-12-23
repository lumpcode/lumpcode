/**
 * git-input: `jsConfigToRunLumpInput` wires `RunLumpInput.createGit` to `createCliGit` (`role: 'workflow'`).
 */
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import type { BranchName, CreateGitInput, Git, ProjectRoot, RunLumpInput, WorkspacePath } from '@lumpcode/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createTempTestDirs, removeTempTestDirs } from '../../createTempTestDirs';
import { execGit } from '../../execGit';
import { initBareRemoteAndCheckout } from '../../initBareRemoteAndCheckout';
import { assertSuccess, resolveJsConf } from './testHelpers';

const WORK_BRANCH = 'lump/my-lump/ctx';

/** `RunLumpInput.createGit` lands with the impl; read it through this until then. */
type WithCreateGit = RunLumpInput & { createGit?: (input: CreateGitInput) => Git };

// git-input: unskip in the impl stage.
describe('jsConfigToRunLumpInput createGit', () => {
  let projectRoot: string;
  let remoteDir: string;
  let localConfigFolderPath: string;
  let globalConfigFolderPath: string;

  async function createGitFor(mode: 'shared' | 'dedicated'): Promise<Git> {
    const data = assertSuccess(
      await resolveJsConf(
        {},
        {
          localConfigFolderPath,
          globalConfigFolderPath,
          executionWorkspacePath: projectRoot,
          localConfig: { mode, primaryBranch: 'main' },
        },
      ),
    ) as WithCreateGit;
    expect(typeof data.createGit).toBe('function');
    return data.createGit!({
      projectRoot: projectRoot as ProjectRoot,
      workspacePath: projectRoot as WorkspacePath,
      workBranch: WORK_BRANCH as BranchName,
    });
  }

  beforeEach(async () => {
    ({ projectRoot, remoteDir, localConfigFolderPath, globalConfigFolderPath } = await createTempTestDirs({
      prefix: 'lump-jsconf-git-',
    }));
    initBareRemoteAndCheckout({ projectRoot, remoteDir });
    execGit(`checkout -q -b ${WORK_BRANCH}`, projectRoot);
  });

  afterEach(async () => {
    await removeTempTestDirs({ projectRoot, remoteDir, globalConfigFolderPath });
  });

  it.skip('dedicated: commits through createCliGit and refuses pushing the run\'s work branch', async () => {
    const git = await createGitFor('dedicated');
    await fs.writeFile(path.join(projectRoot, 'a.txt'), 'a\n');

    await expect(git.commit({ message: 'Intermediate' })).resolves.toEqual({ committed: true });
    await expect(git.push({ to: WORK_BRANCH })).rejects.toThrow(
      `git.push cannot push the run's own work branch "${WORK_BRANCH}"`,
    );
    await git.push({ to: 'feature/umbrella' });
    expect(execGit('rev-parse refs/heads/feature/umbrella', remoteDir)).toBe(execGit('rev-parse HEAD', projectRoot));
  });

  it.skip('shared: commit and push are dry-run no-ops', async () => {
    const git = await createGitFor('shared');
    await fs.writeFile(path.join(projectRoot, 'a.txt'), 'a\n');
    const headBefore = execGit('rev-parse HEAD', projectRoot);

    await expect(git.commit({ message: 'would commit' })).resolves.toEqual({ committed: false });
    await git.push({ to: 'feature/umbrella' });

    expect(execGit('rev-parse HEAD', projectRoot)).toBe(headBefore);
    expect(execGit('status --porcelain', projectRoot)).toBe('?? a.txt');
    expect(execGit("for-each-ref '--format=%(refname)' refs/heads/feature", remoteDir)).toBe('');
  });
});
