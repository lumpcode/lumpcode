import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { execGit } from '../../execGit';
import { buildFollowupInput, createFollowupInputFixture, type FollowupInputFixture, LUMP, WORK_BRANCH } from './testHelpers';

const describePosix = process.platform === 'win32' ? describe.skip : describe;

describePosix('createFollowupInput: contexts, ofCommit and the plain fields', () => {
  let f: FollowupInputFixture;

  beforeEach(async () => {
    f = await createFollowupInputFixture('followup-input-contexts-');
  });

  afterEach(async () => {
    await f.cleanup();
  });

  it('hands the record fields: lumpVariables, the main worktree, the run workspace', async () => {
    await f.writeRecord({ lumpVariables: { reviewer: 'bot' } });
    const { input } = await buildFollowupInput(f);
    expect(input.lumpVariables).toEqual({ reviewer: 'bot' });
    expect(input.projectRoot).toBe(f.projectRoot);
    expect(input.workspacePath).toBe(f.workspacePath);
  });

  it('contexts: one entry per run context, in run order, each with its own agent', async () => {
    await f.writeRecord({
      contexts: [
        { context: { name: 'b', variables: { FILE: 'b.ts' } }, result: { message: 'did b', succeeded: true, push: true }, pushed: true },
        { context: { name: 'a', variables: { FILE: 'a.ts' } }, result: { message: 'kept', succeeded: true, push: false }, pushed: false },
      ],
    });
    const { input } = await buildFollowupInput(f);
    expect(input.contexts.map((entry) => ({ name: entry.context.name, result: entry.result, pushed: entry.pushed }))).toEqual([
      { name: 'b', result: { message: 'did b', succeeded: true, push: true }, pushed: true },
      { name: 'a', result: { message: 'kept', succeeded: true, push: false }, pushed: false },
    ]);
    expect(input.contexts[0]!.context.variables).toEqual({ FILE: 'b.ts' });
    for (const entry of input.contexts) {
      expect(entry.agent).toMatchObject({ prompt: expect.any(Function), session: expect.any(Function) });
    }
  });

  it('shell runs in the workspace; shell output and log reach the transcript writer', async () => {
    await f.writeRecord();
    const chunks: string[] = [];
    const { input } = await buildFollowupInput(f, { liveStepWrite: (chunk) => chunks.push(chunk) });
    const result = await input.shell('pwd');
    expect(result.succeeded).toBe(true);
    expect(await fs.realpath(result.output.trim())).toBe(await fs.realpath(f.workspacePath));
    input.log('hello from followup');
    const transcript = chunks.join('');
    expect(transcript).toContain(result.output.trim());
    expect(transcript).toContain('hello from followup');
  });

  it('shell stops with the host signal', async () => {
    await f.writeRecord();
    const controller = new AbortController();
    const { input } = await buildFollowupInput(f, { signal: controller.signal });
    const call = input.shell({ executable: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'] });
    setTimeout(() => controller.abort(), 100);
    await expect(call).rejects.toThrow();
  }, 20_000);

  describe('ofCommit', () => {
    it('an empty or blank sha gives undefined', async () => {
      await f.writeRecord();
      const { input } = await buildFollowupInput(f);
      expect(await input.contexts.ofCommit('')).toBeUndefined();
      expect(await input.contexts.ofCommit('   ')).toBeUndefined();
    });

    it('resolves a run commit by its LUMP: marker', async () => {
      await f.writeRecord();
      const { input } = await buildFollowupInput(f);
      const sha = f.commitInWorkspace(`LUMP: ${LUMP} - b`);
      expect(await input.contexts.ofCommit(sha)).toBe(input.contexts[1]);
      expect(await input.contexts.ofCommit(sha.slice(0, 10))).toBe(input.contexts[1]);
    });

    it('resolves a followup commit by its LUMP followup: marker', async () => {
      await f.writeRecord();
      const { input } = await buildFollowupInput(f);
      const sha = f.commitInWorkspace(`fix: review - LUMP followup: ${LUMP} - a`);
      expect(await input.contexts.ofCommit(sha)).toBe(input.contexts[0]);
    });

    it.skip('resolves a followup commit by its LUMP-Followup: trailer', async () => {
      await f.writeRecord();
      const { input } = await buildFollowupInput(f);
      await fs.writeFile(path.join(f.workspacePath, 'msg.txt'), `fix: review\n\nLUMP-Followup: ${LUMP} - a\n`);
      execGit('commit -q --allow-empty -F msg.txt', f.workspacePath);
      expect(await input.contexts.ofCommit(execGit('rev-parse HEAD', f.workspacePath))).toBe(input.contexts[0]);
    });

    it.skip('resolves a commit written by git.commit({ context }) and keeps legacy LUMP followup: commits resolving', async () => {
      await f.writeRecord();
      const { input } = await buildFollowupInput(f);
      await fs.writeFile(path.join(f.workspacePath, 'fix.txt'), 'fix');
      await input.git.commit({ message: 'fix: review', context: input.contexts[0] });
      expect(await input.contexts.ofCommit(execGit('rev-parse HEAD', f.workspacePath))).toBe(input.contexts[0]);
      const legacy = f.commitInWorkspace(`fix: older - LUMP followup: ${LUMP} - b`);
      expect(await input.contexts.ofCommit(legacy)).toBe(input.contexts[1]);
    });

    it.skip('resolves a squash mixing a LUMP-Followup: trailer and a legacy line to the first context named', async () => {
      await f.writeRecord();
      const { input } = await buildFollowupInput(f);
      const squash = `Followups (#9)\n\n* fix: a\n\nLUMP-Followup: ${LUMP} - b\n\n* fix: b - LUMP followup: ${LUMP} - a\n`;
      await fs.writeFile(path.join(f.workspacePath, 'msg.txt'), squash);
      execGit('commit -q --allow-empty -F msg.txt', f.workspacePath);
      expect(await input.contexts.ofCommit(execGit('rev-parse HEAD', f.workspacePath))).toBe(input.contexts[1]);
    });

    it('the LUMP: marker wins over a LUMP followup: marker in the same message', async () => {
      await f.writeRecord();
      const { input } = await buildFollowupInput(f);
      await fs.writeFile(path.join(f.workspacePath, 'msg.txt'), `LUMP: ${LUMP} - b\n\nreverts x - LUMP followup: ${LUMP} - a\n`);
      execGit('commit -q --allow-empty -F msg.txt', f.workspacePath);
      expect(await input.contexts.ofCommit(execGit('rev-parse HEAD', f.workspacePath))).toBe(input.contexts[1]);
    });

    it('gives undefined for a human commit, another lump, or a context outside the run', async () => {
      await f.writeRecord();
      const { input } = await buildFollowupInput(f);
      for (const message of ['fix typo by hand', `LUMP: other - a`, `LUMP: ${LUMP} - zzz`, `x - LUMP followup: ${LUMP} - zzz`]) {
        expect(await input.contexts.ofCommit(f.commitInWorkspace(message))).toBeUndefined();
      }
    });

    it('fetches the work branch once for a sha only on origin, then resolves it', async () => {
      await f.writeRecord();
      const { input } = await buildFollowupInput(f);
      const sha = f.pushFromOther(WORK_BRANCH, `fix: by a reviewer - LUMP followup: ${LUMP} - b`);
      expect(() => execGit(`cat-file -e ${sha}^{commit}`, f.workspacePath)).toThrow();
      f.gitSpy.start();

      expect(await input.contexts.ofCommit(sha)).toBe(input.contexts[1]);
      expect(await f.gitSpy.calls('fetch')).toHaveLength(1);
    });

    it('gives undefined for a sha unknown locally and on origin (a rebased-away commit)', async () => {
      await f.writeRecord();
      const { input } = await buildFollowupInput(f);
      expect(await input.contexts.ofCommit('0123456789abcdef0123456789abcdef01234567')).toBeUndefined();
    });

    it('does not fetch when the run pushed nothing', async () => {
      await f.writeRecord({ pushed: false });
      const { input } = await buildFollowupInput(f);
      f.gitSpy.start();
      expect(await input.contexts.ofCommit('0123456789abcdef0123456789abcdef01234567')).toBeUndefined();
      expect(await f.gitSpy.calls('fetch')).toEqual([]);
    });
  });
});
