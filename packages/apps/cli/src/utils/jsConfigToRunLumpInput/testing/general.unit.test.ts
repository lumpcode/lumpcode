import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

import { shellSingleQuote, type WorkflowInput } from '@lumpcode/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LUMP_BRANCH_PREFIX, LUMP_COMMIT_PREFIX } from '../../../consts';
import { expectSuccess } from '../../../testing';
import type { LumpJsConfig } from '../../../types';
import type { LumpCommitMessageFnInput } from '../../../types/LumpJsConfig';
import { atDirectory } from '../../atDirectory';
import { createTempTestDirs, removeTempTestDirs } from '../../createTempTestDirs';
import { execGit } from '../../execGit';
import { initLocalGitRepo } from '../../initLocalGitRepo';
import { loadWorkflowCommandModule } from '../helpers';
import { jsConfigToRunLumpInput } from '../main';
import {
  assertSuccess,
  DEFAULT_TEST_GLOBAL_CONFIG,
  DEFAULT_TEST_LOCAL_CONFIG,
  DEFAULT_TEST_PROJECT_BASE_BRANCH,
  DEFAULT_TEST_WORKSPACE,
  makeConfig,
  resolveJsConf,
  type RunLumpInputWithContexts,
  stubWorkflow,
} from './testHelpers';

