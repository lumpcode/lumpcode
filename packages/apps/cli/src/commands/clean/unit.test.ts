import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LUMP_BRANCH_PREFIX, REFS_HEADS_PREFIX } from '../../consts';
import { createLumpWorkBranch, createRemoteTestProject, expectFailure, expectSuccess, gitCurrentBranch, writeLocalJson } from '../../testing';
import { removeFollowupRecord, writeFollowupRecord } from '../../testing/followupRecordFixtures';
import { writeProjectJson } from '../../testing/multiBranchFixtures';
import { execGit, removeTempTestDirs } from '../../utils';
import { executionWorktreePath } from '../../utils/executionWorktree';
import { getGitCommitMessage } from '../../utils/getGitCommitMessage';
import { acquireGitCommonDirLock } from '../../utils/gitCommonDirLock';
import { readOwnStartId } from '../../utils/processStartId';
import { command } from './main';

describe('clean command', () => {
  let projectRoot: string;
  let bareDir: string;
  let globalConfigFolderPath: string;

  beforeEach(async () => {
    ({ projectRoot, remoteDir: bareDir, globalConfigFolderPath } = await createRemoteTestProject({
      prefix: 'lump-clean-',
      projectName: 'clean-test',
      local: { mode: 'dedicated', primaryBranch: 'main' },
    }));
  });

  afterEach(async () => {
    await removeTempTestDirs({ projectRoot, remoteDir: bareDir, globalConfigFolderPath });
    vi.restoreAllMocks();
  });

  function makeHandler() {
    return command.handlerMaker({ projectRoot });
  }

  it('removes all lump branches from local and remote', async () => {
    createLumpWorkBranch({ projectRoot, lumpName: 'myLump', contextName: 'button', useMarkerMessage: true });
    createLumpWorkBranch({ projectRoot, lumpName: 'myLump', contextName: 'form', useMarkerMessage: true });

    const handle = makeHandler();
    const result = await handle({ options: {}, arguments: {} });

    expectSuccess(result);

    expect(result.data.messages).toEqual([`Cleaned ${result.data.data!.deletedBranches.length} branch(es)`]);
    expect(result.data.data!.deletedBranches).toHaveLength(2);

    const remoteBranches = execGit('ls-remote --heads origin', projectRoot);
    expect(remoteBranches).toContain(`${REFS_HEADS_PREFIX}main`);
    expect(remoteBranches).not.toContain(LUMP_BRANCH_PREFIX);

    const localBranches = execGit(`branch --list "${LUMP_BRANCH_PREFIX}*"`, projectRoot);
    expect(localBranches).toBe('');
  });

  it('scopes cleanup to a single lump when lumpName is provided', async () => {
    createLumpWorkBranch({ projectRoot, lumpName: 'alpha', contextName: 'ctx1', useMarkerMessage: true });
    createLumpWorkBranch({ projectRoot, lumpName: 'beta', contextName: 'ctx2', useMarkerMessage: true });

    const handle = makeHandler();
    const result = await handle({ options: { lumpName: 'alpha' }, arguments: {} });

    expectSuccess(result);

    expect(result.data.data!.deletedBranches).toEqual([`${LUMP_BRANCH_PREFIX}alpha/ctx1`]);

    const remoteBranches = execGit('ls-remote --heads origin', projectRoot);
    expect(remoteBranches).not.toContain(`${LUMP_BRANCH_PREFIX}alpha/`);
    expect(remoteBranches).toContain(`${LUMP_BRANCH_PREFIX}beta/ctx2`);
  });

  it('succeeds with zero deletions when no lump branches exist', async () => {
    const handle = makeHandler();
    const result = await handle({ options: {}, arguments: {} });

    expectSuccess(result);

    expect(result.data.messages).toEqual(['Cleaned 0 branch(es)']);
    expect(result.data.data!.deletedBranches).toHaveLength(0);
  });

  it('cleans local-only branches that were never pushed', async () => {
    createLumpWorkBranch({ projectRoot, lumpName: 'myLump', contextName: 'local-only', useMarkerMessage: true, push: false });

    const handle = makeHandler();
    const result = await handle({ options: {}, arguments: {} });

    expectSuccess(result);

    expect(result.data.data!.deletedBranches).toContain(`${LUMP_BRANCH_PREFIX}myLump/local-only`);

    const localBranches = execGit(`branch --list "${LUMP_BRANCH_PREFIX}*"`, projectRoot);
    expect(localBranches).toBe('');
  });

  function mergeIntoMainAndPush(branch: string) {
    execGit('checkout main', projectRoot);
    execGit(`merge --no-ff ${branch} -m "merge ${branch}"`, projectRoot);
    execGit('push origin main', projectRoot);
  }

  it('contextName does not delete another lump branch cut from the merged base', async () => {
    const button = createLumpWorkBranch({ projectRoot, lumpName: 'myLump', contextName: 'button', useMarkerMessage: true });
    mergeIntoMainAndPush(button);
    const card = createLumpWorkBranch({ projectRoot, lumpName: 'otherLump', contextName: 'card', useMarkerMessage: true });

    const handle = makeHandler();
    const result = await handle({ options: { lumpName: 'myLump', contextName: 'button' }, arguments: {} });

    expectSuccess(result);

    expect(result.data.data!.deletedBranches).not.toContain(card);
    expect(result.data.data!.deletedBranches).not.toContain(button);

    const remoteBranches = execGit('ls-remote --heads origin', projectRoot);
    expect(remoteBranches).toContain(`${REFS_HEADS_PREFIX}${card}`);
    expect(remoteBranches).toContain(`${REFS_HEADS_PREFIX}${button}`);

    const localCard = execGit(`branch --list ${card}`, projectRoot);
    expect(localCard).toContain('card');
  });

  it('contextName does not delete a same-lump branch cut from the merged base', async () => {
    const button = createLumpWorkBranch({ projectRoot, lumpName: 'myLump', contextName: 'button', useMarkerMessage: true });
    mergeIntoMainAndPush(button);
    const form = createLumpWorkBranch({ projectRoot, lumpName: 'myLump', contextName: 'form', useMarkerMessage: true });

    const handle = makeHandler();
    const result = await handle({ options: { lumpName: 'myLump', contextName: 'button' }, arguments: {} });

    expectSuccess(result);

    expect(result.data.data!.deletedBranches).not.toContain(form);
    expect(result.data.data!.deletedBranches).not.toContain(button);

    const remoteBranches = execGit('ls-remote --heads origin', projectRoot);
    expect(remoteBranches).toContain(`${REFS_HEADS_PREFIX}${form}`);
    expect(remoteBranches).toContain(`${REFS_HEADS_PREFIX}${button}`);
  });

  it('contextName does not delete another lump branch that contains an unmerged marker', async () => {
    const button = createLumpWorkBranch({ projectRoot, lumpName: 'myLump', contextName: 'button', useMarkerMessage: true });
    const card = `${LUMP_BRANCH_PREFIX}otherLump/card`;
    const cardMessage = getGitCommitMessage({ contextName: 'card', lumpName: 'otherLump' });
    execGit(`checkout ${button}`, projectRoot);
    execGit(`checkout -b ${card}`, projectRoot);
    execGit(`commit --allow-empty -m "${cardMessage}"`, projectRoot);
    execGit(`push origin ${card}`, projectRoot);
    execGit('checkout main', projectRoot);

    const handle = makeHandler();
    const result = await handle({ options: { lumpName: 'myLump', contextName: 'button' }, arguments: {} });

    expectSuccess(result);

    expect(result.data.data!.deletedBranches).toContain(button);
    expect(result.data.data!.deletedBranches).not.toContain(card);

    const remoteBranches = execGit('ls-remote --heads origin', projectRoot);
    expect(remoteBranches).not.toContain(`${REFS_HEADS_PREFIX}${button}`);
    expect(remoteBranches).toContain(`${REFS_HEADS_PREFIX}${card}`);
  });

  it('contextName scopes cleanup to a single context', async () => {
    createLumpWorkBranch({ projectRoot, lumpName: 'myLump', contextName: 'button', useMarkerMessage: true });
    createLumpWorkBranch({ projectRoot, lumpName: 'myLump', contextName: 'form', useMarkerMessage: true });

    const handle = makeHandler();
    const result = await handle({ options: { lumpName: 'myLump', contextName: 'button' }, arguments: {} });

    expectSuccess(result);

    expect(result.data.data!.deletedBranches).toContain(`${LUMP_BRANCH_PREFIX}myLump/button`);
    expect(result.data.data!.deletedBranches).not.toContain(`${LUMP_BRANCH_PREFIX}myLump/form`);

    const remoteBranches = execGit('ls-remote --heads origin', projectRoot);
    expect(remoteBranches).not.toContain(`${LUMP_BRANCH_PREFIX}myLump/button`);
    expect(remoteBranches).toContain(`${LUMP_BRANCH_PREFIX}myLump/form`);
  });

  it('contextName finds a marker in the commit body', async () => {
    const message = getGitCommitMessage({ contextName: 'button', lumpName: 'myLump' });
    const branch = createLumpWorkBranch({
      projectRoot,
      lumpName: 'myLump',
      contextName: 'button',
      message: 'PR title',
      commitBody: `* ${message}`,
    });

    const handle = makeHandler();
    const result = await handle({ options: { lumpName: 'myLump', contextName: 'button' }, arguments: {} });

    expectSuccess(result);
    expect(result.data.data!.deletedBranches).toContain(branch);
  });

  it('contextName without lumpName fails', async () => {
    const handle = makeHandler();
    const result = await handle({ options: { contextName: 'button' }, arguments: {} });

    expectFailure(result);
    expect(result.data.messages[0]).toContain('--contextName requires --lumpName');
  });

  it('contextName that does not exist succeeds with zero deletions', async () => {
    const handle = makeHandler();
    const result = await handle({ options: { lumpName: 'myLump', contextName: 'nonexistent' }, arguments: {} });

    expectSuccess(result);

    expect(result.data.data!.deletedBranches).toHaveLength(0);
  });

  it('fails when not in a lumpcode project root', async () => {
    const nonProjectDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lump-clean-noproject-'));
    try {
      const handle = command.handlerMaker({ projectRoot: nonProjectDir });
      const result = await handle({ options: {}, arguments: {} });

      expectFailure(result);
      expect(result.data.messages[0]).toContain('Not a Lumpcode project root');
    } finally {
      await fs.rm(nonProjectDir, { recursive: true, force: true });
    }
  });

  it('does not switch integration branch during clean', async () => {
    createLumpWorkBranch({ projectRoot, lumpName: 'myLump', contextName: 'button', useMarkerMessage: true });
    const branchBefore = gitCurrentBranch(projectRoot);
    const handle = makeHandler();
    await handle({ options: {}, arguments: {} });
    expect(gitCurrentBranch(projectRoot)).toBe(branchBefore);
  });

  it('does not create or require project-copies in shared mode (in-place-workspace)', async () => {
    const localConfigFolderPath = path.join(projectRoot, '.lumpcode');
    await writeLocalJson(localConfigFolderPath, {
      mode: 'shared',
      primaryBranch: 'main',
    });
    createLumpWorkBranch({ projectRoot, lumpName: 'myLump', contextName: 'button', useMarkerMessage: true });

    const handle = command.handlerMaker({ projectRoot, globalConfigFolderPath });
    const result = await handle({ options: {}, arguments: {} });
    expectSuccess(result);
    expect(result.data.data!.deletedBranches).toContain(`${LUMP_BRANCH_PREFIX}myLump/button`);
    await expect(fs.access(path.join(globalConfigFolderPath, 'project-copies'))).rejects.toBeDefined();
  });

  it('updates the tracking refs only under the git lock, so it never races a worker on this clone', async () => {
    // A commit pushed from elsewhere: origin/main has to move.
    const other = await fs.mkdtemp(path.join(os.tmpdir(), 'clean-other-'));
    try {
      execGit(`clone -q -b main ${bareDir} ${other}`, os.tmpdir());
      execGit('-c user.email=t@t -c user.name=t commit -q --allow-empty -m moved', other);
      execGit('push -q origin HEAD:main', other);
      const remoteSha = execGit('rev-parse HEAD', other);
      const before = execGit('rev-parse origin/main', projectRoot);
      const lock = await acquireGitCommonDirLock({ globalConfigFolderPath, gitCwd: projectRoot, lumpName: 'worker', lockMode: 'fail', projectName: 'clean-test' });
      if (!lock.success) throw new Error('the test could not take the git lock');

      const run = command.handlerMaker({ projectRoot, globalConfigFolderPath })({ options: {}, arguments: {} });
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      expect(execGit('rev-parse origin/main', projectRoot)).toBe(before);
      await lock.data();

      expect((await run).success).toBe(true);
      expect(execGit('rev-parse origin/main', projectRoot)).toBe(remoteSha);
    } finally {
      await fs.rm(other, { recursive: true, force: true });
    }
  });

  async function writePreReceiveHook(script: string) {
    const hookPath = path.join(bareDir, 'hooks', 'pre-receive');
    await fs.writeFile(hookPath, script);
    await fs.chmod(hookPath, 0o755);
  }

  function refuseDeletesHook(): string {
    return `#!/bin/sh
while read -r _oldrev newrev refname; do
    case "$newrev" in
        0000000000000000000000000000000000000000|0000000000000000000000000000000000000000000000000000000000000000)
            echo "refusing to delete \${refname}" >&2
            exit 1
            ;;
    esac
done
exit 0
`;
  }

  function refuseOneDeleteHook(ref: string): string {
    return `#!/bin/sh
while read -r _oldrev newrev refname; do
    case "$newrev" in
        0000000000000000000000000000000000000000|0000000000000000000000000000000000000000000000000000000000000000)
            if [ "$refname" = ${JSON.stringify(ref)} ]; then
                echo "refusing to delete \${refname}" >&2
                exit 1
            fi
            ;;
    esac
done
exit 0
`;
  }

  it('fails and names both branches when origin refuses every delete', async () => {
    const branchA = createLumpWorkBranch({ projectRoot, lumpName: 'demo', contextName: 'a', useMarkerMessage: true });
    const branchB = createLumpWorkBranch({ projectRoot, lumpName: 'demo', contextName: 'b', useMarkerMessage: true });
    await writePreReceiveHook(refuseDeletesHook());

    const result = await makeHandler()({ options: { lumpName: 'demo' }, arguments: {} });

    expectFailure(result);

    const originFailures = result.data.messages.filter((message) => message.startsWith('Could not delete origin branch'));
    expect(originFailures).toHaveLength(2);
    expect(originFailures.some((message) => message.includes(`"${branchA}"`) && message.includes('refusing to delete'))).toBe(true);
    expect(originFailures.some((message) => message.includes(`"${branchB}"`) && message.includes('refusing to delete'))).toBe(true);
    expect(result.data.messages.some((message) => message.startsWith('Could not delete local branch'))).toBe(false);
    expect(result.data.messages.at(-1)).toBe('Cleaned 0 branch(es); 2 could not be deleted.');
    expect(result.data.data.deletedBranches).toEqual([]);

    const remoteBranches = execGit('ls-remote --heads origin', projectRoot);
    expect(remoteBranches).toContain(`${REFS_HEADS_PREFIX}${branchA}`);
    expect(remoteBranches).toContain(`${REFS_HEADS_PREFIX}${branchB}`);
  });

  it('fails naming the checked-out branch and still deletes the other', async () => {
    const other = createLumpWorkBranch({ projectRoot, lumpName: 'demo', contextName: 'a', useMarkerMessage: true });
    const checkedOut = createLumpWorkBranch({
      projectRoot,
      lumpName: 'demo',
      contextName: 'b',
      useMarkerMessage: true,
      checkoutMain: false,
    });

    const result = await makeHandler()({ options: { lumpName: 'demo' }, arguments: {} });

    expectFailure(result);

    const localFailures = result.data.messages.filter((message) => message.startsWith('Could not delete local branch'));
    expect(localFailures).toHaveLength(1);
    expect(localFailures[0]).toContain(`"${checkedOut}"`);
    expect(localFailures[0]).toMatch(/error:/i);
    expect(result.data.messages.some((message) => message.startsWith('Could not delete origin branch'))).toBe(false);
    expect(result.data.data.deletedBranches).toEqual([other]);
    expect(result.data.messages.at(-1)).toBe('Cleaned 1 branch(es); 1 could not be deleted.');

    const remoteBranches = execGit('ls-remote --heads origin', projectRoot);
    expect(remoteBranches).not.toContain(`${REFS_HEADS_PREFIX}${other}`);
    expect(remoteBranches).not.toContain(`${REFS_HEADS_PREFIX}${checkedOut}`);

    const localBranches = execGit(`branch --list "${LUMP_BRANCH_PREFIX}*"`, projectRoot);
    expect(localBranches).not.toContain(other);
    expect(localBranches).toContain(checkedOut);
  });

  it('deletes the branch origin accepts when a hook refuses only one', async () => {
    const refused = createLumpWorkBranch({ projectRoot, lumpName: 'demo', contextName: 'a', useMarkerMessage: true });
    const allowed = createLumpWorkBranch({ projectRoot, lumpName: 'demo', contextName: 'b', useMarkerMessage: true });
    await writePreReceiveHook(refuseOneDeleteHook(`${REFS_HEADS_PREFIX}${refused}`));

    const result = await makeHandler()({ options: { lumpName: 'demo' }, arguments: {} });

    expectFailure(result);

    const originFailures = result.data.messages.filter((message) => message.startsWith('Could not delete origin branch'));
    expect(originFailures).toHaveLength(1);
    expect(originFailures[0]).toContain(`"${refused}"`);
    expect(originFailures[0]).toContain('refusing to delete');
    expect(result.data.messages.some((message) => message.includes(`"${allowed}"`))).toBe(false);
    expect(result.data.data.deletedBranches).toEqual([allowed]);
    expect(result.data.messages.at(-1)).toBe('Cleaned 1 branch(es); 1 could not be deleted.');

    const remoteBranches = execGit('ls-remote --heads origin', projectRoot);
    expect(remoteBranches).toContain(`${REFS_HEADS_PREFIX}${refused}`);
    expect(remoteBranches).not.toContain(`${REFS_HEADS_PREFIX}${allowed}`);
  });

  it('works with LC-MULTI without parsing effective list for branch switch', async () => {
    const localConfigFolderPath = path.join(projectRoot, '.lumpcode');
    await writeLocalJson(localConfigFolderPath, {
      mode: 'dedicated',
      primaryBranch: 'main',
      primaryBranches: ['main', 'ver/0.0.9'],
    });
    createLumpWorkBranch({ projectRoot, lumpName: 'myLump', contextName: 'ctx', useMarkerMessage: true });
    const branchBefore = gitCurrentBranch(projectRoot);
    const handle = makeHandler();
    const result = await handle({ options: {}, arguments: {} });
    expect(result.success).toBe(true);
    expect(gitCurrentBranch(projectRoot)).toBe(branchBefore);
  });

  it('skips a branch and worktree a followup record holds, pointing to followup-close; cleans them once the record is gone', async () => {
    const worker = { globalConfigFolderPath, projectName: 'clean-test' };
    const handed = createLumpWorkBranch({ projectRoot, lumpName: 'myLump', contextName: 'button', useMarkerMessage: true });
    const other = createLumpWorkBranch({ projectRoot, lumpName: 'myLump', contextName: 'form', useMarkerMessage: true });
    const worktreePath = executionWorktreePath({ projectRoot, branch: handed });
    await fs.mkdir(path.dirname(worktreePath), { recursive: true });
    const reason = JSON.stringify({ pid: 999_999, startId: 'dead', lumpExecutionId: 'le-handed' });
    execGit(`worktree add --lock --reason '${reason}' ${worktreePath} ${handed}`, projectRoot);
    await writeFollowupRecord({ ...worker, id: 'le-handed', workBranch: handed, workspacePath: worktreePath });
    // In-progress followup work: a fall-through to fs.rm would delete it.
    await fs.writeFile(path.join(worktreePath, 'in-progress.txt'), 'kept');
    const handle = command.handlerMaker({ projectRoot, globalConfigFolderPath });

    const result = await handle({ options: {}, arguments: {} });

    expectSuccess(result);
    expect(result.data.data!.deletedBranches).toEqual([other]);
    expect(result.data.messages.some((message) => message.includes(handed) && message.includes('lumpcode followup-close le-handed'))).toBe(true);
    expect(await fs.readFile(path.join(worktreePath, 'in-progress.txt'), 'utf8')).toBe('kept');
    expect(execGit('worktree list --porcelain', projectRoot)).toMatch(/\nlocked /);
    expect(execGit(`branch --list ${handed}`, projectRoot)).toContain(handed);
    expect(execGit('ls-remote --heads origin', projectRoot)).toContain(`${REFS_HEADS_PREFIX}${handed}`);

    await removeFollowupRecord({ ...worker, id: 'le-handed' });
    const after = await handle({ options: {}, arguments: {} });

    expect(after.success && after.data.data!.deletedBranches).toEqual([handed]);
    expect(await fs.stat(worktreePath).then(() => true, () => false)).toBe(false);
    expect(execGit(`branch --list "${LUMP_BRANCH_PREFIX}*"`, projectRoot)).toBe('');
  });

  it('skips a branch whose worktree a live executor holds, and still cleans the others', async () => {
    const running = createLumpWorkBranch({ projectRoot, lumpName: 'myLump', contextName: 'button', useMarkerMessage: true });
    const other = createLumpWorkBranch({ projectRoot, lumpName: 'myLump', contextName: 'form', useMarkerMessage: true });
    const worktreePath = executionWorktreePath({ projectRoot, branch: running });
    await fs.mkdir(path.dirname(worktreePath), { recursive: true });
    const reason = JSON.stringify({ pid: process.pid, startId: await readOwnStartId(), lumpExecutionId: 'le-running' });
    execGit(`worktree add --lock --reason '${reason}' ${worktreePath} ${running}`, projectRoot);
    await fs.writeFile(path.join(worktreePath, 'agent-work.txt'), 'in progress');

    const result = await command.handlerMaker({ projectRoot, globalConfigFolderPath })({ options: {}, arguments: {} });

    expectSuccess(result);
    expect(result.data.data!.deletedBranches).toEqual([other]);
    expect(result.data.messages.some((message) => message.includes(running) && message.includes('lumpcode cancel le-running'))).toBe(true);
    expect(await fs.readFile(path.join(worktreePath, 'agent-work.txt'), 'utf8')).toBe('in progress');
    expect(execGit(`branch --list ${running}`, projectRoot)).toContain(running);
    expect(execGit('ls-remote --heads origin', projectRoot)).toContain(`${REFS_HEADS_PREFIX}${running}`);
  });

  describe('custom branchPrefix (project.json not on origin/main: read from disk)', () => {
    function pushBranch(branch: string, message: string): void {
      execGit('checkout main', projectRoot);
      execGit(`checkout -b ${branch}`, projectRoot);
      execGit(`commit --allow-empty -m "${message}"`, projectRoot);
      execGit(`push origin ${branch}`, projectRoot);
      execGit('checkout main', projectRoot);
    }

    beforeEach(async () => {
      await writeProjectJson(path.join(projectRoot, '.lumpcode'), { projectName: 'clean-test', branchPrefix: 'auto/' });
      pushBranch('auto/myLump/button', getGitCommitMessage({ lumpName: 'myLump', contextName: 'button' }));
      pushBranch('auto/myLump/form', getGitCommitMessage({ lumpName: 'myLump', contextName: 'form' }));
      pushBranch('feature/keep', 'human work');
      createLumpWorkBranch({ projectRoot, lumpName: 'myLump', contextName: 'legacy', useMarkerMessage: true });
    });

    const remoteHeads = () => execGit('for-each-ref "--format=%(refname:short)" refs/heads', bareDir).split('\n').filter(Boolean).sort();

    it.skip('deletes only branches under branchPrefix, locally and on the remote', async () => {
      const result = await makeHandler()({ options: {}, arguments: {} });

      expectSuccess(result);
      expect(result.data.data!.deletedBranches.sort()).toEqual(['auto/myLump/button', 'auto/myLump/form']);
      expect(remoteHeads()).toEqual(['feature/keep', `${LUMP_BRANCH_PREFIX}myLump/legacy`, 'main']);
      expect(execGit('branch --list "auto/*"', projectRoot)).toBe('');
    });

    it.skip('contextName finds the marker on a branchPrefix branch', async () => {
      const result = await makeHandler()({ options: { lumpName: 'myLump', contextName: 'button' }, arguments: {} });

      expectSuccess(result);
      expect(result.data.data!.deletedBranches).toEqual(['auto/myLump/button']);
      expect(remoteHeads()).toEqual(['auto/myLump/form', 'feature/keep', `${LUMP_BRANCH_PREFIX}myLump/legacy`, 'main']);
    });
  });
});
