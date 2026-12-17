import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { createSpyLogger, type SpyLogger } from '../../testing/createSpyLogger';
import { EXECUTOR_TEST_PROJECT } from '../../testing/executorProject';
import { contextsLumpConfig, createOrchestratorProject, type OrchestratorProject } from '../../testing/orchestratorProject';
import type { BranchDiscoveryLines } from '../../types/BranchDiscovery';
import type { DueItem } from '../../types/DueItem';
import { discoverBranch } from '../discoverBranch';
import { execGit } from '../execGit';
import type { ProcessOwner } from '../fileQueue';
import { readProcessStartId } from '../processStartId';
import { createTickState, runOrchestratorTick, type TickState } from '../orchestratorTick';
import { createPlannerState, planBatch, type BranchDiscoveryRunner, type PlannerContext } from './main';

const DEAD: ProcessOwner = { pid: 999_999_999, startId: '1' };

/** Branch discovery in this process (Vitest has no CLI bundle to re-run), on the real pool. */
const inProcess: BranchDiscoveryRunner = (input) => discoverBranch({ ...input, slotWaitTimeoutMs: 30_000 });

describe('planBatch', () => {
    let project: OrchestratorProject;

    afterEach(async () => {
        await project?.cleanup();
    });

    async function setup(input: { localJson?: Record<string, unknown>; projectJson?: Record<string, unknown> } = {}) {
        project = await createOrchestratorProject({ prefix: 'orchestrator-planner-', ...input });
    }

    async function readTick(): Promise<TickState> {
        const state = createTickState();
        await runOrchestratorTick({
            projectRoot: project.projectRoot,
            globalConfigFolderPath: project.globalConfigFolderPath,
            projectName: EXECUTOR_TEST_PROJECT,
            localConfig: await project.localConfig(),
            state,
            dueQueue: project.dueQueue,
            logger: createSpyLogger(),
            // Far from any fire: the tests write their due items themselves.
            now: new Date('2026-12-13T10:01:00Z'),
        });
        return state;
    }

    async function context(fields: Partial<PlannerContext> = {}): Promise<PlannerContext & { logger: SpyLogger }> {
        const localConfig = await project.localConfig();
        return {
            projectRoot: project.projectRoot,
            globalConfigFolderPath: project.globalConfigFolderPath,
            projectName: EXECUTOR_TEST_PROJECT,
            localConfig,
            maxParallelRun: localConfig.maxParallelRun ?? 1,
            owner: { pid: process.pid, startId: (await readProcessStartId(process.pid)) ?? 'x' },
            dueQueue: project.dueQueue,
            executionQueue: project.queue,
            tickState: fields.tickState ?? (await readTick()),
            state: createPlannerState(),
            logger: createSpyLogger(),
            runBranchDiscovery: inProcess,
            ...fields,
        } as PlannerContext & { logger: SpyLogger };
    }

    async function enqueue(...items: DueItem[]) {
        for (const item of items) await project.dueQueue.enqueue(item);
    }

    const executions = async () => [...(await project.queue.list('queued')), ...(await project.queue.list('running'))].map(({ item }) => item);
    const doneDue = async () => Object.fromEntries((await project.dueQueue.list('done')).map(({ item }) => [item.id, item.result]));

    it('claims the first n due items, oldest dueAt first, n = maxParallelRun minus the worker LumpExecutions queued or running', async () => {
        await setup({ localJson: { maxParallelRun: 2 } });
        await project.lump('a', contextsLumpConfig({ contexts: [['x', 1], ['y', 2], ['z', 3]] }));
        await project.group('g', { discoveryBranch: 'main' });
        await project.queue.enqueue(project.lumpExecution({ id: 'le-worker000000000', lumpName: 'other', contextNames: ['o'], dueItemId: 'cron-g-old-0' }));
        // A `lumpcode run` LumpExecution (no dueItemId) does not take worker capacity.
        await project.queue.enqueueClaimed(project.lumpExecution({ id: 'le-manualrun000000', lumpName: 'other', contextNames: ['p'] }), { pid: process.pid, startId: (await readProcessStartId(process.pid)) ?? 'x' });
        const newer = project.dueItem({ lumpName: 'a', dueAt: '2026-12-13T10:10:00.000Z' });
        const older = project.dueItem({ lumpName: 'a', dueAt: '2026-12-13T10:05:00.000Z' });
        await enqueue(newer, older);

        const result = await planBatch(await context());
        expect(result.claimed).toBe(1);
        expect(result.planned).toHaveLength(1);
        expect(Object.keys(await doneDue())).toEqual([older.id]);
        expect((await project.dueQueue.list('queued')).map(({ item }) => item.id)).toEqual([newer.id]);
        const planned = (await executions()).find((item) => item.dueItemId === older.id);
        expect(planned).toMatchObject({ trigger: 'cron', groupId: 'g', lumpName: 'a', contextNames: ['x'], branchSuffix: 'x', discoveryBranch: 'main', plannedSha: project.remoteSha('main') });
        expect(await doneDue()).toEqual({ [older.id]: expect.objectContaining({ status: 'planned', lumpExecutionId: planned!.id }) });

        // Capacity full (2 worker LumpExecutions): the next batch claims nothing.
        expect((await planBatch(await context())).claimed).toBe(0);
        expect((await executions()).filter((item) => item.dueItemId !== undefined)).toHaveLength(2);
    });

    it('fills each item with the next entry of its lump planning queue, the same line twice when its contexts are better, else nothingToDo', async () => {
        await setup({ localJson: { maxParallelRun: 5 } });
        await project.lump('a', contextsLumpConfig({ contexts: [['second', 2], ['first', 1]] }));
        await project.group('g', { discoveryBranch: 'main' });
        const items = [0, 1, 2].map((cyclePosition) => project.dueItem({ lumpName: 'a', cyclePosition }));
        await enqueue(...items);

        const result = await planBatch(await context());
        expect(result).toMatchObject({ claimed: 3, nothingToDo: 1 });
        const byDue = Object.fromEntries((await executions()).map((item) => [item.dueItemId, item.contextNames]));
        expect(byDue).toEqual({ [items[0]!.id]: ['first'], [items[1]!.id]: ['second'] });
        expect((await doneDue())[items[2]!.id]).toMatchObject({ status: 'nothingToDo', message: 'no free context for lump a' });
        // Never more worker LumpExecutions than maxParallelRun.
        expect((await executions()).length).toBeLessThanOrEqual(5);
    });

    it('more discovery branches than slots reuse slots: every line planned, at most maxDiscoveryWorktrees worktrees, main included', async () => {
        await setup({ localJson: { maxParallelRun: 3, maxDiscoveryWorktrees: 2 } });
        const rules = `  discoveryBranches: ['main', 'feature/*'],`;
        await project.lump('a', contextsLumpConfig({ contexts: [['onMain', 3]], extra: rules }));
        await project.lump('a', contextsLumpConfig({ contexts: [['onA', 1]], extra: rules }), 'feature/a');
        await project.lump('a', contextsLumpConfig({ contexts: [['onB', 2]], extra: rules }), 'feature/b');
        await project.group('g', { discoveryBranch: 'main' });
        await enqueue(...[0, 1, 2].map((cyclePosition) => project.dueItem({ lumpName: 'a', cyclePosition })));

        const result = await planBatch(await context());
        expect(result.planned).toHaveLength(3);
        expect((await executions()).map((item) => [item.discoveryBranch, item.contextNames[0]]).sort()).toEqual([
            ['feature/a', 'onA'],
            ['feature/b', 'onB'],
            ['main', 'onMain'],
        ]);
        expect(project.worktrees().length).toBeLessThanOrEqual(2);
    });

    it('start --maxParallelRun sizes the discovery pool of the children too, when local.json sets no maxDiscoveryWorktrees', async () => {
        await setup({ localJson: { maxParallelRun: 1 } });
        await project.lump('m', contextsLumpConfig({ contexts: [['m1', 1]] }));
        await project.push('feature/a', { '.lumpcode/lumps/f/config.ts': contextsLumpConfig({ contexts: [['f1', 1]], extra: `  discoveryBranch: 'feature/a',` }) });
        await project.group('g', { discoveryBranch: 'main' });
        await enqueue(project.dueItem({ lumpName: 'm', cyclePosition: 0 }), project.dueItem({ lumpName: 'f', cyclePosition: 1 }));

        // The orchestrator was started with --maxParallelRun 2: two children read on two slots.
        const result = await planBatch(await context({ maxParallelRun: 2 }));

        expect(result.planned).toHaveLength(2);
        expect(project.worktrees().map((worktree) => worktree.branch).sort()).toEqual(['feature/a', 'main']);
    });

    it('maxDiscoveryWorktrees 1 plans with the main worktree alone, switching branches; project.json is read from origin/<primary>', async () => {
        await setup({ localJson: { maxParallelRun: 4, maxDiscoveryWorktrees: 1 }, projectJson: { maximumNumberOfConcurrentBranches: 1 } });
        await project.lump('m', contextsLumpConfig({ contexts: [['m1', 1]] }));
        // feature/a's own project.json lifts the cap: slot 0 holds it while reading, and it must not count.
        await project.push('feature/a', {
            '.lumpcode/project.json': JSON.stringify({ projectName: EXECUTOR_TEST_PROJECT }),
            '.lumpcode/lumps/f/config.ts': contextsLumpConfig({ contexts: [['f1', 1], ['f2', 2]], extra: `  discoveryBranch: 'feature/a',` }),
        });
        await project.group('g', { discoveryBranch: 'main' });
        const items = [project.dueItem({ lumpName: 'm', cyclePosition: 0 }), project.dueItem({ lumpName: 'f', cyclePosition: 1 }), project.dueItem({ lumpName: 'f', cyclePosition: 2 })];
        await enqueue(...items);

        const result = await planBatch(await context());
        expect(project.worktrees()).toHaveLength(1);
        expect(result.planned).toHaveLength(2);
        expect((await executions()).map((item) => `${item.discoveryBranch}:${item.contextNames.join('+')}`).sort()).toEqual(['feature/a:f1', 'main:m1']);
        expect((await doneDue())[items[2]!.id]).toMatchObject({ status: 'nothingToDo', message: 'maximumNumberOfConcurrentBranches reached for lump f' });
        // The main worktree moved between branches: it holds whichever it read last, at the remote's sha.
        const slot0 = project.worktrees()[0]!;
        expect(['main', 'feature/a']).toContain(slot0.branch);
        expect(slot0.head).toBe(project.remoteSha(slot0.branch!));
    });

    it('a slot has its branch at the remote latest sha, and a change left in it is gone after its next move', async () => {
        await setup({ localJson: { maxParallelRun: 4, maxDiscoveryWorktrees: 1 } });
        await project.lump('m', contextsLumpConfig({ contexts: [['m1', 1], ['m2', 2]] }));
        // feature/a does not carry m, so m's only candidate branch is main.
        await project.push('feature/a', {
            '.lumpcode/lumps/m/config.ts': null,
            '.lumpcode/lumps/f/config.ts': contextsLumpConfig({ contexts: [['f1', 1]], extra: `  discoveryBranch: 'feature/a',` }),
        });
        await project.group('g', { discoveryBranch: 'main' });
        await enqueue(project.dueItem({ lumpName: 'f' }));
        await planBatch(await context());
        expect(project.worktrees()[0]).toMatchObject({ branch: 'feature/a', head: project.remoteSha('feature/a') });

        // A tracked change left in slot 0, and a new commit on main.
        await fs.writeFile(path.join(project.projectRoot, '.gitignore'), 'changed by hand\n');
        await project.push('main', { 'news.txt': 'new' });
        await enqueue(project.dueItem({ lumpName: 'm', dueAt: '2026-12-13T10:20:00.000Z' }));
        await planBatch(await context());

        expect(project.worktrees()[0]).toMatchObject({ branch: 'main', head: project.remoteSha('main') });
        expect(await fs.readFile(path.join(project.projectRoot, '.gitignore'), 'utf8')).not.toContain('changed by hand');
        expect(execGit('status --porcelain --untracked-files=no', project.projectRoot)).toBe('');
    });

    it('4b: a line not ready after the delay is skipped and logged; the next batch reuses the late child and the cap counts it', async () => {
        await setup({ localJson: { maxParallelRun: 4, maxDiscoveryWorktrees: 1 } });
        await project.lump('m', contextsLumpConfig({ contexts: [['m1', 1], ['m2', 2]] }));
        await project.push('feature/slow', { '.lumpcode/lumps/s/config.ts': contextsLumpConfig({ contexts: [['s1', 1]], extra: `  discoveryBranch: 'feature/slow',` }) });
        await project.group('g', { discoveryBranch: 'main' });
        const calls: Array<{ branch: string; lumps: string[]; start: number; end?: number }> = [];
        const slow: BranchDiscoveryRunner = async (input) => {
            const call: { branch: string; lumps: string[]; start: number; end?: number } = {
                branch: input.discovery.branch,
                lumps: input.discovery.lumps.map((lump) => lump.lumpName),
                start: Date.now(),
            };
            calls.push(call);
            if (input.discovery.branch === 'feature/slow') await new Promise((resolve) => setTimeout(resolve, 2_500));
            const result = await inProcess(input);
            call.end = Date.now();
            return result;
        };
        const tickState = await readTick();
        const shared = await context({ tickState, runBranchDiscovery: slow, readyDelayMs: 500 });

        const late = project.dueItem({ lumpName: 's', dueAt: '2026-12-13T10:05:00.000Z' });
        await enqueue(late);
        const first = await planBatch(shared);
        expect(first.notReadyBranches).toEqual(['feature/slow']);
        expect((await doneDue())[late.id]).toMatchObject({ status: 'nothingToDo', message: expect.stringContaining('no ready line for lump s') });
        expect(shared.logger.warn).toHaveBeenCalledWith(expect.stringContaining('branch feature/slow not ready'));

        // The next batch needs feature/slow and main: no second child for feature/slow, and main's
        // child starts only once the late child frees the cap (maxDiscoveryWorktrees 1).
        const again = project.dueItem({ lumpName: 's', dueAt: '2026-12-13T10:10:00.000Z' });
        const onMain = project.dueItem({ lumpName: 'm', dueAt: '2026-12-13T10:10:00.000Z', cyclePosition: 1 });
        await enqueue(again, onMain);
        // Same planner state, a longer wait: the late child is still running when this batch starts.
        const second = await planBatch({ ...shared, readyDelayMs: 20_000 });
        expect(second.notReadyBranches).toEqual([]);
        expect(second.planned).toHaveLength(2);
        // The late child is reused for s; m (feature/slow carries it too) was not read by it, so a second child reads m only.
        expect(calls.filter((call) => call.branch === 'feature/slow').map((call) => call.lumps)).toEqual([['s'], ['m']]);
        const slowCall = calls.find((call) => call.branch === 'feature/slow')!;
        const mainCall = calls.find((call) => call.branch === 'main')!;
        expect(mainCall.start).toBeGreaterThanOrEqual(slowCall.end!);
        expect((await executions()).map((item) => item.contextNames[0]).sort()).toEqual(['m1', 's1']);
    }, 30_000);

    it('the same lump plans the same contexts from slot 0 and slot 1, with execution worktrees present', async () => {
        await setup({ localJson: { maxParallelRun: 2, maxDiscoveryWorktrees: 2 } });
        await project.lump(
            'files',
            `export default {
  getContextListFn: ({ codeBasePaths }) => codeBasePaths.filter((p) => !p.isDir && p.path.endsWith('.md')).map((p) => ({ name: p.path.replace(/[^A-Za-z0-9]/g, '_'), variables: {} })),
  async workflow() { return { message: 'noop' }; },
};
`,
        );
        await project.push('main', { 'docs/a.md': 'a', 'docs/b.md': 'b' });
        await project.push('feature/a', { 'other.txt': 'x' });
        // An execution worktree's copy of the files in the main worktree: never a context.
        const nested = path.join(project.projectRoot, '.lumpcode', 'worktrees', 'lump', 'files', 'x');
        await fs.mkdir(path.join(nested, 'docs'), { recursive: true });
        await fs.writeFile(path.join(nested, 'docs', 'phantom.md'), 'phantom');

        const read = async () => {
            const result = await inProcess({
                projectRoot: project.projectRoot,
                globalConfigFolderPath: project.globalConfigFolderPath,
                logger: createSpyLogger(),
                discovery: { branch: 'main', lumps: [{ lumpName: 'files', triggers: ['cron'] }] },
            });
            if (!result.success || !result.data.ok) throw new Error(JSON.stringify(result));
            return (result.data as BranchDiscoveryLines).lines[0]!.contexts.map((c) => c.name).sort();
        };
        const fromSlot0 = await read();
        expect(project.worktrees()).toHaveLength(1);
        // Slot 0 leaves main (as a move to another branch would): main's next read lands on slot 1.
        execGit('fetch -q origin', project.projectRoot);
        execGit('switch -q feature/a', project.projectRoot);
        const fromSlot1 = await read();
        expect(project.worktrees().find((worktree) => worktree.branch === 'main')?.path).toBe(
            await fs.realpath(path.join(project.projectRoot, '.lumpcode', 'discovery', '1')),
        );
        expect(fromSlot0).toEqual(['docs_a_md', 'docs_b_md']);
        expect(fromSlot1).toEqual(fromSlot0);
    });

    it('a branch where a lump gives no line is not read again for it until the branch moves', async () => {
        await setup({ localJson: { maxParallelRun: 4, maxDiscoveryWorktrees: 2 } });
        await project.lump('m', contextsLumpConfig({ contexts: [['m1', 1], ['m2', 2], ['m3', 3]] }));
        // feature/a carries m too (branched from main), but m discovers on main only.
        await project.push('feature/a', { 'a.txt': 'a' });
        await project.group('g', { discoveryBranch: 'main' });
        const calls: string[] = [];
        const counting: BranchDiscoveryRunner = (input) => {
            calls.push(input.discovery.branch);
            return inProcess(input);
        };
        const ctx = await context({ runBranchDiscovery: counting });
        await enqueue(project.dueItem({ lumpName: 'm', cyclePosition: 0 }));
        await planBatch(ctx);
        expect(calls.sort()).toEqual(['feature/a', 'main']);

        await enqueue(project.dueItem({ lumpName: 'm', cyclePosition: 1 }));
        await planBatch(ctx);
        expect(calls.sort()).toEqual(['feature/a', 'main', 'main']);
    });

    it('5a: a batch and a concurrent lumpcode run that need a branch no slot holds end on one slot, neither fails', async () => {
        await setup({ localJson: { maxParallelRun: 2, maxDiscoveryWorktrees: 2 } });
        await project.push('feature/a', { '.lumpcode/lumps/f/config.ts': contextsLumpConfig({ contexts: [['f1', 1]], extra: `  discoveryBranch: 'feature/a',` }) });
        await project.group('g', { discoveryBranch: 'main' });
        await enqueue(project.dueItem({ lumpName: 'f' }));
        const ctx = await context();
        const [batch, run] = await Promise.all([
            planBatch(ctx),
            inProcess({
                projectRoot: project.projectRoot,
                globalConfigFolderPath: project.globalConfigFolderPath,
                logger: createSpyLogger(),
                discovery: { branch: 'feature/a', lumps: [{ lumpName: 'f', triggers: ['run'] }] },
            }),
        ]);
        expect(batch.planned).toHaveLength(1);
        expect(run.success && run.data.ok).toBe(true);
        expect(project.worktrees().filter((worktree) => worktree.branch === 'feature/a')).toHaveLength(1);
    });

    it('a re-queued due item that already has a LumpExecution with its dueItemId goes to done/ with it', async () => {
        await setup({ localJson: { maxParallelRun: 3 } });
        await project.lump('a', contextsLumpConfig({ contexts: [['x', 1]] }));
        await project.group('g', { discoveryBranch: 'main' });
        const item = project.dueItem({ lumpName: 'a' });
        await project.dueQueue.enqueueClaimed(item, DEAD);
        await project.queue.enqueue(project.lumpExecution({ id: 'le-alreadyplanned00', lumpName: 'a', contextNames: ['x'], dueItemId: item.id }));

        await planBatch(await context());
        expect(await doneDue()).toEqual({ [item.id]: expect.objectContaining({ status: 'planned', lumpExecutionId: 'le-alreadyplanned00' }) });
        expect((await executions()).map((execution) => execution.id)).toEqual(['le-alreadyplanned00']);
    });

    it('after a restart, the dead planner claimed due items are recovered before the batch, so the oldest come first', async () => {
        await setup({ localJson: { maxParallelRun: 1 } });
        await project.lump('a', contextsLumpConfig({ contexts: [['x', 1], ['y', 2]] }));
        await project.group('g', { discoveryBranch: 'main' });
        const claimedByDeadPlanner = project.dueItem({ lumpName: 'a', dueAt: '2026-12-13T10:00:00.000Z' });
        const newer = project.dueItem({ lumpName: 'a', dueAt: '2026-12-13T10:05:00.000Z' });
        await project.dueQueue.enqueueClaimed(claimedByDeadPlanner, DEAD);
        await enqueue(newer);

        await planBatch(await context());
        expect((await executions()).map((execution) => execution.dueItemId)).toEqual([claimedByDeadPlanner.id]);
        expect((await project.dueQueue.list('queued')).map(({ item }) => item.id)).toEqual([newer.id]);
    });

    it('a due item whose group was disabled, removed or no longer covers its lump completes cancelled with the reason', async () => {
        await setup({ localJson: { maxParallelRun: 5 } });
        await project.lump('a', contextsLumpConfig({ contexts: [['x', 1]] }));
        await project.lump('b', contextsLumpConfig({ contexts: [['y', 1]] }));
        await project.group('off', { discoveryBranch: 'main', disabled: true });
        await project.group('narrow', { discoveryBranch: 'main', include: ['b'] });
        await project.group('g', { discoveryBranch: 'main' });
        const items = [
            project.dueItem({ lumpName: 'a', groupId: 'off' }),
            project.dueItem({ lumpName: 'a', groupId: 'gone' }),
            project.dueItem({ lumpName: 'a', groupId: 'narrow' }),
            project.dueItem({ lumpName: 'a', groupId: 'g' }),
        ];
        await enqueue(...items);

        const result = await planBatch(await context());
        expect(result).toMatchObject({ cancelled: 3, planned: [expect.any(String)] });
        const done = await doneDue();
        expect(done[items[0]!.id]).toMatchObject({ status: 'cancelled', message: 'group off is disabled' });
        expect(done[items[1]!.id]).toMatchObject({ status: 'cancelled', message: 'group gone is gone' });
        expect(done[items[2]!.id]).toMatchObject({ status: 'cancelled', message: 'group narrow no longer covers lump a' });
        expect(done[items[3]!.id]).toMatchObject({ status: 'planned' });
    });

    it('until every watched branch is read, an item whose lump is not seen waits instead of being cancelled', async () => {
        await setup({ localJson: { maxParallelRun: 5 } });
        await project.lump('a', contextsLumpConfig({ contexts: [['x', 1]] }));
        await project.lump('c', contextsLumpConfig({ contexts: [['y', 1]] }), 'feature/x');
        await project.group('g', { discoveryBranch: 'main' });
        // A restart where feature/x could not be read yet: lump c is not seen.
        const tickState = await readTick();
        tickState.branchReads.delete('feature/x');
        tickState.readComplete = false;
        const onlyOnFeature = project.dueItem({ lumpName: 'c', groupId: 'g' });
        const seen = project.dueItem({ lumpName: 'a', groupId: 'g', cyclePosition: 1 });
        await enqueue(onlyOnFeature, seen);

        const result = await planBatch(await context({ tickState }));

        expect(result).toMatchObject({ claimed: 1, cancelled: 0, planned: [expect.any(String)] });
        expect((await project.dueQueue.list('queued')).map(({ item }) => item.id)).toEqual([onlyOnFeature.id]);
    });

    it('a batch that fails midway puts its due items back in queued/, so the group keeps firing', async () => {
        await setup({ localJson: { maxParallelRun: 2 } });
        await project.lump('a', contextsLumpConfig({ contexts: [['x', 1], ['y', 2]] }));
        await project.group('g', { discoveryBranch: 'main' });
        const items = [project.dueItem({ lumpName: 'a' }), project.dueItem({ lumpName: 'a', cyclePosition: 1 })];
        await enqueue(...items);
        // The disk fills up after the first LumpExecution is written.
        let writes = 0;
        const failing = Object.create(project.queue) as typeof project.queue;
        failing.enqueue = async (item) => {
            if (++writes > 1) throw new Error('ENOSPC: no space left on device');
            return project.queue.enqueue(item);
        };

        await expect(planBatch(await context({ executionQueue: failing }))).rejects.toThrow('ENOSPC');

        expect(await project.dueQueue.list('running')).toEqual([]);
        expect((await project.dueQueue.list('queued')).map(({ item }) => item.id)).toEqual([items[1]!.id]);
        expect(await doneDue()).toEqual({ [items[0]!.id]: expect.objectContaining({ status: 'planned' }) });
    });

    it('maximumNumberOfConcurrentBranches reached plans nothing more for that lump', async () => {
        await setup({ localJson: { maxParallelRun: 3 } });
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

    describe('fresh at the moment of acting', () => {
        /** A runner whose children on `branch` return only once `open()` is called; `started` resolves when one is running. */
        function gated(branch: string) {
            let open: () => void = () => undefined;
            const gate = new Promise<void>((resolve) => (open = resolve));
            let started: () => void = () => undefined;
            const running = new Promise<void>((resolve) => (started = resolve));
            const calls: Array<{ branch: string; lumps: string[] }> = [];
            let gatedOnce = false;
            const runner: BranchDiscoveryRunner = async (input) => {
                calls.push({ branch: input.discovery.branch, lumps: input.discovery.lumps.map((lump) => lump.lumpName) });
                const read = await inProcess(input);
                if (input.discovery.branch === branch && !gatedOnce) {
                    gatedOnce = true;
                    started();
                    await gate;
                }
                return read;
            };
            return { runner, open, running, calls };
        }

        it('a group disabled while its branch discovery runs ends its item cancelled, with no LumpExecution', async () => {
            await setup({ localJson: { maxParallelRun: 2 } });
            await project.lump('a', contextsLumpConfig({ contexts: [['x', 1]] }));
            await project.group('g', { discoveryBranch: 'main' });
            const tickState = await readTick();
            const { runner, open, running } = gated('main');
            const item = project.dueItem({ lumpName: 'a' });
            await enqueue(item);

            const batch = planBatch(await context({ tickState, runBranchDiscovery: runner }));
            await running;
            // The group is disabled while the child reads: the tick updates the state the planner holds.
            await project.group('g', { discoveryBranch: 'main', disabled: true });
            await runOrchestratorTick({
                projectRoot: project.projectRoot,
                globalConfigFolderPath: project.globalConfigFolderPath,
                projectName: EXECUTOR_TEST_PROJECT,
                localConfig: await project.localConfig(),
                state: tickState,
                dueQueue: project.dueQueue,
                logger: createSpyLogger(),
                now: new Date('2026-12-13T10:01:30Z'),
            });
            open();

            expect(await batch).toMatchObject({ cancelled: 1, planned: [] });
            expect((await doneDue())[item.id]).toMatchObject({ status: 'cancelled', message: 'group g is disabled' });
            expect(await executions()).toEqual([]);
        });

        it('a late child read at a sha older than the last ls-remote is dropped: the next batch plans from a new read', async () => {
            await setup({ localJson: { maxParallelRun: 2 } });
            await project.lump('a', contextsLumpConfig({ contexts: [['old', 1]] }));
            await project.group('g', { discoveryBranch: 'main' });
            const tickState = await readTick();
            const { runner, open, running, calls } = gated('main');
            const shared = await context({ tickState, runBranchDiscovery: runner, readyDelayMs: 300 });
            const first = project.dueItem({ lumpName: 'a', dueAt: '2026-12-13T10:05:00.000Z' });
            await enqueue(first);
            expect((await planBatch(shared)).notReadyBranches).toEqual(['main']);
            await running;

            // A new commit replaces the context, then a tick lists it (an ls-remote after the child started).
            await project.lump('a', contextsLumpConfig({ contexts: [['added', 1]] }));
            await runOrchestratorTick({
                projectRoot: project.projectRoot,
                globalConfigFolderPath: project.globalConfigFolderPath,
                projectName: EXECUTOR_TEST_PROJECT,
                localConfig: await project.localConfig(),
                state: tickState,
                dueQueue: project.dueQueue,
                logger: createSpyLogger(),
                now: new Date(),
            });
            expect(tickState.remoteShas.get('main')).toBe(project.remoteSha('main'));
            open();

            const second = project.dueItem({ lumpName: 'a', dueAt: '2026-12-13T10:10:00.000Z' });
            await enqueue(second);
            const result = await planBatch({ ...shared, readyDelayMs: 20_000 });
            expect(result.planned).toHaveLength(1);
            expect((await executions()).map((item) => [item.contextNames, item.plannedSha])).toEqual([[['added'], project.remoteSha('main')]]);
            expect(calls.filter((call) => call.branch === 'main')).toHaveLength(2);
            expect(shared.logger.info).toHaveBeenCalledWith(expect.stringContaining('older than the last ls-remote'));
        }, 30_000);

        it("this batch's own child read at a sha a tick replaced while it ran is dropped: the batch plans from a new read", async () => {
            await setup({ localJson: { maxParallelRun: 2 } });
            await project.lump('a', contextsLumpConfig({ contexts: [['old', 1]] }));
            await project.group('g', { discoveryBranch: 'main' });
            const tickState = await readTick();
            const { runner, open, running, calls } = gated('main');
            const shared = await context({ tickState, runBranchDiscovery: runner, readyDelayMs: 20_000 });
            await enqueue(project.dueItem({ lumpName: 'a' }));

            const batch = planBatch(shared);
            await running;
            // The child has read the old sha; a new commit lands and a tick lists it before the child returns.
            await project.lump('a', contextsLumpConfig({ contexts: [['added', 1]] }));
            await runOrchestratorTick({
                projectRoot: project.projectRoot,
                globalConfigFolderPath: project.globalConfigFolderPath,
                projectName: EXECUTOR_TEST_PROJECT,
                localConfig: await project.localConfig(),
                state: tickState,
                dueQueue: project.dueQueue,
                logger: createSpyLogger(),
                now: new Date(),
            });
            open();

            expect((await batch).planned).toHaveLength(1);
            expect((await executions()).map((item) => [item.contextNames, item.plannedSha])).toEqual([[['added'], project.remoteSha('main')]]);
            expect(calls.filter((call) => call.branch === 'main')).toHaveLength(2);
            expect(shared.logger.info).toHaveBeenCalledWith(expect.stringContaining('older than the last ls-remote'));
        }, 30_000);

        it('a lump the running child did not read is not ended nothingToDo: its item waits unclaimed, and is planned once a child reads it', async () => {
            await setup({ localJson: { maxParallelRun: 3 } });
            await project.lump('a', contextsLumpConfig({ contexts: [['x', 1]] }));
            await project.lump('b', contextsLumpConfig({ contexts: [['y', 1]] }));
            await project.group('g', { discoveryBranch: 'main' });
            const tickState = await readTick();
            const { runner, open, running, calls } = gated('main');
            const shared = await context({ tickState, runBranchDiscovery: runner, readyDelayMs: 300 });
            await enqueue(project.dueItem({ lumpName: 'a', dueAt: '2026-12-13T10:05:00.000Z' }));
            await planBatch(shared);
            await running;

            // The child reading a is still running: b's item goes back to queued/ at once, with no
            // wait on a child that cannot read it.
            const wantsB = project.dueItem({ lumpName: 'b', dueAt: '2026-12-13T10:10:00.000Z' });
            await enqueue(wantsB);
            const startedAt = Date.now();
            const waiting = await planBatch({ ...shared, readyDelayMs: 20_000 });
            expect(Date.now() - startedAt).toBeLessThan(5_000);
            expect(waiting).toMatchObject({ claimed: 1, waiting: 1, nothingToDo: 0, planned: [] });
            expect((await project.dueQueue.list('queued')).map(({ item }) => item.id)).toEqual([wantsB.id]);
            expect(await doneDue()).not.toHaveProperty(wantsB.id);

            // While that child runs, the item is not claimed again: it holds no capacity and the
            // planner does not loop on it.
            expect(await planBatch(shared)).toMatchObject({ claimed: 0 });
            expect((await project.dueQueue.list('queued')).map(({ item }) => item.id)).toEqual([wantsB.id]);

            // Once that child ends, the next batch claims it and a second child reads b.
            open();
            await new Promise((resolve) => setTimeout(resolve, 50));
            const planned = await planBatch({ ...shared, readyDelayMs: 20_000 });
            expect(planned.planned).toHaveLength(1);
            expect((await doneDue())[wantsB.id]).toMatchObject({ status: 'planned' });
            expect((await executions()).map((item) => item.contextNames)).toEqual([['y']]);
            expect(calls).toEqual([
                { branch: 'main', lumps: ['a'] },
                { branch: 'main', lumps: ['b'] },
            ]);
        }, 30_000);
    });
});
