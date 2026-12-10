import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Context } from '@lumpcode/core';

import { setTaskDone } from './main';

const itemsDirRelative = '.lumpcode/lumps/sample/backlogItems';

describe('setTaskDone', () => {
    let workspacePath: string;
    let itemsDir: string;

    beforeEach(async () => {
        workspacePath = await mkdtemp(path.join(tmpdir(), 'set-task-done-'));
        itemsDir = path.join(workspacePath, itemsDirRelative);
        await mkdir(path.join(itemsDir, 'todo'), { recursive: true });
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        await rm(workspacePath, { recursive: true, force: true });
    });

    it('moves the item to completed and stamps completedAt', async () => {
        await writeTodoItem(itemsDir, 'alpha');

        const result = await setTaskDone({
            workspacePath,
            context: context('alpha', {
                BACKLOG_ITEMS_DIR: itemsDirRelative,
                TASK_NAME: 'alpha',
                BACKLOG_ITEM_DIR: path.join(itemsDirRelative, 'todo', 'alpha'),
            }),
        });

        expect(result).toMatchObject({ succeeded: true });
        await expect(access(path.join(itemsDir, 'todo', 'alpha'))).rejects.toThrow();
        const completed = await readFile(path.join(itemsDir, 'completed', 'alpha', 'desc.yml'), 'utf-8');
        expect(completed).toContain('completedAt:');
        expect(completed).toContain('task: Task');
    });

    it('falls back to todo/<TASK_NAME> when BACKLOG_ITEM_DIR is not set', async () => {
        await writeTodoItem(itemsDir, 'alpha');

        await setTaskDone({
            workspacePath,
            context: context('alpha', { BACKLOG_ITEMS_DIR: itemsDirRelative, TASK_NAME: 'alpha' }),
        });

        await expect(access(path.join(itemsDir, 'todo', 'alpha'))).rejects.toThrow();
        expect(
            await readFile(path.join(itemsDir, 'completed', 'alpha', 'desc.yml'), 'utf-8'),
        ).toContain('completedAt:');
    });

    it('reads the items directory from itemsDirVarName', async () => {
        await writeTodoItem(itemsDir, 'alpha');

        await setTaskDone({
            workspacePath,
            itemsDirVarName: 'ITEMS',
            context: context('alpha', { ITEMS: itemsDirRelative, TASK_NAME: 'alpha' }),
        });

        await expect(
            access(path.join(itemsDir, 'completed', 'alpha', 'desc.yml')),
        ).resolves.toBeUndefined();
    });

    it('succeeds without moving anything when the todo item is missing', async () => {
        const result = await setTaskDone({
            workspacePath,
            context: context('missing', { BACKLOG_ITEMS_DIR: itemsDirRelative, TASK_NAME: 'missing' }),
        });

        expect(result.succeeded).toBe(true);
        await expect(access(path.join(itemsDir, 'completed', 'missing'))).rejects.toThrow();
    });

    it('warns and keeps the todo item when the completed destination exists', async () => {
        await writeTodoItem(itemsDir, 'alpha');
        await mkdir(path.join(itemsDir, 'completed', 'alpha'), { recursive: true });
        await writeFile(
            path.join(itemsDir, 'completed', 'alpha', 'desc.yml'),
            'name: alpha\ncompletedAt: existing\n',
        );
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

        const result = await setTaskDone({
            workspacePath,
            context: context('alpha', { BACKLOG_ITEMS_DIR: itemsDirRelative, TASK_NAME: 'alpha' }),
        });

        expect(result.succeeded).toBe(true);
        expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('already exists'));
        await expect(access(path.join(itemsDir, 'todo', 'alpha'))).resolves.toBeUndefined();
        expect(
            await readFile(path.join(itemsDir, 'completed', 'alpha', 'desc.yml'), 'utf-8'),
        ).toBe('name: alpha\ncompletedAt: existing\n');
    });

    it('moves a nested ticket folder named by BACKLOG_ITEM_DIR', async () => {
        await writeTodoItem(itemsDir, path.join('umbrella', 'tickets', 't1'), { name: 't1' });

        await setTaskDone({
            workspacePath,
            context: context('t1', {
                BACKLOG_ITEMS_DIR: itemsDirRelative,
                TASK_NAME: 't1',
                BACKLOG_ITEM_DIR: path.join(itemsDirRelative, 'todo', 'umbrella', 'tickets', 't1'),
            }),
        });

        await expect(
            access(path.join(itemsDir, 'todo', 'umbrella', 'tickets', 't1')),
        ).rejects.toThrow();
        expect(
            await readFile(
                path.join(itemsDir, 'completed', 'umbrella', 'tickets', 't1', 'desc.yml'),
                'utf-8',
            ),
        ).toContain('completedAt:');
    });

    it('merges an umbrella parent into completed when its tickets are already there', async () => {
        await writeTodoItem(itemsDir, 'umbrella', { task: 'Parent feature' });
        await writeFile(path.join(itemsDir, 'todo', 'umbrella', 'requirements.md'), '# Requirements\n');
        await mkdir(path.join(itemsDir, 'todo', 'umbrella', 'tickets'), { recursive: true });
        await writeCompletedTicket(itemsDir);

        await setTaskDone({ workspacePath, context: umbrellaContext() });

        await expect(access(path.join(itemsDir, 'todo', 'umbrella'))).rejects.toThrow();
        expect(
            await readFile(path.join(itemsDir, 'completed', 'umbrella', 'desc.yml'), 'utf-8'),
        ).toContain('completedAt:');
        await expect(
            access(path.join(itemsDir, 'completed', 'umbrella', 'requirements.md')),
        ).resolves.toBeUndefined();
        expect(
            await readFile(
                path.join(itemsDir, 'completed', 'umbrella', 'tickets', 't1', 'desc.yml'),
                'utf-8',
            ),
        ).toBe(T1_DESC);
    });

    it('moves leftover umbrella tickets into the completed parent', async () => {
        const t2Desc = 'name: t2\ntask: Still todo\npriority: 2\n';
        await writeTodoItem(itemsDir, 'umbrella', { task: 'Parent feature' });
        await writeTodoItem(itemsDir, path.join('umbrella', 'tickets', 't2'), {
            name: 't2',
            task: 'Still todo',
            priority: 2,
        });
        await writeCompletedTicket(itemsDir);

        await setTaskDone({ workspacePath, context: umbrellaContext() });

        await expect(access(path.join(itemsDir, 'todo', 'umbrella'))).rejects.toThrow();
        expect(
            await readFile(
                path.join(itemsDir, 'completed', 'umbrella', 'tickets', 't1', 'desc.yml'),
                'utf-8',
            ),
        ).toBe(T1_DESC);
        expect(
            await readFile(
                path.join(itemsDir, 'completed', 'umbrella', 'tickets', 't2', 'desc.yml'),
                'utf-8',
            ),
        ).toBe(t2Desc);
    });

    it('keeps a todo file when the completed parent already has that file', async () => {
        const requirements = '# Requirements\n';
        const notesSrc = path.join(itemsDir, 'todo', 'umbrella', 'notes.md');
        await writeTodoItem(itemsDir, 'umbrella', { task: 'Parent feature' });
        await writeFile(path.join(itemsDir, 'todo', 'umbrella', 'requirements.md'), requirements);
        await writeFile(notesSrc, 'todo notes\n');
        await writeCompletedTicket(itemsDir);
        await writeFile(path.join(itemsDir, 'completed', 'umbrella', 'notes.md'), 'completed notes\n');
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

        await setTaskDone({ workspacePath, context: umbrellaContext() });

        expect(warnSpy).toHaveBeenCalledWith(
            expect.stringContaining(`Cannot move "${notesSrc}": destination already exists`),
        );
        expect(await readFile(notesSrc, 'utf-8')).toBe('todo notes\n');
        expect(
            await readFile(path.join(itemsDir, 'completed', 'umbrella', 'notes.md'), 'utf-8'),
        ).toBe('completed notes\n');
        await expect(access(path.join(itemsDir, 'todo', 'umbrella', 'desc.yml'))).rejects.toThrow();
        await expect(
            access(path.join(itemsDir, 'todo', 'umbrella', 'requirements.md')),
        ).rejects.toThrow();
        expect(
            await readFile(path.join(itemsDir, 'completed', 'umbrella', 'requirements.md'), 'utf-8'),
        ).toBe(requirements);
        expect(
            await readFile(path.join(itemsDir, 'completed', 'umbrella', 'desc.yml'), 'utf-8'),
        ).toContain('completedAt:');
    });

    it('throws when the context has no items directory', async () => {
        await expect(setTaskDone({
            workspacePath,
            context: context('alpha', {}),
        })).rejects.toThrow(
            'setTaskDone: context "alpha" must set BACKLOG_ITEMS_DIR to the backlog items directory',
        );
    });

    it('names the context variables to set when the item is not identified', async () => {
        await expect(setTaskDone({
            workspacePath,
            context: context('alpha', { BACKLOG_ITEMS_DIR: itemsDirRelative }),
        })).rejects.toThrow(
            'setTaskDone: context "alpha" must set either BACKLOG_ITEM_DIR or TASK_NAME to the item to move',
        );
    });

    it('rejects a BACKLOG_ITEM_DIR outside todo/', async () => {
        await expect(setTaskDone({
            workspacePath,
            context: context('alpha', {
                BACKLOG_ITEMS_DIR: itemsDirRelative,
                BACKLOG_ITEM_DIR: path.join(itemsDirRelative, 'completed', 'alpha'),
            }),
        })).rejects.toThrow('BACKLOG_ITEM_DIR must be a folder under');
    });
});

