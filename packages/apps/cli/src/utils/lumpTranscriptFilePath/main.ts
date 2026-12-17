import { appendFileSync, mkdirSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { failure, nodeErrnoCode, success, type Failure, type Success } from '@lumpcode/core';

import { appendMissingGitignoreLines } from '../appendMissingGitignoreLines';
import { assertValidLumpName, isValidLumpName } from '../isValidLumpName';

export const TRANSCRIPTS_GITIGNORE_LINE = '.lumpcode/**/transcripts/';

/** A transcript is named by its LumpExecution: `transcripts/<discoveryBranch>/<lumpExecutionId>.log`. */
type TranscriptName = { lumpExecutionId: string };

export function lumpTranscriptFilePath(input: {
    projectRoot: string;
    lumpName: string;
    discoveryBranch: string;
} & TranscriptName): Success<string> | Failure<string> {
    const { projectRoot, lumpName, discoveryBranch } = input;
    const segments = discoveryBranch.split('/');
    for (const segment of segments) {
        if (segment.length === 0 || segment === '.' || segment === '..') {
            return failure(`Invalid transcript branch segment in "${discoveryBranch}"`);
        }
    }
    return success(join(
        projectRoot,
        '.lumpcode',
        'lumps',
        lumpName,
        'transcripts',
        ...segments,
        `${input.lumpExecutionId}.log`,
    ));
}

export async function prepareLumpTranscriptFile(input: {
    projectRoot: string;
    lumpName: string;
    discoveryBranch: string;
} & TranscriptName): Promise<Success<{ filePath: string; write: (text: string) => void }> | Failure<string>> {
    const { projectRoot } = input;
    const pathResult = lumpTranscriptFilePath(input);
    if (!pathResult.success) return pathResult;

    const gitignoreResult = await appendMissingGitignoreLines({
        projectRoot,
        lines: [TRANSCRIPTS_GITIGNORE_LINE],
    });
    if (!gitignoreResult.success) return gitignoreResult;

    const filePath = pathResult.data;
    let opened = false;
    return success({
        filePath,
        write: (text: string) => {
            if (!text) return;
            if (!opened) {
                mkdirSync(dirname(filePath), { recursive: true });
                opened = true;
            }
            appendFileSync(filePath, text);
        },
    });
}

export type LumpTranscriptFile = {
    lumpName: string;
    discoveryBranch: string;
    lumpExecutionId: string;
    filePath: string;
    /** Last write (ms): orders transcripts whose LumpExecution left the queue. */
    modifiedAtMs: number;
};

function lumpsDir(projectRoot: string): string {
    return join(projectRoot, '.lumpcode', 'lumps');
}

function transcriptsDir(projectRoot: string, lumpName: string): string {
    return join(lumpsDir(projectRoot), lumpName, 'transcripts');
}

async function listLumpDirectoryNames(projectRoot: string): Promise<string[]> {
    let entries;
    try {
        entries = await readdir(lumpsDir(projectRoot), { withFileTypes: true });
    } catch (error: unknown) {
        if (nodeErrnoCode(error) === 'ENOENT') return [];
        throw error;
    }
    return entries
        .filter((ent) => ent.isDirectory() && isValidLumpName(ent.name))
        .map((ent) => ent.name);
}

async function walkLogFiles(dir: string, relativePrefix: string): Promise<Array<Omit<LumpTranscriptFile, 'lumpName'>>> {
    let entries;
    try {
        entries = await readdir(dir, { withFileTypes: true });
    } catch (error: unknown) {
        if (nodeErrnoCode(error) === 'ENOENT') return [];
        throw error;
    }
    const rows: Array<Omit<LumpTranscriptFile, 'lumpName'>> = [];
    for (const ent of entries) {
        const fullPath = join(dir, ent.name);
        if (ent.isDirectory()) {
            rows.push(...await walkLogFiles(fullPath, relativePrefix ? `${relativePrefix}/${ent.name}` : ent.name));
            continue;
        }
        if (!ent.isFile() || !ent.name.endsWith('.log')) continue;
        const modifiedAtMs = (await stat(fullPath).catch(() => undefined))?.mtimeMs ?? 0;
        rows.push({ discoveryBranch: relativePrefix, lumpExecutionId: ent.name.slice(0, -'.log'.length), filePath: fullPath, modifiedAtMs });
    }
    return rows;
}

/** Every transcript on disk (of one lump when given), newest first. */
export async function listLumpTranscriptFiles(input: {
    projectRoot: string;
    lumpName?: string;
}): Promise<Success<LumpTranscriptFile[]> | Failure<string>> {
    const { projectRoot, lumpName } = input;
    if (lumpName !== undefined) {
        const valid = assertValidLumpName(lumpName);
        if (!valid.ok) return failure(valid.message);
    }
    try {
        const lumpNames = lumpName !== undefined ? [lumpName] : await listLumpDirectoryNames(projectRoot);
        const files: LumpTranscriptFile[] = [];
        for (const name of lumpNames) {
            for (const row of await walkLogFiles(transcriptsDir(projectRoot, name), '')) files.push({ lumpName: name, ...row });
        }
        files.sort((a, b) => b.modifiedAtMs - a.modifiedAtMs || (a.lumpExecutionId < b.lumpExecutionId ? -1 : 1));
        return success(files);
    } catch (error: unknown) {
        return failure(`Cannot read transcripts: ${String(error)}`);
    }
}

/**
 * The transcript of one LumpExecution (`<lumpExecutionId>.log` under any discovery branch of the
 * lump, or of every lump when the lump is unknown); `undefined` when none was written.
 */
export async function resolveLumpTranscriptFile(input: {
    projectRoot: string;
    lumpExecutionId: string;
    lumpName?: string;
}): Promise<Success<LumpTranscriptFile | undefined> | Failure<string>> {
    const listed = await listLumpTranscriptFiles({ projectRoot: input.projectRoot, ...(input.lumpName !== undefined ? { lumpName: input.lumpName } : {}) });
    if (!listed.success) return listed;
    return success(listed.data.find((file) => file.lumpExecutionId === input.lumpExecutionId));
}
