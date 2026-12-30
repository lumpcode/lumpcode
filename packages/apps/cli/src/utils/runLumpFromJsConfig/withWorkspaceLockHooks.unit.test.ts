import type { SetupWorkspaceFn } from '@lumpcode/core';
import { describe, expect, it } from 'vitest';

import { expectSuccess, useTempDir } from '../../testing';
import { noopLogger } from '../noopLogger';
import { acquireWorkspacePathLock } from '../workspacePathLock';
import {
  createWorkspaceLockSession,
  releaseWorkspaceLockSession,
  releaseWorkspaceLockSessionSync,
  withWorkspaceLockHooks,
} from './withWorkspaceLockHooks';

describe('withWorkspaceLockHooks', () => {
  const globalConfigFolderPath = useTempDir('lump-lock-hooks-');
  const executionWorkspacePath = useTempDir('lump-lock-hooks-exec-');

  const setupInput = {
    baseBranch: 'main',
    branchName: 'lump/my-lump/ctx1',
    contextList: [{ name: 'ctx1', variables: {} }],
  };

  function makeInnerSetup(): SetupWorkspaceFn {
    return async () => ({
      command: 'echo setup',
      workspacePath: executionWorkspacePath(),
    });
  }

  function makeCtx(overrides: Partial<Parameters<typeof withWorkspaceLockHooks>[0]['ctx']> = {}) {
    return {
      mode: 'shared' as const,
      executionWorkspacePath: executionWorkspacePath(),
      globalConfigFolderPath: globalConfigFolderPath(),
      lumpName: 'my-lump',
      logger: noopLogger,
      ...overrides,
    };
  }

  it('acquires path lock for shared mode', async () => {
    const session = createWorkspaceLockSession();
    const wrapped = withWorkspaceLockHooks({
      setupWorkspaceFn: makeInnerSetup(),
      session,
      ctx: makeCtx(),
    });

    await wrapped(setupInput);

    expect(session.releaseBranchPathLock).toBeTypeOf('function');

    await releaseWorkspaceLockSession(session);
  });

  it('shared mode ignores worktree strategy on a non-lump branch', async () => {
    const session = createWorkspaceLockSession();
    const wrapped = withWorkspaceLockHooks({
      setupWorkspaceFn: makeInnerSetup(),
      session,
      ctx: makeCtx(),
    });

    await expect(
      wrapped({
        ...setupInput,
        branchName: 'feature/shared-in-place-run',
      }),
    ).resolves.toMatchObject({ workspacePath: executionWorkspacePath() });

    expect(session.releaseBranchPathLock).toBeTypeOf('function');

    await releaseWorkspaceLockSession(session);
  });

  it('waits for another run holding the checkout path lock, then runs setup', async () => {
    const held = await acquireWorkspacePathLock({
      globalConfigFolderPath: globalConfigFolderPath(),
      workspacePath: executionWorkspacePath(),
      lumpName: 'other-run',
      mode: 'fail',
    });
    expectSuccess(held);
    const session = createWorkspaceLockSession();
    let innerCalled = false;
    const wrapped = withWorkspaceLockHooks({
      setupWorkspaceFn: async (input) => {
        innerCalled = true;
        return makeInnerSetup()(input);
      },
      session,
      ctx: makeCtx(),
    });

    const waiting = wrapped(setupInput);
    await held.data();
    await waiting;

    expect(innerCalled).toBe(true);
    expect(session.releaseBranchPathLock).toBeTypeOf('function');
    await releaseWorkspaceLockSession(session);
  });

  it('releaseWorkspaceLockSessionSync clears held path locks', async () => {
    const session = createWorkspaceLockSession();
    const wrapped = withWorkspaceLockHooks({
      setupWorkspaceFn: makeInnerSetup(),
      session,
      ctx: makeCtx(),
    });
    await wrapped(setupInput);
    expect(session.releaseBranchPathLock).toBeTypeOf('function');

    releaseWorkspaceLockSessionSync(session);
    expect(session.releaseBranchPathLock).toBeUndefined();

    const reacquired = await acquireWorkspacePathLock({
      globalConfigFolderPath: globalConfigFolderPath(),
      workspacePath: executionWorkspacePath(),
      lumpName: 'after-sync',
      mode: 'fail',
    });
    expect(reacquired.success).toBe(true);
    if (reacquired.success) await reacquired.data();
  });
});
