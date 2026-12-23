import type { BranchName } from '@lumpcode/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { execGit } from '../../execGit';
import {
  createGitFixture,
  type GitFixture,
  makeGit,
  pushFromOther,
  rev,
  WORK_BRANCH,
  writeFile,
} from './testHelpers';

function remoteHeads(fx: GitFixture): string {
  return execGit("for-each-ref '--format=%(objectname) %(refname)' refs/heads", fx.remoteDir);
}

// git-input: unskip in the impl stage.
describe.each(['workflow', 'followup'] as const)('createCliGit (shared mode, %s role)', (role) => {
  let fx: GitFixture;

  function sharedGit() {
    return makeGit<{ name: string }>(fx, {
      mode: 'shared',
      role,
      ...(role === 'followup'
        ? {
            pushedBranch: WORK_BRANCH as BranchName,
            isClosedLocal: async () => false,
            isClosedRemote: async () => false,
            resolveContextName: (context: { name: string }) => context.name,
          }
        : {}),
    });
  }

  beforeEach(async () => {
    fx = await createGitFixture('lump-cli-git-shared-');
  });

  afterEach(async () => {
    await fx.cleanup();
  });

  it.skip('fetch updates tracking refs without touching the checkout or local branches', async () => {
    const remoteTip = pushFromOther(fx, 'feature/umbrella');
    await writeFile(fx, 'user-edit.txt');
    const headBefore = rev('HEAD', fx.projectRoot);

    await sharedGit().fetch(['feature/umbrella']);

    expect(rev('refs/remotes/origin/feature/umbrella', fx.projectRoot)).toBe(remoteTip);
    expect(rev('refs/heads/feature/umbrella', fx.projectRoot)).toBeUndefined();
    expect(rev('HEAD', fx.projectRoot)).toBe(headBefore);
    expect(execGit('status --porcelain', fx.projectRoot)).toBe('?? user-edit.txt');
  });

  it.skip('commit warns, returns { committed: false }, and leaves the working tree untouched', async () => {
    await writeFile(fx, 'user-edit.txt');
    const headBefore = rev('HEAD', fx.projectRoot);

    await expect(sharedGit().commit({ message: 'would commit', context: { name: 'ctx' } })).resolves.toEqual({
      committed: false,
    });

    expect(rev('HEAD', fx.projectRoot)).toBe(headBefore);
    expect(execGit('status --porcelain', fx.projectRoot)).toBe('?? user-edit.txt');
    expect(fx.warnings).toEqual([
      expect.stringContaining('git.commit is a no-op in shared mode; working tree left untouched'),
    ]);
  });

  it.skip('push warns and returns without touching origin', async () => {
    execGit('commit -q --allow-empty -m local-only', fx.projectRoot);
    const before = remoteHeads(fx);

    await expect(sharedGit().push({ to: 'feature/umbrella', force: true })).resolves.toBeUndefined();

    expect(remoteHeads(fx)).toBe(before);
    expect(fx.warnings).toEqual([expect.stringContaining('git.push is a no-op in shared mode')]);
  });
});
