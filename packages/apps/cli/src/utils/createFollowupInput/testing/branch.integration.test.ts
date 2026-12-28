import { parseFollowupCommitContexts } from '@lumpcode/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { execGit } from '../../execGit';
import { requestFollowupClose } from '../../followupHost/close';
import { acquireGitCommonDirLock } from '../../gitCommonDirLock';
import { buildFollowupInput, createFollowupInputFixture, type FollowupInputFixture, ID, LUMP, WORK_BRANCH } from './testHelpers';

const describePosix = process.platform === 'win32' ? describe.skip : describe;

describePosix('createFollowupInput: branch, isClosed and git closure checks', () => {
  let f: FollowupInputFixture;

  beforeEach(async () => {
    f = await createFollowupInputFixture('followup-input-branch-');
  });

  afterEach(async () => {
    vi.useRealTimers();
    await f.cleanup();
  });

  it('branch is undefined when the run pushed nothing', async () => {
    await f.writeRecord({ pushed: false });
    const { input } = await buildFollowupInput(f);
    expect(input.branch).toBeUndefined();
  });

  it('branch names the work branch and the base branch', async () => {
    await f.writeRecord();
    const { input } = await buildFollowupInput(f);
    expect(input.branch).toMatchObject({ name: WORK_BRANCH, baseBranch: 'main' });
  });

  it('isClosed: false while the branch is open, with one ls-remote for both heads', async () => {
    await f.writeRecord();
    const { input, scheduleClose } = await buildFollowupInput(f);
    f.gitSpy.start();
    expect(await input.branch!.isClosed()).toBe(false);
    const lsRemote = await f.gitSpy.calls('ls-remote');
    expect(lsRemote).toHaveLength(1);
    expect(lsRemote[0]).toContain('refs/heads/main');
    expect(lsRemote[0]).toContain(`refs/heads/${WORK_BRANCH}`);
    expect(scheduleClose).not.toHaveBeenCalled();
    expect((await f.readRecord())?.closeRequest).toBeUndefined();
  });

  it('isClosed: concurrent calls share one ls-remote, and calls within 10 s reuse its answer', async () => {
    await f.writeRecord();
    const { input } = await buildFollowupInput(f);
    f.gitSpy.start();
    expect(await Promise.all([input.branch!.isClosed(), input.branch!.isClosed(), input.branch!.isClosed()])).toEqual([false, false, false]);
    f.deleteRemoteBranch(WORK_BRANCH);
    expect(await input.branch!.isClosed()).toBe(false);
    expect(await f.gitSpy.calls('ls-remote')).toHaveLength(1);
  });

  it('isClosed: after the 10 s TTL a deleted branch closes the followup (branchDeleted)', async () => {
    await f.writeRecord();
    const { input, scheduleClose } = await buildFollowupInput(f);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    expect(await input.branch!.isClosed()).toBe(false);
    f.deleteRemoteBranch(WORK_BRANCH);
    vi.setSystemTime(Date.now() + 11_000);

    expect(await input.branch!.isClosed()).toBe(true);
    expect((await f.readRecord())?.closeRequest).toMatchObject({ reason: 'branchDeleted' });
    expect(scheduleClose).toHaveBeenCalledTimes(1);
    await expect(input.lock(async () => 'x')).rejects.toThrow('Followup is closed');
  });

  it('isClosed: every pushed context finished on the base closes the followup (merged), refreshing origin/<base>', async () => {
    await f.writeRecord();
    const { input, scheduleClose } = await buildFollowupInput(f);
    f.pushFromOther('main', `merge - LUMP: ${LUMP} - a`);
    const mergedSha = f.pushFromOther('main', `merge - LUMP: ${LUMP} - b`);

    expect(await input.branch!.isClosed()).toBe(true);
    expect((await f.readRecord())?.closeRequest).toMatchObject({ reason: 'merged' });
    expect(scheduleClose).toHaveBeenCalledTimes(1);
    expect(execGit('rev-parse refs/remotes/origin/main', f.projectRoot)).toBe(mergedSha);
  });

  it('isClosed: a context not pushed plays no part in the merged check', async () => {
    await f.writeRecord({
      contexts: [
        { context: { name: 'a', variables: {} }, result: { message: 'did a' }, pushed: true },
        { context: { name: 'b', variables: {} }, result: { message: 'did b' }, pushed: false },
      ],
    });
    const { input } = await buildFollowupInput(f);
    f.pushFromOther('main', `merge - LUMP: ${LUMP} - a`);
    expect(await input.branch!.isClosed()).toBe(true);
    expect((await f.readRecord())?.closeRequest).toMatchObject({ reason: 'merged' });
  });

  it('isClosed: one finished context of two keeps it open', async () => {
    await f.writeRecord();
    const { input, scheduleClose } = await buildFollowupInput(f);
    f.pushFromOther('main', `merge - LUMP: ${LUMP} - a`);
    expect(await input.branch!.isClosed()).toBe(false);
    expect(scheduleClose).not.toHaveBeenCalled();
  });

  it('isClosed: does not refresh origin/<base> when its remote sha matches the local tracking ref', async () => {
    await f.writeRecord();
    const { input } = await buildFollowupInput(f);
    f.gitSpy.start();
    await input.branch!.isClosed();
    expect(await f.gitSpy.calls('fetch')).toEqual([]);
  });

  it('isClosed: a git or network error warns and returns false', async () => {
    await f.writeRecord();
    const { input, logger, scheduleClose } = await buildFollowupInput(f);
    execGit('remote set-url origin /nonexistent/remote.git', f.projectRoot);
    expect(await input.branch!.isClosed()).toBe(false);
    expect(logger.warnings.length).toBeGreaterThan(0);
    expect(scheduleClose).not.toHaveBeenCalled();
  });

  it('isClosed: a closeRequest written by another process answers true with no network', async () => {
    await f.writeRecord();
    const { input } = await buildFollowupInput(f);
    await requestFollowupClose({ ...f.worker, id: ID, reason: 'closed' });
    f.gitSpy.start();
    expect(await input.branch!.isClosed()).toBe(true);
    expect(await f.gitSpy.calls('ls-remote')).toEqual([]);
  });

  describe('git', () => {
    it('commit appends the followup marker of the given context and refuses once closed, with no network', async () => {
      await f.writeRecord();
      const { input } = await buildFollowupInput(f);
      await import('node:fs/promises').then((fs) => fs.writeFile(`${f.workspacePath}/fix.txt`, 'fix'));
      expect(await input.git.commit({ message: 'fix: review', context: input.contexts[1] })).toEqual({ committed: true });
      expect(parseFollowupCommitContexts({ message: execGit('log -1 --format=%B', f.workspacePath), lumpName: LUMP })).toEqual(['b']);

      await requestFollowupClose({ ...f.worker, id: ID, reason: 'closed' });
      f.gitSpy.start();
      await expect(input.git.commit({ message: 'late' })).rejects.toThrow('followup is closed');
      expect(await f.gitSpy.calls('ls-remote')).toEqual([]);
    });

    it.skip('commit keeps a clean subject and writes the LUMP-Followup trailer in the body', async () => {
      await f.writeRecord();
      const { input } = await buildFollowupInput(f);
      await import('node:fs/promises').then((fs) => fs.writeFile(`${f.workspacePath}/fix.txt`, 'fix'));
      await input.git.commit({ message: 'fix: review', context: input.contexts[1] });
      expect(execGit('log -1 --format=%s', f.workspacePath)).toBe('fix: review');
      expect(execGit('log -1 --format=%B', f.workspacePath)).toBe(`fix: review\n\nLUMP-Followup: ${LUMP} - b`);
    });

    it('push defaults to the pushed branch and checks the remote fresh, outside the git lock', async () => {
      await f.writeRecord();
      const { input } = await buildFollowupInput(f);
      const sha = f.commitInWorkspace('followup work');
      const held = await acquireGitCommonDirLock({ ...f.worker, gitCwd: f.projectRoot, lumpName: 'holder', lockMode: 'wait' });
      if (!held.success) throw new Error('could not hold the git lock');
      f.gitSpy.start();
      const pushing = input.git.push();
      try {
        await vi.waitFor(async () => expect(await f.gitSpy.calls('ls-remote')).toHaveLength(1), { timeout: 10_000 });
        expect(await f.gitSpy.calls('push')).toEqual([]);
      } finally {
        await held.data();
      }
      await pushing;
      expect(execGit(`rev-parse refs/heads/${WORK_BRANCH}`, f.remoteDir)).toBe(sha);
    });

    it('push bypasses the 10 s TTL: a branch deleted since the last isClosed() refuses the push and closes', async () => {
      await f.writeRecord();
      const { input, scheduleClose } = await buildFollowupInput(f);
      expect(await input.branch!.isClosed()).toBe(false);
      f.deleteRemoteBranch(WORK_BRANCH);
      f.commitInWorkspace('followup work');

      await expect(input.git.push()).rejects.toThrow('followup is closed');
      expect(execGit('ls-remote --heads origin', f.workspacePath)).not.toContain(WORK_BRANCH);
      expect((await f.readRecord())?.closeRequest).toMatchObject({ reason: 'branchDeleted' });
      expect(scheduleClose).toHaveBeenCalledTimes(1);
    });

    it('commit and push, failed ones included, reach the transcript writer', async () => {
      await f.writeRecord({ pushed: false });
      const chunks: string[] = [];
      const { input } = await buildFollowupInput(f, { liveStepWrite: (chunk) => chunks.push(chunk) });
      await import('node:fs/promises').then((fs) => fs.writeFile(`${f.workspacePath}/fix.txt`, 'fix'));
      await input.git.commit({ message: 'fix: transcript' });
      await input.git.push({ to: 'lump/fl/other' });
      await expect(input.git.push()).rejects.toThrow('requires "to"');
      const transcript = chunks.join('');
      expect(transcript).toContain('git commit: fix: transcript');
      expect(transcript).toContain('git push lump/fl/other');
      expect(transcript).toContain('git push failed: git.push requires "to"');
    });

    it('push needs "to" when the run pushed nothing', async () => {
      await f.writeRecord({ pushed: false });
      const { input } = await buildFollowupInput(f);
      await expect(input.git.push()).rejects.toThrow('requires "to"');
    });
  });
});
