import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { execGit } from '../../execGit';
import {
  createGitFixture,
  type GitFixture,
  holdGitLock,
  lastSubject,
  makeGit,
  pushFromOther,
  rev,
  WORK_BRANCH,
  writeFile,
} from './testHelpers';

describe('createCliGit (workflow role, dedicated)', () => {
  let fx: GitFixture;

  beforeEach(async () => {
    fx = await createGitFixture('lump-cli-git-workflow-');
  });

  afterEach(async () => {
    await fx.cleanup();
  });

  describe('fetch', () => {
    it('updates refs/remotes/origin/* through mirror refs without touching local branches or the working tree', async () => {
      const remoteTip = pushFromOther(fx, 'feature/umbrella');
      const headBefore = rev('HEAD', fx.projectRoot);
      await writeFile(fx, 'dirty.txt');

      await makeGit(fx).fetch();

      expect(rev('refs/remotes/origin/feature/umbrella', fx.projectRoot)).toBe(remoteTip);
      expect(rev('refs/heads/feature/umbrella', fx.projectRoot)).toBeUndefined();
      expect(rev('HEAD', fx.projectRoot)).toBe(headBefore);
      expect(execGit('status --porcelain', fx.projectRoot)).toContain('dirty.txt');
      expect(execGit("for-each-ref '--format=%(refname)' refs/lumpcode/mirror/", fx.projectRoot)).toBe('');
    });

    it('only refreshes the given refs', async () => {
      const wantedTip = pushFromOther(fx, 'feature/wanted');
      pushFromOther(fx, 'feature/other');

      await makeGit(fx).fetch(['feature/wanted']);

      expect(rev('refs/remotes/origin/feature/wanted', fx.projectRoot)).toBe(wantedTip);
      expect(rev('refs/remotes/origin/feature/other', fx.projectRoot)).toBeUndefined();
    });

    it('treats refs: [] as a no-op', async () => {
      pushFromOther(fx, 'feature/ignored');
      await makeGit(fx).fetch([]);
      expect(rev('refs/remotes/origin/feature/ignored', fx.projectRoot)).toBeUndefined();
    });

    it('rejects on git error', async () => {
      execGit('remote set-url origin /nonexistent/remote.git', fx.projectRoot);
      await expect(makeGit(fx).fetch()).rejects.toThrow();
    });
  });

  describe('commit', () => {
    it('returns { committed: false } on a clean tree and creates no commit', async () => {
      const headBefore = rev('HEAD', fx.projectRoot);
      await expect(makeGit(fx).commit({ message: 'nothing' })).resolves.toEqual({ committed: false });
      expect(rev('HEAD', fx.projectRoot)).toBe(headBefore);
    });

    it('stages everything (add -A, including untracked and deletions) and commits', async () => {
      await writeFile(fx, 'tracked.txt');
      execGit('add tracked.txt', fx.projectRoot);
      execGit('commit -q -m "add tracked"', fx.projectRoot);
      await fs.rm(path.join(fx.projectRoot, 'tracked.txt'));
      await writeFile(fx, 'untracked.txt');

      await expect(makeGit(fx).commit({ message: 'Intermediate work' })).resolves.toEqual({ committed: true });

      expect(lastSubject(fx.projectRoot)).toBe('Intermediate work');
      expect(execGit('status --porcelain', fx.projectRoot)).toBe('');
      const changed = execGit('show --name-status --format= HEAD', fx.projectRoot);
      expect(changed).toContain('A\tuntracked.txt');
      expect(changed).toContain('D\ttracked.txt');
    });

    it('commits the message verbatim (no LUMP marker added in workflow role)', async () => {
      await writeFile(fx, 'a.txt');
      await makeGit(fx).commit({ message: 'Coordinator update\n\nbody line' });
      expect(execGit('log -1 --format=%B', fx.projectRoot)).toBe('Coordinator update\n\nbody line');
    });

    it('rejects an empty trimmed message without committing', async () => {
      await writeFile(fx, 'a.txt');
      const headBefore = rev('HEAD', fx.projectRoot);
      await expect(makeGit(fx).commit({ message: '  \n ' })).rejects.toThrow();
      expect(rev('HEAD', fx.projectRoot)).toBe(headBefore);
    });

    it('runs under gitCommonDirLock (times out while another holder keeps it)', async () => {
      await writeFile(fx, 'a.txt');
      const headBefore = rev('HEAD', fx.projectRoot);
      const release = await holdGitLock(fx);
      try {
        await expect(makeGit(fx).commit({ message: 'blocked' })).rejects.toThrow();
        expect(rev('HEAD', fx.projectRoot)).toBe(headBefore);
      } finally {
        await release();
      }
      await expect(makeGit(fx).commit({ message: 'unblocked' })).resolves.toEqual({ committed: true });
    });
  });

  describe('push', () => {
    it('pushes HEAD to origin/<to>', async () => {
      await writeFile(fx, 'a.txt');
      const git = makeGit(fx);
      await git.commit({ message: 'Coordinator update' });

      await git.push({ to: 'feature/umbrella' });

      expect(rev('refs/heads/feature/umbrella', fx.remoteDir)).toBe(rev('HEAD', fx.projectRoot));
    });

    it('requires "to"', async () => {
      await expect(makeGit(fx).push()).rejects.toThrow();
      await expect(makeGit(fx).push({})).rejects.toThrow();
    });

    it('rejects an invalid branch name', async () => {
      await expect(makeGit(fx).push({ to: 'bad..name' })).rejects.toThrow();
      await expect(makeGit(fx).push({ to: 'has space' })).rejects.toThrow();
    });

    it('refuses the run\'s own work branch', async () => {
      await writeFile(fx, 'a.txt');
      const git = makeGit(fx);
      await git.commit({ message: 'work' });
      const remoteBefore = rev(`refs/heads/${WORK_BRANCH}`, fx.remoteDir);

      await expect(git.push({ to: WORK_BRANCH })).rejects.toThrow(
        `git.push cannot push the run's own work branch "${WORK_BRANCH}"`,
      );
      expect(rev(`refs/heads/${WORK_BRANCH}`, fx.remoteDir)).toBe(remoteBefore);
    });

    it('rejects a non-fast-forward push without force and overwrites with force: true', async () => {
      const remoteTip = pushFromOther(fx, 'feature/umbrella');
      await writeFile(fx, 'a.txt');
      const git = makeGit(fx);
      await git.commit({ message: 'diverged' });

      await expect(git.push({ to: 'feature/umbrella' })).rejects.toThrow();
      expect(rev('refs/heads/feature/umbrella', fx.remoteDir)).toBe(remoteTip);

      await expect(git.push({ to: 'feature/umbrella', force: false })).rejects.toThrow();
      expect(rev('refs/heads/feature/umbrella', fx.remoteDir)).toBe(remoteTip);

      await git.push({ to: 'feature/umbrella', force: true });
      expect(rev('refs/heads/feature/umbrella', fx.remoteDir)).toBe(rev('HEAD', fx.projectRoot));
    });

    it('runs under gitCommonDirLock (times out while another holder keeps it)', async () => {
      const release = await holdGitLock(fx);
      try {
        await expect(makeGit(fx).push({ to: 'feature/umbrella' })).rejects.toThrow();
        expect(rev('refs/heads/feature/umbrella', fx.remoteDir)).toBeUndefined();
      } finally {
        await release();
      }
    });
  });
});
