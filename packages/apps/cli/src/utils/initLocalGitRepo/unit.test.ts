import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import { execGit } from '../execGit';
import { initLocalGitRepo } from './main';

describe('initLocalGitRepo', () => {
  it('creates a repo on the given branch with identity and an empty initial commit', async () => {
    const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'lump-init-local-'));
    initLocalGitRepo({ cwd, branch: 'dev', userEmail: 'e2e@t.com', userName: 'E2E', initialCommitMessage: 'bootstrap' });

    expect(execGit('rev-parse --abbrev-ref HEAD', cwd)).toBe('dev');
    expect(execGit('log -1 --format="%s|%ae|%an"', cwd)).toBe('bootstrap|e2e@t.com|E2E');
  });

  it('throws and does not init when cwd is not under os.tmpdir()', async () => {
    const leaked = path.join(process.cwd(), 'leaked-local-git');
    expect(() => initLocalGitRepo({ cwd: leaked })).toThrow(/os\.tmpdir/);
    await expect(fs.stat(leaked)).rejects.toThrow();
  });
});
