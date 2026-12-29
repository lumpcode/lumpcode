import { existsSync, readFileSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import type { Logger } from '@lumpcode/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createSpyLogger } from '../../testing/createSpyLogger';
import { createExecutorProject, EXECUTOR_TEST_PROJECT } from '../../testing/executorProject';
import { followupsDirForTest, writeFollowupRecord } from '../../testing/followupRecordFixtures';
import { execGit } from '../execGit';
import { addLockedExecutionWorktree, executionWorktreePath, findExecutionWorktree } from '../executionWorktree';
import type { ProcessOwner } from '../fileQueue';
import type { GitCommonDirLockContext } from '../gitCommonDirLock';
import { readOwnStartId } from '../processStartId';
import * as followupWorktree from './main';

type Project = Awaited<ReturnType<typeof createExecutorProject>>;

const WORK_BRANCH = 'lump/l/a';
const EXECUTION_ID = 'le-follow01';
const DEAD_OWNER = { pid: 999_999, startId: 'dead' };

describe('followupWorktree', () => {
  let project: Project;
  let gitLock: GitCommonDirLockContext;
  let worktreePath: string;
  const mod = followupWorktree;
  const scope = () => ({ globalConfigFolderPath: project.globalConfigFolderPath, projectName: EXECUTOR_TEST_PROJECT });

  beforeEach(async () => {
    project = await createExecutorProject({
      prefix: 'followup-worktree-',
      projectJson: { envFiles: ['.env.local'], refreshCommand: 'echo "$PWD" >> "$LUMPCODE_PROJECT_ROOT/.refresh.log"' },
      gitignore: ['.env.local', '.refresh.log'],
    });
    gitLock = { globalConfigFolderPath: project.globalConfigFolderPath, gitCwd: project.projectRoot, lumpName: 'l', lockMode: 'wait', projectName: EXECUTOR_TEST_PROJECT };
    worktreePath = executionWorktreePath({ projectRoot: project.projectRoot, branch: WORK_BRANCH });
  });

  afterEach(async () => {
    await project.cleanup();
  });

  describe('listProtectedFollowupWorktrees', () => {
    it('returns empty sets when followups/ does not exist', async () => {
      const set = await mod.listProtectedFollowupWorktrees(scope());
      expect([...set.executionIds, ...set.worktreePaths, ...set.branches]).toEqual([]);
    });

    it('protects a record\'s id, normalized workspacePath and workBranch; ignores dotfiles and .tmp files', async () => {
      await fs.mkdir(worktreePath, { recursive: true });
      // An unnormalized spelling of the same folder: the set holds the real path.
      const unnormalized = path.join(path.dirname(worktreePath), '.', path.basename(worktreePath));
      await writeFollowupRecord({ ...scope(), id: EXECUTION_ID, workBranch: WORK_BRANCH, workspacePath: unnormalized });
      await fs.writeFile(path.join(followupsDirForTest(scope()), '.le-hidden.json'), '{"id":"le-hidden"}');
      await fs.writeFile(path.join(followupsDirForTest(scope()), 'le-partial.json.tmp'), '{"id":"le-partial"}');

      const set = await mod.listProtectedFollowupWorktrees(scope());

      expect([...set.executionIds]).toEqual([EXECUTION_ID]);
      expect([...set.branches]).toEqual([WORK_BRANCH]);
      expect([...set.worktreePaths]).toEqual([await fs.realpath(worktreePath)]);
      expect(await mod.isWorktreeProtectedByFollowup({ protectedSet: set, lumpExecutionId: EXECUTION_ID })).toBe(true);
      expect(await mod.isWorktreeProtectedByFollowup({ protectedSet: set, worktreePath: await fs.realpath(worktreePath) })).toBe(true);
      expect(await mod.isWorktreeProtectedByFollowup({ protectedSet: set, branch: WORK_BRANCH })).toBe(true);
      expect(await mod.isWorktreeProtectedByFollowup({ protectedSet: set, lumpExecutionId: 'le-other', branch: 'lump/l/other' })).toBe(false);
      expect(await mod.isWorktreeProtectedByFollowup({ protectedSet: set })).toBe(false);
    });

    it('still protects the id from the file name when the record does not parse', async () => {
      await fs.mkdir(followupsDirForTest(scope()), { recursive: true });
      await fs.writeFile(path.join(followupsDirForTest(scope()), `${EXECUTION_ID}.json`), '{"id": "le-follow01", "workB');

      const set = await mod.listProtectedFollowupWorktrees({ ...scope(), logger: createSpyLogger() });

      expect([...set.executionIds]).toEqual([EXECUTION_ID]);
      expect(await mod.isWorktreeProtectedByFollowup({ protectedSet: set, lumpExecutionId: EXECUTION_ID })).toBe(true);
    });
  });

  describe('ensureFollowupWorktree', () => {
    let owner: ProcessOwner;

    beforeEach(async () => {
      owner = { pid: process.pid, startId: await readOwnStartId() };
      await fs.writeFile(path.join(project.projectRoot, '.env.local'), 'SECRET=1\n');
      // The run's pushed work branch: one commit past main.
      execGit(`switch -q -c ${WORK_BRANCH}`, project.projectRoot);
      await fs.writeFile(path.join(project.projectRoot, 'work.txt'), 'work');
      execGit('add work.txt', project.projectRoot);
      execGit('commit -q -m work', project.projectRoot);
      execGit(`push -q origin ${WORK_BRANCH}`, project.projectRoot);
      execGit('switch -q main', project.projectRoot);
      execGit(`branch -D ${WORK_BRANCH}`, project.projectRoot);
    });

    const ensure = (fields: { pushed: boolean; closing?: boolean; logger?: Logger; refreshCommand?: string }) => mod.ensureFollowupWorktree({
      projectRoot: project.projectRoot,
      worktreePath,
      workBranch: WORK_BRANCH,
      baseBranch: 'main',
      pushed: fields.pushed,
      owner,
      lumpExecutionId: EXECUTION_ID,
      envFiles: ['.env.local'],
      refreshCommand: fields.refreshCommand ?? 'echo "$PWD" >> "$LUMPCODE_PROJECT_ROOT/.refresh.log"',
      gitLock,
      logger: fields.logger ?? createSpyLogger(),
      ...(fields.closing !== undefined ? { closing: fields.closing } : {}),
    });
    const refreshLog = () => {
      const file = path.join(project.projectRoot, '.refresh.log');
      return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n') : [];
    };
    const worktreeAt = async () => {
      const found = await findExecutionWorktree({ projectRoot: project.projectRoot, worktreePath });
      if (!found.success) throw new Error(found.data);
      return found.data;
    };

    it('relocks an existing worktree on workBranch in place with the new owner, without refreshCommand', async () => {
      const added = await addLockedExecutionWorktree({ projectRoot: project.projectRoot, worktreePath, sha: `origin/${WORK_BRANCH}`, reason: { ...DEAD_OWNER, lumpExecutionId: EXECUTION_ID }, gitLock });
      expect(added.success).toBe(true);
      execGit(`switch -q -c ${WORK_BRANCH}`, worktreePath);
      await fs.writeFile(path.join(worktreePath, 'in-progress.txt'), 'kept');

      const result = await ensure({ pushed: true });

      expect(result).toEqual({ success: true, data: { recreated: false, missing: false } });
      const worktree = await worktreeAt();
      expect(worktree?.branch).toBe(WORK_BRANCH);
      expect(worktree?.locked).toBe(true);
      expect(worktree?.owner).toEqual({ ...owner, lumpExecutionId: EXECUTION_ID });
      expect(readFileSync(path.join(worktreePath, 'in-progress.txt'), 'utf8')).toBe('kept');
      expect(refreshLog()).toEqual([]);
    });

    it.each([
      { pushed: true, from: WORK_BRANCH, hasWork: true },
      { pushed: false, from: 'main', hasWork: false },
    ])('recreates a missing worktree at the same path from origin/$from (pushed: $pushed), locked, with envFiles and refreshCommand', async ({ pushed, from, hasWork }) => {
      const result = await ensure({ pushed });

      expect(result).toEqual({ success: true, data: { recreated: true, missing: false } });
      const worktree = await worktreeAt();
      expect(worktree).toBeDefined();
      expect(await fs.realpath(worktree!.path)).toBe(await fs.realpath(worktreePath));
      expect(worktree!.branch).toBe(WORK_BRANCH);
      expect(worktree!.locked).toBe(true);
      expect(worktree!.owner).toEqual({ ...owner, lumpExecutionId: EXECUTION_ID });
      expect(execGit('rev-parse HEAD', worktreePath)).toBe(execGit(`rev-parse origin/${from}`, project.projectRoot));
      expect(existsSync(path.join(worktreePath, 'work.txt'))).toBe(hasWork);
      expect(readFileSync(path.join(worktreePath, '.env.local'), 'utf8')).toBe('SECRET=1\n');
      const refreshes = refreshLog();
      expect(refreshes).toHaveLength(1);
      expect(await fs.realpath(refreshes[0]!)).toBe(await fs.realpath(worktreePath));
    });

    it('prepares a recreated worktree again on the next call when its refreshCommand failed', async () => {
      const flakyRefresh = 'test -f "$LUMPCODE_PROJECT_ROOT/.network-up" && echo "$PWD" >> "$LUMPCODE_PROJECT_ROOT/.refresh.log"';

      const failed = await ensure({ pushed: true, refreshCommand: flakyRefresh });
      expect(failed.success).toBe(false);
      expect(refreshLog()).toEqual([]);

      await fs.writeFile(path.join(project.projectRoot, '.network-up'), '');
      const retried = await ensure({ pushed: true, refreshCommand: flakyRefresh });

      expect(retried).toEqual({ success: true, data: { recreated: true, missing: false } });
      expect(refreshLog()).toHaveLength(1);
      expect((await worktreeAt())?.owner).toEqual({ ...owner, lumpExecutionId: EXECUTION_ID });
      expect(await ensure({ pushed: true, refreshCommand: flakyRefresh })).toEqual({ success: true, data: { recreated: false, missing: false } });
      expect(refreshLog()).toHaveLength(1);
    });

    it('removes an unlisted leftover folder at the path before recreating', async () => {
      await fs.mkdir(worktreePath, { recursive: true });
      await fs.writeFile(path.join(worktreePath, 'junk.txt'), 'junk');

      const result = await ensure({ pushed: true });

      expect(result.success && result.data.recreated).toBe(true);
      expect(existsSync(path.join(worktreePath, 'junk.txt'))).toBe(false);
      expect((await worktreeAt())?.branch).toBe(WORK_BRANCH);
    });

    it('recreates a worktree whose folder was deleted while git still lists it locked on workBranch', async () => {
      const added = await addLockedExecutionWorktree({ projectRoot: project.projectRoot, worktreePath, sha: `origin/${WORK_BRANCH}`, reason: { ...DEAD_OWNER, lumpExecutionId: EXECUTION_ID }, gitLock });
      expect(added.success).toBe(true);
      execGit(`switch -q -c ${WORK_BRANCH}`, worktreePath);
      await fs.rm(worktreePath, { recursive: true, force: true });

      const result = await ensure({ pushed: true });

      expect(result).toEqual({ success: true, data: { recreated: true, missing: false } });
      expect(existsSync(path.join(worktreePath, 'work.txt'))).toBe(true);
      const worktree = await worktreeAt();
      expect(worktree?.branch).toBe(WORK_BRANCH);
      expect(worktree?.owner).toEqual({ ...owner, lumpExecutionId: EXECUTION_ID });
      expect(refreshLog()).toHaveLength(1);
    });

    it('switches a detached worktree at the path to workBranch and relocks it', async () => {
      const added = await addLockedExecutionWorktree({ projectRoot: project.projectRoot, worktreePath, sha: 'origin/main', reason: { ...DEAD_OWNER, lumpExecutionId: EXECUTION_ID }, gitLock });
      expect(added.success).toBe(true);

      const result = await ensure({ pushed: true });

      expect(result).toEqual({ success: true, data: { recreated: true, missing: false } });
      const worktree = await worktreeAt();
      expect(worktree?.branch).toBe(WORK_BRANCH);
      expect(worktree?.owner).toEqual({ ...owner, lumpExecutionId: EXECUTION_ID });
      expect(execGit('rev-parse HEAD', worktreePath)).toBe(execGit(`rev-parse origin/${WORK_BRANCH}`, project.projectRoot));
    });

    it('closing with origin/<workBranch> deleted: warns and returns missing without creating anything', async () => {
      execGit(`fetch -q origin ${WORK_BRANCH}:refs/remotes/origin/${WORK_BRANCH}`, project.projectRoot);
      execGit(`push -q origin --delete ${WORK_BRANCH}`, project.projectRoot);
      const logger = createSpyLogger();

      const result = await ensure({ pushed: true, closing: true, logger });

      expect(result).toEqual({ success: true, data: { recreated: false, missing: true } });
      expect(existsSync(worktreePath)).toBe(false);
      expect(project.localBranches()).not.toContain(WORK_BRANCH);
      expect(logger.warnings.length).toBeGreaterThan(0);
      expect(refreshLog()).toEqual([]);
    });
  });

  describe('removeFollowupWorktree', () => {
    async function handedOver(lumpExecutionId: string) {
      const added = await addLockedExecutionWorktree({ projectRoot: project.projectRoot, worktreePath, sha: 'HEAD', reason: { ...DEAD_OWNER, lumpExecutionId }, gitLock });
      expect(added.success).toBe(true);
      execGit(`switch -q -c ${WORK_BRANCH}`, worktreePath);
    }
    const remove = () => mod.removeFollowupWorktree({ projectRoot: project.projectRoot, worktreePath, workBranch: WORK_BRANCH, lumpExecutionId: EXECUTION_ID, gitLock });

    it('removes the worktree and its local branch when the lock names the followup\'s LumpExecution', async () => {
      await handedOver(EXECUTION_ID);
      expect((await remove()).success).toBe(true);
      expect(existsSync(worktreePath)).toBe(false);
      expect(project.localBranches()).toEqual(['main']);
    });

    it('keeps a worktree whose lock names another LumpExecution', async () => {
      await handedOver('le-other01');
      await remove();
      expect(existsSync(worktreePath)).toBe(true);
      expect(project.localBranches()).toContain(WORK_BRANCH);
    });
  });
});
