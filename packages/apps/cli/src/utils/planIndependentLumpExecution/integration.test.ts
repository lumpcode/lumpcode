import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createLumpWorkBranch } from '../../testing/createLumpWorkBranch';
import { createSpyLogger } from '../../testing/createSpyLogger';
import { createExecutorProject, EXECUTOR_TEST_PROJECT } from '../../testing/executorProject';
import type { DiscoveredLine } from '../../types/BranchDiscovery';
import type { ProcessOwner } from '../fileQueue';
import { readProcessStartId } from '../processStartId';
import { planIndependentLumpExecution } from './main';

const DEAD: ProcessOwner = { pid: 999_999_999, startId: '1' };

function line(fields: Omit<Partial<DiscoveredLine>, 'contexts'> & { contexts: Array<[string, number]> }): DiscoveredLine {
  return {
    lumpName: 'lump',
    discoveryBranch: 'main',
    sha: 'a'.repeat(40),
    trigger: 'run',
    baseBranch: 'main',
    numberOfContextsPerBranch: 1,
    discoveryRuleIndex: 0,
    ...fields,
    contexts: fields.contexts.map(([name, priority]) => ({ name, variables: {}, options: { priority } })),
  };
}

describe('planIndependentLumpExecution', () => {
  let project: Awaited<ReturnType<typeof createExecutorProject>>;
  let owner: ProcessOwner;

  beforeEach(async () => {
    project = await createExecutorProject({ prefix: 'plan-independent-' });
    owner = { pid: process.pid, startId: (await readProcessStartId(process.pid)) ?? 'x' };
  });

  afterEach(async () => {
    await project.cleanup();
  });

  function plan(input: Partial<Parameters<typeof planIndependentLumpExecution>[0]> & { lines: DiscoveredLine[] }) {
    return planIndependentLumpExecution({
      projectRoot: project.projectRoot,
      globalConfigFolderPath: project.globalConfigFolderPath,
      projectName: EXECUTOR_TEST_PROJECT,
      lumpName: 'lump',
      owner,
      logger: createSpyLogger(),
      queue: project.queue,
      ...input,
    });
  }

  async function planned(input: Parameters<typeof plan>[0]) {
    const result = await plan(input);
    if (!result.success) throw new Error(result.data);
    if (result.data.kind !== 'planned') throw new Error(result.data.message);
    return result.data.lumpExecution;
  }

  it('writes the LumpExecution straight into running/ under the caller, trigger run, no due item', async () => {
    const lumpExecution = await planned({ lines: [line({ contexts: [['a', 0]] })] });
    expect(lumpExecution).toMatchObject({
      version: 1,
      trigger: 'run',
      lumpName: 'lump',
      discoveryBranch: 'main',
      plannedSha: 'a'.repeat(40),
      baseBranch: 'main',
      contextNames: ['a'],
      branchSuffix: 'a',
    });
    expect(lumpExecution.dueItemId).toBeUndefined();
    const running = await project.queue.list('running');
    expect(running).toHaveLength(1);
    expect(running[0]!.owner).toEqual(owner);
    expect(running[0]!.item.id).toBe(lumpExecution.id);
    expect(await project.queue.list('queued')).toHaveLength(0);
  });

  it('takes up to numberOfContextsPerBranch contexts, best first; several contexts use 8 characters of the id as branch suffix', async () => {
    const lumpExecution = await planned({ lines: [line({ numberOfContextsPerBranch: 2, contexts: [['c', 3], ['a', 1], ['b', 2]] })] });
    expect(lumpExecution.contextNames).toEqual(['a', 'b']);
    expect(lumpExecution.branchSuffix).toBe(lumpExecution.id.slice(3, 11));
  });

  it('excludes contexts of every queued/ and running/ LumpExecution of the lump', async () => {
    await project.queue.enqueue(project.lumpExecution({ id: 'le-queued0000000000', lumpName: 'lump', contextNames: ['a'] }));
    await project.queue.enqueueClaimed(project.lumpExecution({ id: 'le-running000000000', lumpName: 'lump', contextNames: ['b'] }), owner);
    // Another lump's reservation does not exclude.
    await project.queue.enqueue(project.lumpExecution({ id: 'le-otherlump0000000', lumpName: 'other', contextNames: ['c'] }));
    const lumpExecution = await planned({ lines: [line({ contexts: [['a', 0], ['b', 1], ['c', 2]] })] });
    expect(lumpExecution.contextNames).toEqual(['c']);
  });

  it('names `lumpcode cancel <id>` for a context held by a queued LumpExecution', async () => {
    await project.queue.enqueue(project.lumpExecution({ id: 'le-queued0000000000', lumpName: 'lump', contextNames: ['a'] }));
    const result = await plan({ lines: [line({ contexts: [['a', 0]] })] });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.kind).toBe('nothingToDo');
    expect(result.data.notes.join('\n')).toContain('lumpcode cancel le-queued0000000000');

    const named = await plan({ lines: [line({ contexts: [['a', 0]] })], contextName: 'a' });
    expect(named.success && named.data.kind).toBe('nothingToDo');
    if (named.success && named.data.kind === 'nothingToDo') expect(named.data.message).toContain('lumpcode cancel le-queued0000000000');
  });

  it('completes an orphaned running/ file as orphaned, after killExecutionLeftovers, before excluding', async () => {
    await project.queue.enqueueClaimed(
      { ...project.lumpExecution({ id: 'le-orphan0000000000', lumpName: 'lump', contextNames: ['a'] }), leftovers: { worktreePath: '/nowhere', calls: [] } },
      DEAD,
    );
    const killLeftovers = vi.fn(async () => undefined);
    const lumpExecution = await planned({ lines: [line({ contexts: [['a', 0]] })], killLeftovers });
    expect(killLeftovers).toHaveBeenCalledWith(expect.objectContaining({ lumpExecutionId: 'le-orphan0000000000', leftovers: { worktreePath: '/nowhere', calls: [] } }));
    expect(lumpExecution.contextNames).toEqual(['a']);
    const done = await project.queue.list('done');
    expect(done.map(({ item }) => [item.id, item.result?.status])).toEqual([['le-orphan0000000000', 'orphaned']]);
  });

  it('uses the --discoveryBranch line, else the best line by priority with ties in discovery rule order', async () => {
    const lines = [
      line({ discoveryBranch: 'feature/b', discoveryRuleIndex: 1, contexts: [['fb', 1]] }),
      line({ discoveryBranch: 'main', discoveryRuleIndex: 0, contexts: [['m', 1]] }),
      line({ discoveryBranch: 'feature/c', discoveryRuleIndex: 1, contexts: [['fc', 3]] }),
    ];
    expect((await planned({ lines })).discoveryBranch).toBe('main');
    expect((await planned({ lines, discoveryBranch: 'feature/c' })).contextNames).toEqual(['fc']);
    // A strictly better priority wins over the rule order.
    const better = await planned({ lines: [...lines, line({ discoveryBranch: 'feature/d', discoveryRuleIndex: 2, contexts: [['fd', -1]] })] });
    expect(better.discoveryBranch).toBe('feature/d');
  });

  it('runs the one --contextName, regardless of priority', async () => {
    const lumpExecution = await planned({ lines: [line({ numberOfContextsPerBranch: 3, contexts: [['a', 0], ['b', 9]] })], contextName: 'b' });
    expect(lumpExecution.contextNames).toEqual(['b']);
    expect(lumpExecution.branchSuffix).toBe('b');
    const missing = await plan({ lines: [line({ contexts: [['a', 0]] })], contextName: 'zzz' });
    expect(missing.success && missing.data.kind).toBe('nothingToDo');
  });

  it('skips lines with an error, and says when nothing is left', async () => {
    const result = await plan({ lines: [line({ contexts: [['a', 0]], error: 'boom' })] });
    expect(result.success && result.data.kind).toBe('nothingToDo');
  });

  it('fails when maximumNumberOfConcurrentBranches is reached, counting remote, queued, running and recently pushed branches by name', async () => {
    createLumpWorkBranch({ projectRoot: project.projectRoot, lumpName: 'lump', contextName: 'onRemote' });
    await project.queue.enqueue(project.lumpExecution({ id: 'le-queued0000000000', lumpName: 'lump', contextNames: ['q'] }));
    await project.queue.enqueueClaimed(project.lumpExecution({ id: 'le-running000000000', lumpName: 'lump', contextNames: ['r'] }), owner);
    // Pushed just now: the ls-remote may not show it yet.
    await project.queue.enqueueClaimed(project.lumpExecution({ id: 'le-pushed0000000000', lumpName: 'lump', contextNames: ['p'] }), owner);
    await project.queue.complete('le-pushed0000000000', {
      status: 'pushed',
      finishedAt: new Date(Date.now() + 5_000).toISOString(),
      pushedAt: new Date(Date.now() + 5_000).toISOString(),
      branch: 'lump/lump/p',
    });

    const atCap = await plan({ lines: [line({ maximumNumberOfConcurrentBranches: 4, contexts: [['new', 0]] })] });
    expect(atCap.success).toBe(false);
    if (!atCap.success) {
      expect(atCap.data).toContain('maximumNumberOfConcurrentBranches (4)');
      for (const branch of ['lump/lump/onRemote', 'lump/lump/q', 'lump/lump/r', 'lump/lump/p']) expect(atCap.data).toContain(branch);
    }
    expect((await project.queue.list('running')).map(({ item }) => item.id)).toEqual(['le-running000000000']);

    const underCap = await plan({ lines: [line({ maximumNumberOfConcurrentBranches: 5, contexts: [['new', 0]] })] });
    expect(underCap.success && underCap.data.kind).toBe('planned');
  });

  it('fails when maxParallelRuns is reached by queued and running LumpExecutions of the lump, not by done ones or other lumps', async () => {
    await project.queue.enqueue(project.lumpExecution({ id: 'le-queued0000000000', lumpName: 'lump', contextNames: ['q'] }));
    await project.queue.enqueueClaimed(project.lumpExecution({ id: 'le-running000000000', lumpName: 'lump', contextNames: ['r'] }), owner);
    await project.queue.enqueue(project.lumpExecution({ id: 'le-otherlump0000000', lumpName: 'other', contextNames: ['o'] }));
    await project.queue.enqueueClaimed(project.lumpExecution({ id: 'le-pushed0000000000', lumpName: 'lump', contextNames: ['p'] }), owner);
    await project.queue.complete('le-pushed0000000000', { status: 'pushed', finishedAt: new Date().toISOString(), pushedAt: new Date().toISOString(), branch: 'lump/lump/p' });

    const atCap = await plan({ lines: [line({ maxParallelRuns: 2, maximumNumberOfConcurrentBranches: 5, contexts: [['new', 0]] })] });
    expect(atCap.success).toBe(false);
    if (!atCap.success) {
      expect(atCap.data).toContain('maxParallelRuns (2)');
      expect(atCap.data).toContain('lump/lump/q');
      expect(atCap.data).toContain('lump/lump/r');
      expect(atCap.data).not.toContain('lump/lump/p');
    }

    const underCap = await plan({ lines: [line({ maxParallelRuns: 3, contexts: [['new', 0]] })] });
    expect(underCap.success && underCap.data.kind).toBe('planned');
  });

  it('names the winning line cap when discovery branches disagree on maxParallelRuns or maximumNumberOfConcurrentBranches', async () => {
    await project.queue.enqueueClaimed(project.lumpExecution({ id: 'le-running000000000', lumpName: 'lump', contextNames: ['r'] }), owner);

    const parallel = await plan({
      lines: [
        line({ discoveryBranch: 'feature/a', discoveryRuleIndex: 0, maxParallelRuns: 5, contexts: [['a', 10]] }),
        line({ discoveryBranch: 'feature/b', discoveryRuleIndex: 1, maxParallelRuns: 1, contexts: [['b', 1]] }),
      ],
    });
    expect(parallel.success).toBe(false);
    if (!parallel.success) expect(parallel.data).toContain('maxParallelRuns (1)');

    const branches = await plan({
      lines: [
        line({ discoveryBranch: 'feature/a', discoveryRuleIndex: 0, maximumNumberOfConcurrentBranches: 5, contexts: [['a', 10]] }),
        line({ discoveryBranch: 'feature/b', discoveryRuleIndex: 1, maximumNumberOfConcurrentBranches: 1, contexts: [['b', 1]] }),
      ],
    });
    expect(branches.success).toBe(false);
    if (!branches.success) expect(branches.data).toContain('maximumNumberOfConcurrentBranches (1)');
  });

  it('never reserves the same context twice when two planners run at once', async () => {
    const lines = [line({ contexts: [['a', 0], ['b', 1]] })];
    const [first, second] = await Promise.all([planned({ lines }), planned({ lines })]);
    expect(new Set([...first.contextNames, ...second.contextNames])).toEqual(new Set(['a', 'b']));
    const third = await plan({ lines });
    expect(third.success && third.data.kind).toBe('nothingToDo');
  });

  it('plans one LumpExecution and fails the other when two planners race on maxParallelRuns 1', async () => {
    const lines = [line({ maxParallelRuns: 1, contexts: [['a', 0], ['b', 1]] })];
    const results = await Promise.all([plan({ lines }), plan({ lines })]);
    expect(results.filter((result) => result.success && result.data.kind === 'planned')).toHaveLength(1);
    const failed = results.filter((result) => !result.success);
    expect(failed).toHaveLength(1);
    expect(failed[0]!.data).toContain('maxParallelRuns (1)');
    expect(await project.queue.list('running')).toHaveLength(1);
  });
});
