import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { EXECUTOR_TEST_PROJECT } from '../../testing/executorProject';
import { removeFollowupRecord, writeFollowupRecord } from '../../testing/followupRecordFixtures';
import { createOrchestratorProject, type OrchestratorProject } from '../../testing/orchestratorProject';
import { cleanDiscoverySlots } from '../cleanDiscoverySlots';
import { discoverySlotPath } from '../ensureDiscoveryWorktreeLatest';
import { execGit } from '../execGit';
import { executionWorktreePath } from '../executionWorktree';
import type { GitCommonDirLockContext } from '../gitCommonDirLock';
import { refreshRemoteTrackingRefs } from '../refreshRemoteTrackingRefs';
import { pruneLocalBranches } from './main';

describe('pruneLocalBranches', () => {
  let project: OrchestratorProject;
  let gitLock: GitCommonDirLockContext;

  beforeEach(async () => {
    project = await createOrchestratorProject({ prefix: 'prune-branches-' });
    gitLock = { globalConfigFolderPath: project.globalConfigFolderPath, gitCwd: project.projectRoot, lumpName: 't', lockMode: 'wait', projectName: EXECUTOR_TEST_PROJECT };
  });

  afterEach(async () => {
    await project.cleanup();
  });

  const prune = () => pruneLocalBranches({ projectRoot: project.projectRoot, gitLock });
  const branches = () => project.localBranches().sort();

  it('deletes a lump/* branch left by a killed executor', async () => {
    // A killed executor removed nothing: its worktree went (stale cleanup), its branch stayed.
    execGit('branch lump/l/killed', project.projectRoot);
    const pruned = await prune();
    expect(pruned).toEqual({ success: true, data: ['lump/l/killed'] });
    expect(branches()).toEqual(['main']);
  });

  it('keeps a lump/* branch a followup record names, even with its worktree folder missing; prunes it once the record is gone', async () => {
    const worker = { globalConfigFolderPath: project.globalConfigFolderPath, projectName: EXECUTOR_TEST_PROJECT };
    execGit('branch lump/l/handed', project.projectRoot);
    execGit('branch lump/l/killed', project.projectRoot);
    await writeFollowupRecord({
      ...worker,
      id: 'le-handed',
      workBranch: 'lump/l/handed',
      workspacePath: executionWorktreePath({ projectRoot: project.projectRoot, branch: 'lump/l/handed' }),
    });
    const pruneWithWorker = () => pruneLocalBranches({ projectRoot: project.projectRoot, gitLock, ...worker });

    expect(await pruneWithWorker()).toEqual({ success: true, data: ['lump/l/killed'] });
    expect(branches()).toEqual(['lump/l/handed', 'main']);

    await removeFollowupRecord({ ...worker, id: 'le-handed' });

    expect(await pruneWithWorker()).toEqual({ success: true, data: ['lump/l/handed'] });
    expect(branches()).toEqual(['main']);
  });

  it('a discovery branch deleted on the remote loses its local branch once its slot is detached', async () => {
    await project.push('feature/gone', {});
    execGit('fetch -q origin', project.projectRoot);
    const slotPath = discoverySlotPath({ projectRoot: project.projectRoot, index: 1 });
    execGit(`worktree add -q --track -B feature/gone "${slotPath}" origin/feature/gone`, project.projectRoot);
    execGit('push -q origin --delete feature/gone', project.authorDir);
    await refreshRemoteTrackingRefs({ projectRoot: project.projectRoot, gitLock });

    // Still checked out in its slot: kept.
    expect((await prune()).data).toEqual([]);
    expect(branches()).toContain('feature/gone');

    await cleanDiscoverySlots({ projectRoot: project.projectRoot, globalConfigFolderPath: project.globalConfigFolderPath, projectName: EXECUTOR_TEST_PROJECT, poolSize: 2, gitLock });
    expect((await prune()).data).toEqual(['feature/gone']);
    expect(branches()).toEqual(['main']);
  });

  it('keeps a local branch without upstream and one whose upstream still exists', async () => {
    execGit('branch local-only', project.projectRoot);
    await project.push('feature/alive', {});
    execGit('fetch -q origin', project.projectRoot);
    execGit('branch --track feature/alive origin/feature/alive', project.projectRoot);
    expect((await prune()).data).toEqual([]);
    expect(branches()).toEqual(['feature/alive', 'local-only', 'main']);
  });

  it('keeps a branch checked out in a slot or in an execution worktree, even lump/* or with a gone upstream', async () => {
    const execution = executionWorktreePath({ projectRoot: project.projectRoot, branch: 'lump/l/running' });
    execGit(`worktree add -q -b lump/l/running "${execution}" HEAD`, project.projectRoot);
    await project.push('feature/slot', {});
    execGit('fetch -q origin', project.projectRoot);
    execGit(`worktree add -q --track -B feature/slot "${discoverySlotPath({ projectRoot: project.projectRoot, index: 1 })}" origin/feature/slot`, project.projectRoot);
    execGit('push -q origin --delete feature/slot', project.authorDir);
    await refreshRemoteTrackingRefs({ projectRoot: project.projectRoot, gitLock });

    expect((await prune()).data).toEqual([]);
    expect(branches()).toEqual(['feature/slot', 'lump/l/running', 'main']);
  });

  it.skip('with an explicit branchPrefix, prunes unreferenced branches under it and spares lump/* and local-only branches', async () => {
    execGit('branch auto/l/killed', project.projectRoot);
    execGit('branch lump/l/legacy', project.projectRoot);
    execGit('branch local-only', project.projectRoot);

    const pruned = await pruneLocalBranches({ projectRoot: project.projectRoot, gitLock, branchPrefix: 'auto/' });

    expect(pruned).toEqual({ success: true, data: ['auto/l/killed'] });
    expect(branches()).toEqual(['local-only', 'lump/l/legacy', 'main']);
  });
});

describe('pruneLocalBranches with branchPrefix in the committed project.json', () => {
  let project: OrchestratorProject;

  beforeEach(async () => {
    project = await createOrchestratorProject({ prefix: 'prune-branches-prefix-', projectJson: { branchPrefix: 'auto/' } });
  });

  afterEach(async () => {
    await project.cleanup();
  });

  it.skip('resolves branchPrefix from origin/<primaryBranch> when omitted', async () => {
    const gitLock: GitCommonDirLockContext = { globalConfigFolderPath: project.globalConfigFolderPath, gitCwd: project.projectRoot, lumpName: 't', lockMode: 'wait', projectName: EXECUTOR_TEST_PROJECT };
    execGit('branch auto/l/killed', project.projectRoot);
    execGit('branch lump/l/legacy', project.projectRoot);

    expect(await pruneLocalBranches({ projectRoot: project.projectRoot, gitLock })).toEqual({ success: true, data: ['auto/l/killed'] });
    expect(project.localBranches().sort()).toEqual(['lump/l/legacy', 'main']);
  });
});
