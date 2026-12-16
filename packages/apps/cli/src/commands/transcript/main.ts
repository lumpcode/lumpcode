import { spawn as nodeSpawn } from 'node:child_process';
import * as z from 'zod';

import { failure, success } from '@lumpcode/core';

import { Command, CommandHandlerMaker } from '../../types';
import { baseCommandOptionsSchema } from '../../schemas/baseCommandOptions';
import type { LumpExecutionFile } from '../../types/LumpExecution';
import { commandFailure } from '../../utils/commandFailure';
import {
    completeLogTail,
    followableTailOptionFields,
    getProjectName,
    listLumpTranscriptFiles,
    lumpBranchName,
    openExecutionQueue,
    type LumpTranscriptFile,
} from '../../utils';
import { validateCurrentLumpProjectRoot } from '../../utils/validateCurrentLumpProjectRoot';

const inputSchema = z.object({
    options: baseCommandOptionsSchema.extend({
        execution: z.string().optional().describe('LumpExecution id (or a unique prefix) whose transcript to print'),
        lumpName: z.string().optional().describe('Print the latest LumpExecution of this lump (with --list: only its LumpExecutions)'),
        ...followableTailOptionFields,
        list: z.boolean().optional().describe('List LumpExecutions (id, lump, contexts, branch, result) instead of printing a transcript'),
    }),
    arguments: z.object({}),
});

export type Input = z.infer<typeof inputSchema>;

/** One LumpExecution as `transcript --list` shows it. */
export type TranscriptListRow = {
    lumpExecutionId: string;
    lumpName: string;
    contextNames: string[];
    discoveryBranch: string;
    branch?: string;
    createdAt: string;
    /** `queued`, `running`, or the result status once done; `unknown` once its queue file was trimmed. */
    result: string;
    transcriptFilePath?: string;
};

export type Output = {
    messages: string[];
    data?:
        | { lumpExecutionId: string; lumpName: string; discoveryBranch: string; filePath: string; lines: string[] }
        | { lumpExecutions: TranscriptListRow[] };
};

export interface Injections {
    projectRoot: string;
    localConfigFolderPath: string;
    globalConfigFolderPath: string;
    spawnFn?: typeof nodeSpawn;
}

const NO_TRANSCRIPT = 'writeTranscripts is false for this lump, or the LumpExecution ended before its agent wrote anything';

/**
 * Every LumpExecution known on this machine, oldest first: the execution queue (queued, running,
 * done) and, for ones `logRetention` trimmed from it, the transcript files left on disk.
 */
async function listRows(input: { projectRoot: string; globalConfigFolderPath: string; projectName: string; lumpName?: string }): Promise<TranscriptListRow[] | string> {
    const transcripts = await listLumpTranscriptFiles({ projectRoot: input.projectRoot, ...(input.lumpName !== undefined ? { lumpName: input.lumpName } : {}) });
    if (!transcripts.success) return transcripts.data;
    const byId = new Map<string, LumpTranscriptFile>(transcripts.data.map((file) => [file.lumpExecutionId, file]));
    const queue = openExecutionQueue({ globalConfigFolderPath: input.globalConfigFolderPath, projectName: input.projectName });
    const rows = new Map<string, TranscriptListRow>();
    const add = (item: LumpExecutionFile, result: string) => {
        if (input.lumpName !== undefined && item.lumpName !== input.lumpName) return;
        const file = byId.get(item.id);
        rows.set(item.id, {
            lumpExecutionId: item.id,
            lumpName: item.lumpName,
            contextNames: item.contextNames,
            discoveryBranch: item.discoveryBranch,
            branch: lumpBranchName({ lumpName: item.lumpName, branchSuffix: item.branchSuffix }),
            createdAt: item.createdAt,
            result,
            ...(file ? { transcriptFilePath: file.filePath } : {}),
        });
    };
    for (const { item } of await queue.list('done')) add(item, item.result?.status ?? 'cancelled');
    for (const { item } of await queue.list('running')) add(item, 'running');
    for (const { item } of await queue.list('queued')) add(item, 'queued');
    for (const file of transcripts.data) {
        if (rows.has(file.lumpExecutionId)) continue;
        rows.set(file.lumpExecutionId, {
            lumpExecutionId: file.lumpExecutionId,
            lumpName: file.lumpName,
            contextNames: [],
            discoveryBranch: file.discoveryBranch,
            createdAt: new Date(file.modifiedAtMs).toISOString(),
            result: 'unknown',
            transcriptFilePath: file.filePath,
        });
    }
    return [...rows.values()].sort((a, b) => (a.createdAt === b.createdAt ? (a.lumpExecutionId < b.lumpExecutionId ? -1 : 1) : a.createdAt < b.createdAt ? -1 : 1));
}

