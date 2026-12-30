import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import { expectFailure, expectSuccess, useTempDir } from '../../testing';
import { acquireWorkspacePathLock } from './main';

describe('workspacePathLock', () => {
  const globalConfigFolderPath = useTempDir('lump-path-lock-global-');
  const workspacePath = path.join(os.tmpdir(), 'lump-path-lock-spec-test');

  it('uses workspace-path-locks subdir and workspacePathBusy code', async () => {
    const acquired = await acquireWorkspacePathLock({
      globalConfigFolderPath: globalConfigFolderPath(),
      workspacePath,
      lumpName: 'lump-a',
      mode: 'fail',
    });
    expectSuccess(acquired);

    expect(await fs.readdir(path.join(globalConfigFolderPath(), 'workspace-path-locks'))).not.toHaveLength(0);

    const second = await acquireWorkspacePathLock({
      globalConfigFolderPath: globalConfigFolderPath(),
      workspacePath,
      lumpName: 'lump-b',
      mode: 'fail',
    });
    expectFailure(second);
    expect(second.data.code).toBe('workspacePathBusy');
    expect(second.data.workspacePath).toBe(path.resolve(workspacePath));

    await acquired.data();
  });
});
