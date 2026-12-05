import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import type { GetContextListFn, LumpJsConfigSteps } from '@lumpcode/cli-utils';
import { getContextStatus, normalizeSteps } from '@lumpcode/cli-utils';
import { featureBacklogSteps } from './main';

vi.mock('@lumpcode/cli-utils', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@lumpcode/cli-utils')>();
    return {
        ...actual,
        getContextStatus: vi.fn(),
    };
});

const mockedGetContextStatus = vi.mocked(getContextStatus);

function asGetContextListFn(fn: unknown): GetContextListFn {
    if (typeof fn !== 'function') {
        throw new Error('Expected getContextListFn');
    }
    return fn as GetContextListFn;
}

function asDynamicStep(step: LumpJsConfigSteps[number]) {
    if (typeof step !== 'function') {
        throw new Error('Expected dynamic step function');
    }
    return step;
}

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

describe('featureBacklogSteps parseItem', () => {
    it('rejects item names ending in reserved suffixes via featureBacklog config', async () => {
        const projectRoot = await mkdtemp(path.join(tmpdir(), 'feature-backlog-config-'));
        const lumpPath = path.join(projectRoot, '.lumpcode', 'lumps', 'backlog');
        await mkdir(path.join(lumpPath, 'backlogItems', 'todo', 'bad_req'), { recursive: true });
        const configPath = path.join(lumpPath, 'config.ts');
        await writeFile(configPath, 'export default {};\n');
        await writeFile(
            path.join(lumpPath, 'backlogItems', 'todo', 'bad_req', 'desc.yml'),
            'name: bad_req\ntask: x\npriority: 1\n',
        );

        const config = featureBacklogSteps({
            configUrl: pathToFileURL(configPath),
            implValidateCommand: 'npm test',
        });

        await expect(
            asGetContextListFn(config.getContextListFn)({
                codeBasePaths: [],
                lumpVariables: {},
                discoveryBranch: 'feature/bad_req',
            }),
        ).rejects.toThrow(/reserved suffix _req/);

        await rm(projectRoot, { recursive: true, force: true });
    });

    it('emits default discoveryBranches and rejects a string workflow', async () => {
        const projectRoot = await mkdtemp(path.join(tmpdir(), 'feature-backlog-workflow-'));
        const lumpPath = path.join(projectRoot, '.lumpcode', 'lumps', 'backlog');
        await mkdir(path.join(lumpPath, 'backlogItems', 'todo', 'alpha'), { recursive: true });
        const configPath = path.join(lumpPath, 'config.ts');
        await writeFile(configPath, 'export default {};\n');
        await writeFile(
            path.join(lumpPath, 'backlogItems', 'todo', 'alpha', 'desc.yml'),
            'name: alpha\ntask: x\npriority: 1\nworkflow: nope\n',
        );

        const config = featureBacklogSteps({
            configUrl: pathToFileURL(configPath),
            implValidateCommand: 'npm test',
        });

        expect(config.discoveryBranches).toEqual(['dev', 'feature/*']);

        await expect(
            asGetContextListFn(config.getContextListFn)({
                codeBasePaths: [],
                lumpVariables: {},
                discoveryBranch: 'feature/alpha',
            }),
        ).rejects.toThrow(/workflow" must be an array of stages/);

        await rm(projectRoot, { recursive: true, force: true });
    });

    it('discovers tickets with prefixed dependsOn and nested BACKLOG_ITEM_DIR', async () => {
        const projectRoot = await mkdtemp(path.join(tmpdir(), 'feature-backlog-tickets-'));
        const lumpPath = path.join(projectRoot, '.lumpcode', 'lumps', 'backlog');
        const ticketDir = path.join(lumpPath, 'backlogItems', 'todo', 'umbrella', 'tickets', 't1');
        await mkdir(ticketDir, { recursive: true });
        const configPath = path.join(lumpPath, 'config.ts');
        await writeFile(configPath, 'export default {};\n');
        await writeTodoDesc(lumpPath, 'umbrella', 'name: umbrella\ntask: Parent\npriority: 2\n');
        await writeFile(
            path.join(ticketDir, 'desc.yml'),
            'name: t1\ntask: Ticket one\npriority: 1\ndependsOn:\n  - other\n',
        );
        await writeFeatureArtifact(lumpPath, 'umbrella/tickets/t1', { requirements: true });
        mockedGetContextStatus.mockResolvedValue('toDo');

        const config = featureBacklogSteps({
            configUrl: pathToFileURL(configPath),
            implValidateCommand: 'npm test',
        });

        const contexts = await asGetContextListFn(config.getContextListFn)({
            codeBasePaths: [],
            lumpVariables: {},
            discoveryBranch: 'feature/umbrella',
        });

        expect(contexts).toHaveLength(2);
        expect(contexts.find((ctx) => ctx.name === 'umbrella-t1_testImpl')).toMatchObject({
            variables: {
                TASK_NAME: 't1',
                BACKLOG_ITEM_DIR:
                    '.lumpcode/lumps/backlog/backlogItems/todo/umbrella/tickets/t1',
                BACKLOG_STAGE: 'testImpl',
                WORKFLOW: 'manualReq,testImpl,impl',
                REQ_FILE:
                    '.lumpcode/lumps/backlog/backlogItems/todo/umbrella/tickets/t1/requirements.md',
            },
            options: {
                priority: 1,
                dependsOnContexts: ['umbrella-other'],
            },
        });
        expect(contexts.find((ctx) => ctx.name === 'umbrella')).toMatchObject({
            variables: {
                BACKLOG_STAGE: 'completion',
            },
            options: {
                priority: 2,
                dependsOnContexts: ['umbrella-t1'],
            },
        });

        await rm(projectRoot, { recursive: true, force: true });
    });

    it('inherits parent dependsOn on ticket contexts', async () => {
        const projectRoot = await mkdtemp(path.join(tmpdir(), 'feature-backlog-inherit-'));
        const lumpPath = path.join(projectRoot, '.lumpcode', 'lumps', 'backlog');
        await mkdir(lumpPath, { recursive: true });
        const configPath = path.join(lumpPath, 'config.ts');
        await writeFile(configPath, 'export default {};\n');
        await writeTodoDesc(
            lumpPath,
            'auth',
            'name: auth\ntask: Auth\npriority: 1\ndependsOn:\n  - persistence\n',
        );
        await writeTodoDesc(
            lumpPath,
            'persistence',
            'name: persistence\ntask: Persistence\npriority: 1\ndependsOn: []\n',
        );
        await writeTodoDesc(
            lumpPath,
            'auth/tickets/sessions',
            'name: sessions\ntask: Sessions\npriority: 1\n',
        );
        await writeTodoDesc(
            lumpPath,
            'auth/tickets/login',
            'name: login\ntask: Login\npriority: 2\ndependsOn:\n  - sessions\n',
        );
        await writeFeatureArtifact(lumpPath, 'auth/tickets/sessions', {
            requirements: true,
            testPlan: true,
        });
        await writeFeatureArtifact(lumpPath, 'auth/tickets/login', {
            requirements: true,
            testPlan: true,
        });

        const config = featureBacklogSteps({
            configUrl: pathToFileURL(configPath),
            implValidateCommand: 'npm test',
        });
        const listContexts = asGetContextListFn(config.getContextListFn);

        mockedGetContextStatus.mockResolvedValue('toDo');
        const contexts = await listContexts({
            codeBasePaths: [],
            lumpVariables: {},
            discoveryBranch: 'feature/auth',
        });

        expect(contexts.find((ctx) => ctx.name === 'auth-sessions_testImpl')?.options?.dependsOnContexts)
            .toEqual(['persistence']);
        expect(
            [...(contexts.find((ctx) => ctx.name === 'auth-login_testImpl')?.options?.dependsOnContexts ?? [])].sort(),
        ).toEqual(['auth-sessions', 'persistence']);

        mockedGetContextStatus.mockReset();
        await rm(projectRoot, { recursive: true, force: true });
    });

    it('emits parent completion after all tickets have completed', async () => {
        const projectRoot = await mkdtemp(path.join(tmpdir(), 'feature-backlog-parent-done-'));
        const lumpPath = path.join(projectRoot, '.lumpcode', 'lumps', 'backlog');
        const configPath = path.join(lumpPath, 'config.ts');
        await writeTodoDesc(
            lumpPath,
            'umbrella',
            'name: umbrella\ntask: Parent\npriority: 1\nmanual: true\n',
        );
        await writeFeatureArtifact(lumpPath, 'umbrella', { requirements: true });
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
        await writeFile(configPath, 'export default {};\n');

        const config = featureBacklogSteps({
            configUrl: pathToFileURL(configPath),
            implValidateCommand: 'npm test',
        });

        const contexts = await asGetContextListFn(config.getContextListFn)({
            codeBasePaths: [],
            lumpVariables: {},
            discoveryBranch: 'feature/umbrella',
        });

        expect(contexts).toHaveLength(1);
        expect(contexts[0]).toMatchObject({
            name: 'umbrella',
            variables: {
                TASK_NAME: 'umbrella',
                BACKLOG_STAGE: 'completion',
                BACKLOG_ITEM_DIR: '.lumpcode/lumps/backlog/backlogItems/todo/umbrella',
            },
            options: {
                priority: 1,
                dependsOnContexts: ['umbrella-t1'],
            },
        });

        await rm(projectRoot, { recursive: true, force: true });
    });
});

describe('featureBacklogSteps promptFns', () => {
    it('uses an override promptFn for the matching stage', async () => {
        const projectRoot = await mkdtemp(path.join(tmpdir(), 'feature-backlog-prompts-'));
        const lumpPath = path.join(projectRoot, '.lumpcode', 'lumps', 'backlog');
        const configPath = path.join(lumpPath, 'config.ts');
        await writeTodoDesc(
            lumpPath,
            'alpha',
            'name: alpha\ntask: Alpha\npriority: 1\nworkflow:\n  - req\n  - testImpl\n',
        );
        await writeFeatureArtifact(lumpPath, 'alpha', { requirements: true });
        await writeFile(configPath, 'export default {};\n');
        mockedGetContextStatus.mockResolvedValue('toDo');

        const config = featureBacklogSteps({
            configUrl: pathToFileURL(configPath),
            implValidateCommand: 'npm test',
            promptFns: {
                testImpl: () => 'CUSTOM TEST IMPL',
            },
        });

        const contexts = await asGetContextListFn(config.getContextListFn)({
            codeBasePaths: [],
            lumpVariables: {},
            discoveryBranch: 'feature/alpha',
        });
        expect(contexts[0]?.variables.BACKLOG_STAGE).toBe('testImpl');

        const stepList = normalizeSteps({
            prompt: undefined,
            jsSteps: config.steps,
        });
        const resolvedSteps = normalizeSteps({
            prompt: undefined,
            jsSteps: await asDynamicStep(stepList[0])({
                context: contexts[0]!,
                lumpVariables: {},
                stepIndex: 0,
                contextRunState: {},
            }),
        });
        const first = resolvedSteps[0];
        if (
            !first ||
            typeof first === 'function' ||
            typeof first === 'string' ||
            typeof first.promptFn !== 'function'
        ) {
            throw new Error('Expected a step with promptFn');
        }
        expect(
            await first.promptFn({
                context: contexts[0]!,
                lumpVariables: {},
                stepIndex: 0,
                contextRunState: {},
            }),
        ).toBe('CUSTOM TEST IMPL');

        await rm(projectRoot, { recursive: true, force: true });
    });
});
