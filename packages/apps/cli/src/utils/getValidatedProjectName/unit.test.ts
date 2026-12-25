import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createTempTestDirs, removeTempTestDirs } from '../createTempTestDirs';
import { initLocalGitRepo } from '../initLocalGitRepo';
import { writeJsonFile } from '../writeJsonFile';
import { getValidatedProjectName } from './main';

describe('getValidatedProjectName', () => {
  let projectRoot: string;
  let localConfigFolderPath: string;

  beforeEach(async () => {
    ({ projectRoot, localConfigFolderPath } = await createTempTestDirs({
      prefix: 'lump-validated-project-name-',
      remote: false,
      global: false,
    }));
    initLocalGitRepo({ cwd: projectRoot });
  });

  afterEach(async () => {
    await removeTempTestDirs({ projectRoot });
  });

  it('fails with the project root message when .lumpcode is missing', async () => {
    await fs.rm(localConfigFolderPath, { recursive: true, force: true });

    const result = await getValidatedProjectName({ projectRoot, localConfigFolderPath });
    expect(result.success).toBe(false);
    if (result.success) throw new Error('unreachable');
    expect(result.data).toContain('Not a Lumpcode project root: missing .lumpcode directory');
  });

  it('fails with the project.json message when project.json is missing', async () => {
    const result = await getValidatedProjectName({ projectRoot, localConfigFolderPath });
    expect(result.success).toBe(false);
    if (result.success) throw new Error('unreachable');
    expect(result.data).toContain('Missing .lumpcode/project.json');
  });

  it('fails with the project.json message when projectName is invalid', async () => {
    await writeJsonFile({ filePath: path.join(localConfigFolderPath, 'project.json'), data: { projectName: 'My Project' } });

    const result = await getValidatedProjectName({ projectRoot, localConfigFolderPath });
    expect(result.success).toBe(false);
    if (result.success) throw new Error('unreachable');
    expect(result.data).toMatch(/project\.json|projectName/);
  });

  it('returns the projectName for a valid root and project.json', async () => {
    await writeJsonFile({ filePath: path.join(localConfigFolderPath, 'project.json'), data: { projectName: 'my-project' } });

    const result = await getValidatedProjectName({ projectRoot, localConfigFolderPath });
    expect(result).toEqual({ success: true, data: 'my-project' });
  });
});
