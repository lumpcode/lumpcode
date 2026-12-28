import { execSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { GitAddCommitFn, GitCommitMessageFn } from '../../../types';
import { shellSingleQuote, success } from '../../../utils';
import { runContextList, type RunContextListParams } from '../main';
import { contextListParams, initTestGitRepo } from './testHelpers';

const realGitAddCommit: GitAddCommitFn = ({ commitMessage }) =>
  success(`git add . && git commit --allow-empty -m ${shellSingleQuote(commitMessage)}`);
const markerFn: GitCommitMessageFn = ({ context }) => `LUMP: my-lump - ${context.name}`;

describe('runContextList: context commit message', () => {
  let projectRoot: string;

  const git = (args: string) => execSync(`git ${args}`, { cwd: projectRoot, encoding: 'utf-8' }).trim();
  const run = (workflow: RunContextListParams['workflow']) => runContextList(contextListParams(projectRoot, {
    gitAddCommitFn: realGitAddCommit,
    gitCommitMessageFn: markerFn,
    workflow,
  }));

  beforeEach(async () => {
    projectRoot = await mkdtemp(join(tmpdir(), 'run-context-list-commit-message-'));
    initTestGitRepo(projectRoot);
  });

  afterEach(async () => {
    await rm(projectRoot, { recursive: true, force: true });
  });

  it.skip('writes WorkflowResult.commitMessage as the subject and the LUMP: marker as a trailer', async () => {
    const result = await run(async () => ({ commitMessage: 'feat: add retry' }));
    expect(result.success).toBe(true);
    expect(git('log -1 --format=%s')).toBe('feat: add retry');
    expect(git('log -1 --format=%B')).toBe('feat: add retry\n\nLUMP: my-lump - ctx');
  });

  it.skip('keeps a multi-paragraph commitMessage and joins its trailer block', async () => {
    const commitMessage = 'JIRA-7: fix auth\n\nRefresh tokens early.\n\nRefs: JIRA-7';
    await run(async () => ({ commitMessage }));
    expect(git('log -1 --format=%B')).toBe(`${commitMessage}\nLUMP: my-lump - ctx`);
  });

  it.skip('writes the marker alone when commitMessage is omitted or whitespace-only', async () => {
    await run(async () => ({ message: 'done' }));
    expect(git('log -1 --format=%B')).toBe('LUMP: my-lump - ctx');
    await run(async () => ({ commitMessage: '  \n\t' }));
    expect(git('log -1 --format=%B')).toBe('LUMP: my-lump - ctx');
  });

  it.skip('does not duplicate the marker when commitMessage already carries it', async () => {
    await run(async () => ({ commitMessage: 'feat: x\n\nLUMP: my-lump - ctx' }));
    expect(git('log -1 --format=%B')).toBe('feat: x\n\nLUMP: my-lump - ctx');
  });

  it.skip('keeps a trimmed commitMessage on the context result', async () => {
    const result = await run(async () => ({ commitMessage: '  feat: x  ' }));
    if (!result.success) throw new Error('run failed');
    expect(result.data.contextResults?.[0]?.result.commitMessage).toBe('feat: x');
  });

  it.skip('creates a new commit after a workflow commit instead of amending it', async () => {
    await run(async ({ shell }) => {
      await shell('echo a > a.txt && git add a.txt && git commit -m "wip: from workflow"');
      return { commitMessage: 'feat: a' };
    });
    expect(git('log -2 --format=%s').split('\n')).toEqual(['feat: a', 'wip: from workflow']);
    expect(git('log -1 --format=%B HEAD~1')).toBe('wip: from workflow');
  });
});
