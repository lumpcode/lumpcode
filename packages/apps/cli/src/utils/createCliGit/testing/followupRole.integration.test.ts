import type { BranchName } from '@lumpcode/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { execGit } from '../../execGit';
import type { CreateCliGitInput } from '../main';
import {
  createGitFixture,
  type GitFixture,
  gitLockIsFree,
  lastSubject,
  makeGit,
  rev,
  WORK_BRANCH,
  writeFile,
} from './testHelpers';

type FollowupCtx = { name: string };

describe('createCliGit (followup role, dedicated)', () => {
  let fx: GitFixture;
  let calls: string[];

  function followupGit(overrides: Partial<CreateCliGitInput<FollowupCtx>> = {}) {
    return makeGit<FollowupCtx>(fx, {
      role: 'followup',
      workBranch: WORK_BRANCH,
      pushedBranch: WORK_BRANCH,
      resolveContextName: (context) => context.name,
      isClosedLocal: async () => {
        calls.push(`local:lockFree=${await gitLockIsFree(fx)}`);
        return false;
      },
      isClosedRemote: async () => {
        calls.push(`remote:lockFree=${await gitLockIsFree(fx)}`);
        return false;
      },
      ...overrides,
    });
  }

  beforeEach(async () => {
    fx = await createGitFixture('lump-cli-git-followup-');
    calls = [];
  });

  afterEach(async () => {
    await fx.cleanup();
  });

  describe('push', () => {
    it('defaults "to" to pushedBranch', async () => {
      await writeFile(fx, 'review.txt');
      const git = followupGit();
      await git.commit({ message: 'Address review' });

      await git.push();

      expect(rev(`refs/heads/${WORK_BRANCH}`, fx.remoteDir)).toBe(rev('HEAD', fx.projectRoot));
    });

    it('rejects a missing "to" when the run pushed nothing', async () => {
      const git = followupGit({ pushedBranch: undefined });
      await expect(git.push()).rejects.toThrow('git.push requires "to" when the run pushed nothing');
    });

    it('rejects an invalid branch name', async () => {
      await expect(followupGit().push({ to: 'bad..name' })).rejects.toThrow();
    });

    it('checks isClosedLocal, then isClosedRemote outside gitCommonDirLock, before pushing pushedBranch', async () => {
      await writeFile(fx, 'a.txt');
      const git = followupGit();
      await git.commit({ message: 'work' });
      calls = [];

      await git.push();

      expect(calls).toEqual(['local:lockFree=true', 'remote:lockFree=true']);
    });

    it('does not recreate a deleted remote branch once the followup is closed remotely', async () => {
      await writeFile(fx, 'a.txt');
      const git = followupGit({
        isClosedRemote: async () => {
          calls.push('remote');
          return true;
        },
      });
      await git.commit({ message: 'late work' });
      execGit(`push -q origin --delete ${WORK_BRANCH}`, fx.otherClone);
      calls = [];

      await expect(git.push()).rejects.toThrow(`Cannot push to "${WORK_BRANCH}": followup is closed`);

      expect(calls).toEqual(['local:lockFree=true', 'remote']);
      expect(rev(`refs/heads/${WORK_BRANCH}`, fx.remoteDir)).toBeUndefined();
    });

    it('rejects without asking the remote when isClosedLocal is already true', async () => {
      const git = followupGit({
        isClosedLocal: async () => true,
        isClosedRemote: async () => {
          calls.push('remote');
          return false;
        },
      });
      await expect(git.push()).rejects.toThrow(`Cannot push to "${WORK_BRANCH}": followup is closed`);
      expect(calls).toEqual([]);
    });

    it('skips the pushedBranch closure checks when pushing to another branch', async () => {
      await writeFile(fx, 'a.txt');
      const git = followupGit({
        isClosedLocal: async () => {
          calls.push('local');
          return true;
        },
        isClosedRemote: async () => {
          calls.push('remote');
          return true;
        },
      });
      execGit('add -A', fx.projectRoot);
      execGit('commit -q -m "coordinator"', fx.projectRoot);

      await git.push({ to: 'feature/umbrella' });

      expect(calls).toEqual([]);
      expect(rev('refs/heads/feature/umbrella', fx.remoteDir)).toBe(rev('HEAD', fx.projectRoot));
    });

    it('may push the run\'s own work branch (only the workflow role refuses it)', async () => {
      await writeFile(fx, 'a.txt');
      const git = followupGit();
      await git.commit({ message: 'review fix' });
      await expect(git.push({ to: WORK_BRANCH })).resolves.toBeUndefined();
    });

    it('rejects a non-fast-forward push to pushedBranch without force and overwrites with force: true', async () => {
      execGit(`checkout -q -B ${WORK_BRANCH} origin/main`, fx.otherClone);
      execGit('commit -q --allow-empty -m remote-ahead', fx.otherClone);
      execGit(`push -q -f origin ${WORK_BRANCH}`, fx.otherClone);
      await writeFile(fx, 'a.txt');
      const git = followupGit();
      await git.commit({ message: 'diverged' });

      await expect(git.push()).rejects.toThrow();
      await git.push({ force: true });
      expect(rev(`refs/heads/${WORK_BRANCH}`, fx.remoteDir)).toBe(rev('HEAD', fx.projectRoot));
    });
  });

  describe('commit', () => {
    it.skip('keeps the subject and appends a `LUMP-Followup: <lump> - <context>` trailer when context is passed', async () => {
      await writeFile(fx, 'a.txt');
      await followupGit().commit({ message: 'fix: address review', context: { name: 'ctx-a' } });

      expect(lastSubject(fx.projectRoot)).toBe('fix: address review');
      const body = execGit('log -1 --format=%B', fx.projectRoot);
      expect(body).toBe('fix: address review\n\nLUMP-Followup: my-lump - ctx-a');
      expect(body).not.toContain('LUMP: ');
      expect(execGit('log -1 --format=%(trailers:key=LUMP-Followup,valueonly)', fx.projectRoot)).toBe('my-lump - ctx-a');
    });

    it('commits the message verbatim when no context is passed', async () => {
      await writeFile(fx, 'a.txt');
      await followupGit().commit({ message: 'Plain followup' });
      expect(lastSubject(fx.projectRoot)).toBe('Plain followup');
    });

    it('checks isClosedLocal before taking gitCommonDirLock and never asks the remote', async () => {
      await writeFile(fx, 'a.txt');
      await followupGit().commit({ message: 'work' });
      expect(calls).toEqual(['local:lockFree=true']);
    });

    it('rejects when the followup is closed locally, leaving the tree uncommitted', async () => {
      await writeFile(fx, 'a.txt');
      const headBefore = rev('HEAD', fx.projectRoot);
      const git = followupGit({ isClosedLocal: async () => true });

      await expect(git.commit({ message: 'late' })).rejects.toThrow('Cannot commit: followup is closed');

      expect(rev('HEAD', fx.projectRoot)).toBe(headBefore);
      expect(execGit('status --porcelain', fx.projectRoot)).toContain('a.txt');
    });

    it('returns { committed: false } on a clean tree', async () => {
      await expect(followupGit().commit({ message: 'nothing', context: { name: 'ctx' } })).resolves.toEqual({
        committed: false,
      });
    });
  });

  it('fetch behaves like the workflow role', async () => {
    execGit('checkout -q -B feature/x origin/main', fx.otherClone);
    execGit('commit -q --allow-empty -m x', fx.otherClone);
    execGit('push -q origin feature/x', fx.otherClone);

    await followupGit({ pushedBranch: 'feature/x' as BranchName }).fetch(['feature/x']);

    expect(rev('refs/remotes/origin/feature/x', fx.projectRoot)).toBe(rev('HEAD', fx.otherClone));
    expect(calls).toEqual([]);
  });
});
