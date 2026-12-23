import { existsSync } from 'node:fs';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createExecutorProject, EXECUTOR_TEST_PROJECT } from '../../testing/executorProject';
import { removeFollowupRecord, writeFollowupRecord } from '../../testing/followupRecordFixtures';
import { execGit } from '../execGit';
import { addLockedExecutionWorktree, executionWorktreePath, listExecutionWorktrees } from '../executionWorktree';
import type { GitCommonDirLockContext } from '../gitCommonDirLock';
import { readOwnStartId } from '../processStartId';
import { removeStaleExecutionWorktrees } from './main';

type Project = Awaited<ReturnType<typeof createExecutorProject>>;

describe('removeStaleExecutionWorktrees', () => {
  let project: Project;
  let gitLock: GitCommonDirLockContext;

  beforeEach(async () => {
    project = await createExecutorProject({ prefix: 'stale-worktrees-' });
    gitLock = { globalConfigFolderPath: project.globalConfigFolderPath, gitCwd: project.projectRoot, lumpName: 't', lockMode: 'wait', projectName: EXECUTOR_TEST_PROJECT };
  });

  afterEach(async () => {
    await project.cleanup();
  });

  /** An execution worktree on its own `lump/…` branch, locked with `reason` (raw text) or unlocked. */
  async function worktree(branch: string, reason?: Record<string, unknown> | string): Promise<string> {
    const worktreePath = executionWorktreePath({ projectRoot: project.projectRoot, branch });
    if (reason !== undefined && typeof reason !== 'string' && 'lumpExecutionId' in reason) {
      const added = await addLockedExecutionWorktree({
        projectRoot: project.projectRoot,
        worktreePath,
        sha: 'HEAD',
        reason: reason as { pid: number; startId: string; lumpExecutionId: string },
        gitLock,
      });
      expect(added.success).toBe(true);
      if (Object.keys(reason).length > 3) {
        execGit(`worktree unlock "${worktreePath}"`, project.projectRoot);
        execGit(`worktree lock --reason '${JSON.stringify(reason)}' "${worktreePath}"`, project.projectRoot);
      }
    } else {
      execGit(`worktree add -q --detach "${worktreePath}" HEAD`, project.projectRoot);
      if (typeof reason === 'string') execGit(`worktree lock --reason "${reason}" "${worktreePath}"`, project.projectRoot);
    }
    execGit(`switch -q -c ${branch}`, worktreePath);
    return worktreePath;
  }

  const listed = async () => {
    const all = await listExecutionWorktrees({ projectRoot: project.projectRoot });
    if (!all.success) throw new Error(all.data);
    return all.data.map((entry) => entry.branch);
  };

  it('removes a dead owner\'s locked worktree and an unlocked one, with their branches; never a live owner\'s', async () => {
    const live = await worktree('lump/l/live', { pid: process.pid, startId: await readOwnStartId(), lumpExecutionId: 'le-live' });
    const dead = await worktree('lump/l/dead', { pid: 999_999_999, startId: '1', lumpExecutionId: 'le-dead' });
    const unlocked = await worktree('lump/l/unlocked');

    const removed = await removeStaleExecutionWorktrees({ projectRoot: project.projectRoot, gitLock });

    expect(removed.success).toBe(true);
    expect(existsSync(dead)).toBe(false);
    expect(existsSync(unlocked)).toBe(false);
    expect(existsSync(live)).toBe(true);
    expect(await listed()).toEqual(['main', 'lump/l/live']);
    expect(project.localBranches().sort()).toEqual(['lump/l/live', 'main']);
  });

  // workspace-handover: unskip in the impl stage.
  it.skip('keeps a stale worktree matched by a followup record\'s id, branch or path; removes them once the records are gone', async () => {
    const worker = { globalConfigFolderPath: project.globalConfigFolderPath, projectName: EXECUTOR_TEST_PROJECT };
    const byId = await worktree('lump/l/byid', { pid: 999_999_999, startId: '1', lumpExecutionId: 'le-byid' });
    const byBranch = await worktree('lump/l/bybranch', { pid: 999_999_999, startId: '1', lumpExecutionId: 'le-relocked' });
    const byPath = await worktree('lump/l/bypath');
    const records = [
      { id: 'le-byid', workBranch: 'lump/l/elsewhere', workspacePath: path.join(project.projectRoot, 'nowhere') },
      { id: 'le-f-branch', workBranch: 'lump/l/bybranch', workspacePath: path.join(project.projectRoot, 'nowhere') },
      { id: 'le-f-path', workBranch: 'lump/l/other', workspacePath: byPath },
    ];
    for (const record of records) await writeFollowupRecord({ ...worker, ...record });
    const clean = () => removeStaleExecutionWorktrees({ projectRoot: project.projectRoot, gitLock, ...worker });

    expect(await clean()).toEqual({ success: true, data: [] });
    for (const kept of [byId, byBranch, byPath]) expect(existsSync(kept)).toBe(true);
    expect(project.localBranches().sort()).toEqual(['lump/l/bybranch', 'lump/l/byid', 'lump/l/bypath', 'main']);

    for (const record of records) await removeFollowupRecord({ ...worker, id: record.id });
    expect((await clean()).success).toBe(true);

    for (const gone of [byId, byBranch, byPath]) expect(existsSync(gone)).toBe(false);
    expect(project.localBranches()).toEqual(['main']);
  });

  it('reads a lock reason git C-quotes (quotes and spaces) and removes the dead owner\'s worktree', async () => {
    const quoted = await worktree('lump/l/quoted', { pid: 999_999_999, startId: '1', lumpExecutionId: 'le-quoted', note: 'a "quoted" note with spaces' });
    const raw = execGit('worktree list --porcelain', project.projectRoot);
    expect(raw).toContain('locked "{\\"pid\\"');

    await removeStaleExecutionWorktrees({ projectRoot: project.projectRoot, gitLock });

    expect(existsSync(quoted)).toBe(false);
    expect(project.localBranches()).toEqual(['main']);
  });

  it('keeps a worktree whose lock reason does not parse', async () => {
    const byHand = await worktree('lump/l/byhand', 'locked by hand');
    await removeStaleExecutionWorktrees({ projectRoot: project.projectRoot, gitLock });
    expect(existsSync(byHand)).toBe(true);
    expect(await listed()).toContain('lump/l/byhand');
  });

  it('ignores discovery worktree slots and the main worktree', async () => {
    const slot = path.join(project.projectRoot, '.lumpcode', 'discovery', '1');
    execGit(`worktree add -q -b feature/x "${slot}" HEAD`, project.projectRoot);
    await removeStaleExecutionWorktrees({ projectRoot: project.projectRoot, gitLock });
    expect(existsSync(slot)).toBe(true);
    expect(await listed()).toEqual(['main', 'feature/x']);
  });
});