describe('jsConfigToRunLumpInput', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should produce a valid RunLumpInput from a minimal config (baseBranch from projectBaseBranch)', async () => {
    const data = assertSuccess(await resolveJsConf({}));
    expect(data.baseBranch).toBe('main');
    expect(data.projectRoot).toBe('/tmp/project');
    expect(data.workflow).toBe(stubWorkflow);
    expect(typeof data.branchFn).toBe('function');
    expect(typeof data.setupWorkspaceFn).toBe('function');
    expect(typeof data.teardownWorkspaceFn).toBe('function');
  });

  it('sets RunLumpInput.contexts and the concrete discoveryBranch', async () => {
    const data = assertSuccess(await resolveJsConf({})) as RunLumpInputWithContexts;
    expect(data.contexts).toBeDefined();
    expect(data.discoveryBranch).toBe('main');
  });

  it('should let lump-level baseBranch override projectBaseBranch', async () => {
    const data = assertSuccess(
      await resolveJsConf({ baseBranch: 'release/2.0' }, { projectBaseBranch: 'main' }),
    );
    expect(data.baseBranch).toBe('release/2.0');
  });

  describe('auto-generated setupWorkspaceFn / teardownWorkspaceFn', () => {
    it('dedicated without an execution worktree (lump-plan) shows the executor\'s switch in the worktree fixed for the branch', async () => {
      const data = assertSuccess(
        await resolveJsConf({ baseBranch: 'release/2.0' }, { executionWorkspacePath: '/wkspace', projectBaseBranch: 'main' }),
      );

      const setupOut = await data.setupWorkspaceFn!({
        baseBranch: 'release/2.0',
        branchName: 'lump/foo/ctx',
        contextList: [{ name: 'ctx', variables: {} }],
      });
      const worktree = path.join(path.resolve('/wkspace'), '.lumpcode', 'worktrees', 'lump', 'foo', 'ctx');
      expect(setupOut.workspacePath).toBe(worktree);
      expect(setupOut.command).toBe(atDirectory(worktree, `git switch -C ${shellSingleQuote('lump/foo/ctx')} ${shellSingleQuote('origin/release/2.0')}`));
      expect(setupOut.command).not.toContain('worktree add');
      expect(await data.teardownWorkspaceFn!({
        baseBranch: 'release/2.0',
        branchName: 'lump/foo/ctx',
        contextList: [{ name: 'ctx', variables: {} }],
        workspacePath: worktree,
      })).toBe('');
    });

    it('executionWorktreePath switches the executor\'s existing worktree in place and teardown leaves it', async () => {
      const worktree = '/wkspace/.lumpcode/worktrees/lump/foo/ctx';
      const data = assertSuccess(
        await resolveJsConf({}, { executionWorkspacePath: worktree, executionWorktreePath: worktree }),
      );
      const setupOut = await data.setupWorkspaceFn!({
        baseBranch: 'main',
        branchName: 'lump/foo/ctx',
        contextList: [{ name: 'ctx', variables: {} }],
      });
      expect(setupOut.workspacePath).toBe(path.resolve(worktree));
      expect(setupOut.command).toContain(`git switch -C ${shellSingleQuote('lump/foo/ctx')} ${shellSingleQuote('origin/main')}`);
      expect(setupOut.command).not.toContain('worktree add');
      expect(await data.teardownWorkspaceFn!({
        baseBranch: 'main',
        branchName: 'lump/foo/ctx',
        contextList: [{ name: 'ctx', variables: {} }],
        workspacePath: worktree,
      })).toBe('');
    });
  });

  describe('gitCommitMessageFn', () => {
    it('should namespace commit messages with lumpName', async () => {
      const data = assertSuccess(await resolveJsConf({}, { lumpName: 'migrate-vue' }));
      expect(data.gitCommitMessageFn!({
        context: { name: 'button', variables: {} },
        lumpVariables: {},
        baseBranch: 'main',
      })).toBe(`${LUMP_COMMIT_PREFIX}migrate-vue - button`);
    });

    it('should resolve cross-lump dependsOn markers from lumpName/contextName', async () => {
      const data = assertSuccess(await resolveJsConf({}, { lumpName: 'consumer' }));
      expect(data.gitCommitMessageFn!({
        context: { name: 'depLump/README', variables: {} },
        lumpVariables: {},
        baseBranch: 'main',
      })).toBe(`${LUMP_COMMIT_PREFIX}depLump - README`);
    });
  });

  describe('commitMessage', () => {
    const context = { name: 'ctx1', variables: { scope: 'api' } };
    const workflowInput = { context, lumpVariables: { model: 'x' } } as unknown as WorkflowInput;

    async function runWorkflow(overrides: Partial<LumpJsConfig>) {
      const data = assertSuccess(await resolveJsConf(overrides, { lumpName: 'my-lump' }));
      return data.workflow(workflowInput);
    }

    it('WorkflowResult.commitMessage wins and LumpJsConfig.commitMessage is not called', async () => {
      const commitMessage = vi.fn(() => 'chore: from lump');
      const returned = await runWorkflow({ commitMessage, workflow: async () => ({ commitMessage: 'feat: add flag' }) });
      expect(returned?.commitMessage).toBe('feat: add flag');
      expect(commitMessage).not.toHaveBeenCalled();
    });

    it('calls LumpJsConfig.commitMessage with the normalized result and sets result.commitMessage', async () => {
      const commitMessage = vi.fn(({ context: ctx }: LumpCommitMessageFnInput) =>
        `feat(${String(ctx.variables.scope)}): ${ctx.name}`);
      const returned = await runWorkflow({
        commitMessage,
        workflow: async () => ({ message: 'done', variables: { files: 2 } }),
      });
      expect(returned?.commitMessage).toBe('feat(api): ctx1');
      expect(returned).toMatchObject({ message: 'done', variables: { files: 2 } });
      expect(commitMessage).toHaveBeenCalledTimes(1);
      expect(commitMessage).toHaveBeenCalledWith({
        lumpName: 'my-lump',
        context,
        lumpVariables: { model: 'x' },
        baseBranch: 'main',
        result: { succeeded: true, push: true, message: 'done', variables: { files: 2 } },
      });
    });

    it('normalizes a void workflow return before calling LumpJsConfig.commitMessage', async () => {
      const commitMessage = vi.fn((_input: LumpCommitMessageFnInput) => 'feat: void');
      const returned = await runWorkflow({ commitMessage, workflow: async () => undefined });
      expect(returned?.commitMessage).toBe('feat: void');
      expect(commitMessage.mock.calls[0]?.[0]).toMatchObject({ result: { succeeded: true, push: true } });
    });

    it('falls back to LumpJsConfig.commitMessage when the workflow commitMessage is whitespace', async () => {
      const returned = await runWorkflow({ commitMessage: () => 'feat: lump', workflow: async () => ({ commitMessage: '  ' }) });
      expect(returned?.commitMessage).toBe('feat: lump');
    });

    it('omits commitMessage when LumpJsConfig.commitMessage returns whitespace', async () => {
      const returned = await runWorkflow({ commitMessage: () => ' \n ', workflow: async () => ({ message: 'done' }) });
      expect(returned?.commitMessage).toBeUndefined();
      expect(returned?.message).toBe('done');
    });

    it('skips LumpJsConfig.commitMessage on push: false in dedicated mode', async () => {
      const commitMessage = vi.fn(() => 'feat: x');
      const returned = await runWorkflow({ commitMessage, workflow: async () => ({ push: false }) });
      expect(returned?.commitMessage).toBeUndefined();
      expect(commitMessage).not.toHaveBeenCalled();
    });

    it('skips LumpJsConfig.commitMessage when the workflow throws', async () => {
      const commitMessage = vi.fn(() => 'feat: x');
      const workflow = async () => {
        throw new Error('boom');
      };
      await expect(runWorkflow({ commitMessage, workflow })).rejects.toThrow('boom');
      expect(commitMessage).not.toHaveBeenCalled();
    });
  });

  describe('keepHistory', () => {
    const ctx = { name: 'ctx', variables: {} };

    it('returns undefined when keepHistory is omitted', async () => {
      const data = assertSuccess(await resolveJsConf({}));
      expect(data.getKeepHistoryFilePathFn!(ctx)).toBeUndefined();
    });

    it('returns undefined when keepHistory is false', async () => {
      const data = assertSuccess(await resolveJsConf({ keepHistory: false }));
      expect(data.getKeepHistoryFilePathFn!(ctx)).toBeUndefined();
    });

    it('returns the per-context history path when keepHistory is true', async () => {
      const lumpName = 'my-lump';
      const data = assertSuccess(await resolveJsConf({ keepHistory: true }, { lumpName }));
      expect(data.getKeepHistoryFilePathFn!(ctx)).toBe(
        path.join('/tmp/project', '.lumpcode', 'lumps', lumpName, 'history', 'ctx.yaml'),
      );
    });
  });

  describe('branchFn resolution', () => {
    const branchFnInput = (contextName: string) => ({
      contextList: [{ name: contextName, variables: {} }],
      lumpVariables: {},
    });

    it('should use the branch name based on lumpName', async () => {
      const data = assertSuccess(await resolveJsConf(
        {},
        { lumpName: 'refactor' },
      ));
      expect(await data.branchFn(branchFnInput('header'))).toBe(`${LUMP_BRANCH_PREFIX}refactor/header`);
    });

    it('without branchSuffix (legacy path), names a multi-context branch with 8 characters of a fresh LumpExecution id, no hash', async () => {
      const data = assertSuccess(await resolveJsConf({}, { lumpName: 'refactor' }));
      const multiContextInput = {
        contextList: ['header', 'footer'].map((name) => ({ name, variables: {} })),
        lumpVariables: {},
      };
      expect(await data.branchFn(multiContextInput)).toMatch(new RegExp(`^${LUMP_BRANCH_PREFIX}refactor/[a-z0-9]{8}$`));
    });

    it('with branchSuffix, returns lump/<lump>/<branchSuffix> whatever the context list', async () => {
      const data = assertSuccess(await resolveJsConf({}, { lumpName: 'refactor', branchSuffix: 'abcd1234' }));
      expect(await data.branchFn(branchFnInput('header'))).toBe(`${LUMP_BRANCH_PREFIX}refactor/abcd1234`);
      expect(await data.branchFn({
        contextList: ['a', 'b', 'c'].map((name) => ({ name, variables: {} })),
        lumpVariables: {},
      })).toBe(`${LUMP_BRANCH_PREFIX}refactor/abcd1234`);
    });
  });

  describe('passthrough fields', () => {
    it('should pass through optional RunLumpInput fields', async () => {
      const data = assertSuccess(await resolveJsConf({ numberOfContextsPerBranch: 3, verbose: true, lumpVariables: { framework: 'vue' } }));
      expect(data.numberOfContextsPerBranch).toBe(3);
      expect(data.lumpVariables).toEqual({ framework: 'vue' });
      expect('verbose' in data).toBe(false);
    });
  });

  describe('gated git fns', () => {
    it('spreads gitAddCommitFn + gitPushFn when gitLock is set', async () => {
      const result = await jsConfigToRunLumpInput({
        config: makeConfig({}),
        lumpName: 'my-lump',
        localConfigFolderPath: DEFAULT_TEST_LOCAL_CONFIG,
        globalConfigFolderPath: DEFAULT_TEST_GLOBAL_CONFIG,
        projectBaseBranch: DEFAULT_TEST_PROJECT_BASE_BRANCH,
        executionWorkspacePath: DEFAULT_TEST_WORKSPACE,
        gitLock: {
          globalConfigFolderPath: DEFAULT_TEST_GLOBAL_CONFIG,
          gitCwd: DEFAULT_TEST_WORKSPACE,
          lumpName: 'my-lump',
          lockMode: 'fail',
        },
      });
      const data = assertSuccess(result);
      expect(typeof data.gitAddCommitFn).toBe('function');
      expect(typeof data.gitPushFn).toBe('function');
      expect('gitAddCommandFn' in data).toBe(false);
      expect('gitCommitCommandFn' in data).toBe(false);
      expect('gitPushCommandFn' in data).toBe(false);
    });

    it('omits gated git hooks when gitLock is unset', async () => {
      const data = assertSuccess(await resolveJsConf({}));
      expect(data.gitAddCommitFn).toBeUndefined();
      expect(data.gitPushFn).toBeUndefined();
    });

    it('spreads gitDiscardFn with the gated pair when gitLock is set, omits it when unset', async () => {
      const gated = assertSuccess(await jsConfigToRunLumpInput({
        config: makeConfig({}),
        lumpName: 'my-lump',
        localConfigFolderPath: DEFAULT_TEST_LOCAL_CONFIG,
        globalConfigFolderPath: DEFAULT_TEST_GLOBAL_CONFIG,
        projectBaseBranch: DEFAULT_TEST_PROJECT_BASE_BRANCH,
        executionWorkspacePath: DEFAULT_TEST_WORKSPACE,
        gitLock: {
          globalConfigFolderPath: DEFAULT_TEST_GLOBAL_CONFIG,
          gitCwd: DEFAULT_TEST_WORKSPACE,
          lumpName: 'my-lump',
          lockMode: 'fail',
        },
      }));
      expect(typeof gated.gitDiscardFn).toBe('function');

      const ungated = assertSuccess(await resolveJsConf({}));
      expect(ungated.gitDiscardFn).toBeUndefined();
    });
  });

  describe('git fns by mode, with a git repo', () => {
    const commitMessage = 'LUMP: my-lump - ctx';
    const branchName = 'lump/my-lump/ctx';
    const context = { name: 'ctx', variables: {} };
    let projectRoot: string;
    let globalConfigFolderPath: string;

    beforeEach(async () => {
      ({ projectRoot, globalConfigFolderPath } = await createTempTestDirs({
        prefix: 'lump-jsconf-git-mode-',
        remote: false,
      }));
      initLocalGitRepo({ cwd: projectRoot });
    });

    afterEach(async () => {
      await removeTempTestDirs({ projectRoot, globalConfigFolderPath });
    });

    async function resolveInMode(mode: 'dedicated' | 'shared') {
      return assertSuccess(await jsConfigToRunLumpInput({
        config: makeConfig({}),
        lumpName: 'my-lump',
        localConfigFolderPath: DEFAULT_TEST_LOCAL_CONFIG,
        globalConfigFolderPath,
        projectBaseBranch: DEFAULT_TEST_PROJECT_BASE_BRANCH,
        executionWorkspacePath: projectRoot,
        localConfig: { mode, primaryBranch: 'main' },
        gitLock: { globalConfigFolderPath, gitCwd: projectRoot, lumpName: 'my-lump', lockMode: 'fail' },
      }));
    }

    it('shared mode installs the no-op git pair and does not commit', async () => {
      const data = await resolveInMode('shared');
      const addResult = await data.gitAddCommitFn!({ baseBranch: 'main', branchName, workspacePath: projectRoot, context, commitMessage });
      expect(addResult).toEqual({ success: true, data: undefined });
      const pushResult = await data.gitPushFn!({ baseBranch: 'main', branchName, workspacePath: projectRoot, contextList: [context] });
      expect(pushResult).toEqual({ success: true, data: undefined });
      expect(execGit('log -1 --pretty=%s', projectRoot)).toBe('init');
    });

    it('shared mode installs a no-op discard that leaves a dirty tree dirty', async () => {
      const data = await resolveInMode('shared');
      await fs.writeFile(path.join(projectRoot, 'dirty.txt'), 'kept');

      const discardResult = await data.gitDiscardFn!({ baseBranch: 'main', branchName, workspacePath: projectRoot, context, contextResults: [] });

      expect(discardResult).toEqual({ success: true, data: undefined });
      expect(execGit('status --porcelain', projectRoot)).toContain('dirty.txt');
    });

    it('dedicated mode with a git lock commits', async () => {
      const data = await resolveInMode('dedicated');
      const addResult = await data.gitAddCommitFn!({ baseBranch: 'main', branchName, workspacePath: projectRoot, context, commitMessage });
      expect(addResult.success).toBe(true);
      expect(execGit('log -1 --pretty=%s', projectRoot)).toBe(commitMessage);
    });
  });

  describe('project root resolution', () => {
    it('should derive projectRoot from localConfigFolderPath', async () => {
      const data = assertSuccess(
        await resolveJsConf({}, { localConfigFolderPath: '/home/user/project/.lumpcode' }),
      );
      expect(data.projectRoot).toBe('/home/user/project');
    });
  });

  describe('shared in-place walk (in-place-workspace)', () => {
    let projectRoot: string;
    let localConfigFolderPath: string;

    const sharedLocal = { mode: 'shared' as const, primaryBranch: 'main' };
    const workspaceInput = {
      baseBranch: 'main',
      branchName: 'make-my-new-lump',
      contextList: [{ name: 'ctx', variables: {} }],
    };

    beforeEach(async () => {
      ({ projectRoot, localConfigFolderPath } = await createTempTestDirs({
        prefix: 'lump-jsconf-shared-',
        remote: false,
        global: false,
      }));
      initLocalGitRepo({ cwd: projectRoot });
      execGit('checkout -b make-my-new-lump', projectRoot);
    });

    afterEach(async () => {
      await removeTempTestDirs({ projectRoot });
    });

    it('sets workspacePath to source and setup/teardown return no git', async () => {
      const data = assertSuccess(
        await resolveJsConf(
          {},
          {
            localConfigFolderPath,
            executionWorkspacePath: projectRoot,
            localConfig: sharedLocal,
          },
        ),
      );

      const setupOut = await data.setupWorkspaceFn!(workspaceInput);
      expect(setupOut.workspacePath).toBe(path.resolve(projectRoot));
      expect(setupOut.command ?? '').not.toMatch(/\bgit\b/);

      const teardownCmd = await data.teardownWorkspaceFn!({
        ...workspaceInput,
        workspacePath: projectRoot,
      });
      expect(teardownCmd ?? '').not.toMatch(/\bgit\b/);
    });

    it('branchFn returns the current branch name, not lump/…', async () => {
      const data = assertSuccess(
        await resolveJsConf(
          {},
          {
            lumpName: 'refactor',
            localConfigFolderPath,
            executionWorkspacePath: projectRoot,
            localConfig: sharedLocal,
          },
        ),
      );

      expect(await data.branchFn({
        contextList: [{ name: 'header', variables: {} }],
        lumpVariables: {},
      })).toBe('make-my-new-lump');
      expect(await data.branchFn({
        contextList: [{ name: 'header', variables: {} }],
        lumpVariables: {},
      })).not.toContain(LUMP_BRANCH_PREFIX);
    });

    it('calls LumpJsConfig.commitMessage for a push: false context (shared [c] commits it too)', async () => {
      const commitMessage = vi.fn((_input: LumpCommitMessageFnInput) => 'feat: shared');
      const data = assertSuccess(await resolveJsConf(
        { commitMessage, workflow: async () => ({ push: false }) },
        { localConfigFolderPath, executionWorkspacePath: projectRoot, localConfig: sharedLocal },
      ));
      const returned = await data.workflow({ context: { name: 'ctx', variables: {} }, lumpVariables: {} } as unknown as WorkflowInput);
      expect(returned?.commitMessage).toBe('feat: shared');
      expect(commitMessage.mock.calls[0]?.[0]).toMatchObject({ result: { succeeded: true, push: false } });
    });

    it('gitAddCommitFn and gitPushFn no-op with success(undefined)', async () => {
      const data = assertSuccess(
        await jsConfigToRunLumpInput({
          config: makeConfig({}),
          lumpName: 'my-lump',
          localConfigFolderPath,
          globalConfigFolderPath: DEFAULT_TEST_GLOBAL_CONFIG,
          projectBaseBranch: DEFAULT_TEST_PROJECT_BASE_BRANCH,
          executionWorkspacePath: projectRoot,
          localConfig: sharedLocal,
          gitLock: {
            globalConfigFolderPath: DEFAULT_TEST_GLOBAL_CONFIG,
            gitCwd: projectRoot,
            lumpName: 'my-lump',
            lockMode: 'fail',
          },
        }),
      );

      expect(typeof data.gitAddCommitFn).toBe('function');
      expect(typeof data.gitPushFn).toBe('function');

      const addResult = await data.gitAddCommitFn!({
        baseBranch: 'main',
        branchName: 'make-my-new-lump',
        workspacePath: projectRoot,
        context: { name: 'ctx', variables: {} },
        commitMessage: 'LUMP:my-lump - ctx',
      });
      expectSuccess(addResult);
      expect(addResult.data).toBeUndefined();

      const pushResult = await data.gitPushFn!({
        baseBranch: 'main',
        branchName: 'make-my-new-lump',
        workspacePath: projectRoot,
        contextList: [{ name: 'ctx', variables: {} }],
      });
      expectSuccess(pushResult);
      expect(pushResult.data).toBeUndefined();

      expect(execGit('log -1 --pretty=%s', projectRoot)).not.toBe('LUMP:my-lump - ctx');
    });
  });
});

describe('loadWorkflowCommandModule', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(tmpdir(), 'load-command-module-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it.skip('keeps the extractAnswer a command module exports', async () => {
    const localConfigFolderPath = path.join(dir, '.lumpcode');
    await fs.mkdir(path.join(localConfigFolderPath, 'commands'), { recursive: true });
    await fs.writeFile(path.join(localConfigFolderPath, 'commands', 'answerer.js'), [
      `export const command = async () => ({ executable: 'echo', args: ['ok'] });`,
      `export const extractAnswer = ({ stdout, stderr }) => 'answer:' + stdout + '|' + stderr;`,
      '',
    ].join('\n'));

    const mod = await loadWorkflowCommandModule({
      commandName: 'answerer',
      commandModules: new Map(),
      configPaths: { localConfigFolderPath, globalConfigFolderPath: path.join(dir, 'global') },
    });

    expect(mod.extractAnswer?.({ stdout: 'OUT', stderr: 'ERR' })).toBe('answer:OUT|ERR');
  });
});
