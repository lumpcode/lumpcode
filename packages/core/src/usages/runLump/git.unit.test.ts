/**
 * git-input: `WorkflowInput.git` threaded by `runLump` (unlocked core fallback, `RunLumpInput.createGit`).
 */
import { execSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getContextStatus } from '../../helpers/getContextStatus';
import type { ContextResult, CreateGitInput, Git, WorkflowFn, WorkflowInput } from '../../types';
import { shellSingleQuote } from '../../utils';
import {
  defaultGitAddCommitFn,
  defaultGitCommitMessageFn,
  defaultGitPushFn,
} from './defaultInjectedFns';
import { runLump } from './main';

const WORK_BRANCH = 'lump/test/ctx';

/** `WorkflowInput.git` lands with the impl; read it through this until then. */
type WithGit = WorkflowInput & { git: Git };

describe('runLump workflow git (git-input)', () => {
  let projectRoot: string;
  let remoteDir: string;

  function git(args: string, cwd = projectRoot): string {
    return execSync(`git ${args}`, { cwd, stdio: 'pipe' }).toString().trim();
  }

  function rev(ref: string, cwd = projectRoot): string | undefined {
    try {
      return git(`rev-parse --verify -q ${ref}`, cwd);
    } catch {
      return undefined;
    }
  }

  async function run(workflow: (input: WithGit) => ReturnType<WorkflowFn>, extra: Record<string, unknown> = {}) {
    const teardown: ContextResult[] = [];
    const result = await runLump({
      projectRoot,
      baseBranch: 'main',
      branchFn: async () => WORK_BRANCH,
      contexts: [{ name: 'ctx', variables: {} }],
      gitAddCommitFn: defaultGitAddCommitFn,
      gitPushFn: defaultGitPushFn,
      gitCommitMessageFn: defaultGitCommitMessageFn,
      getKeepHistoryFilePathFn: () => undefined as string | undefined,
      setupWorkspaceFn: async (hookInput: { branchName: string }) => ({
        command: `git switch -C ${shellSingleQuote(hookInput.branchName)}`,
        workspacePath: projectRoot,
      }),
      teardownWorkspaceFn: async (hookInput: { contextResults: ContextResult[] }) => {
        teardown.push(...hookInput.contextResults);
        return 'git switch main';
      },
      workflow: workflow as unknown as WorkflowFn,
      ...extra,
    });
    return { result, teardown };
  }

  beforeEach(async () => {
    projectRoot = await mkdtemp(join(tmpdir(), 'workflow-git-'));
    remoteDir = await mkdtemp(join(tmpdir(), 'workflow-git-remote-'));
    git('init -b main');
    git('config user.email "test@test.com"');
    git('config user.name "Test"');
    git('commit --allow-empty -m init');
    git('init --bare', remoteDir);
    git(`remote add origin ${shellSingleQuote(remoteDir)}`);
    git('push -u origin main');
  });

  afterEach(async () => {
    await rm(projectRoot, { recursive: true, force: true });
    await rm(remoteDir, { recursive: true, force: true });
  });

  describe('unlocked core fallback (no createGit)', () => {
    it.skip('exposes git with fetch, commit and push on WorkflowInput', async () => {
      const seen: string[] = [];
      const { result } = await run(async ({ git: g }) => {
        seen.push(typeof g.fetch, typeof g.commit, typeof g.push);
        return { push: false };
      });
      expect(result.success).toBe(true);
      expect(seen).toEqual(['function', 'function', 'function']);
    });

    it.skip('commit stages everything and reports committed only when the staged diff is non-empty', async () => {
      const outcomes: boolean[] = [];
      const { result } = await run(async ({ git: g }) => {
        outcomes.push((await g.commit({ message: 'nothing yet' })).committed);
        await writeFile(join(projectRoot, 'new.txt'), 'hi\n');
        outcomes.push((await g.commit({ message: 'add new.txt' })).committed);
        return { push: false };
      });
      expect(result.success).toBe(true);
      expect(outcomes).toEqual([false, true]);
    });

    it.skip('commit rejects an empty trimmed message', async () => {
      const errors: string[] = [];
      await run(async ({ git: g }) => {
        await writeFile(join(projectRoot, 'x.txt'), 'x\n');
        await g.commit({ message: '   ' }).catch((error: Error) => errors.push(error.message));
        return { push: false };
      });
      expect(errors).toHaveLength(1);
    });

    it.skip('push requires "to", validates it, and refuses the run\'s own work branch', async () => {
      const errors: string[] = [];
      await run(async ({ git: g }) => {
        await g.push().catch((error: Error) => errors.push(error.message));
        await g.push({ to: 'bad..name' }).catch((error: Error) => errors.push(error.message));
        await g.push({ to: WORK_BRANCH }).catch((error: Error) => errors.push(error.message));
        return { push: false };
      });
      expect(errors).toHaveLength(3);
      expect(errors[2]).toContain(`git.push cannot push the run's own work branch "${WORK_BRANCH}"`);
      expect(rev(`refs/heads/${WORK_BRANCH}`, remoteDir)).toBeUndefined();
    });

    it.skip('fetch refreshes origin tracking refs', async () => {
      const other = await mkdtemp(join(tmpdir(), 'workflow-git-other-'));
      try {
        git(`clone -q ${shellSingleQuote(remoteDir)} .`, other);
        git('config user.email t@t.t', other);
        git('config user.name T', other);
        git('commit --allow-empty -m remote-only', other);
        git('push -q origin HEAD:refs/heads/feature/x', other);
        const remoteTip = rev('HEAD', other);

        let fetched = false;
        const { result } = await run(async ({ git: g }) => {
          await g.fetch(['feature/x']);
          fetched = true;
          return { push: false };
        });
        expect(result.success).toBe(true);
        expect(fetched).toBe(true);
        expect(rev('refs/remotes/origin/feature/x')).toBe(remoteTip);
      } finally {
        await rm(other, { recursive: true, force: true });
      }
    });

    it.skip('git.commit + git.push({ to: otherBranch }) with push: false keeps the commit on otherBranch and resets the worktree', async () => {
      const headBefore = rev('HEAD');
      let pushedSha: string | undefined;
      const { result, teardown } = await run(async ({ git: g }) => {
        await writeFile(join(projectRoot, 'coord.txt'), 'coordinator work\n');
        expect((await g.commit({ message: 'Coordinator update' })).committed).toBe(true);
        pushedSha = rev('HEAD');
        await g.push({ to: 'feature/umbrella' });
        return { push: false };
      });

      expect(result.success).toBe(true);
      expect(teardown[0]?.outcome).toBe('notPushed');
      expect(pushedSha).toBeDefined();
      expect(rev('refs/heads/feature/umbrella', remoteDir)).toBe(pushedSha);
      expect(git(`log -1 --format=%s ${pushedSha}`)).toBe('Coordinator update');
      // gitDiscardFn reset the work branch back to headBeforeContext: the unpushed commit is gone.
      expect(rev(`refs/heads/${WORK_BRANCH}`)).toBe(headBefore);
      expect(rev(`refs/heads/${WORK_BRANCH}`, remoteDir)).toBeUndefined();
      expect(
        await getContextStatus({
          contextName: 'ctx',
          gitCommitMessageFn: defaultGitCommitMessageFn,
          projectRoot,
          baseBranch: 'main',
        }),
      ).toBe('toDo');
    });
  });

  describe('RunLumpInput.createGit', () => {
    it.skip('builds WorkflowInput.git from createGit with the workspace and work branch', async () => {
      const calls: CreateGitInput[] = [];
      const injected: Git = {
        fetch: async () => {},
        commit: async () => ({ committed: false }),
        push: async () => {},
      };
      let received: Git | undefined;
      const { result } = await run(
        async ({ git: g }) => {
          received = g;
          return { push: false };
        },
        {
          createGit: (input: CreateGitInput) => {
            calls.push(input);
            return injected;
          },
        },
      );

      expect(result.success).toBe(true);
      expect(received).toBe(injected);
      expect(calls).toEqual([
        expect.objectContaining({ projectRoot, workspacePath: projectRoot, workBranch: WORK_BRANCH }),
      ]);
    });
  });
});