function formatRow(row: TranscriptListRow): string {
    const contexts = row.contextNames.length > 0 ? ` (${row.contextNames.join(', ')})` : '';
    const branch = row.branch ? ` -> ${row.branch}` : '';
    return `${row.lumpExecutionId}  ${row.lumpName}${contexts}  ${row.discoveryBranch}${branch}  ${row.result}${row.transcriptFilePath ? '' : '  (no transcript)'}`;
}

const handlerMaker: CommandHandlerMaker<Injections, Input, Output> = (injections) => async (input) => {
    const { projectRoot, localConfigFolderPath, globalConfigFolderPath, spawnFn } = injections;
    const { lumpName, execution, json: jsonOutput } = input.options;
    const list = input.options.list === true;
    const noFollow = input.options.noFollow === true;

    const validationResult = await validateCurrentLumpProjectRoot({ cwd: projectRoot });
    if (!validationResult.success) return commandFailure(validationResult.data);
    const nameResult = await getProjectName({ localConfigFolderPath, projectRoot });
    if (!nameResult.success) return commandFailure(nameResult.data);

    if (list && (execution !== undefined || input.options.lines !== undefined || noFollow)) {
        return failure({ messages: ['--list cannot be combined with --execution, --lines, or --noFollow.'] });
    }
    if (!list && execution === undefined && lumpName === undefined) {
        return failure({ messages: ['Pass --execution <lumpExecutionId> or --lumpName to print a transcript, or --list to list LumpExecutions.'] });
    }
    if (!list && jsonOutput && !noFollow) {
        return failure({ messages: ['--json requires --noFollow when printing a transcript.'] });
    }

    const rows = await listRows({ projectRoot, globalConfigFolderPath, projectName: nameResult.data, ...(lumpName !== undefined ? { lumpName } : {}) });
    if (typeof rows === 'string') return commandFailure(rows);

    if (list) {
        return success({
            messages: rows.length > 0 ? rows.map(formatRow) : [`No LumpExecution${lumpName !== undefined ? ` of "${lumpName}"` : ''} on this machine yet.`],
            data: { lumpExecutions: rows },
        });
    }

    let row: TranscriptListRow | undefined;
    if (execution !== undefined) {
        const matches = rows.filter((candidate) => candidate.lumpExecutionId.startsWith(execution));
        if (matches.length > 1) {
            return failure({ messages: [`"${execution}" matches ${matches.length} LumpExecutions (${matches.map((match) => match.lumpExecutionId).join(', ')}): give more of the id.`] });
        }
        row = matches[0];
        if (!row) return failure({ messages: [`No LumpExecution "${execution}"${lumpName !== undefined ? ` of "${lumpName}"` : ''}. Use --list to see them.`] });
    } else {
        // The latest LumpExecution that started (a queued one has no transcript yet).
        row = rows.filter((candidate) => candidate.result !== 'queued').slice(-1)[0];
        if (!row) return failure({ messages: [`No LumpExecution of "${lumpName}" has run on this machine yet. Use --list to see them.`] });
    }
    if (!row.transcriptFilePath) {
        return failure({ messages: [`No transcript was written for LumpExecution ${row.lumpExecutionId} (${row.lumpName}, ${row.result}): ${NO_TRANSCRIPT}.`] });
    }

    const found = row as TranscriptListRow & { transcriptFilePath: string };
    return completeLogTail({
        filePath: found.transcriptFilePath,
        lines: input.options.lines,
        noFollow,
        spawnFn,
        followedMessage: 'Stopped following the transcript.',
        data: (lines) => ({
            lumpExecutionId: found.lumpExecutionId,
            lumpName: found.lumpName,
            discoveryBranch: found.discoveryBranch,
            filePath: found.transcriptFilePath,
            lines,
        }),
    });
};

export const command = {
    handlerMaker,
    name: 'transcript',
    description:
        'Print or follow the agent transcript of a LumpExecution (follows live by default): --execution <id>, or the latest of --lumpName. Pass --list to list LumpExecutions with their result, --noFollow to print and exit.',
    inputSchema,
} satisfies Command;
