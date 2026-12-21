import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createSpyLogger, createWorkerCommandTestProject } from '../../testing';
import { removeTempTestDirs } from '../../utils';
import { readOwnStartId } from '../../utils/processStartId';
import { openSessionRegistry, type SessionRecord } from '../../utils/sessionRegistry';
import { command, type ListedSession } from './main';

const NOW = new Date('2026-12-21T12:00:00.000Z');
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000).toISOString();

describe('session-list command', () => {
    let projectRoot: string;
    let globalConfigFolderPath: string;
    let localConfigFolderPath: string;
    let liveOwner: SessionRecord['owner'];
    const projectName = 'session-list-project';
    /** This process with another start id: its pid was reused, so the owner is dead. */
    const deadOwner = { pid: process.pid, startId: 'not-this-process' };

    beforeEach(async () => {
        ({ projectRoot, globalConfigFolderPath, localConfigFolderPath } = await createWorkerCommandTestProject({ prefix: 'lump-session-list-', projectName }));
        liveOwner = { pid: process.pid, startId: await readOwnStartId() };
    });

    afterEach(async () => {
        await removeTempTestDirs({ projectRoot, globalConfigFolderPath });
    });

    function record(overrides: Partial<SessionRecord> & Pick<SessionRecord, 'sessionId'>): SessionRecord {
        return {
            lump: 'alpha', context: 'a.ts', command: 'claude-code', loadable: true, cwd: '/workspace/a', baseBranch: 'main', discoveryBranch: 'main',
            lifespan: 'ephemeral', owner: liveOwner, lastUsedAt: daysAgo(0), ...overrides,
        };
    }

    async function put(...records: SessionRecord[]) {
        const registry = openSessionRegistry({ globalConfigFolderPath, projectName, logger: createSpyLogger() });
        for (const r of records) await registry.put(r);
    }

    async function list(options: Record<string, unknown> = {}) {
        const result = await command.handlerMaker({ projectRoot, localConfigFolderPath, globalConfigFolderPath, now: () => NOW })({ options, arguments: {} });
        if (!result.success) throw new Error(result.data.messages.join('\n'));
        return result.data as { messages: string[]; data: ListedSession[] };
    }

    it('an empty registry prints "No sessions." and an empty array', async () => {
        const result = await list({ json: true });
        expect(result.messages).toEqual(['No sessions.']);
        expect(result.data).toEqual([]);
    });

    it('prints the table sorted by lump, context and name: anonymous name, both lifespans, live and dead owners', async () => {
        await put(
            record({ sessionId: 'sess-b', lump: 'beta', context: 'x.ts', name: 'writer', lifespan: 'context', maxIdleDays: 7, owner: deadOwner, lastUsedAt: daysAgo(3.5) }),
            record({ sessionId: 'sess-a2', name: 'reviewer', lifespan: 'context' }),
            record({ sessionId: 'sess-a1' }),
        );
        const { messages } = await list();
        expect(messages[0]).toMatch(/^LUMP\s+CONTEXT\s+NAME\s+COMMAND\s+SESSION ID\s+LIFESPAN\s+OWNER\s+LAST USE\s+IDLE$/);
        const rows = messages.slice(1).map((line) => line.split(/\s{2,}/));
        expect(rows.map((row) => row[4])).toEqual(['sess-a1', 'sess-a2', 'sess-b']);
        expect(rows[0]!.slice(0, 7)).toEqual(['alpha', 'a.ts', '—', 'claude-code', 'sess-a1', 'ephemeral', 'live']);
        expect(rows[1]!.slice(2, 7)).toEqual(['reviewer', 'claude-code', 'sess-a2', 'context 30d', 'live']);
        expect(rows[2]!.slice(5)).toEqual(['context 7d', 'dead', expect.stringMatching(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/), '3']);
        // Columns line up: every row starts its SESSION ID where the header does.
        const at = messages[0]!.indexOf('SESSION ID');
        for (const line of messages.slice(1)) expect(line.slice(at)).toMatch(/^sess-/);
    });

    it('--lump and --context keep the matching sessions', async () => {
        await put(
            record({ sessionId: 's1' }),
            record({ sessionId: 's2', context: 'b.ts' }),
            record({ sessionId: 's3', lump: 'beta' }),
        );
        expect((await list({ lump: 'alpha' })).data.map((s) => s.sessionId)).toEqual(['s1', 's2']);
        expect((await list({ lump: 'alpha', context: 'b.ts' })).data.map((s) => s.sessionId)).toEqual(['s2']);
        expect((await list({ context: 'a.ts' })).data.map((s) => s.sessionId)).toEqual(['s1', 's3']);
        expect((await list({ lump: 'gamma' })).messages).toEqual(['No sessions.']);
    });

    it('--json gives every record field, cwd included, plus ownerLive and idleDays', async () => {
        const kept = record({ sessionId: 's1', name: 'writer', lifespan: 'context', maxIdleDays: 10, owner: deadOwner, lastUsedAt: daysAgo(2) });
        await put(kept);
        const { data } = await list({ json: true });
        expect(data).toEqual([{ ...kept, ownerLive: false, idleDays: 2 }]);
    });
});
