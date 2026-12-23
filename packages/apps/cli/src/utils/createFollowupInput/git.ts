import { execFile } from 'node:child_process';

import type { Git } from '@lumpcode/core';

import { DEFAULT_GIT_NETWORK_TIMEOUT_MS } from '../refreshRemoteTrackingRefs';

/** Runs git and resolves its stdout; rejects on a non-zero exit (no terminal prompt). */
export function gitStdout(cwd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', args, {
      cwd,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      timeout: DEFAULT_GIT_NETWORK_TIMEOUT_MS,
      maxBuffer: 16 * 1024 * 1024,
    }, (error, stdout, stderr) => {
      if (error) reject(new Error(`git ${args[0]} failed: ${String(stderr).trim() || error.message}`));
      else resolve(String(stdout));
    });
  });
}

/** `git` with one transcript line per call (`createCliGit` emits no output of its own). */
export function transcribeGit<C>(git: Git<C>, note: (message: string) => void): Git<C> {
  async function noted<T>(label: string, run: () => Promise<T>, done: (value: T) => string = () => label): Promise<T> {
    try {
      const value = await run();
      note(done(value));
      return value;
    } catch (error) {
      note(`${label} failed: ${error instanceof Error ? error.message : String(error)}`);
      throw error;
    }
  }
  return {
    fetch: (refs) => noted(`git fetch${refs ? ` ${refs.join(' ')}` : ''}`, () => git.fetch(refs)),
    commit: (commit) => noted('git commit', () => git.commit(commit), ({ committed }) => (committed ? `git commit: ${commit.message}` : 'git commit: nothing to commit')),
    push: (push) => noted(`git push${push?.to ? ` ${push.to}` : ''}${push?.force ? ' --force' : ''}`, () => git.push(push)),
  };
}
