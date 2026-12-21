import { describe, expect, it } from 'vitest';

import type { Logger } from '@lumpcode/core';

import type { AgentCommandModule } from '../../types/AgentCommandModule';
import type { SessionRecord } from '../sessionRegistry';
import { deleteSessionData } from './main';

function record(overrides: Partial<SessionRecord> = {}): SessionRecord {
    return {
        sessionId: 's-1',
        lump: 'lump',
        context: 'ctx',
        name: 'writer',
        command: 'alpha',
        loadable: true,
        cwd: '/workspace/a',
        baseBranch: 'main',
        discoveryBranch: 'main',
        lifespan: 'ephemeral',
        owner: { pid: 1, startId: 'x' },
        lastUsedAt: '2026-12-20T10:00:00.000Z',
        ...overrides,
    };
}

function capturingLogger(warnings: string[]): Logger {
    const logger: Logger = {
        error: () => {},
        warn: (message: string) => { warnings.push(message); },
        info: () => {},
        verbose: () => {},
        child: () => logger,
    };
    return logger;
}

const command = (() => null) as AgentCommandModule['command'];

describe('deleteSessionData', () => {
    it('calls deleteSession with the sessionId and the recorded cwd', async () => {
        const calls: unknown[] = [];
        const warnings: string[] = [];
        const mod: AgentCommandModule = { command, deleteSession: async (input) => { calls.push(input); } };

        const result = await deleteSessionData({
            records: [record(), record({ sessionId: 's-2', cwd: '/workspace/b' })],
            loadCommandModule: async () => mod,
            logger: capturingLogger(warnings),
        });

        expect(calls).toEqual([
            { sessionId: 's-1', workspacePath: '/workspace/a' },
            { sessionId: 's-2', workspacePath: '/workspace/b' },
        ]);
        expect(result.deleted.map((r) => r.sessionId)).toEqual(['s-1', 's-2']);
        expect(warnings).toEqual([]);
    });

    it('warns once per record on a missing module, a missing export and a throw, and never throws', async () => {
        const warnings: string[] = [];
        const modules: Record<string, AgentCommandModule | undefined> = {
            none: undefined,
            bare: { command },
            failing: { command, deleteSession: async () => { throw new Error('disk busy'); } },
        };

        const result = await deleteSessionData({
            records: [
                record({ sessionId: 'a', command: 'none' }),
                record({ sessionId: 'b', command: 'bare', name: undefined }),
                record({ sessionId: 'c', command: 'failing' }),
                record({ sessionId: 'd', command: 'loaderThrows' }),
            ],
            loadCommandModule: async (r) => {
                if (r.command === 'loaderThrows') throw new Error('cannot import');
                return modules[r.command];
            },
            logger: capturingLogger(warnings),
        });

        expect(result.deleted).toEqual([]);
        expect(result.leftData.map((r) => r.sessionId)).toEqual(['a', 'b', 'c', 'd']);
        expect(warnings).toHaveLength(4);
        expect(warnings[0]).toBe('Session lump / ctx / writer (none a): agent data left (its command module cannot be loaded).');
        expect(warnings[1]).toContain('lump / ctx / anonymous (bare b): agent data left (its command module has no deleteSession)');
        expect(warnings[2]).toContain('agent data left (disk busy)');
        expect(warnings[3]).toContain('agent data left (cannot import)');
    });
});
