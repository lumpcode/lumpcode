import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import { execGit } from '../execGit';
import { initBareRemoteAndCheckout } from './main';

const tempDir = (prefix: string) => fs.mkdtemp(path.join(os.tmpdir(), prefix));

describe('initBareRemoteAndCheckout', () => {
  it('pushes the initial commit to a bare origin and tracks it', async () => {
    const projectRoot = await tempDir('lump-init-bare-project-');
    const remoteDir = await tempDir('lump-init-bare-remote-');
    initBareRemoteAndCheckout({ projectRoot, remoteDir, branch: 'dev' });

    expect(execGit('rev-parse --is-bare-repository', remoteDir)).toBe('true');
    expect(execGit('rev-parse --abbrev-ref dev@{upstream}', projectRoot)).toBe('origin/dev');
    expect(execGit('rev-parse dev', remoteDir)).toBe(execGit('rev-parse HEAD', projectRoot));
  });

  it.each(['remoteDir', 'projectRoot'] as const)('throws and does not init when %s is not under os.tmpdir()', async (leakedField) => {
    const leaked = path.join(process.cwd(), `leaked-bare-${leakedField}`);
    const other = await tempDir('lump-init-bare-other-');
    const dirs = leakedField === 'remoteDir' ? { projectRoot: other, remoteDir: leaked } : { projectRoot: leaked, remoteDir: other };

    expect(() => initBareRemoteAndCheckout(dirs)).toThrow(/os\.tmpdir/);
    expect(await fs.readdir(other)).toEqual([]);
  });
});
