import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import { execGit } from '../execGit';
import { initBareRemoteAndCheckout } from '../initBareRemoteAndCheckout';
import { gitCommitAllAndPush } from './main';

describe('gitCommitAllAndPush', () => {
  it('commits staged work, falls back to an empty commit, and pushes both', async () => {
    const projectRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'lump-commit-push-'));
    const remoteDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lump-commit-push-remote-'));
    initBareRemoteAndCheckout({ projectRoot, remoteDir });

    await fs.writeFile(path.join(projectRoot, 'a.txt'), 'a\n');
    gitCommitAllAndPush({ cwd: projectRoot, message: 'work' });
    gitCommitAllAndPush({ cwd: projectRoot, message: 'empty' });

    expect(execGit('log --format=%s main', remoteDir).split('\n')).toEqual(['empty', 'work', 'init']);
    expect(execGit('show --name-only --format= main~1', remoteDir)).toBe('a.txt');
  });
});
