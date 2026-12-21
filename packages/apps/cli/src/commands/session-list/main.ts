import * as z from 'zod';

import { success } from '@lumpcode/core';

import { Command, CommandHandlerMaker } from '../../types';
import { baseCommandOptionsSchema } from '../../schemas/baseCommandOptions';
import { commandFailure, createCliLogger, DEFAULT_MAX_IDLE_DAYS, getProjectName, openSessionRegistry, type SessionRecord } from '../../utils';
import { isOwnerProcessLive } from '../../utils/processStartId';
import { validateCurrentLumpProjectRoot } from '../../utils/validateCurrentLumpProjectRoot';

const inputSchema = z.object({
    options: baseCommandOptionsSchema.extend({
        lump: z.string().optional().describe('Keep the sessions of this lump'),
        context: z.string().optional().describe('Keep the sessions of this context'),
    }),
    arguments: z.object({}),
});

export type Input = z.infer<typeof inputSchema>;

export type ListedSession = SessionRecord & { ownerLive: boolean; idleDays: number };

export type Output = {
    messages: string[];
    data?: ListedSession[];
};

export interface Injections {
    projectRoot: string;
    localConfigFolderPath: string;
    globalConfigFolderPath: string;
    /** Tests: the current time. */
    now?: () => Date;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const COLUMNS = ['LUMP', 'CONTEXT', 'NAME', 'COMMAND', 'SESSION ID', 'LIFESPAN', 'OWNER', 'LAST USE', 'IDLE'] as const;

const pad2 = (n: number) => String(n).padStart(2, '0');

/** `YYYY-MM-DD HH:mm` in local time. */
function localMinute(iso: string): string {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function lifespanLabel(record: SessionRecord): string {
    return record.lifespan === 'context' ? `context ${record.maxIdleDays ?? DEFAULT_MAX_IDLE_DAYS}d` : record.lifespan;
}

/** The `session-list` table: a header, then one row per session, columns padded to their widest cell. */
export function formatSessionTable(sessions: ListedSession[]): string[] {
    const rows = sessions.map((s) => [
        s.lump, s.context, s.name ?? '—', s.command, s.sessionId, lifespanLabel(s), s.ownerLive ? 'live' : 'dead', localMinute(s.lastUsedAt), String(s.idleDays),
    ]);
    const table = [[...COLUMNS], ...rows];
    const widths = COLUMNS.map((_, i) => Math.max(...table.map((row) => row[i]!.length)));
    return table.map((row) => row.map((cell, i) => (i === row.length - 1 ? cell : cell.padEnd(widths[i]!))).join('  '));
}

const handlerMaker: CommandHandlerMaker<Injections, Input, Output> = (injections) => async (input) => {
    const { projectRoot, localConfigFolderPath, globalConfigFolderPath } = injections;
    const validationResult = await validateCurrentLumpProjectRoot({ cwd: projectRoot });
    if (!validationResult.success) return commandFailure(validationResult.data);
    const nameResult = await getProjectName({ localConfigFolderPath, projectRoot });
    if (!nameResult.success) return commandFailure(nameResult.data);

    const logger = createCliLogger({ verbose: !!input.options.verbose, json: !!input.options.json });
    const registry = openSessionRegistry({ globalConfigFolderPath, projectName: nameResult.data, logger });
    const records = await registry.list({ lump: input.options.lump, context: input.options.context });
    const now = (injections.now?.() ?? new Date()).getTime();
    const sessions: ListedSession[] = [];
    for (const record of records) {
        const idleDays = Math.max(0, Math.floor((now - Date.parse(record.lastUsedAt)) / DAY_MS));
        sessions.push({ ...record, ownerLive: await isOwnerProcessLive(record.owner), idleDays: Number.isNaN(idleDays) ? 0 : idleDays });
    }
    sessions.sort((a, b) => a.lump.localeCompare(b.lump) || a.context.localeCompare(b.context) || (a.name ?? '').localeCompare(b.name ?? ''));

    return success({ messages: sessions.length === 0 ? ['No sessions.'] : formatSessionTable(sessions), data: sessions });
};

export const command = {
    handlerMaker,
    name: 'session-list',
    description:
        'List the agent sessions this project\'s lumps hold on this machine: lump, context, name, command, session id, lifespan, owner, last use and idle days. Pass --lump or --context to filter; --json adds each session\'s cwd.',
    inputSchema,
} satisfies Command;
