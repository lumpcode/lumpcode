import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { runGitCommand } from './main';

describe('runGitCommand', () => {
  let cwd: string;

  beforeAll(async () => {
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'run-git-command-'));
    await runGitCommand({ cwd, args: ['init', '-q', '-b', 'main'] });
  });

  afterAll(async () => {
    await fs.rm(cwd, { recursive: true, force: true });
  });

  it('resolves untrimmed stdout on success', async () => {
    const result = await runGitCommand({ cwd, args: ['symbolic-ref', 'HEAD'] });
    expect(result).toEqual({ success: true, data: 'refs/heads/main\n' });
  });

  it('resolves a Failure naming every arg and carrying stderr', async () => {
    const result = await runGitCommand({ cwd, args: ['rev-parse', '--verify', 'refs/heads/missing'] });
    expect(result.success).toBe(false);
    expect(result.data).toMatch(/^git rev-parse --verify refs\/heads\/missing failed: /);
    expect(result.data).toContain('fatal:');
  });

  it('resolves a timed-out Failure when git outlives timeoutMs', async () => {
    const result = await runGitCommand({ cwd, args: ['-c', 'alias.hang=!sleep 5', 'hang'], timeoutMs: 100 });
    expect(result).toEqual({ success: false, data: 'git -c timed out after 100 ms' });
  });

  it('resolves a Failure when the signal is aborted', async () => {
    const result = await runGitCommand({ cwd, args: ['status'], signal: AbortSignal.abort() });
    expect(result.success).toBe(false);
  });
});
