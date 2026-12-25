import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { execGit, removeTempTestDirs } from '../utils';
import { createRemoteTestProject, type RemoteTestProject } from './createRemoteTestProject';

const readJson = async (filePath: string): Promise<unknown> => JSON.parse(await fs.readFile(filePath, 'utf-8'));

describe('createRemoteTestProject', () => {
  let project: RemoteTestProject | undefined;

  afterEach(async () => {
    if (project) await removeTempTestDirs(project);
    project = undefined;
  });

  it('pushes an empty initial commit to origin/main and leaves project.json uncommitted', async () => {
    project = await createRemoteTestProject({ prefix: 'lump-remote-fixture-', projectName: 'fixture-project' });
    const { projectRoot, remoteDir, localConfigFolderPath, globalConfigFolderPath } = project;

    expect(project).toEqual({
      projectRoot: expect.any(String),
      remoteDir: expect.any(String),
      localConfigFolderPath: path.join(projectRoot, '.lumpcode'),
      globalConfigFolderPath: expect.any(String),
      projectName: 'fixture-project',
    });
    await expect(fs.readdir(globalConfigFolderPath)).resolves.toEqual([]);
    expect(execGit('rev-parse --abbrev-ref HEAD', projectRoot)).toBe('main');
    expect(execGit('rev-parse main', remoteDir)).toBe(execGit('rev-parse HEAD', projectRoot));
    expect(execGit('ls-tree -r --name-only HEAD', projectRoot)).toBe('');
    expect(execGit('status --porcelain --untracked-files=all', projectRoot)).toBe('?? .lumpcode/project.json');
    expect(await readJson(path.join(localConfigFolderPath, 'project.json'))).toEqual({ projectName: 'fixture-project' });
    await expect(fs.access(path.join(localConfigFolderPath, 'local.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.access(path.join(localConfigFolderPath, 'lumps'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.access(path.join(projectRoot, '.gitignore'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('writes local.json, creates lumps/, and gitignores local.json when asked', async () => {
    project = await createRemoteTestProject({
      prefix: 'lump-remote-fixture-',
      projectName: 'fixture-project',
      local: { mode: 'shared', primaryBranch: 'main' },
      lumpsDir: true,
      ignoreLocalJson: true,
    });
    const { projectRoot, localConfigFolderPath } = project;

    expect(await readJson(path.join(localConfigFolderPath, 'local.json'))).toEqual({ mode: 'shared', primaryBranch: 'main' });
    expect((await fs.stat(path.join(localConfigFolderPath, 'lumps'))).isDirectory()).toBe(true);
    expect(await fs.readFile(path.join(projectRoot, '.gitignore'), 'utf-8')).toContain('.lumpcode/local.json');
    expect(execGit('status --porcelain --untracked-files=all', projectRoot).split('\n').sort()).toEqual([
      '?? .gitignore',
      '?? .lumpcode/project.json',
    ]);
    expect(execGit('ls-tree -r --name-only HEAD', projectRoot)).toBe('');
  });
});
