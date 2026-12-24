import { describe, expect, it } from 'vitest';

import type { DiscoveredLine } from '../../types/BranchDiscovery';
import { buildPlanningQueues, buildWeightedCycle } from './weightedCycle';

function line(fields: Omit<Partial<DiscoveredLine>, 'contexts'> & { contexts: Array<[string, number, string[]?]> }): DiscoveredLine {
  return {
    lumpName: 'lump',
    discoveryBranch: 'main',
    sha: 'a'.repeat(40),
    trigger: 'cron',
    baseBranch: 'main',
    numberOfContextsPerBranch: 1,
    discoveryRuleIndex: 0,
    ...fields,
    contexts: fields.contexts.map(([name, priority, dependsOnContexts]) => ({
      name,
      variables: {},
      options: { priority, ...(dependsOnContexts ? { dependsOnContexts } : {}) },
    })),
  };
}

function summary(queue: ReturnType<typeof buildPlanningQueues>, lumpName = 'lump') {
  return (queue.get(lumpName) ?? []).map((entry) => `${entry.line.discoveryBranch}:${entry.contexts.map((c) => c.name).join('+')}`);
}

describe('buildWeightedCycle', () => {
  it('weights 3 and 1 give a, a, b, a', () => {
    expect(buildWeightedCycle({ a: 3, b: 1 })).toEqual(['a', 'a', 'b', 'a']);
  });

  it('weights 3 and 2 give a, b, a, b, a', () => {
    expect(buildWeightedCycle({ a: 3, b: 2 })).toEqual(['a', 'b', 'a', 'b', 'a']);
  });

  it('three lumps 2, 1, 1 give a, b, c, a (ties by name)', () => {
    expect(buildWeightedCycle({ c: 1, a: 2, b: 1 })).toEqual(['a', 'b', 'c', 'a']);
  });

  it('keeps no state: two calls give the same cycle', () => {
    expect(buildWeightedCycle({ a: 3, b: 2 })).toEqual(buildWeightedCycle({ a: 3, b: 2 }));
  });

  it('reduces by the gcd: 6 and 2 are 3 and 1', () => {
    expect(buildWeightedCycle({ a: 6, b: 2 })).toEqual(['a', 'a', 'b', 'a']);
    expect(buildWeightedCycle({ a: 1 })).toEqual(['a']);
    expect(buildWeightedCycle({})).toEqual([]);
  });
});

