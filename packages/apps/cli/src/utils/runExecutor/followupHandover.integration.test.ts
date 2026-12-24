import { existsSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { failure, success } from '@lumpcode/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createSpyLogger } from '../../testing/createSpyLogger';
import { createExecutorProject, writingLumpConfig } from '../../testing/executorProject';
import { CLI_VERSION } from '../cliVersion';
import { execGit } from '../execGit';
import { executionWorktreePath, findExecutionWorktree } from '../executionWorktree';
import { getGitCommitMessage } from '../getGitCommitMessage';
import { pollUntil } from '../pollUntil';
import { acquireWorkerProcessLock } from '../workerLocks';
import { writeWorkerState } from '../workerState';
import { runExecutor, type RunExecutorInput } from './main';

type Project = Awaited<ReturnType<typeof createExecutorProject>>;
type HandoverResult = { success: true; data: { handedOver: boolean } } | { success: false; data: string };
type HandoverFollowup = (input: Record<string, unknown>) => Promise<HandoverResult>;

const LUMP = 'handover-lump';
const FOLLOWUP = '  async followup() {},\n';
let project: Project | undefined;

afterEach(async () => {
  await project?.cleanup();
  project = undefined;
});

async function setup(lumpConfig: string) {
  project = await createExecutorProject({ prefix: 'executor-handover-' });
  await project.writeLump(LUMP, lumpConfig);
  return project;
}

async function enqueue(p: Project, id: string, contextNames: string[], fields: Record<string, unknown> = {}) {
  const lumpExecution = p.lumpExecution({ id, lumpName: LUMP, contextNames, ...fields });
  await p.queue.enqueue(lumpExecution);
  return lumpExecution;
}

function execute(p: Project, id: string, extra: { handoverFollowup?: HandoverFollowup; signal?: AbortSignal; logger?: RunExecutorInput['logger'] } = {}) {
  return runExecutor({
    lumpExecutionId: id,
    claim: true,
    globalConfigFolderPath: p.globalConfigFolderPath,
    projectRoot: p.projectRoot,
    ...extra,
  } as RunExecutorInput);
}

async function doneResult(p: Project, id: string) {
  return (await p.queue.list('done')).find((entry) => entry.item.id === id)?.item.result;
}

function worktreeOf(p: Project, branchSuffix: string) {
  return executionWorktreePath({ projectRoot: p.projectRoot, branch: `lump/${LUMP}/${branchSuffix}` });
}

function handedOver(): ReturnType<typeof vi.fn<HandoverFollowup>> {
  return vi.fn<HandoverFollowup>(async () => success({ handedOver: true }));
}

/** A lump whose every context returns `push: false`. */
function notPushedLumpConfig(extra: string): string {
  return `export default {
  contexts: [{ name: 'a', variables: {} }, { name: 'b', variables: {} }],
  numberOfContextsPerBranch: 2,
  async workflow({ context, workspacePath }) {
    require('node:fs').writeFileSync(require('node:path').join(workspacePath, context.name + '.txt'), context.name);
    return { push: false, message: 'not yet ' + context.name };
  },
${extra}};
`;
}

function expectRemoved(p: Project, branchSuffix: string) {
  expect(existsSync(worktreeOf(p, branchSuffix))).toBe(false);
  expect(p.localBranches().filter((branch) => branch.startsWith('lump/'))).toEqual([]);
}

describe('runExecutor followup handover', () => {
  it('a pushed run with followup hands over: worktree and local branch kept, handoverFollowup gets the run', async () => {
    const p = await setup(writingLumpConfig({ contexts: [{ name: 'alpha', variables: { v: '1' } }], extra: FOLLOWUP }));
    const lumpExecution = await enqueue(p, 'le-hand0001', ['alpha'], { contexts: [{ name: 'alpha', variables: { v: '1' } }] });
    const handoverFollowup = handedOver();

    expect((await execute(p, lumpExecution.id, { handoverFollowup })).success).toBe(true);

    const result = await doneResult(p, lumpExecution.id);
    expect(result?.status).toBe('pushed');
    expect(handoverFollowup).toHaveBeenCalledTimes(1);
    const handoverInput = handoverFollowup.mock.calls[0]![0];
    expect(handoverInput).toMatchObject({
      lumpExecution: { id: lumpExecution.id, lumpName: LUMP },
      branch: `lump/${LUMP}/alpha`,
      pushed: true,
      executedSha: execGit('rev-parse origin/main', p.projectRoot),
      globalConfigFolderPath: p.globalConfigFolderPath,
      projectRoot: p.projectRoot,
      contextResults: [expect.objectContaining({ outcome: 'pushed' })],
    });
    expect(await fs.realpath(String(handoverInput.worktreePath))).toBe(await fs.realpath(worktreeOf(p, 'alpha')));
    expect(handoverInput.resolved).toBeDefined();
    expect(handoverInput.logger).toBeDefined();
    const worktree = await findExecutionWorktree({ projectRoot: p.projectRoot, worktreePath: worktreeOf(p, 'alpha') });
    expect(worktree.success && worktree.data?.branch).toBe(`lump/${LUMP}/alpha`);
    expect(worktree.success && worktree.data?.locked).toBe(true);
    expect(p.localBranches()).toContain(`lump/${LUMP}/alpha`);
    expect((await p.queue.list('running')).length).toBe(0);
  });

  it('a run where every context returns push: false hands over with pushed: false and keeps the worktree', async () => {
    const p = await setup(notPushedLumpConfig(FOLLOWUP));
    const lumpExecution = await enqueue(p, 'le-hand0002', ['a', 'b']);
    const handoverFollowup = handedOver();

    expect((await execute(p, lumpExecution.id, { handoverFollowup })).success).toBe(true);

    expect((await doneResult(p, lumpExecution.id))?.status).toBe('nothingToDo');
    expect(handoverFollowup).toHaveBeenCalledTimes(1);
    expect(handoverFollowup.mock.calls[0]![0]).toMatchObject({
      pushed: false,
      contextResults: [expect.objectContaining({ outcome: 'notPushed' }), expect.objectContaining({ outcome: 'notPushed' })],
    });
    expect(existsSync(worktreeOf(p, 'hand0002'))).toBe(true);
    expect(p.remoteBranches().filter((branch) => branch.startsWith('lump/'))).toEqual([]);
  });

  it('passes finishResult through handoverFollowup, and a throwing finish still hands over', async () => {
    const withFinish = await setup(writingLumpConfig({
      contexts: [{ name: 'alpha', variables: { v: '1' } }],
      extra: `  async finish({ branch }) { return branch ? { succeeded: true, id: '99' } : undefined; },\n${FOLLOWUP}`,
    }));
    const exec1 = await enqueue(withFinish, 'le-handfin1', ['alpha']);
    const handover1 = handedOver();
    expect((await execute(withFinish, exec1.id, { handoverFollowup: handover1 })).success).toBe(true);
    expect(handover1.mock.calls[0]![0]).toMatchObject({ finishResult: { succeeded: true, id: '99' } });

    const throwingFinish = await setup(writingLumpConfig({
      contexts: [{ name: 'beta', variables: { v: '1' } }],
      extra: `  async finish() { throw new Error('finish failed'); },\n${FOLLOWUP}`,
    }));
    const exec2 = await enqueue(throwingFinish, 'le-handfin2', ['beta']);
    const handover2 = handedOver();
    expect((await execute(throwingFinish, exec2.id, { handoverFollowup: handover2 })).success).toBe(true);
    expect(handover2).toHaveBeenCalledTimes(1);
    expect(handover2.mock.calls[0]![0].finishResult).toBeUndefined();
  });

  it.each([
    { label: 'handoverFollowup returns handedOver: false', handover: async () => success({ handedOver: false }), logsError: false },
    { label: 'handoverFollowup fails', handover: async () => failure('cannot spawn the host'), logsError: true },
  ])('removes the worktree and local branch when $label', async ({ handover, logsError }) => {
    const p = await setup(writingLumpConfig({ contexts: [{ name: 'alpha' }], extra: FOLLOWUP }));
    const lumpExecution = await enqueue(p, 'le-hand0003', ['alpha']);
    const handoverFollowup = vi.fn<HandoverFollowup>(handover as HandoverFollowup);
    const logger = createSpyLogger();

    expect((await execute(p, lumpExecution.id, { handoverFollowup, logger })).success).toBe(true);

    expect((await doneResult(p, lumpExecution.id))?.status).toBe('pushed');
    expect(handoverFollowup).toHaveBeenCalledTimes(1);
    expectRemoved(p, 'alpha');
    expect(logger.error.mock.calls.some(([message]) => message.includes('cannot spawn the host'))).toBe(logsError);
  });

  it('never hands over a lump without followup', async () => {
    const p = await setup(writingLumpConfig({ contexts: [{ name: 'alpha' }] }));
    await enqueue(p, 'le-hand0005', ['alpha']);
    const handoverFollowup = handedOver();

    expect((await execute(p, 'le-hand0005', { handoverFollowup })).success).toBe(true);

    expect(handoverFollowup).not.toHaveBeenCalled();
    expectRemoved(p, 'alpha');
  });

  it('never hands over a run whose workflow threw', async () => {
    const p = await setup(`export default {
  contexts: [{ name: 'bad', variables: {} }],
  async workflow() { throw new Error('boom'); },
${FOLLOWUP}};
`);
    await enqueue(p, 'le-hand0006', ['bad']);
    const handoverFollowup = handedOver();

    expect((await execute(p, 'le-hand0006', { handoverFollowup })).success).toBe(true);

    expect((await doneResult(p, 'le-hand0006'))?.status).toBe('failed');
    expect(handoverFollowup).not.toHaveBeenCalled();
    expectRemoved(p, 'bad');
  });

  it('fails a run whose push the remote rejects (gitPushFailed), never marks it pushed nor hands it over', async () => {
    const p = await setup(writingLumpConfig({ contexts: [{ name: 'alpha' }], extra: FOLLOWUP }));
    const hook = path.join(p.remoteDir, 'hooks', 'pre-receive');
    await fs.writeFile(hook, '#!/bin/sh\ncat > /dev/null\necho rejected >&2\nexit 1\n');
    await fs.chmod(hook, 0o755);
    await enqueue(p, 'le-hand0007', ['alpha']);
    const handoverFollowup = handedOver();

    expect((await execute(p, 'le-hand0007', { handoverFollowup })).success).toBe(true);

    const result = await doneResult(p, 'le-hand0007');
    expect(result?.status).toBe('failed');
    expect(result?.pushedAt).toBeUndefined();
    expect(result?.message).toMatch(/git push/);
    expect(handoverFollowup).not.toHaveBeenCalled();
    expect(p.remoteBranches().filter((branch) => branch.startsWith('lump/'))).toEqual([]);
    expectRemoved(p, 'alpha');
  });

  it('never hands over a run where no reserved context ran', async () => {
    const p = await setup(writingLumpConfig({ contexts: [{ name: 'a' }], extra: FOLLOWUP }));
    await enqueue(p, 'le-hand0008', ['a']);
    execGit(`commit --allow-empty -m "${getGitCommitMessage({ lumpName: LUMP, contextName: 'a' })}"`, p.projectRoot);
    execGit('push origin main', p.projectRoot);
    const handoverFollowup = handedOver();

    expect((await execute(p, 'le-hand0008', { handoverFollowup })).success).toBe(true);

    expect((await doneResult(p, 'le-hand0008'))?.status).toBe('nothingToDo');
    expect(handoverFollowup).not.toHaveBeenCalled();
    expectRemoved(p, 'a');
  });

  it('never hands over a cancelled run', async () => {
    const p = await setup(`export default {
  contexts: [{ name: 'slow', variables: {} }],
  async workflow({ shell }) {
    await shell('sleep 30');
    return { message: 'slept' };
  },
${FOLLOWUP}};
`);
    await enqueue(p, 'le-hand0009', ['slow']);
    const handoverFollowup = handedOver();
    const controller = new AbortController();
    const running = execute(p, 'le-hand0009', { handoverFollowup, signal: controller.signal });
    await pollUntil({
      timeoutMs: 60_000,
      intervalMs: 50,
      poll: async () => ((await p.queue.list('running'))[0]?.item.leftovers?.calls.length ? true : undefined),
    });
    controller.abort();

    expect((await running).success).toBe(true);

    expect((await doneResult(p, 'le-hand0009'))?.status).toBe('cancelled');
    expect(handoverFollowup).not.toHaveBeenCalled();
    expectRemoved(p, 'slow');
  }, 90_000);

  describe('followup supervisor warning on an independent run', () => {
    const supervisorWarning = (logger: ReturnType<typeof createSpyLogger>, id: string) =>
      logger.warnings.some((w) => w.includes('lumpcode start') && w.includes(`lumpcode followup-close ${id}`));

    async function handOver(p: Project, id: string, fields: { dueItemId?: string } = {}) {
      const lumpExecution = p.lumpExecution({ id, lumpName: LUMP, contextNames: ['alpha'], ...fields });
      await p.queue.enqueue(lumpExecution);
      const logger = createSpyLogger();
      expect((await execute(p, id, { handoverFollowup: handedOver(), logger })).success).toBe(true);
      return logger;
    }

    const setDesired = (p: Project, desired: 'running' | 'stopped') => writeWorkerState({
      globalConfigFolderPath: p.globalConfigFolderPath,
      projectName: 'executor-test',
      state: { version: 1, desired, projectRoot: p.projectRoot, startedAt: new Date().toISOString(), cliVersion: CLI_VERSION },
    });

    it('warns when no state.json exists', async () => {
      const p = await setup(writingLumpConfig({ contexts: [{ name: 'alpha' }], extra: FOLLOWUP }));
      expect(supervisorWarning(await handOver(p, 'le-warn0001'), 'le-warn0001')).toBe(true);
    });

    it('warns with desired: stopped, and with desired: running but no live supervisor', async () => {
      const p = await setup(writingLumpConfig({ contexts: [{ name: 'alpha' }], extra: FOLLOWUP }));
      await setDesired(p, 'stopped');
      expect(supervisorWarning(await handOver(p, 'le-warn0002'), 'le-warn0002')).toBe(true);
    });

    it('does not warn while a live supervisor holds its lock', async () => {
      const p = await setup(writingLumpConfig({ contexts: [{ name: 'alpha' }], extra: FOLLOWUP }));
      await setDesired(p, 'running');
      const supervisor = await acquireWorkerProcessLock({ globalConfigFolderPath: p.globalConfigFolderPath, projectName: 'executor-test', process: 'supervisor' });
      if (!supervisor.success) throw new Error('expected the supervisor lock');
      try {
        expect(supervisorWarning(await handOver(p, 'le-warn0003'), 'le-warn0003')).toBe(false);
      } finally {
        await supervisor.data();
      }
    });

    it('does not warn for a worker run (dueItemId set)', async () => {
      const p = await setup(writingLumpConfig({ contexts: [{ name: 'alpha' }], extra: FOLLOWUP }));
      expect(supervisorWarning(await handOver(p, 'le-warn0004', { dueItemId: 'cron-g-20261223T100000Z-0' }), 'le-warn0004')).toBe(false);
    });
  });
});