const T1_DESC = 'name: t1\ntask: Done\npriority: 1\ncompletedAt: 2026-01-01T00:00:00.000Z\n';

function context(name: string, variables: Record<string, string>): Context {
    return { name, variables };
}

function umbrellaContext(): Context {
    return context('umbrella', {
        BACKLOG_ITEMS_DIR: itemsDirRelative,
        TASK_NAME: 'umbrella',
        BACKLOG_ITEM_DIR: path.join(itemsDirRelative, 'todo', 'umbrella'),
    });
}

async function writeTodoItem(itemsDir: string, name: string, fields: Record<string, unknown> = {}) {
    const itemDir = path.join(itemsDir, 'todo', name);
    await mkdir(itemDir, { recursive: true });
    const body = { name, task: 'Task', priority: 1, ...fields };
    const lines = Object.entries(body).map(([key, value]) => `${key}: ${value}`);
    await writeFile(path.join(itemDir, 'desc.yml'), `${lines.join('\n')}\n`);
}

async function writeCompletedTicket(itemsDir: string) {
    const ticketDir = path.join(itemsDir, 'completed', 'umbrella', 'tickets', 't1');
    await mkdir(ticketDir, { recursive: true });
    await writeFile(path.join(ticketDir, 'desc.yml'), T1_DESC);
}
