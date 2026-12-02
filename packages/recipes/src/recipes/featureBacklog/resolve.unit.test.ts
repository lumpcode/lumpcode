import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getContextStatus } from '@lumpcode/cli-utils';
import { resolveFeatureBacklogItem } from './resolve';
import { DEFAULT_ITEM_DISCOVERY_BRANCH_PREFIX, DEFAULT_PRIMARY_DISCOVERY_BRANCH } from './types';
import type { FeatureBacklogItem } from './types';

vi.mock('@lumpcode/cli-utils', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@lumpcode/cli-utils')>();
    return {
        ...actual,
        getContextStatus: vi.fn(),
    };
});

const mockedGetContextStatus = vi.mocked(getContextStatus);

async function writeFeatureArtifact(
    lumpPath: string,
    todoRelativeDir: string,
    files: { requirements?: boolean; testPlan?: boolean },
) {
    const itemDir = path.join(lumpPath, 'backlogItems', 'todo', todoRelativeDir);
    await mkdir(itemDir, { recursive: true });
    if (files.requirements) {
        await writeFile(path.join(itemDir, 'requirements.md'), '# Requirements');
    }
    if (files.testPlan) {
        await writeFile(path.join(itemDir, 'testPlan.md'), '# Plan');
    }
}

async function writeTodoDesc(
    lumpPath: string,
    todoRelativeDir: string,
    body: string,
) {
    const itemDir = path.join(lumpPath, 'backlogItems', 'todo', todoRelativeDir);
    await mkdir(itemDir, { recursive: true });
    await writeFile(path.join(itemDir, 'desc.yml'), body);
}

