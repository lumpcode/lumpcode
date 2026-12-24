import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Context } from '../../types';
import type { GitCommitMessageFn } from '../../types/GitCommitMessageFn';
import { failure, success } from '../../utils';
import { execAsync } from '../execAsync';
import type { RefreshRemoteTrackingRefsFn } from '../refreshRemoteTrackingRefs';
import { getReservedContextList, getToDoContextList } from './main';

const baseBranch = 'main';
const gitCommitMessageFn: GitCommitMessageFn = ({ context }) => `LUMP:${context.name}`;

/** A literal list as `contexts`. */
const listed = (list: Context[]) => ({ contexts: list });

async function git(projectRoot: string, cmd: string) {
  return execAsync(`git ${cmd}`, { cwd: projectRoot });
}

describe('getToDoContextList', () => {
  let projectRoot: string;
  let remoteDir: string;

  beforeEach(async () => {
    projectRoot = await mkdtemp(join(tmpdir(), 'todo-ctx-'));
    remoteDir = await mkdtemp(join(tmpdir(), 'todo-ctx-remote-'));
    await git(projectRoot, 'init -b main');
    await git(projectRoot, 'config user.email "test@test.com"');
    await git(projectRoot, 'config user.name "Test"');
    await git(projectRoot, 'commit --allow-empty -m "init"');
    await git(remoteDir, 'init --bare');
    await git(projectRoot, `remote add origin ${remoteDir}`);
    await git(projectRoot, 'push -u origin main');
  });

  afterEach(async () => {
    await rm(projectRoot, { recursive: true });
    await rm(remoteDir, { recursive: true });
  });

  it('resolves status by context name when dependsOnContexts inserts extra names', async () => {
    // Extra allCtxNamesList slot: finished cross-lump dep not present in contextList.
    // Index-based lookup would assign that "finished" status to later-todo and drop it.
    await git(projectRoot, 'commit --allow-empty -m "LUMP:otherLump/dep"');
    await git(projectRoot, 'push origin main');

    const result = await getToDoContextList({
      ...listed([
        {
          name: 'ready-after-dep',
          variables: {},
          options: { dependsOnContexts: ['otherLump/dep'] },
        },
        { name: 'later-todo', variables: {} },
      ]),
      lumpVariables: {},
      gitCommitMessageFn,
      projectRoot,
      baseBranch,
    });

    expect(result.success).toBe(true);
    if (!result.success) return;

    expect(result.data.map((c) => c.name)).toEqual(['ready-after-dep', 'later-todo']);
  });

  it('excludes a finished context even when a prior dependsOnContexts name shifts status indices', async () => {
    await git(projectRoot, 'commit --allow-empty -m "LUMP:later-finished"');
    await git(projectRoot, 'push origin main');

    const result = await getToDoContextList({
      ...listed([
        {
          name: 'waiting-on-dep',
          variables: {},
          options: { dependsOnContexts: ['otherLump/unfinished'] },
        },
        { name: 'later-finished', variables: {} },
      ]),
      lumpVariables: {},
      gitCommitMessageFn,
      projectRoot,
      baseBranch,
    });

    expect(result.success).toBe(true);
    if (!result.success) return;

    // Index bug: later-finished would read otherLump/unfinished's "toDo" and stay eligible.
    expect(result.data.map((c) => c.name)).toEqual([]);
  });

  it('keeps the scan error when the project root cannot be read and the list reads files()', async () => {
    const missingRoot = join(projectRoot, 'missing');
    const contexts = async ({ files }: { files: () => Promise<unknown> }) => {
      await files();
      return [];
    };

    const result = await getToDoContextList({
      contexts,
      lumpVariables: {},
      gitCommitMessageFn,
      projectRoot: missingRoot,
      baseBranch,
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.data.message).toContain('Failed to get code base paths');
    expect(result.data.message).toContain(`Failed to list files with git in ${missingRoot}`);
  });

  it('soft-falls to all toDo when refreshRemoteTrackingRefsFn fails', async () => {
    await git(projectRoot, 'commit --allow-empty -m "LUMP:finished-ctx"');
    await git(projectRoot, 'push origin main');

    const refreshRemoteTrackingRefsFn: RefreshRemoteTrackingRefsFn = vi.fn(async () =>
      failure('simulated refresh failure'),
    );
    const warn = vi.fn();

    const result = await getToDoContextList({
      ...listed([
        { name: 'finished-ctx', variables: {} },
        { name: 'other-todo', variables: {} },
      ]),
      lumpVariables: {},
      gitCommitMessageFn,
      projectRoot,
      baseBranch,
      refreshRemoteTrackingRefsFn,
      logger: {
        info: vi.fn(),
        warn,
        error: vi.fn(),
        verbose: vi.fn(),
        child: vi.fn(),
      },
    });

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.map((c) => c.name)).toEqual(['finished-ctx', 'other-todo']);
    expect(refreshRemoteTrackingRefsFn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalled();
  });

  it('uses injected refresh once then skipFetch status reads', async () => {
    await git(projectRoot, 'commit --allow-empty -m "LUMP:finished-ctx"');
    await git(projectRoot, 'push origin main');

    const refreshRemoteTrackingRefsFn: RefreshRemoteTrackingRefsFn = vi.fn(async () =>
      success(undefined),
    );

    const result = await getToDoContextList({
      ...listed([
        { name: 'finished-ctx', variables: {} },
        { name: 'other-todo', variables: {} },
      ]),
      lumpVariables: {},
      gitCommitMessageFn,
      projectRoot,
      baseBranch,
      refreshRemoteTrackingRefsFn,
    });

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.map((c) => c.name)).toEqual(['other-todo']);
    expect(refreshRemoteTrackingRefsFn).toHaveBeenCalledTimes(1);
  });

  it('returns only the named context, ignoring a better priority', async () => {
    const result = await getToDoContextList({
      ...listed([
        { name: 'first', variables: {}, options: { priority: 1 } },
        { name: 'named', variables: { FILE: 'named.ts' }, options: { priority: 9 } },
      ]),
      lumpVariables: {},
      gitCommitMessageFn,
      projectRoot,
      baseBranch,
      contextName: 'named',
    });

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data).toEqual([
      { name: 'named', variables: { FILE: 'named.ts' }, options: { priority: 9 } },
    ]);
  });

  it('returns the named context when its dependency is finished', async () => {
    await git(projectRoot, 'commit --allow-empty -m "LUMP:dep"');
    await git(projectRoot, 'push origin main');

    const result = await getToDoContextList({
      ...listed([
        { name: 'sooner', variables: {}, options: { priority: 0 } },
        {
          name: 'named',
          variables: {},
          options: { priority: 5, dependsOnContexts: ['dep'] },
        },
      ]),
      lumpVariables: {},
      gitCommitMessageFn,
      projectRoot,
      baseBranch,
      contextName: 'named',
    });

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.map((c) => c.name)).toEqual(['named']);
  });

  it('fails when the named context is waiting on dependsOnContexts', async () => {
    const result = await getToDoContextList({
      ...listed([
        { name: 'sooner', variables: {}, options: { priority: 0 } },
        {
          name: 'named',
          variables: {},
          options: { dependsOnContexts: ['dep', 'other'] },
        },
      ]),
      lumpVariables: {},
      gitCommitMessageFn,
      projectRoot,
      baseBranch,
      contextName: 'named',
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.data.code).toBe('contextName');
    expect(result.data.message).toBe(
      'Context "named" is waiting on dependsOnContexts: dep, other.',
    );
  });

  it('fails when the named context is already finished', async () => {
    await git(projectRoot, 'commit --allow-empty -m "LUMP:named"');
    await git(projectRoot, 'push origin main');

    const result = await getToDoContextList({
      ...listed([
        { name: 'named', variables: {} },
        { name: 'other', variables: {} },
      ]),
      lumpVariables: {},
      gitCommitMessageFn,
      projectRoot,
      baseBranch,
      contextName: 'named',
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.data.message).toBe('Context "named" is not toDo (it is finished).');
  });

  it('fails when the named context is not in the context list', async () => {
    const result = await getToDoContextList({
      ...listed([{ name: 'other', variables: {} }]),
      lumpVariables: {},
      gitCommitMessageFn,
      projectRoot,
      baseBranch,
      contextName: 'missing',
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.data.message).toBe('Context "missing" is not in the context list.');
  });

  it('passes trigger to the contexts function (default run)', async () => {
    const triggers: string[] = [];
    const contexts = vi.fn(async ({ trigger }: { trigger: string }) => {
      triggers.push(trigger);
      return [{ name: 'a', variables: {} }];
    });
    const sourcing = { contexts };
    await getToDoContextList({ ...sourcing, lumpVariables: {}, gitCommitMessageFn, projectRoot, baseBranch });
    await getToDoContextList({
      ...sourcing,
      lumpVariables: {},
      gitCommitMessageFn,
      projectRoot,
      baseBranch,
      trigger: 'cron',
    });
    expect(triggers).toEqual(['run', 'cron']);
  });

  // contexts: unskip in the impl stage.
  describe('through contexts', () => {
    it('runs a function that skips files() on a projectRoot whose scan would fail', async () => {
      const outsideGit = await mkdtemp(join(tmpdir(), 'todo-ctx-nogit-'));
      try {
        const result = await getToDoContextList({
          contexts: async () => [{ name: 'no-walk', variables: {} }],
          lumpVariables: {},
          gitCommitMessageFn,
          projectRoot: outsideGit,
          baseBranch,
        });

        expect(result.success).toBe(true);
        if (!result.success) return;
        expect(result.data.map((context) => context.name)).toEqual(['no-walk']);
      } finally {
        await rm(outsideGit, { recursive: true, force: true });
      }
    });

    it('passes discoveryBranch to the function, baseBranch when omitted', async () => {
      const branches: string[] = [];
      const contexts = async ({ discoveryBranch }: { discoveryBranch: string }) => {
        branches.push(discoveryBranch);
        return [];
      };
      const common = { contexts, lumpVariables: {}, gitCommitMessageFn, projectRoot, baseBranch };

      await getToDoContextList({ ...common, discoveryBranch: 'lump/feature/base' });
      await getToDoContextList(common);

      expect(branches).toEqual(['lump/feature/base', 'main']);
    });

    it('fails with the validation message naming the context', async () => {
      const result = await getToDoContextList({
        contexts: [{ name: 'ctx', variables: { when: new Date(0) } }],
        lumpVariables: {},
        gitCommitMessageFn,
        projectRoot,
        baseBranch,
      });

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.data.message).toMatch(/^Context "ctx": variables\.when is not a JSON value/);
    });
  });

  describe('getReservedContextList', () => {
    it('keeps toDo reserved contexts in reserved order with persisted variables and drops branchPushed/unmet deps', async () => {
      await git(projectRoot, 'checkout -b lump/test/pushed');
      await git(projectRoot, 'commit --allow-empty -m "LUMP:pushed"');
      await git(projectRoot, 'push origin lump/test/pushed');
      await git(projectRoot, 'checkout main');

      const result = await getReservedContextList({
        reservedContexts: [
          { name: 'pushed', variables: { v: 'p' } },
          { name: 'blocked', variables: {}, options: { dependsOnContexts: ['dep'] } },
          { name: 'second', variables: { v: '2' }, options: { priority: 9 } },
          { name: 'first', variables: { v: '1' }, options: { priority: 1 } },
        ],
        lumpVariables: {},
        gitCommitMessageFn,
        projectRoot,
        baseBranch,
      });

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.data.contexts).toEqual([
        { name: 'second', variables: { v: '2' }, options: { priority: 9 } },
        { name: 'first', variables: { v: '1' }, options: { priority: 1 } },
      ]);
      expect(result.data.droppedContexts).toEqual([
        { name: 'pushed', reason: 'Context "pushed" is not toDo (it is branchPushed).' },
        { name: 'blocked', reason: 'Context "blocked" is waiting on dependsOnContexts: dep.' },
      ]);
    });

    it('rejects duplicate or invalid reservedContexts via validateContexts', async () => {
      const dup = await getReservedContextList({
        reservedContexts: [
          { name: 'same', variables: {} },
          { name: 'same', variables: {} },
        ],
        lumpVariables: {},
        gitCommitMessageFn,
        projectRoot,
        baseBranch,
      });
      expect(dup.success).toBe(false);
      if (!dup.success) expect(dup.data.message).toContain('Duplicate context name');

      const badVar = await getReservedContextList({
        reservedContexts: [{ name: 'bad', variables: { when: new Date(0) as never } }],
        lumpVariables: {},
        gitCommitMessageFn,
        projectRoot,
        baseBranch,
      });
      expect(badVar.success).toBe(false);
      if (!badVar.success) expect(badVar.data.message).toMatch(/^Context "bad": variables\.when is not a JSON value/);
    });
  });
});
