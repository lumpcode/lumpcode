import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import * as core from '@lumpcode/core';
import { describe, expect, it } from 'vitest';

import { expectSuccess } from '../../../testing';
import { execGit } from '../../../utils';
import * as planLumpFromJsConfigModule from '../../../utils/planLumpFromJsConfig';
import { planOk, pushedFirstRun, useSetupCommandProject, writeFakeBin } from './useSetupCommandProject';

const exists = (p: string) => fs.access(p).then(() => true, () => false);

describe('useSetupCommandProject', () => {
  const originalPath = process.env.PATH;
  const project = useSetupCommandProject({
    prefix: 'lump-use-setup-',
    context: { name: 'KEEP', variables: { FILE: 'KEEP.md' } },
    files: { 'README.md': '# hi\n', 'src/index.ts': 'export {};\n' },
  });
  const seen: string[] = [];

  it('checks out a project with a remote, the seed files, a grok bin on an isolated PATH and a sibling global folder', async () => {
    const root = project.projectRoot();
    seen.push(root, project.globalConfigFolderPath());
    expect(execGit('rev-parse --abbrev-ref HEAD', root)).toBe('main');
    expect(execGit('remote get-url origin', root)).toBe(project.remoteDir());
    expect(await fs.readFile(path.join(root, 'src', 'index.ts'), 'utf-8')).toBe('export {};\n');
    expect(process.env.PATH?.split(path.delimiter)[0]).toBe(project.binDir());
    expect(process.env.PATH).not.toBe(originalPath);
    expect(await exists(path.join(project.binDir(), process.platform === 'win32' ? 'grok.cmd' : 'grok'))).toBe(true);
    expect(path.dirname(project.globalConfigFolderPath())).toBe(path.dirname(root));
    expect(path.basename(project.globalConfigFolderPath())).toMatch(/^lump-use-setup-global-/);
  });

  it('stubs plan and run with the context, and the independent runner with a pushed run of it', async () => {
    const plan = await planLumpFromJsConfigModule.planLumpFromJsConfig({} as never);
    expect(plan).toEqual(planOk(project.projectRoot(), [{ name: 'KEEP', variables: { FILE: 'KEEP.md' } }]));
    expect(project.planSpy()).toHaveBeenCalledTimes(1);
    const run = await project.runSpy()({} as never);
    expectSuccess(run);
    expect(run.data).toMatchObject({ result: { branchName: 'lump/myFirstLump/KEEP', contextNames: ['KEEP'] } });
    const independent = await project.independentRunner()({} as never);
    expectSuccess(independent);
    expect(independent.data).toMatchObject({ result: { branch: 'lump/myFirstLump/KEEP' } });
  });

  it('skips npx skills add and the authoring npm install, and runs other commands for real', async () => {
    const cwd = project.projectRoot();
    expect((await core.execAsync('npx skills add lumpcode/skills', { cwd })).success).toBe(true);
    expect((await core.execAsync('npm install @lumpcode/cli-utils @lumpcode/recipes', { cwd })).success).toBe(true);
    const real = await core.execAsync('git rev-parse --abbrev-ref HEAD', { cwd });
    expectSuccess(real);
    expect(real.data.stdout.trim()).toBe('main');
    expect(project.execAsyncSpy()).toHaveBeenCalledTimes(3);
  });

  it('removed the earlier project and global folder, and reset the spies', async () => {
    expect(seen).toHaveLength(2);
    for (const dir of seen) expect(await exists(dir)).toBe(false);
    expect(project.planSpy()).not.toHaveBeenCalled();
  });
});

describe('useSetupCommandProject helpers', () => {
  const project = useSetupCommandProject({ prefix: 'lump-use-setup-helpers-' });

  it('defaults to a README context and seed', async () => {
    expect(await fs.readFile(path.join(project.projectRoot(), 'README.md'), 'utf-8')).toBe('# hi\n');
    expect(project.runSpy()).not.toHaveBeenCalled();
    const run = await pushedFirstRun()({} as never);
    expectSuccess(run);
    expect(run.data).toMatchObject({ lumpExecution: { contextNames: ['README'] } });
  });

  it('writeFakeBin writes an executable no-op', async () => {
    await writeFakeBin(project.binDir(), 'other');
    const bin = path.join(project.binDir(), process.platform === 'win32' ? 'other.cmd' : 'other');
    const result = await core.execAsync('other', { cwd: project.projectRoot() });
    expect(await exists(bin)).toBe(true);
    expect(result.success).toBe(true);
  });
});

describe('useSetupCommandProject getters', () => {
  const { projectRoot } = useSetupCommandProject({ prefix: 'lump-use-setup-outside-' });
  let collectionError = '';
  try {
    projectRoot();
  } catch (error) {
    collectionError = (error as Error).message;
  }

  it('throw when read outside a test, and resolve inside one', () => {
    expect(collectionError).toBe("useSetupCommandProject('lump-use-setup-outside-'): read outside a test");
    expect(path.basename(projectRoot())).toMatch(/^lump-use-setup-outside-/);
  });
});