describe('resolveFeatureBacklogItem', () => {
    let projectRoot: string;
    let lumpPath: string;

    const item: FeatureBacklogItem = {
        name: 'my-feature',
        task: 'Build feature',
        priority: 1,
        todoRelativeDir: 'my-feature',
    };

    const paths = {
        lumpPath: '.lumpcode/lumps/backlog',
        lumpName: 'backlog',
        backlogItemsDir: '.lumpcode/lumps/backlog/backlogItems',
    };

    const tddBranch = 'feature/my-feature';
    const reqPath = '.lumpcode/lumps/backlog/backlogItems/todo/my-feature/requirements.md';
    const testPlanPath = '.lumpcode/lumps/backlog/backlogItems/todo/my-feature/testPlan.md';
    const defaultWorkflow = 'manualReq,testImpl,impl';

    function resolve(extra: {
        item?: FeatureBacklogItem;
        discoveryBranch?: string;
    } = {}) {
        return resolveFeatureBacklogItem({
            item: extra.item ?? item,
            paths,
            projectRoot,
            discoveryBranch: extra.discoveryBranch ?? tddBranch,
            primaryDiscoveryBranch: DEFAULT_PRIMARY_DISCOVERY_BRANCH,
            itemDiscoveryBranchPrefix: DEFAULT_ITEM_DISCOVERY_BRANCH_PREFIX,
        });
    }

    beforeEach(async () => {
        projectRoot = await mkdtemp(path.join(tmpdir(), 'feature-backlog-'));
        lumpPath = path.join(projectRoot, '.lumpcode', 'lumps', 'backlog');
        await mkdir(lumpPath, { recursive: true });
        mockedGetContextStatus.mockReset();
    });

    afterEach(async () => {
        await rm(projectRoot, { recursive: true, force: true });
    });

    it('waits when workflow is omitted and requirements are missing', async () => {
        const resolution = await resolve();

        expect(resolution).toEqual({ ignored: true });
    });

    it('waits when later stages need requirements and req is not in the workflow', async () => {
        const resolution = await resolve({
            item: { ...item, workflow: ['testPlan', 'testImpl'] },
        });

        expect(resolution).toEqual({ ignored: true });
    });

    it('waits when manualReq is in the workflow and requirements are missing', async () => {
        const resolution = await resolve({
            item: { ...item, workflow: ['manualReq', 'testImpl'] },
        });

        expect(resolution).toEqual({ ignored: true });
    });

    it('waits when both req and manualReq are present and requirements are missing', async () => {
        const resolution = await resolve({
            item: { ...item, workflow: ['req', 'manualReq', 'testImpl'] },
        });

        expect(resolution).toEqual({ ignored: true });
    });

    it('routes past req when both req and manualReq are present and requirements exist', async () => {
        await writeFeatureArtifact(lumpPath, 'my-feature', { requirements: true });
        mockedGetContextStatus.mockResolvedValue('toDo');

        const resolution = await resolve({
            item: { ...item, workflow: ['req', 'manualReq', 'testImpl'] },
        });

        expect(resolution).toEqual({
            stage: 'testImpl',
            contextName: 'my-feature_testImpl',
            variables: {
                WORKFLOW: 'req,manualReq,testImpl',
                REQ_FILE: reqPath,
            },
        });
    });

    it('routes to testImpl after a human requirements file when workflow is manualReq then testImpl', async () => {
        await writeFeatureArtifact(lumpPath, 'my-feature', { requirements: true });
        mockedGetContextStatus.mockResolvedValue('toDo');

        const resolution = await resolve({
            item: { ...item, workflow: ['manualReq', 'testImpl'] },
        });

        expect(resolution).toEqual({
            stage: 'testImpl',
            contextName: 'my-feature_testImpl',
            variables: {
                WORKFLOW: 'manualReq,testImpl',
                REQ_FILE: reqPath,
            },
        });
    });

    it('routes to impl on the primary branch after manualReq once requirements exist', async () => {
        await writeFeatureArtifact(lumpPath, 'my-feature', { requirements: true });

        const resolution = await resolve({
            item: { ...item, workflow: ['manualReq', 'impl'] },
            discoveryBranch: 'dev',
        });

        expect(resolution).toEqual({
            stage: 'impl',
            contextName: 'my-feature',
            variables: {
                WORKFLOW: 'manualReq,impl',
                REQ_FILE: reqPath,
            },
        });
    });

    it('waits for requirements before default impl when the array is empty', async () => {
        const resolution = await resolve({
            item: { ...item, workflow: [] },
            discoveryBranch: 'dev',
        });

        expect(resolution).toEqual({ ignored: true });
    });

    it('routes to testImpl when workflow is omitted and requirements exist', async () => {
        await writeFeatureArtifact(lumpPath, 'my-feature', { requirements: true });
        mockedGetContextStatus.mockResolvedValue('toDo');

        const resolution = await resolve();

        expect(resolution).toEqual({
            stage: 'testImpl',
            contextName: 'my-feature_testImpl',
            variables: {
                WORKFLOW: defaultWorkflow,
                REQ_FILE: reqPath,
            },
        });
        expect(mockedGetContextStatus).toHaveBeenCalledWith(
            expect.objectContaining({
                contextName: 'my-feature_testImpl',
                lumpName: 'backlog',
                baseBranch: tddBranch,
            }),
        );
    });

    it('routes to testPlan when an explicit workflow includes it and the plan is missing', async () => {
        await writeFeatureArtifact(lumpPath, 'my-feature', { requirements: true });

        const resolution = await resolve({
            item: { ...item, workflow: ['req', 'testPlan', 'testImpl'] },
        });

        expect(resolution).toEqual({
            stage: 'testPlan',
            contextName: 'my-feature_testPlan',
            variables: {
                WORKFLOW: 'req,testPlan,testImpl',
                REQ_FILE: reqPath,
                TEST_PLAN_FILE: testPlanPath,
            },
        });
    });

    it('routes to testImpl when an explicit test plan exists and tests are toDo', async () => {
        await writeFeatureArtifact(lumpPath, 'my-feature', { requirements: true, testPlan: true });
        mockedGetContextStatus.mockResolvedValue('toDo');

        const resolution = await resolve({
            item: { ...item, workflow: ['req', 'testPlan', 'testImpl'] },
        });

        expect(resolution).toEqual({
            stage: 'testImpl',
            contextName: 'my-feature_testImpl',
            variables: {
                WORKFLOW: 'req,testPlan,testImpl',
                REQ_FILE: reqPath,
                TEST_PLAN_FILE: testPlanPath,
            },
        });
    });

    it('ignores the item while test implementation is branchPushed', async () => {
        await writeFeatureArtifact(lumpPath, 'my-feature', { requirements: true });
        mockedGetContextStatus.mockResolvedValue('branchPushed');

        const resolution = await resolve();

        expect(resolution).toEqual({ ignored: true });
    });

    it('routes to impl when test implementation is finished', async () => {
        await writeFeatureArtifact(lumpPath, 'my-feature', { requirements: true });
        mockedGetContextStatus.mockResolvedValue('finished');

        const resolution = await resolve();

        expect(resolution).toEqual({
            stage: 'impl',
            contextName: 'my-feature',
            variables: {
                WORKFLOW: defaultWorkflow,
                REQ_FILE: reqPath,
            },
        });
    });

    it('ignores default-workflow items on the primary discovery branch', async () => {
        const resolution = await resolve({ discoveryBranch: 'dev' });
        expect(resolution).toEqual({ ignored: true });
    });

    it('ignores items on discovery branches that are not primary or item campaigns', async () => {
        const resolution = await resolve({ discoveryBranch: 'main' });
        expect(resolution).toEqual({ ignored: true });
    });

    it('ignores items whose name does not match the campaign branch', async () => {
        const resolution = await resolve({ discoveryBranch: 'feature/other' });
        expect(resolution).toEqual({ ignored: true });
    });

    it('ignores manual: true even on a matching feature branch', async () => {
        const resolution = await resolve({
            item: { ...item, manual: true },
        });
        expect(resolution).toEqual({ ignored: true });
    });

    it('ignores items stamped with completedAt', async () => {
        const resolution = await resolve({
            item: { ...item, completedAt: '2026-01-01T00:00:00.000Z' },
        });
        expect(resolution).toEqual({ ignored: true });
    });

    it('routes [req] items on the primary branch when requirements exist', async () => {
        await writeFeatureArtifact(lumpPath, 'my-feature', { requirements: true });

        const resolution = await resolve({
            item: { ...item, workflow: ['req'] },
            discoveryBranch: 'dev',
        });

        expect(resolution).toEqual({
            stage: 'impl',
            contextName: 'my-feature',
            variables: {
                WORKFLOW: 'req',
                REQ_FILE: reqPath,
            },
        });
    });

    it('still writes requirements for [req] items that lack them', async () => {
        const resolution = await resolve({
            item: { ...item, workflow: ['req'] },
            discoveryBranch: 'dev',
        });

        expect(resolution).toEqual({
            stage: 'req',
            contextName: 'my-feature_req',
            variables: {
                WORKFLOW: 'req',
                REQ_FILE: reqPath,
            },
        });
    });

    it('implements from desc.yml when the terminal is directImpl and req is missing', async () => {
        const resolution = await resolve({
            item: { ...item, workflow: ['directImpl'] },
            discoveryBranch: 'dev',
        });

        expect(resolution).toEqual({
            stage: 'directImpl',
            contextName: 'my-feature',
            variables: {
                WORKFLOW: 'directImpl',
            },
        });
    });

    it('uses the default workflow for a ticket when the parent desc is missing', async () => {
        const ticket: FeatureBacklogItem = {
            name: 't1',
            task: 'Ticket one',
            priority: 1,
            todoRelativeDir: 'umbrella/tickets/t1',
            parentName: 'umbrella',
        };
        await writeFeatureArtifact(lumpPath, 'umbrella/tickets/t1', { requirements: true });
        mockedGetContextStatus.mockResolvedValue('toDo');

        const resolution = await resolve({
            item: ticket,
            discoveryBranch: 'feature/umbrella',
        });

        expect(resolution).toEqual({
            stage: 'testImpl',
            contextName: 'umbrella-t1_testImpl',
            variables: {
                WORKFLOW: defaultWorkflow,
                REQ_FILE:
                    '.lumpcode/lumps/backlog/backlogItems/todo/umbrella/tickets/t1/requirements.md',
            },
        });
    });

    it('uses the default workflow when a ticket and its parent both omit workflow', async () => {
        const ticket: FeatureBacklogItem = {
            name: 't1',
            task: 'Ticket one',
            priority: 1,
            todoRelativeDir: 'umbrella/tickets/t1',
            parentName: 'umbrella',
        };
        await writeTodoDesc(lumpPath, 'umbrella', 'name: umbrella\ntask: Parent\npriority: 1\n');
        await writeFeatureArtifact(lumpPath, 'umbrella/tickets/t1', { requirements: true });
        mockedGetContextStatus.mockResolvedValue('toDo');

        const resolution = await resolve({
            item: ticket,
            discoveryBranch: 'feature/umbrella',
        });

        expect(resolution).toEqual({
            stage: 'testImpl',
            contextName: 'umbrella-t1_testImpl',
            variables: {
                WORKFLOW: defaultWorkflow,
                REQ_FILE:
                    '.lumpcode/lumps/backlog/backlogItems/todo/umbrella/tickets/t1/requirements.md',
            },
        });
    });

    it('inherits parent workflow for tickets that omit workflow', async () => {
        const ticket: FeatureBacklogItem = {
            name: 't1',
            task: 'Ticket one',
            priority: 1,
            todoRelativeDir: 'umbrella/tickets/t1',
            parentName: 'umbrella',
        };
        await writeTodoDesc(
            lumpPath,
            'umbrella',
            'name: umbrella\ntask: Parent\npriority: 1\nworkflow:\n  - req\n',
        );
        await writeFeatureArtifact(lumpPath, 'umbrella/tickets/t1', { requirements: true });

        const resolution = await resolve({
            item: ticket,
            discoveryBranch: 'feature/umbrella',
        });

        expect(resolution).toEqual({
            stage: 'impl',
            contextName: 'umbrella-t1',
            variables: {
                WORKFLOW: 'req',
                REQ_FILE:
                    '.lumpcode/lumps/backlog/backlogItems/todo/umbrella/tickets/t1/requirements.md',
            },
        });
    });

    it('ignores tickets on the primary discovery branch', async () => {
        const ticket: FeatureBacklogItem = {
            name: 't1',
            task: 'Ticket one',
            priority: 1,
            todoRelativeDir: 'umbrella/tickets/t1',
            parentName: 'umbrella',
            workflow: ['req'],
        };
        await writeFeatureArtifact(lumpPath, 'umbrella/tickets/t1', { requirements: true });

        const resolution = await resolve({
            item: ticket,
            discoveryBranch: 'dev',
        });

        expect(resolution).toEqual({ ignored: true });
    });

    it('routes umbrella parent to completion with ticket dependsOn', async () => {
        const parent: FeatureBacklogItem = {
            name: 'umbrella',
            task: 'Parent feature',
            priority: 1,
            todoRelativeDir: 'umbrella',
            manual: true,
        };
        await writeTodoDesc(
            lumpPath,
            'umbrella',
            'name: umbrella\ntask: Parent feature\npriority: 1\nmanual: true\n',
        );
        await mkdir(path.join(lumpPath, 'backlogItems', 'todo', 'umbrella', 'tickets'), {
            recursive: true,
        });
        const completedTicketDir = path.join(
            lumpPath,
            'backlogItems',
            'completed',
            'umbrella',
            'tickets',
            't1',
        );
        await mkdir(completedTicketDir, { recursive: true });
        await writeFile(
            path.join(completedTicketDir, 'desc.yml'),
            'name: t1\ntask: Done ticket\npriority: 1\ncompletedAt: 2026-01-01T00:00:00.000Z\n',
        );

        const resolution = await resolve({
            item: parent,
            discoveryBranch: 'feature/umbrella',
        });

        expect(resolution).toEqual({
            stage: 'completion',
            contextName: 'umbrella',
            additionalDependsOnContexts: ['umbrella-t1'],
        });
    });

    it('ignores umbrella parent completion on the primary branch', async () => {
        const parent: FeatureBacklogItem = {
            name: 'umbrella',
            task: 'Parent feature',
            priority: 1,
            todoRelativeDir: 'umbrella',
        };
        await writeTodoDesc(lumpPath, 'umbrella', 'name: umbrella\ntask: Parent\npriority: 1\n');
        await writeTodoDesc(lumpPath, 'umbrella/tickets/t1', 'name: t1\ntask: Ticket\npriority: 1\n');

        const resolution = await resolve({
            item: parent,
            discoveryBranch: 'dev',
        });

        expect(resolution).toEqual({ ignored: true });
    });
});

