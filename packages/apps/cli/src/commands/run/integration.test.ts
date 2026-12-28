import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import * as core from '@lumpcode/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createRemoteTestProject, gitCurrentBranch, writeMinimalLump } from '../../testing';
import { createFakeLumpcodeLibrary, withLumpcodeLibraryDir } from '../../testing/authoringLibraryFixtures';
import { execGit, removeTempTestDirs, type RunIndependentLumpExecutionFn } from '../../utils';
import { prepareLumpTranscriptFile } from '../../utils/lumpTranscriptFilePath';
import { resolveCacheRoot } from '../../utils/transpileTypeScriptToCachedMjs/cache';
import { command } from './main';

describe('run command — runtime ignore lines never dirty a tracked file', () => {
  let projectRoot: string;
  let remoteDir: string;
  let globalConfigFolderPath: string;
  let localConfigFolderPath: string;

  beforeEach(async () => {
    ({ projectRoot, remoteDir, globalConfigFolderPath, localConfigFolderPath } = await createRemoteTestProject({
      prefix: 'lump-run-ignore-',
      projectName: 'run-ignore-test',
      local: { mode: 'dedicated', primaryBranch: 'main' },
      ignoreLocalJson: true,
    }));
    await writeMinimalLump(projectRoot, 'typed');
    execGit('add -A', projectRoot);
    execGit('commit -q -m lumps', projectRoot);
    execGit('switch -q -c other', projectRoot);
    await fs.appendFile(path.join(projectRoot, '.gitignore'), 'dist/\n', 'utf-8');
    execGit('commit -q -am other-gitignore', projectRoot);
    execGit('switch -q main', projectRoot);
  });

  afterEach(async () => {
    await removeTempTestDirs({ projectRoot, remoteDir, globalConfigFolderPath });
  });

  it('writes the lines to info/exclude, leaves git status clean, and a switch to a branch with another .gitignore succeeds', async () => {
    const gitignoreBefore = await fs.readFile(path.join(projectRoot, '.gitignore'), 'utf-8');
    const { libraryDir } = await createFakeLumpcodeLibrary({
      parentDir: path.join(globalConfigFolderPath, 'npm-global'),
      version: '0.0.9',
    });
    const runner = vi.fn<RunIndependentLumpExecutionFn>(async () => {
      const transcript = await prepareLumpTranscriptFile({
        projectRoot,
        lumpName: 'typed',
        discoveryBranch: 'main',
        lumpExecutionId: 'le-abcdefgh12345678',
      });
      if (!transcript.success) throw new Error(transcript.data);
      transcript.data.write('transcript\n');
      await resolveCacheRoot(path.join(localConfigFolderPath, 'lumps', 'typed', 'config.ts'));
      return core.success({ kind: 'nothingToDo' as const, message: 'nothing', notes: [] });
    });

    await withLumpcodeLibraryDir(libraryDir, async () => {
      const result = await command.handlerMaker({
        projectRoot,
        localConfigFolderPath,
        globalConfigFolderPath,
        runIndependentLumpExecution: runner,
      })({ options: {}, arguments: { lumpName: 'typed' } });
      expect(result.success).toBe(true);
    });

    expect(runner).toHaveBeenCalledTimes(1);
    await expect(fs.access(path.join(projectRoot, '.lumpcode', '.types', '.version'))).resolves.toBeUndefined();
    expect(await fs.readFile(path.join(projectRoot, '.gitignore'), 'utf-8')).toBe(gitignoreBefore);
    const exclude = (await fs.readFile(path.join(projectRoot, '.git', 'info', 'exclude'), 'utf-8')).split('\n');
    expect(exclude).toEqual(expect.arrayContaining(['.lumpcode/.types/', '.lumpcode/**/transcripts/', '.lumpcode/.cache/']));
    expect(execGit('status --porcelain', projectRoot)).toBe('');

    execGit('switch -q other', projectRoot);
    expect(gitCurrentBranch(projectRoot)).toBe('other');
  });
});
