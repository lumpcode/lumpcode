import { afterEach, describe, expect, it } from 'vitest';

import { contextsLumpConfig, createOrchestratorProject, type OrchestratorProject } from '../../testing/orchestratorProject';
import { plannerTestContext } from '../../testing/plannerTestContext';
import type { DueItem } from '../../types/DueItem';
import { readProcessStartId } from '../processStartId';
import { planBatch } from './main';

/** The per-lump caps the planner applies through `buildPlanningQueues`. */
describe('planBatch lump caps', () => {
  let project: OrchestratorProject;

  afterEach(async () => {
    await project?.cleanup();
  });

  async function setup(localJson: Record<string, unknown>) {
    project = await createOrchestratorProject({ prefix: 'orchestrator-planner-caps-', localJson });
  }

  const context = () => plannerTestContext(project);

  async function enqueue(...items: DueItem[]) {
    for (const item of items) await project.dueQueue.enqueue(item);
  }

  const executions = async () => [...(await project.queue.list('queued')), ...(await project.queue.list('running'))].map(({ item }) => item);
  const doneDue = async () => Object.fromEntries((await project.dueQueue.list('done')).map(({ item }) => [item.id, item.result]));

  it('maximumNumberOfConcurrentBranches reached plans nothing more for that lump', async () => {
    await setup({ maxParallelRun: 3 });
    await project.lump('capped', contextsLumpConfig({ contexts: [['x', 1], ['y', 2]], extra: `  maximumNumberOfConcurrentBranches: 1,` }));
    await project.group('g', { discoveryBranch: 'main' });
    // An open lump branch on the remote (not merged anywhere).
    await project.push('lump/capped/old', { 'old.txt': 'old' });
    const item = project.dueItem({ lumpName: 'capped' });
    await enqueue(item);

    const result = await planBatch(await context());
    expect(result.planned).toEqual([]);
    expect((await doneDue())[item.id]).toMatchObject({ status: 'nothingToDo', message: 'maximumNumberOfConcurrentBranches reached for lump capped' });
  });

  it('maxParallelRuns 1 with maximumNumberOfConcurrentBranches 2: one execution at a time, the next once the first is done while its branch stays open', async () => {
    await setup({ maxParallelRun: 2 });
    await project.lump('serial', contextsLumpConfig({
      contexts: [['x', 1], ['y', 2], ['z', 3]],
      extra: `  maximumNumberOfConcurrentBranches: 2,\n  maxParallelRuns: 1,`,
    }));
    await project.group('g', { discoveryBranch: 'main' });
    const first = [0, 1].map((cyclePosition) => project.dueItem({ lumpName: 'serial', cyclePosition }));
    await enqueue(...first);

    const result = await planBatch(await context());
    expect(result.planned).toHaveLength(1);
    expect((await doneDue())[first[1]!.id]).toMatchObject({ status: 'nothingToDo', message: 'maxParallelRuns reached for lump serial' });
    const [running] = await executions();
    expect(running!.contextNames).toEqual(['x']);

    // The first run pushes its branch and finishes: the branch stays open on the remote.
    const owner = { pid: process.pid, startId: (await readProcessStartId(process.pid)) ?? 'x' };
    expect(await project.queue.claim(running!.id, owner)).toBe(true);
    await project.push(`lump/serial/${running!.branchSuffix}`, { 'x.txt': 'x' });
    const pushedAt = new Date().toISOString();
    await project.queue.complete(running!.id, { status: 'pushed', finishedAt: pushedAt, pushedAt, branch: `lump/serial/${running!.branchSuffix}` });

    const next = project.dueItem({ lumpName: 'serial', cyclePosition: 2 });
    await enqueue(next);
    const again = await planBatch(await context());
    expect(again.planned).toHaveLength(1);
    expect((await doneDue())[next.id]).toMatchObject({ status: 'planned' });
  });
});
