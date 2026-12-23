import { existsSync } from 'node:fs';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createExecutorProject, EXECUTOR_TEST_PROJECT } from '../../testing/executorProject';
import { writeFollowupRecord } from '../../testing/followupRecordFixtures';
import { execGit } from '../execGit';
import { addLockedExecutionWorktree, executionWorktreePath } from '../executionWorktree';
import type { GitCommonDirLockContext } from '../gitCommonDirLock';
import type * as processStartId from '../processStartId';
import { removeStaleExecutionWorktrees } from './main';

/** Runs when the owner's liveness is checked: the executor hands over (writes its record) and exits right then. */
const atLivenessCheck = vi.hoisted(() => ({ handOver: async (): Promise<void> => {} }));

vi.mock('../processStartId', async (importOriginal) => ({
  ...(await importOriginal<typeof processStartId>()),
  isOwnerProcessLive: async () => {
    await atLivenessCheck.handOver();
    return false;
  },
}));

type Project = Awaited<ReturnType<typeof createExecutorProject>>;

describe('removeStaleExecutionWorktrees, followup record written while the scan runs', () => {
  let project: Project;
  let gitLock: GitCommonDirLockContext;

  beforeEach(async () => {
    project = await createExecutorProject({ prefix: 'stale-worktrees-race-' });
    gitLock = { globalConfigFolderPath: project.globalConfigFolderPath, gitCwd: project.projectRoot, lumpName: 't', lockMode: 'wait', projectName: EXECUTOR_TEST_PROJECT };
  });

  afterEach(async () => {
    await project.cleanup();
  });

  it('keeps a worktree whose executor writes its followup record and exits after the scan started', async () => {
    const worker = { globalConfigFolderPath: project.globalConfigFolderPath, projectName: EXECUTOR_TEST_PROJECT };
    const branch = 'lump/l/race';
    const worktreePath = executionWorktreePath({ projectRoot: project.projectRoot, branch });
    const added = await addLockedExecutionWorktree({
      projectRoot: project.projectRoot,
      worktreePath,
      sha: 'HEAD',
      reason: { pid: 999_999_999, startId: '1', lumpExecutionId: 'le-race' },
      gitLock,
    });
    expect(added.success).toBe(true);
    execGit(`switch -q -c ${branch}`, worktreePath);
    atLivenessCheck.handOver = async () => {
      await writeFollowupRecord({ ...worker, id: 'le-race', workBranch: branch, workspacePath: worktreePath });
    };

    expect(await removeStaleExecutionWorktrees({ projectRoot: project.projectRoot, gitLock, ...worker })).toEqual({ success: true, data: [] });

    expect(existsSync(worktreePath)).toBe(true);
    expect(project.localBranches()).toContain(branch);
  });
});