describe('buildPlanningQueues', () => {
  it('breaks a tie within one discovery rule by branch name, whatever order discovery finished in', () => {
    const lines = [
      line({ discoveryBranch: 'feature/b', contexts: [['b1', 1]] }),
      line({ discoveryBranch: 'feature/a', contexts: [['a1', 1]] }),
    ];
    const queues = buildPlanningQueues({ lines, reserved: new Map(), demand: new Map([['lump', 1]]) });
    expect(summary(queues)).toEqual(['feature/a:a1']);
    expect(summary(buildPlanningQueues({ lines: [...lines].reverse(), reserved: new Map(), demand: new Map([['lump', 1]]) }))).toEqual(['feature/a:a1']);
  });

  it('takes the best free contexts across lines, in priority order', () => {
    const queues = buildPlanningQueues({
      lines: [line({ discoveryBranch: 'main', contexts: [['m1', 5], ['m2', 1]] }), line({ discoveryBranch: 'dev', contexts: [['d1', 3]] })],
      reserved: new Map(),
    });
    expect(summary(queues)).toEqual(['main:m2', 'dev:d1', 'main:m1']);
  });

  it('gives the same line twice in a row when its contexts are better', () => {
    const queues = buildPlanningQueues({
      lines: [line({ discoveryBranch: 'main', contexts: [['a', 1], ['b', 2]] }), line({ discoveryBranch: 'dev', contexts: [['c', 9]] })],
      reserved: new Map(),
      demand: new Map([['lump', 2]]),
    });
    expect(summary(queues)).toEqual(['main:a', 'main:b']);
  });

  it('takes up to numberOfContextsPerBranch contexts per entry', () => {
    const queues = buildPlanningQueues({
      lines: [line({ numberOfContextsPerBranch: 2, contexts: [['c', 3], ['a', 1], ['b', 2]] })],
      reserved: new Map(),
    });
    expect(summary(queues)).toEqual(['main:a+b', 'main:c']);
  });

  it('excludes reserved contexts of the same lump only', () => {
    const queues = buildPlanningQueues({
      lines: [line({ contexts: [['a', 1], ['b', 2]] }), line({ lumpName: 'other', contexts: [['a', 1]] })],
      reserved: new Map([['lump', new Set(['a'])]]),
    });
    expect(summary(queues)).toEqual(['main:b']);
    expect(summary(queues, 'other')).toEqual(['main:a']);
  });

  it('never puts a dependent context in a LumpExecution with its dependency', () => {
    const queues = buildPlanningQueues({
      lines: [line({ numberOfContextsPerBranch: 3, contexts: [['base', 1], ['child', 2, ['base']], ['free', 3]] })],
      reserved: new Map(),
    });
    expect(summary(queues)).toEqual(['main:base+free']);
  });

  it('a dependency finished on one line and still to do on another holds back nothing on the first', () => {
    // On dev, X is finished, so Y (which depends on it) is to do; X is still to do on ver/1.
    const queues = buildPlanningQueues({
      lines: [
        line({ discoveryBranch: 'dev', baseBranch: 'dev', contexts: [['Y', 2, ['X']]] }),
        line({ discoveryBranch: 'ver/1', baseBranch: 'ver/1', discoveryRuleIndex: 1, contexts: [['X', 1]] }),
      ],
      reserved: new Map(),
    });
    expect(summary(queues)).toEqual(['ver/1:X', 'dev:Y']);
  });

  it('ties go to the lower discovery rule index', () => {
    const queues = buildPlanningQueues({
      lines: [line({ discoveryBranch: 'b', discoveryRuleIndex: 1, contexts: [['x', 1]] }), line({ discoveryBranch: 'a', discoveryRuleIndex: 0, contexts: [['y', 1]] })],
      reserved: new Map(),
      demand: new Map([['lump', 1]]),
    });
    expect(summary(queues)).toEqual(['a:y']);
  });

  it('the branch cap stops the queue, counting open branches', () => {
    const capped: string[] = [];
    const queues = buildPlanningQueues({
      lines: [line({ maximumNumberOfConcurrentBranches: 2, contexts: [['a', 1], ['b', 2], ['c', 3]] })],
      reserved: new Map(),
      openBranches: new Map([['lump', 1]]),
      onCap: (lumpName) => capped.push(lumpName),
    });
    expect(summary(queues)).toEqual(['main:a']);
    expect(capped).toEqual(['lump']);
  });

  it('maxParallelRuns caps the queue at maxParallelRuns minus the active runs', () => {
    const parallelCapped: string[] = [];
    const lines = [line({ maxParallelRuns: 3, contexts: [['a', 1], ['b', 2], ['c', 3], ['d', 4]] })];
    const queues = buildPlanningQueues({
      lines,
      reserved: new Map(),
      activeRuns: new Map([['lump', 1]]),
      onParallelCap: (lumpName) => parallelCapped.push(lumpName),
    });
    expect(summary(queues)).toEqual(['main:a', 'main:b']);
    expect(parallelCapped).toEqual(['lump']);
    expect(summary(buildPlanningQueues({ lines, reserved: new Map() }))).toEqual(['main:a', 'main:b', 'main:c']);
  });

  it('the stricter of maxParallelRuns and maximumNumberOfConcurrentBranches wins, each calling its own hook', () => {
    const hits = (input: { maxParallelRuns: number; maximumNumberOfConcurrentBranches: number }) => {
      const calls: string[] = [];
      const queues = buildPlanningQueues({
        lines: [line({ ...input, contexts: [['a', 1], ['b', 2], ['c', 3]] })],
        reserved: new Map(),
        openBranches: new Map([['lump', 1]]),
        activeRuns: new Map([['lump', 0]]),
        onCap: () => calls.push('branches'),
        onParallelCap: () => calls.push('parallel'),
      });
      return { planned: summary(queues), calls };
    };
    expect(hits({ maxParallelRuns: 1, maximumNumberOfConcurrentBranches: 3 })).toEqual({ planned: ['main:a'], calls: ['parallel'] });
    expect(hits({ maxParallelRuns: 3, maximumNumberOfConcurrentBranches: 2 })).toEqual({ planned: ['main:a'], calls: ['branches'] });
  });

  it('skips lines with an error', () => {
    const queues = buildPlanningQueues({ lines: [line({ error: 'boom', contexts: [['a', 1]] })], reserved: new Map() });
    expect(queues.get('lump')).toBeUndefined();
  });
});
