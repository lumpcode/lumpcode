/**
 * Dedicated run with a custom commit message: `LUMP:` lives as a git trailer, and status,
 * open-branch counting and squash merges keep reading it from the full body.
 */
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { runLump, shellSingleQuote } from '@lumpcode/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createRemoteTestProject } from '../../testing';
import type { LumpJsConfig } from '../../types';
import { countOpenLumpBranches } from '../countOpenLumpBranches';
import { removeTempTestDirs } from '../createTempTestDirs';
import { execGit } from '../execGit';
import { getContextStatuses } from '../getContextStatus';
import { jsConfigToRunLumpInput } from '../jsConfigToRunLumpInput';
import { noopLogger } from '../noopLogger';

const LUMP = 'trail';
const BRANCH = `lump/${LUMP}/ctx-a`;

describe('custom commitMessage with LUMP: trailers (dedicated run, real git)', () => {
  let projectRoot: string;
  let remoteDir: string;
  let globalConfigFolderPath: string;
  let localConfigFolderPath: string;

  beforeEach(async () => {
    ({ projectRoot, remoteDir, globalConfigFolderPath, localConfigFolderPath } = await createRemoteTestProject({
      prefix: 'lump-commit-trailers-',
      projectName: 'commit-trailers',
      local: { mode: 'dedicated', primaryBranch: 'main' },
      ignoreLocalJson: true,
    }));
  });

  afterEach(async () => {
    await removeTempTestDirs({ projectRoot, remoteDir, globalConfigFolderPath });
  });

  async function runOneContext(config: Partial<LumpJsConfig>) {
    const resolved = await jsConfigToRunLumpInput({
      config: {
        contexts: [{ name: 'ctx-a', variables: { scope: 'api' } }],
        workflow: async ({ shell }) => { await shell('echo a > a.txt'); },
        ...config,
      } as LumpJsConfig,
      lumpName: LUMP,
      localConfigFolderPath,
      globalConfigFolderPath,
      projectBaseBranch: 'main',
      executionWorkspacePath: projectRoot,
      logger: noopLogger,
    });
    if (!resolved.success) throw new Error(resolved.data);
    const run = await runLump({
      ...resolved.data,
      setupWorkspaceFn: async ({ branchName }) => ({
        command: `git checkout -q -B ${shellSingleQuote(branchName)} origin/main`,
        workspacePath: projectRoot,
      }),
      teardownWorkspaceFn: async () => 'git checkout -q main',
    });
    expect(run.success, JSON.stringify(run.data)).toBe(true);
  }

  async function snapshot() {
    execGit('fetch -q --prune origin', projectRoot);
    const statuses = await getContextStatuses({
      projectRoot,
      lumpName: LUMP,
      baseBranch: 'main',
      contextNames: ['ctx-a'],
      skipRefresh: true,
    });
    const open = await countOpenLumpBranches({ executionWorkspacePath: projectRoot, lumpName: LUMP });
    return { status: statuses.get('ctx-a'), open };
  }

  const remoteLog = (format: string, ref: string) => execGit(`--git-dir ${shellSingleQuote(remoteDir)} log -1 --format=${format} ${ref}`, projectRoot);

  it.skip('pushes LumpJsConfig.commitMessage as the subject with the LUMP: trailer, and is finished after a merge', async () => {
    await runOneContext({
      commitMessage: ({ context }) => `feat(${String(context.variables.scope)}): ${context.name}`,
    });

    expect(remoteLog('%s', BRANCH)).toBe('feat(api): ctx-a');
    expect(remoteLog('%B', BRANCH)).toBe(`feat(api): ctx-a\n\nLUMP: ${LUMP} - ctx-a`);
    expect(await snapshot()).toEqual({ status: 'branchPushed', open: 1 });

    execGit(`merge -q --no-ff -m "Merge ${BRANCH}" origin/${BRANCH}`, projectRoot);
    execGit('push -q origin main', projectRoot);
    expect(await snapshot()).toEqual({ status: 'finished', open: 0 });
  });

  it.skip('WorkflowResult.commitMessage wins and survives a multi-commit GitHub squash with Co-authored-by', async () => {
    await runOneContext({
      commitMessage: () => 'chore: from lump',
      workflow: async ({ shell }) => {
        await shell('echo a > a.txt && git add a.txt && git commit -q -m "wip: first pass"');
        return { commitMessage: 'feat: add retry' };
      },
    });
    expect(remoteLog('%s', BRANCH)).toBe('feat: add retry');
    expect(await snapshot()).toEqual({ status: 'branchPushed', open: 1 });

    execGit(`merge -q --squash origin/${BRANCH}`, projectRoot);
    const squash = [
      'Add retry (#12)',
      '',
      '* wip: first pass',
      '',
      '* feat: add retry',
      '',
      `LUMP: ${LUMP} - ctx-a`,
      '',
      '---------',
      '',
      'Co-authored-by: Jane <jane@example.com>',
      '',
    ].join('\n');
    await fs.writeFile(path.join(projectRoot, '.git', 'SQUASH_MSG_TEST'), squash);
    execGit('commit -q -F .git/SQUASH_MSG_TEST', projectRoot);
    execGit('push -q origin main', projectRoot);

    expect(await snapshot()).toEqual({ status: 'finished', open: 0 });
  });

  it.skip('writes the bare LUMP: marker without a duplicate trailer when nothing sets commitMessage', async () => {
    await runOneContext({});
    expect(remoteLog('%B', BRANCH)).toBe(`LUMP: ${LUMP} - ctx-a`);
  });
});
