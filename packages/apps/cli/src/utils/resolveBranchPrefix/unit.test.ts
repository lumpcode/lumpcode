import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createExecutorProject, EXECUTOR_TEST_PROJECT } from '../../testing/executorProject';
import { execGit } from '../execGit';
import { writeJsonFile } from '../writeJsonFile';
import { resolveBranchPrefix, resolveBranchPrefixForProject } from './main';

describe('resolveBranchPrefix', () => {
  it('returns config.branchPrefix, else lump/', () => {
    expect(resolveBranchPrefix({ branchPrefix: 'auto/' })).toBe('auto/');
    expect(resolveBranchPrefix({})).toBe('lump/');
    expect(resolveBranchPrefix()).toBe('lump/');
  });
});

describe('resolveBranchPrefixForProject', () => {
  let project: Awaited<ReturnType<typeof createExecutorProject>>;

  beforeEach(async () => {
    project = await createExecutorProject({ prefix: 'lump-resolve-prefix-', projectJson: { branchPrefix: 'auto/' } });
  });

  afterEach(async () => {
    await project.cleanup();
  });

  const writeDiskProjectJson = (data: Record<string, unknown>) =>
    writeJsonFile({ filePath: path.join(project.localConfigFolderPath, 'project.json'), data: { projectName: EXECUTOR_TEST_PROJECT, ...data } });
  const writeLocalJson = (data: Record<string, unknown>) =>
    writeJsonFile({ filePath: path.join(project.localConfigFolderPath, 'local.json'), data });

  it('dedicated: prefers project.json committed on origin/<primaryBranch> over the disk copy', async () => {
    execGit('switch -q -c topic', project.projectRoot);
    await writeDiskProjectJson({ branchPrefix: 'disk/' });

    await expect(resolveBranchPrefixForProject({ projectRoot: project.projectRoot })).resolves.toBe('auto/');
  });

  it('dedicated: resolves through the main worktree when called from a linked worktree without local.json', async () => {
    const slotPath = path.join(project.localConfigFolderPath, 'discovery', '1');
    execGit(`worktree add --detach -q "${slotPath}" origin/main`, project.projectRoot);

    await expect(resolveBranchPrefixForProject({ projectRoot: slotPath })).resolves.toBe('auto/');
  });

  it('dedicated: falls back to the disk project.json when origin/<primaryBranch> has none', async () => {
    execGit('rm -q --cached .lumpcode/project.json', project.projectRoot);
    execGit('commit -q -m "untrack project.json"', project.projectRoot);
    execGit('push -q origin main', project.projectRoot);
    await writeDiskProjectJson({ branchPrefix: 'disk/' });

    await expect(resolveBranchPrefixForProject({ projectRoot: project.projectRoot })).resolves.toBe('disk/');
  });

  it('shared: reads the disk project.json', async () => {
    await writeLocalJson({ mode: 'shared', primaryBranch: 'main' });
    await writeDiskProjectJson({ branchPrefix: 'disk/' });

    await expect(resolveBranchPrefixForProject({ projectRoot: project.projectRoot })).resolves.toBe('disk/');
  });

  it('returns lump/ when the project config is missing or unreadable', async () => {
    await fs.rm(path.join(project.localConfigFolderPath, 'local.json'));
    await expect(resolveBranchPrefixForProject({ projectRoot: project.projectRoot })).resolves.toBe('lump/');

    const bare = await fs.mkdtemp(path.join(os.tmpdir(), 'lump-resolve-prefix-none-'));
    try {
      await expect(resolveBranchPrefixForProject({ projectRoot: bare })).resolves.toBe('lump/');
    } finally {
      await fs.rm(bare, { recursive: true, force: true });
    }
  });
});
