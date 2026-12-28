import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { getGitCommitMessage } from '@lumpcode/cli-utils';
import {
  type BranchName,
  type FollowupBranch,
  type FollowupState,
  formatFollowupCommitMessage,
  type JsonValue,
  parseFollowupCommitContexts,
  type WorkspacePath,
} from '@lumpcode/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { listenPrComments, type PrCommentsListener } from './listenPrComments';
import { openPr, type OpenPrContext } from './openPr';
import { type FakeGh, ghComment, installFakeGh } from './testing/fakeGh';

const describePosix = process.platform === 'win32' ? describe.skip : describe;
const LUMP = 'fl';
const BRANCH = 'lump/fl/a';

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/**
 * The slice of `FollowupInput` the loop uses, over a real clone: `once` and `state` in memory,
 * `contexts.ofCommit` by `LUMP:` / `LUMP followup:` marker, `git.commit` / `git.push` to the work branch.
 */
function followupSlice(workspacePath: string, contexts: OpenPrContext[]) {
  const onceValues = new Map<string, JsonValue>();
  const stateValues = new Map<string, JsonValue>();
  const state: FollowupState = {
    get: async <T extends JsonValue = JsonValue>(key: string) => stateValues.get(key) as T | undefined,
    set: async (key, value) => {
      stateValues.set(key, structuredClone(value));
    },
    delete: async (key) => {
      stateValues.delete(key);
    },
  };
  return {
    stateValues,
    state,
    async once<T extends JsonValue>(fn: () => Promise<T>, key: string): Promise<T> {
      if (!onceValues.has(key)) onceValues.set(key, await fn());
      return onceValues.get(key) as T;
    },
    contexts: Object.assign([...contexts], {
      async ofCommit(sha: string) {
        const message = git(workspacePath, 'log', '-1', '--format=%B', sha);
        const byMarker = contexts.find((c) => message.split('\n')[0] === getGitCommitMessage({ lumpName: LUMP, contextName: c.context.name }));
        const [followupName] = parseFollowupCommitContexts({ message, lumpName: LUMP });
        return byMarker ?? contexts.find((c) => c.context.name === followupName);
      },
    }),
    git: {
      async commit(input: { message: string; context: OpenPrContext }) {
        git(workspacePath, 'add', '-A');
        git(workspacePath, 'commit', '-m', formatFollowupCommitMessage({
          message: input.message,
          lumpName: LUMP,
          contextName: input.context.context.name,
        }));
      },
      async push() {
        git(workspacePath, 'push', 'origin', `HEAD:${BRANCH}`);
      },
    },
  };
}

describePosix('openPr + listenPrComments followup loop (fake gh, real git)', () => {
  let gh: FakeGh;
  let root: string;
  let remote: string;
  let workspacePath: WorkspacePath;
  let listener: PrCommentsListener | undefined;

  beforeEach(async () => {
    gh = await installFakeGh();
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pr-followup-loop-')));
    remote = path.join(root, 'remote.git');
    workspacePath = path.join(root, 'ws') as WorkspacePath;
    git(root, 'init', '--bare', '-b', 'dev', remote);
    git(root, 'clone', remote, workspacePath);
    git(workspacePath, 'config', 'user.email', 'test@example.com');
    git(workspacePath, 'config', 'user.name', 'test');
    git(workspacePath, 'symbolic-ref', 'HEAD', 'refs/heads/dev');
    await fs.writeFile(path.join(workspacePath, 'README.md'), 'base\n');
    git(workspacePath, 'add', '-A');
    git(workspacePath, 'commit', '-m', 'init');
    git(workspacePath, 'push', 'origin', 'dev');
    git(workspacePath, 'checkout', '-b', BRANCH);
    await fs.writeFile(path.join(workspacePath, 'a.ts'), 'export const a = 1;\n');
    git(workspacePath, 'add', '-A');
    git(workspacePath, 'commit', '-m', getGitCommitMessage({ lumpName: LUMP, contextName: 'a' }));
    git(workspacePath, 'push', 'origin', BRANCH);
  });

  afterEach(async () => {
    listener?.stop();
    await gh.cleanup();
    await fs.rm(root, { recursive: true, force: true });
  });

  it('once(openPr) -> review comment -> contexts.ofCommit -> git.commit + git.push with the followup marker', async () => {
    let closed = false;
    const branch: FollowupBranch = {
      name: BRANCH as BranchName,
      baseBranch: 'dev' as BranchName,
      isClosed: async () => closed,
    };
    const contexts: OpenPrContext[] = [{ context: { name: 'a', variables: {} }, result: { succeeded: true, push: true }, pushed: true }];
    const f = followupSlice(workspacePath, contexts);

    const pr = await f.once(() => openPr({ provider: 'github', branch, contexts: f.contexts, workspacePath }), 'open-pr');
    expect(pr).toEqual({ succeeded: true, id: '1', url: 'https://github.com/org/repo/pull/1', created: true });
    if (!pr.succeeded) throw new Error(pr.error);
    expect((await gh.readState()).prs[0]).toMatchObject({ head: BRANCH, base: 'dev', title: 'LUMP: fl - a' });

    const markerSha = git(workspacePath, 'rev-parse', 'HEAD');
    await gh.updateState((state) => {
      state.comments[pr.id] = [[ghComment({ id: 501, body: 'rename a to b', commit_id: markerSha })]];
    });

    const resolved: string[] = [];
    listener = listenPrComments({
      provider: 'github',
      prId: pr.id,
      branch,
      workspacePath,
      state: f.state,
      pollIntervalMs: 25,
    }, async (comment) => {
      const target = await f.contexts.ofCommit(comment.commitSha);
      if (!target) throw new Error(`no context for ${comment.commitSha}`);
      resolved.push(target.context.name);
      await fs.writeFile(path.join(workspacePath, 'a.ts'), 'export const b = 1;\n');
      await f.git.commit({ message: `fix: ${comment.body}`, context: target });
      await f.git.push();
      closed = true;
    });

    await vi.waitFor(() => expect(f.stateValues.get('listen-pr-comments')).toEqual(['501']), { timeout: 10_000 });
    expect(resolved).toEqual(['a']);
    const pushedBody = execFileSync('git', ['--git-dir', remote, 'log', '-1', '--format=%B', BRANCH], { encoding: 'utf8' }).trim();
    expect(parseFollowupCommitContexts({ message: pushedBody, lumpName: LUMP })).toEqual(['a']);

    const again = await f.once(() => openPr({ provider: 'github', branch, contexts: f.contexts, workspacePath }), 'open-pr');
    expect(again).toEqual(pr);
    expect((await gh.calls()).filter((c) => c.args[0] === 'pr' && c.args[1] === 'create')).toHaveLength(1);
  });

  it.skip('git.commit pushes a clean subject with the LUMP-Followup trailer in the body', async () => {
    const f = followupSlice(workspacePath, [{ context: { name: 'a', variables: {} }, result: { succeeded: true, push: true }, pushed: true }]);
    await fs.writeFile(path.join(workspacePath, 'a.ts'), 'export const b = 1;\n');
    await f.git.commit({ message: 'fix: rename a to b', context: f.contexts[0]! });
    await f.git.push();
    const log = (format: string) => execFileSync('git', ['--git-dir', remote, 'log', '-1', `--format=${format}`, BRANCH], { encoding: 'utf8' }).trim();
    expect(log('%s')).toBe('fix: rename a to b');
    expect(log('%B')).toBe('fix: rename a to b\n\nLUMP-Followup: fl - a');
  });
});
