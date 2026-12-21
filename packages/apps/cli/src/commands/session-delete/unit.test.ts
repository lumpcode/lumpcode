import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { Command, CommanderError } from 'commander';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createSpyLogger, createWorkerCommandTestProject } from '../../testing';
import { removeTempTestDirs } from '../../utils';
import { addCommand } from '../../utils/addCommand';
import { openSessionRegistry, type SessionRecord } from '../../utils/sessionRegistry';
import { command } from './main';

describe('session-delete command', () => {
    let projectRoot: string;
    let globalConfigFolderPath: string;
    let localConfigFolderPath: string;
    let deletedFile: string;
    const projectName = 'session-delete-project';

    beforeEach(async () => {
        ({ projectRoot, globalConfigFolderPath, localConfigFolderPath } = await createWorkerCommandTestProject({ prefix: 'lump-session-delete-', projectName }));
        deletedFile = path.join(globalConfigFolderPath, 'deleted.jsonl');
        // A global command module whose deleteSession appends what it was given to `deletedFile`.
        await fs.mkdir(path.join(globalConfigFolderPath, 'commands'), { recursive: true });
        await fs.writeFile(path.join(globalConfigFolderPath, 'commands', 'fake-agent.js'), [
            `import { appendFileSync } from 'node:fs';`,
            `export const command = async () => ({ executable: process.execPath, args: ['-e', ''] });`,
            `export const deleteSession = async ({ sessionId, workspacePath }) => {`,
            `    appendFileSync(${JSON.stringify(deletedFile)}, JSON.stringify({ sessionId, workspacePath }) + '\\n');`,
            `};`,
            '',
        ].join('\n'));
        const registry = openSessionRegistry({ globalConfigFolderPath, projectName, logger: createSpyLogger() });
        for (const r of [
            record({ sessionId: 's1', context: 'a.ts', name: 'writer' }),
            record({ sessionId: 's2', context: 'a.ts' }),
            record({ sessionId: 's3', context: 'b.ts', name: 'writer' }),
            record({ sessionId: 's4', lump: 'beta', context: 'a.ts', name: 'writer' }),
        ]) await registry.put(r);
    });

    afterEach(async () => {
        await removeTempTestDirs({ projectRoot, globalConfigFolderPath });
    });

    function record(overrides: Partial<SessionRecord> & Pick<SessionRecord, 'sessionId' | 'context'>): SessionRecord {
        return {
            lump: 'alpha', command: 'fake-agent', loadable: true, cwd: `/workspace/${overrides.sessionId}`, baseBranch: 'main', discoveryBranch: 'main',
            lifespan: 'ephemeral', owner: { pid: process.pid, startId: 'x' }, lastUsedAt: '2026-12-20T10:00:00.000Z', ...overrides,
        };
    }

    async function remove(options: Record<string, unknown>) {
        const result = await command.handlerMaker({ projectRoot, localConfigFolderPath, globalConfigFolderPath })({ options: options as never, arguments: {} });
        if (!result.success) throw new Error(result.data.messages.join('\n'));
        return result.data;
    }
    const remainingIds = async () => (await openSessionRegistry({ globalConfigFolderPath, projectName, logger: createSpyLogger() }).list()).map((r) => r.sessionId).sort();
    const deletions = async () => (await fs.readFile(deletedFile, 'utf8').catch(() => '')).split('\n').filter(Boolean).map((line) => JSON.parse(line));

    it('--lump deletes every session of the lump, record and data, and prints them', async () => {
        const result = await remove({ lump: 'alpha' });
        expect(result.messages).toEqual([
            'Deleted 3 session(s):',
            'alpha / a.ts / writer (fake-agent s1)',
            'alpha / a.ts / anonymous (fake-agent s2)',
            'alpha / b.ts / writer (fake-agent s3)',
        ]);
        expect(await remainingIds()).toEqual(['s4']);
        expect(await deletions()).toEqual([
            { sessionId: 's1', workspacePath: '/workspace/s1' },
            { sessionId: 's2', workspacePath: '/workspace/s2' },
            { sessionId: 's3', workspacePath: '/workspace/s3' },
        ]);
    });

    it('--lump and --context narrow to the context; --name to the full key', async () => {
        expect((await remove({ lump: 'alpha', context: 'a.ts' })).messages[0]).toBe('Deleted 2 session(s):');
        expect(await remainingIds()).toEqual(['s3', 's4']);
        const byKey = await remove({ lump: 'beta', context: 'a.ts', name: 'writer' });
        expect(byKey.messages).toEqual(['Deleted 1 session(s):', 'beta / a.ts / writer (fake-agent s4)']);
        expect(await remainingIds()).toEqual(['s3']);
        expect((await deletions()).map((d) => d.sessionId)).toEqual(['s1', 's2', 's4']);
    });

    it('no match prints "No session matches." and succeeds, deleting nothing', async () => {
        const result = await remove({ lump: 'alpha', context: 'a.ts', name: 'reviewer' });
        expect(result.messages).toEqual(['No session matches.']);
        expect(await remainingIds()).toEqual(['s1', 's2', 's3', 's4']);
        expect(await deletions()).toEqual([]);
    });

    it('a missing --lump is Commander\'s required-option error, exit 1', async () => {
        const program = new Command().exitOverride().configureOutput({ writeErr: () => undefined, writeOut: () => undefined });
        await addCommand(command.inputSchema, command.handlerMaker({ projectRoot, localConfigFolderPath, globalConfigFolderPath }), command.name, command.description)(program);
        const error = await program.parseAsync(['node', 'lumpcode', 'session-delete', '--context', 'a.ts']).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(CommanderError);
        expect((error as CommanderError).code).toBe('commander.missingMandatoryOptionValue');
        expect((error as CommanderError).exitCode).toBe(1);
        expect(await remainingIds()).toEqual(['s1', 's2', 's3', 's4']);
    });
});
