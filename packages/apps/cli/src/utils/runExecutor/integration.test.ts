import { existsSync, readFileSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { createExecutorProject, EXECUTOR_TEST_PROJECT, writingLumpConfig } from '../../testing/executorProject';
import { execGit } from '../execGit';
import { executionWorktreePath, listExecutionWorktrees } from '../executionWorktree';
import { getGitCommitMessage } from '../getGitCommitMessage';
import { pollUntil } from '../pollUntil';
import { readProcessStartId } from '../processStartId';
import { workerLogFilePath } from '../workerPaths';
import { runExecutor } from './main';

type Project = Awaited<ReturnType<typeof createExecutorProject>>;

const LUMP = 'exec-lump';
let project: Project | undefined;

afterEach(async () => {
  await project?.cleanup();
  project = undefined;
});

async function setup(input: { lumpConfig: string; projectJson?: Record<string, unknown>; localJson?: Record<string, unknown>; gitignore?: string[] }) {
  project = await createExecutorProject({ prefix: 'executor-run-', projectJson: input.projectJson, localJson: input.localJson, gitignore: input.gitignore });
  await project.writeLump(LUMP, input.lumpConfig);
  return project;
}

async function enqueue(p: Project, id: string, contextNames: string[], fields: Record<string, unknown> = {}) {
  const lumpExecution = p.lumpExecution({ id, lumpName: LUMP, contextNames, ...fields });
  await p.queue.enqueue(lumpExecution);
  return lumpExecution;
}

function execute(p: Project, id: string, signal?: AbortSignal) {
  return runExecutor({
    lumpExecutionId: id,
    claim: true,
    globalConfigFolderPath: p.globalConfigFolderPath,
    projectRoot: p.projectRoot,
    ...(signal ? { signal } : {}),
  });
}

async function doneResult(p: Project, id: string) {
  const done = await p.queue.list('done');
  return done.find((entry) => entry.item.id === id)?.item.result;
}

function worktreeOf(p: Project, branchSuffix: string) {
  return executionWorktreePath({ projectRoot: p.projectRoot, branch: `lump/${LUMP}/${branchSuffix}` });
}

/** Polls until the done/ file exists, then reports whether the worktree and local branch were already gone. */
function watchCleanupOrder(p: Project, id: string, branchSuffix: string) {
  const donePath = path.join(p.globalConfigFolderPath, 'workers', EXECUTOR_TEST_PROJECT, 'queues', 'execution', 'done', `${id}.json`);
  const worktree = worktreeOf(p, branchSuffix);
  return pollUntil({
    timeoutMs: 60_000,
    intervalMs: 2,
    poll: () => {
      if (!existsSync(donePath)) return undefined;
      return {
        worktreeGone: !existsSync(worktree),
        branchGone: !p.localBranches().includes(`lump/${LUMP}/${branchSuffix}`),
      };
    },
  });
}

describe('runExecutor', () => {
  it('runs to push: lump/<lump>/<branchSuffix> pushed, completed pushed, worktree and branch gone before complete', async () => {
    const p = await setup({ lumpConfig: writingLumpConfig({ contexts: [{ name: 'alpha', variables: { v: '1' } }] }) });
    await enqueue(p, 'le-full00001', ['alpha'], { contexts: [{ name: 'alpha', variables: { v: '1' } }] });
    const order = watchCleanupOrder(p, 'le-full00001', 'alpha');

    const ran = await execute(p, 'le-full00001');

    expect(ran.success, ran.success ? '' : ran.data).toBe(true);
    const result = await doneResult(p, 'le-full00001');
    expect(result).toMatchObject({
      status: 'pushed',
      ranContexts: ['alpha'],
      droppedContexts: [],
      branch: `lump/${LUMP}/alpha`,
      executedSha: execGit('rev-parse origin/main', p.projectRoot),
    });
    expect(result?.pushedAt).toBeDefined();
    expect(p.remoteBranches()).toContain(`lump/${LUMP}/alpha`);
    expect(execGit(`show lump/${LUMP}/alpha:alpha.txt`, p.remoteDir)).toBe('{"v":"1"}');
    expect(await order).toEqual({ worktreeGone: true, branchGone: true });
    expect(p.localBranches().filter((b) => b.startsWith('lump/'))).toEqual([]);
    expect((await p.queue.list('running')).length).toBe(0);
  });

  it('pushes under the committed branchPrefix and removes its worktree and branch', async () => {
    const p = await setup({
      lumpConfig: writingLumpConfig({ contexts: [{ name: 'alpha', variables: { v: '1' } }] }),
      projectJson: { branchPrefix: 'auto/' },
    });
    await enqueue(p, 'le-auto00001', ['alpha'], { contexts: [{ name: 'alpha', variables: { v: '1' } }] });

    expect((await execute(p, 'le-auto00001')).success).toBe(true);

    expect(await doneResult(p, 'le-auto00001')).toMatchObject({ status: 'pushed', branch: `auto/${LUMP}/alpha` });
    expect(p.remoteBranches().filter((b) => b.includes(`${LUMP}/`))).toEqual([`auto/${LUMP}/alpha`]);
    expect(p.localBranches().filter((b) => b.includes(`${LUMP}/`))).toEqual([]);
  });

  it('drops a context finished on the remote after planning and runs the others', async () => {
    const p = await setup({ lumpConfig: writingLumpConfig({ contexts: [{ name: 'a' }, { name: 'b' }] }) });
    const lumpExecution = await enqueue(p, 'le-drop00001', ['a', 'b']);
    execGit(`commit --allow-empty -m "${getGitCommitMessage({ lumpName: LUMP, contextName: 'a' })}"`, p.projectRoot);
    execGit('push origin main', p.projectRoot);
    execGit('reset --hard HEAD~1', p.projectRoot);
    execGit('update-ref refs/remotes/origin/main HEAD', p.projectRoot);

    expect((await execute(p, lumpExecution.id)).success).toBe(true);

    const result = await doneResult(p, lumpExecution.id);
    expect(result?.status).toBe('pushed');
    expect(result?.ranContexts).toEqual(['b']);
    expect(result?.droppedContexts).toEqual([{ name: 'a', reason: 'Context "a" is not toDo (it is finished).' }]);
    expect(result?.branch).toBe(`lump/${LUMP}/drop0000`);
    expect(p.remoteBranches()).toContain(`lump/${LUMP}/drop0000`);
  });

  it('ends nothingToDo when every reserved context is dropped', async () => {
    const p = await setup({ lumpConfig: writingLumpConfig({ contexts: [{ name: 'a' }] }) });
    await enqueue(p, 'le-none00001', ['a', 'blocked'], {
      contexts: [
        { name: 'a', variables: {} },
        { name: 'blocked', variables: {}, options: { dependsOnContexts: ['dep'] } },
      ],
    });
    execGit(`commit --allow-empty -m "${getGitCommitMessage({ lumpName: LUMP, contextName: 'a' })}"`, p.projectRoot);
    execGit('push origin main', p.projectRoot);

    expect((await execute(p, 'le-none00001')).success).toBe(true);

    const result = await doneResult(p, 'le-none00001');
    expect(result?.status).toBe('nothingToDo');
    expect(result?.droppedContexts?.map((d) => d.name)).toEqual(['a', 'blocked']);
    expect(p.remoteBranches().filter((b) => b.startsWith('lump/'))).toEqual([]);
    expect(existsSync(worktreeOf(p, 'none0000'))).toBe(false);
  });

  it('fails with "cannot read the remote state" when the ref refresh fails, contexts still toDo', async () => {
    const p = await setup({ lumpConfig: writingLumpConfig({ contexts: [{ name: 'a' }] }) });
    await enqueue(p, 'le-norem001', ['a']);
    execGit(`remote set-url origin ${path.join(os.tmpdir(), 'executor-missing-remote-xyz')}`, p.projectRoot);

    expect((await execute(p, 'le-norem001')).success).toBe(true);

    const result = await doneResult(p, 'le-norem001');
    expect(result?.status).toBe('failed');
    expect(result?.message).toMatch(/^cannot read the remote state/);
    expect(p.remoteBranches().filter((b) => b.startsWith('lump/'))).toEqual([]);
    expect(existsSync(worktreeOf(p, 'a'))).toBe(false);
  });

  it('fails with "worktree busy" when a live owner holds the path, and leaves its worktree', async () => {
    const p = await setup({ lumpConfig: writingLumpConfig({ contexts: [{ name: 'a' }] }) });
    await enqueue(p, 'le-busy0001', ['a']);
    const worktree = worktreeOf(p, 'a');
    await fs.mkdir(path.dirname(worktree), { recursive: true });
    const reason = JSON.stringify({ pid: process.pid, startId: await readProcessStartId(process.pid), lumpExecutionId: 'le-other001' });
    execGit(`worktree add --detach --lock --reason '${reason}' ${worktree} HEAD`, p.projectRoot);

    expect((await execute(p, 'le-busy0001')).success).toBe(true);

    const result = await doneResult(p, 'le-busy0001');
    expect(result?.status).toBe('failed');
    expect(result?.message).toMatch(/^worktree busy/);
    expect(existsSync(worktree)).toBe(true);
  });

  it('creates the worktree locked by this executor before the workflow, runs finish in it, and loads the config before the switch', async () => {
    const out = path.join(os.tmpdir(), `executor-hooks-${process.pid}-${Date.now()}`);
    const p = await setup({
      projectJson: { refreshCommand: 'echo "$PWD" >> "$LUMPCODE_PROJECT_ROOT/.refresh.log"' },
      gitignore: ['.refresh.log'],
      lumpConfig: writingLumpConfig({
        contexts: [{ name: 'a' }],
        // Recorded by the workflow itself (one context).
        workflowPrelude: `    const { execSync } = require('node:child_process');
    require('node:fs').writeFileSync(${JSON.stringify(`${out}.setup`)}, JSON.stringify({
      list: execSync('git worktree list --porcelain', { cwd: workspacePath }).toString(),
      branch: execSync('git branch --show-current', { cwd: workspacePath }).toString().trim(),
      workspacePath,
    }));`,
        extra: `  finish(input) {
    require('node:fs').writeFileSync(${JSON.stringify(`${out}.teardown`)}, JSON.stringify({ exists: require('node:fs').existsSync(input.workspacePath) }));
  },
`,
      }),
    });
    // A base branch without the lump: the config must come from the discovery branch tree.
    execGit('push origin HEAD~2:refs/heads/base', p.projectRoot);
    const lumpExecution = await enqueue(p, 'le-hooks001', ['a'], { baseBranch: 'base' });
    const startId = await readProcessStartId(process.pid);

    expect((await execute(p, lumpExecution.id)).success).toBe(true);

    const done = await doneResult(p, lumpExecution.id);
    expect(done?.status, done?.message).toBe('pushed');
    const hooks = JSON.parse(readFileSync(`${out}.setup`, 'utf8')) as { list: string; branch: string; workspacePath: string };
    const worktree = worktreeOf(p, 'a');
    expect(await fs.realpath(path.dirname(hooks.workspacePath))).toBe(await fs.realpath(path.dirname(worktree)));
    expect(hooks.branch).toBe(`lump/${LUMP}/a`);
    const lockedLine = hooks.list.split('\n').find((line) => line.startsWith('locked '));
    expect(lockedLine).toBeDefined();
    expect(hooks.list).toContain(`.lumpcode/worktrees/lump/${LUMP}/a`);
    expect(lockedLine).toContain(`\\"lumpExecutionId\\":\\"${lumpExecution.id}\\"`);
    expect(lockedLine).toContain(`\\"pid\\":${process.pid}`);
    expect(lockedLine).toContain(`\\"startId\\":\\"${startId}\\"`);
    expect(JSON.parse(readFileSync(`${out}.teardown`, 'utf8'))).toEqual({ exists: true });
    // The pushed branch comes from origin/base: no lump config in it.
    expect(execGit(`ls-tree -r --name-only lump/${LUMP}/a`, p.remoteDir)).not.toContain('.lumpcode/lumps');
    // refreshCommand: once after the add, once after the switch, both in the worktree.
    const refreshes = readFileSync(path.join(p.projectRoot, '.refresh.log'), 'utf8').trim().split('\n');
    expect(refreshes).toHaveLength(2);
    expect(new Set(refreshes.map((dir) => path.basename(dir)))).toEqual(new Set(['a']));
    await fs.rm(`${out}.setup`, { force: true });
    await fs.rm(`${out}.teardown`, { force: true });
  });

  it('runs prepare once for three contexts, passes prepareResult to workflow and finish, and calls finish after push', async () => {
    const out = path.join(os.tmpdir(), `executor-hooks-${process.pid}-${Date.now()}.log`);
    const p = await setup({
      lumpConfig: writingLumpConfig({
        contexts: [{ name: 'a' }, { name: 'b' }, { name: 'c' }],
        workflowPrelude: `    require('node:fs').appendFileSync(${JSON.stringify(out)}, 'wf:' + context.name + ':' + prepareResult.token + '\\n');`,
        extra: `  async prepare({ contexts }) {
    require('node:fs').appendFileSync(${JSON.stringify(out)}, 'prepare:' + contexts.map((c) => c.name).join(',') + '\\n');
    return { token: 'prep-1' };
  },
  async finish({ branch, contexts, prepareResult, failed }) {
    require('node:fs').appendFileSync(${JSON.stringify(out)}, 'finish:' + (branch?.name ?? 'none') + ':' + contexts.filter((c) => c.pushed).length + ':' + prepareResult.token + ':' + failed + '\\n');
  },`,
      }),
    });
    try {
      const lumpExecution = await enqueue(p, 'le-hook0001', ['a', 'b', 'c']);

      expect((await execute(p, lumpExecution.id)).success).toBe(true);

      const done = await doneResult(p, lumpExecution.id);
      expect(done?.status, done?.message).toBe('pushed');
      expect(done?.ranContexts).toEqual(['a', 'b', 'c']);
      expect(execGit(`ls-tree -r --name-only lump/${LUMP}/hook0001`, p.remoteDir).split('\n')).toEqual(
        expect.arrayContaining(['a.txt', 'b.txt', 'c.txt']),
      );
      expect(readFileSync(out, 'utf8').trim().split('\n')).toEqual([
        'prepare:a,b,c',
        'wf:a:prep-1',
        'wf:b:prep-1',
        'wf:c:prep-1',
        `finish:lump/${LUMP}/hook0001:3:prep-1:false`,
      ]);
    } finally {
      await fs.rm(out, { force: true });
    }
  });

  it('gives the workflow the main worktree as projectRoot, and runs it in the execution worktree', async () => {
    // A worker-local file the repo ignores, never copied by envFiles: only the main worktree has it.
    const p = await setup({
      gitignore: ['.worker-only.txt'],
      lumpConfig: `export default {
  contexts: [{ name: 'a', variables: {} }],
  async workflow({ projectRoot, workspacePath }) {
    const fs = require('node:fs');
    const path = require('node:path');
    const seen = { projectRoot, workspacePath, local: fs.readFileSync(path.join(projectRoot, '.worker-only.txt'), 'utf8') };
    fs.writeFileSync(path.join(workspacePath, 'seen.json'), JSON.stringify(seen));
    return { message: 'seen' };
  },
};
`,
    });
    await fs.writeFile(path.join(p.projectRoot, '.worker-only.txt'), 'local value');
    const lumpExecution = await enqueue(p, 'le-root0001', ['a']);

    expect((await execute(p, lumpExecution.id)).success).toBe(true);

    expect((await doneResult(p, lumpExecution.id))?.status).toBe('pushed');
    const seen = JSON.parse(execGit(`show lump/${LUMP}/a:seen.json`, p.remoteDir)) as { projectRoot: string; workspacePath: string; local: string };
    expect(await fs.realpath(seen.projectRoot)).toBe(await fs.realpath(p.projectRoot));
    expect(path.basename(seen.workspacePath)).toBe('a');
    expect(seen.local).toBe('local value');
  });

  it('never commits an env file the base branch does not ignore', async () => {
    const p = await setup({
      projectJson: { envFiles: ['.env.local'] },
      gitignore: ['.env.local'],
      lumpConfig: writingLumpConfig({ contexts: [{ name: 'a' }] }),
    });
    await fs.writeFile(path.join(p.projectRoot, '.env.local'), 'SECRET=1\n');
    // A base branch whose .gitignore no longer ignores .env.local.
    execGit('switch -q -c base-without-ignore', p.projectRoot);
    const gitignorePath = path.join(p.projectRoot, '.gitignore');
    const ignores = readFileSync(gitignorePath, 'utf8').split('\n').filter((line) => line !== '.env.local');
    await fs.writeFile(gitignorePath, ignores.join('\n'));
    execGit('commit -q -am "stop ignoring .env.local"', p.projectRoot);
    execGit('push -q origin HEAD:refs/heads/base', p.projectRoot);
    execGit('switch -q main', p.projectRoot);
    const lumpExecution = await enqueue(p, 'le-envbase01', ['a'], { baseBranch: 'base' });

    expect((await execute(p, lumpExecution.id)).success).toBe(true);

    const done = await doneResult(p, lumpExecution.id);
    expect(done?.status, done?.message).toBe('pushed');
    expect(execGit(`ls-tree -r --name-only lump/${LUMP}/a`, p.remoteDir).split('\n')).not.toContain('.env.local');
    expect(readFileSync(workerLogFilePath({ globalConfigFolderPath: p.globalConfigFolderPath, projectName: EXECUTOR_TEST_PROJECT }), 'utf8')).toContain(
      'envFiles: .env.local is not ignored in the base branch',
    );
  });

  it('writes operational lines to worker.log and the transcript at transcripts/<discoveryBranch>/<id>.log', async () => {
    const p = await setup({ lumpConfig: writingLumpConfig({ contexts: [{ name: 'a' }] }) });
    await enqueue(p, 'le-logs0001', ['a']);
    expect((await execute(p, 'le-logs0001')).success).toBe(true);

    const log = readFileSync(workerLogFilePath({ globalConfigFolderPath: p.globalConfigFolderPath, projectName: EXECUTOR_TEST_PROJECT }), 'utf8');
    const lines = log.trim().split('\n');
    expect(lines.length).toBeGreaterThan(2);
    for (const line of lines) expect(line).toMatch(/^\S+ \[executor le-logs0001\] (INFO|WARN|ERROR|VERBOSE) /);
    expect(log).toContain('finished: pushed');
    expect(existsSync(path.join(p.projectRoot, '.lumpcode', 'lumps', LUMP, 'transcripts', 'main', 'le-logs0001.log'))).toBe(true);
  });

  it('writes no transcript when writeTranscripts is false', async () => {
    const p = await setup({ projectJson: { writeTranscripts: false }, lumpConfig: writingLumpConfig({ contexts: [{ name: 'a' }] }) });
    await enqueue(p, 'le-notr0001', ['a']);
    expect((await execute(p, 'le-notr0001')).success).toBe(true);
    expect((await doneResult(p, 'le-notr0001'))?.status).toBe('pushed');
    expect(existsSync(path.join(p.projectRoot, '.lumpcode', 'lumps', LUMP, 'transcripts'))).toBe(false);
  });

  it.each([
    {
      label: 'local.json true overrides project.json false',
      projectJson: { writeTranscripts: false },
      localJson: { writeTranscripts: true },
      expected: true,
    },
    {
      label: 'lump false overrides omitted project/local',
      lumpWriteTranscripts: false,
      expected: false,
    },
    {
      label: 'lump false overrides project.json and local.json true',
      projectJson: { writeTranscripts: true },
      localJson: { writeTranscripts: true },
      lumpWriteTranscripts: false,
      expected: false,
    },
    {
      label: 'lump true overrides project.json and local.json false',
      projectJson: { writeTranscripts: false },
      localJson: { writeTranscripts: false },
      lumpWriteTranscripts: true,
      expected: true,
    },
  ])('writeTranscripts precedence ($label)', async ({ projectJson, localJson, lumpWriteTranscripts, expected }) => {
    const p = await setup({
      projectJson,
      localJson,
      lumpConfig: writingLumpConfig({
        contexts: [{ name: 'a' }],
        ...(lumpWriteTranscripts !== undefined ? { extra: `  writeTranscripts: ${lumpWriteTranscripts},\n` } : {}),
      }),
    });
    await enqueue(p, 'le-tr0001', ['a']);
    expect((await execute(p, 'le-tr0001')).success).toBe(true);
    expect((await doneResult(p, 'le-tr0001'))?.status).toBe('pushed');
    expect(existsSync(path.join(p.projectRoot, '.lumpcode', 'lumps', LUMP, 'transcripts', 'main', 'le-tr0001.log'))).toBe(expected);
    if (!expected) expect(existsSync(path.join(p.projectRoot, '.lumpcode', 'lumps', LUMP, 'transcripts'))).toBe(false);
  });

  it('records its calls in the running/ file and ends cancelled on abort before push, worktree gone first', async () => {
    const p = await setup({
      lumpConfig: `export default {
  contexts: [{ name: 'slow', variables: {} }],
  async workflow({ shell }) {
    await shell('sleep 30');
    return { message: 'slept' };
  },
};
`,
    });
    await enqueue(p, 'le-abrt0001', ['slow']);
    const controller = new AbortController();
    const order = watchCleanupOrder(p, 'le-abrt0001', 'slow');
    const running = execute(p, 'le-abrt0001', controller.signal);

    const leftovers = await pollUntil({
      timeoutMs: 60_000,
      intervalMs: 50,
      poll: async () => {
        const [entry] = await p.queue.list('running');
        return entry?.item.leftovers?.calls.length ? entry.item.leftovers : undefined;
      },
    });
    expect(leftovers).toBeDefined();
    expect(await fs.realpath(leftovers!.worktreePath)).toBe(await fs.realpath(worktreeOf(p, 'slow')));
    controller.abort();
    expect((await running).success).toBe(true);

    expect((await doneResult(p, 'le-abrt0001'))?.status).toBe('cancelled');
    expect(await order).toEqual({ worktreeGone: true, branchGone: true });
    expect(p.remoteBranches().filter((b) => b.startsWith('lump/'))).toEqual([]);
  }, 90_000);

  it('cancelled while pushing: the push finishes and the run ends cancelledAfterPush, the branch on the remote', async () => {
    const p = await setup({ lumpConfig: writingLumpConfig({ contexts: [{ name: 'alpha', variables: { v: '1' } }] }) });
    // A slow remote: the push is under way when the cancel comes.
    const pushing = path.join(p.globalConfigFolderPath, 'pushing');
    const hook = path.join(p.remoteDir, 'hooks', 'pre-receive');
    await fs.writeFile(hook, `#!/bin/sh\ncat > /dev/null\ntouch ${JSON.stringify(pushing)}\nsleep 3\n`);
    await fs.chmod(hook, 0o755);
    await enqueue(p, 'le-push0cancel', ['alpha']);
    const controller = new AbortController();
    const running = execute(p, 'le-push0cancel', controller.signal);

    await pollUntil({ timeoutMs: 60_000, intervalMs: 20, poll: () => (existsSync(pushing) ? true : undefined) });
    controller.abort();
    expect((await running).success).toBe(true);

    const result = await doneResult(p, 'le-push0cancel');
    expect(result?.status).toBe('cancelledAfterPush');
    expect(result?.pushedAt).toBeDefined();
    expect(p.remoteBranches()).toContain(`lump/${LUMP}/alpha`);
  }, 90_000);

  it('removes the worktree and local branch before completing a failed run', async () => {
    const p = await setup({
      lumpConfig: `export default {
  contexts: [{ name: 'bad', variables: {} }],
  async workflow() { throw new Error('boom'); },
};
`,
    });
    await enqueue(p, 'le-fail0001', ['bad']);
    const order = watchCleanupOrder(p, 'le-fail0001', 'bad');
    expect((await execute(p, 'le-fail0001')).success).toBe(true);
    expect((await doneResult(p, 'le-fail0001'))?.status).toBe('failed');
    expect(await order).toEqual({ worktreeGone: true, branchGone: true });
  });

  it('returns at once without touching git when the claim fails', async () => {
    const p = await setup({ lumpConfig: writingLumpConfig({ contexts: [{ name: 'a' }] }) });
    const refsBefore = execGit('for-each-ref', p.projectRoot);

    const ran = await execute(p, 'le-nofile01');

    expect(ran.success).toBe(false);
    expect(execGit('for-each-ref', p.projectRoot)).toBe(refsBefore);
    const worktrees = await listExecutionWorktrees({ projectRoot: p.projectRoot });
    expect(worktrees.success && worktrees.data.length).toBe(1);
    expect(await p.queue.list('done')).toEqual([]);
    expect(existsSync(workerLogFilePath({ globalConfigFolderPath: p.globalConfigFolderPath, projectName: EXECUTOR_TEST_PROJECT }))).toBe(false);
  });

  describe('push per context', () => {
    function pushFalseLumpConfig(input: { notPushed: Record<string, string | null> }): string {
      return `export default {
  contexts: [{ name: 'a', variables: {} }, { name: 'b', variables: {} }, { name: 'c', variables: {} }],
  numberOfContextsPerBranch: 3,
  async workflow({ context, workspacePath }) {
    const fs = require('node:fs');
    const path = require('node:path');
    const file = (name) => path.join(workspacePath, name);
    const notPushed = ${JSON.stringify(input.notPushed)};
    if (context.name === 'c') fs.writeFileSync(file('c-saw-ignored.txt'), String(fs.existsSync(file('b-ignored.txt'))));
    fs.writeFileSync(file(context.name + '.txt'), context.name);
    if (context.name in notPushed) {
      fs.mkdirSync(file(context.name + '-dir'), { recursive: true });
      fs.writeFileSync(file(context.name + '-dir/new.txt'), 'new');
      fs.writeFileSync(file(context.name + '-ignored.txt'), 'built');
      const message = notPushed[context.name];
      return message === null ? { push: false } : { push: false, message };
    }
    return { message: 'wrote ' + context.name };
  },
};
`;
    }

    function markersOn(ref: string, cwd: string): string[] {
      const subjects = execGit(`log --format=%s ${ref}`, cwd).split('\n');
      return ['a', 'b', 'c'].filter((name) => subjects.includes(getGitCommitMessage({ lumpName: LUMP, contextName: name })));
    }

    it('pushes a and c with their markers, discards b (push: false), and ends pushed', async () => {
      const p = await setup({ gitignore: ['b-ignored.txt'], lumpConfig: pushFalseLumpConfig({ notPushed: { b: 'not ready' } }) });
      const lumpExecution = await enqueue(p, 'le-ppca0001', ['a', 'b', 'c']);

      expect((await execute(p, lumpExecution.id)).success).toBe(true);

      const done = await doneResult(p, lumpExecution.id);
      expect(done?.status, done?.message).toBe('pushed');
      expect(done?.ranContexts).toEqual(['a', 'b', 'c']);
      const branch = done!.branch!;
      const files = execGit(`ls-tree -r --name-only ${branch}`, p.remoteDir).split('\n');
      expect(files).toEqual(expect.arrayContaining(['a.txt', 'c.txt', 'c-saw-ignored.txt']));
      expect(files).not.toContain('b.txt');
      expect(files).not.toContain('b-dir/new.txt');
      expect(execGit(`show ${branch}:c-saw-ignored.txt`, p.remoteDir)).toBe('true');
      expect(markersOn(branch, p.remoteDir)).toEqual(['a', 'c']);
      expect(markersOn('main', p.remoteDir)).toEqual([]);
    });

    it('pushes nothing and ends nothingToDo with the contexts\' messages when every context returns push: false', async () => {
      const p = await setup({ lumpConfig: pushFalseLumpConfig({ notPushed: { a: 'x', b: 'y', c: '' } }) });
      const lumpExecution = await enqueue(p, 'le-ppcn0001', ['a', 'b', 'c']);

      expect((await execute(p, lumpExecution.id)).success).toBe(true);

      const done = await doneResult(p, lumpExecution.id);
      expect(done?.status).toBe('nothingToDo');
      expect(done?.message).toBe('x; y');
      expect(p.remoteBranches().filter((b) => b.startsWith('lump/'))).toEqual([]);
      expect(markersOn('main', p.remoteDir)).toEqual([]);
    });

    it('ends nothingToDo with "every context returned push: false" when no context gave a message', async () => {
      const p = await setup({ lumpConfig: pushFalseLumpConfig({ notPushed: { a: null, b: null, c: null } }) });
      const lumpExecution = await enqueue(p, 'le-ppcm0001', ['a', 'b', 'c']);

      expect((await execute(p, lumpExecution.id)).success).toBe(true);

      const done = await doneResult(p, lumpExecution.id);
      expect(done?.status).toBe('nothingToDo');
      expect(done?.message).toBe('every context returned push: false');
      expect(p.remoteBranches().filter((b) => b.startsWith('lump/'))).toEqual([]);
    });
  });
});
