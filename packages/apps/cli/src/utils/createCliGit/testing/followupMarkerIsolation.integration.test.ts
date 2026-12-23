/**
 * `- LUMP followup: <lump> - <context>` commits must leave `lumpcode status` (getContextStatuses)
 * and open-branch counting (countOpenLumpBranches) exactly as they were.
 */
import type { BranchName } from '@lumpcode/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { countOpenLumpBranches } from '../../countOpenLumpBranches';
import { execGit } from '../../execGit';
import { getContextStatuses } from '../../getContextStatus';
import { createGitFixture, type GitFixture, LUMP_NAME, makeGit, writeFile } from './testHelpers';

// git-input: unskip in the impl stage.
describe('followup commit markers vs status and open-branch counting', () => {
  let fx: GitFixture;

  async function snapshot() {
    execGit('fetch -q --prune origin', fx.projectRoot);
    const statuses = await getContextStatuses({
      projectRoot: fx.projectRoot,
      lumpName: LUMP_NAME,
      baseBranch: 'main',
      contextNames: ['ctx', 'other-ctx'],
      skipRefresh: true,
    });
    const open = await countOpenLumpBranches({ executionWorkspacePath: fx.projectRoot, lumpName: LUMP_NAME });
    return { statuses: Object.fromEntries(statuses), open };
  }

  function followupGit(pushedBranch: string) {
    return makeGit<{ name: string }>(fx, {
      role: 'followup',
      pushedBranch: pushedBranch as BranchName,
      isClosedLocal: async () => false,
      isClosedRemote: async () => false,
      resolveContextName: (context) => context.name,
    });
  }

  beforeEach(async () => {
    fx = await createGitFixture('lump-cli-git-isolation-');
    execGit('checkout -q main', fx.projectRoot);
  });

  afterEach(async () => {
    await fx.cleanup();
  });

  it.skip('a followup commit pushed to a feature branch leaves statuses and open count unchanged', async () => {
    const before = await snapshot();
    execGit('checkout -q -b feature/umbrella', fx.projectRoot);
    await writeFile(fx, 'a.txt');
    const git = followupGit('feature/umbrella');
    await git.commit({ message: 'Address review', context: { name: 'other-ctx' } });
    await git.push({ to: 'feature/umbrella' });

    expect(await snapshot()).toEqual(before);
  });

  it.skip('a followup commit landed on main does not mark its context done', async () => {
    const before = await snapshot();
    await writeFile(fx, 'a.txt');
    const git = followupGit('main');
    await git.commit({ message: 'Address review', context: { name: 'other-ctx' } });
    await git.push({ to: 'main' });

    const after = await snapshot();
    expect(after).toEqual(before);
    expect(after.statuses['other-ctx']).toBe('toDo');
  });

  it.skip('a followup commit on a lump branch does not close it: the branch still counts as open after landing', async () => {
    const lumpBranch = `lump/${LUMP_NAME}/ctx`;
    execGit(`checkout -q ${lumpBranch}`, fx.projectRoot);
    execGit('commit -q --allow-empty -m "work - LUMP: my-lump - ctx"', fx.projectRoot);
    execGit(`push -q origin ${lumpBranch}`, fx.projectRoot);
    const before = await snapshot();
    expect(before.open).toBe(1);

    // A followup commit naming `ctx` lands on main: `ctx` must still look unmerged.
    execGit('checkout -q main', fx.projectRoot);
    await writeFile(fx, 'b.txt');
    const git = followupGit('main');
    await git.commit({ message: 'Followup fix', context: { name: 'ctx' } });
    await git.push({ to: 'main' });

    expect(await snapshot()).toEqual(before);
  });
});
