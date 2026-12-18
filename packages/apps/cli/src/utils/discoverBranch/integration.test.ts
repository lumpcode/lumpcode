import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createExecutorProject, EXECUTOR_TEST_PROJECT } from '../../testing/executorProject';
import { createSpyLogger } from '../../testing/createSpyLogger';
import type { BranchDiscoveryLines } from '../../types/BranchDiscovery';
import { execGit } from '../execGit';
import { setContextToFinishedStatus } from '../setContextToFinishedStatus';
import { acquireDiscoveryWorktreeSlotLock } from '../workerLocks';
import { writeJsonFile } from '../writeJsonFile';
import { discoverBranch } from './main';
import * as path from 'node:path';

const WORKFLOW = `  async workflow() {
    return { message: 'noop' };
  },`;

function lumpConfig(body: string): string {
    return `export default {\n${body}\n${WORKFLOW}\n};\n`;
}

describe('discoverBranch', () => {
    let project: Awaited<ReturnType<typeof createExecutorProject>>;

    beforeEach(async () => {
        project = await createExecutorProject({ prefix: 'discover-branch-' });
    });

    afterEach(async () => {
        await project.cleanup();
    });

    async function discover(lumps: Array<{ lumpName: string; triggers: Array<'run' | 'cron'> }>, branch = 'main') {
        const result = await discoverBranch({
            projectRoot: project.projectRoot,
            globalConfigFolderPath: project.globalConfigFolderPath,
            logger: createSpyLogger(),
            slotWaitTimeoutMs: 5_000,
            discovery: { branch, lumps },
        });
        if (!result.success) throw new Error(result.data);
        return result.data;
    }

    async function expectSlotsFree(): Promise<void> {
        const lock = await acquireDiscoveryWorktreeSlotLock({
            globalConfigFolderPath: project.globalConfigFolderPath,
            projectName: EXECUTOR_TEST_PROJECT,
            index: 0,
            mode: 'fail',
        });
        expect(lock.success).toBe(true);
        if (lock.success) await lock.data();
    }

    it('returns toDo contexts with priority and finished dependsOnContexts, baseBranch and sha', async () => {
        await project.writeLump('ranked', lumpConfig(`  baseBranch: 'main',
  getContextListFn: () => [
    { name: 'base', variables: {}, options: { priority: 1 } },
    { name: 'late', variables: {}, options: { priority: 5 } },
    { name: 'early', variables: {}, options: { priority: 2 } },
    { name: 'afterBase', variables: {}, options: { priority: 0, dependsOnContexts: ['base'] } },
    { name: 'afterLate', variables: {}, options: { dependsOnContexts: ['late'] } },
  ],`));
        const marked = await setContextToFinishedStatus({ projectRoot: project.projectRoot, contextName: 'base', lumpName: 'ranked', baseBranch: 'main' });
        expect(marked.success).toBe(true);

        const result = await discover([{ lumpName: 'ranked', triggers: ['run'] }]);

        expect(result.ok).toBe(true);
        const lines = (result as BranchDiscoveryLines).lines;
        expect(lines).toHaveLength(1);
        expect(lines[0]).toMatchObject({
            lumpName: 'ranked',
            discoveryBranch: 'main',
            sha: execGit('rev-parse origin/main', project.projectRoot),
            trigger: 'run',
            baseBranch: 'main',
            numberOfContextsPerBranch: 1,
            discoveryRuleIndex: 0,
        });
        expect(lines[0]!.error).toBeUndefined();
        expect(lines[0]!.contexts).toEqual([
            { name: 'afterBase', priority: 0, dependsOnContexts: ['base'] },
            { name: 'early', priority: 2, dependsOnContexts: [] },
            { name: 'late', priority: 5, dependsOnContexts: [] },
        ]);
        await expectSlotsFree();
    });

    it('passes each trigger to the context sourcing, one line per trigger', async () => {
        await project.writeLump('triggered', lumpConfig(`  getContextListFn: ({ trigger }) => [{ name: 'from-' + trigger, variables: {} }],`));
        const result = (await discover([{ lumpName: 'triggered', triggers: ['run', 'cron'] }])) as BranchDiscoveryLines;
        expect(result.lines.map((line) => [line.trigger, line.contexts.map((c) => c.name)])).toEqual([
            ['run', ['from-run']],
            ['cron', ['from-cron']],
        ]);
    });

    // contexts: unskip in the impl stage.
    it.skip('passes the trigger and the slot\'s discovery branch to a contexts function', async () => {
        await project.writeLump('sourced', lumpConfig(`  contexts: async ({ trigger, discoveryBranch, files }) => {
    const paths = (await files()).map((file) => file.path);
    const seen = paths.includes('.lumpcode/lumps/sourced/config.ts') ? 'seen' : 'missing';
    return [{ name: trigger + '-' + discoveryBranch + '-' + seen, variables: {} }];
  },`));
        const result = (await discover([{ lumpName: 'sourced', triggers: ['run', 'cron'] }])) as BranchDiscoveryLines;
        expect(result.lines.map((line) => [line.trigger, line.discoveryBranch, line.error, line.contexts.map((c) => c.name)])).toEqual([
            ['run', 'main', undefined, ['run-main-seen']],
            ['cron', 'main', undefined, ['cron-main-seen']],
        ]);
        await expectSlotsFree();
    });

    it('gives no line for a disabled lump or a branch outside its discovery rules', async () => {
        await project.writeLump('off', lumpConfig(`  disabled: true,\n  getContextListFn: () => [{ name: 'a', variables: {} }],`));
        await project.writeLump('elsewhere', lumpConfig(`  discoveryBranch: 'other',\n  getContextListFn: () => [{ name: 'a', variables: {} }],`));
        const result = (await discover([
            { lumpName: 'off', triggers: ['run'] },
            { lumpName: 'elsewhere', triggers: ['run'] },
        ])) as BranchDiscoveryLines;
        expect(result.lines).toEqual([]);
        expect(result.skipped?.map((entry) => [entry.lumpName, entry.reason])).toEqual([
            ['off', 'disabled'],
            ['elsewhere', 'notDiscoveryBranch'],
        ]);
        await expectSlotsFree();
    });

    it('turns a config that throws into the line error and still reads the other lumps', async () => {
        await project.writeLump('broken', `throw new Error('config exploded');\nexport default {};\n`);
        await project.writeLump('fine', lumpConfig(`  getContextListFn: () => [{ name: 'ok', variables: {} }],`));
        const result = (await discover([
            { lumpName: 'broken', triggers: ['run'] },
            { lumpName: 'fine', triggers: ['run'] },
        ])) as BranchDiscoveryLines;
        expect(result.lines).toHaveLength(2);
        expect(result.lines[0]).toMatchObject({ lumpName: 'broken', contexts: [] });
        expect(result.lines[0]!.error).toMatch(/config exploded/);
        expect(result.lines[1]).toMatchObject({ lumpName: 'fine', contexts: [{ name: 'ok' }] });
        await expectSlotsFree();
    });

    it('turns a context sourcing that throws into the line error', async () => {
        await project.writeLump('badContexts', lumpConfig(`  getContextListFn: () => { throw new Error('no contexts today'); },`));
        const result = (await discover([{ lumpName: 'badContexts', triggers: ['run'] }])) as BranchDiscoveryLines;
        expect(result.lines[0]!.error).toMatch(/no contexts today/);
        await expectSlotsFree();
    });

    it('returns a move failure for a branch missing on origin and releases the slot', async () => {
        await project.writeLump('fine', lumpConfig(`  getContextListFn: () => [{ name: 'ok', variables: {} }],`));
        const result = await discover([{ lumpName: 'fine', triggers: ['run'] }], 'missing');
        expect(result).toMatchObject({ ok: false, branch: 'missing', stage: 'fetch' });
        await expectSlotsFree();
    });

    it('reads project.json at origin/<primary>, not from the main worktree disk', async () => {
        await project.writeLump('fine', lumpConfig(`  getContextListFn: () => [{ name: 'ok', variables: {} }],`));
        // An uncommitted project.json with another name: the worker locks would use it if read from disk.
        await writeJsonFile({ filePath: path.join(project.localConfigFolderPath, 'project.json'), data: { projectName: 'not-committed' } });
        const result = (await discover([{ lumpName: 'fine', triggers: ['run'] }])) as BranchDiscoveryLines;
        expect(result.ok).toBe(true);
        // The slot move discarded the uncommitted change in slot 0 (the main worktree).
        expect(execGit('status --porcelain', project.projectRoot)).toBe('');
        await expectSlotsFree();
    });

    it('local.json disabled skips scheduled triggers but never a manual run', async () => {
        await project.writeLump('fine', lumpConfig(`  getContextListFn: () => [{ name: 'ok', variables: {} }],`));
        const localJson = path.join(project.localConfigFolderPath, 'local.json');
        await writeJsonFile({ filePath: localJson, data: { mode: 'dedicated', primaryBranch: 'main', disabled: true } });
        const result = (await discover([{ lumpName: 'fine', triggers: ['run', 'cron'] }])) as BranchDiscoveryLines;
        expect(result.lines.map((line) => line.trigger)).toEqual(['run']);
        expect(result.skipped?.map((entry) => entry.reason)).toEqual(['disabled']);
    });
});

