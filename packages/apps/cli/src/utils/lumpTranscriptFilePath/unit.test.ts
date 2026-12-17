import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { createTempTestDirs, removeTempTestDirs } from '../createTempTestDirs';
import {
    listLumpTranscriptFiles,
    lumpTranscriptFilePath,
    prepareLumpTranscriptFile,
    resolveLumpTranscriptFile,
    TRANSCRIPTS_GITIGNORE_LINE,
} from './main';

describe('lumpTranscriptFilePath', () => {
    it('names the log by its LumpExecution id under the discovery branch segments', () => {
        const result = lumpTranscriptFilePath({
            projectRoot: '/tmp/project',
            lumpName: 'myLump',
            discoveryBranch: 'feature/foo',
            lumpExecutionId: 'le-abc123',
        });
        expect(result.success).toBe(true);
        if (!result.success) return;
        expect(result.data).toBe(path.join('/tmp/project', '.lumpcode', 'lumps', 'myLump', 'transcripts', 'feature', 'foo', 'le-abc123.log'));
    });

    it.each(['.', '..', 'feature//foo', 'feature/', '/feature'])('rejects branch %j', (discoveryBranch) => {
        const result = lumpTranscriptFilePath({ projectRoot: '/tmp/project', lumpName: 'myLump', discoveryBranch, lumpExecutionId: 'le-abc123' });
        expect(result.success).toBe(false);
    });
});

describe('prepareLumpTranscriptFile', () => {
    let projectRoot: string;

    afterEach(async () => {
        if (projectRoot) await removeTempTestDirs({ projectRoot });
    });

    it('creates the transcript on the first write and gitignores it once', async () => {
        ({ projectRoot } = await createTempTestDirs({ prefix: 'lump-transcript-', remote: false, global: false, mkdirLocalConfig: false }));
        const input = { projectRoot, lumpName: 'myLump', discoveryBranch: 'feature/foo', lumpExecutionId: 'le-abc123' };

        const prepared = await prepareLumpTranscriptFile(input);
        expect(prepared.success).toBe(true);
        if (!prepared.success) return;
        await expect(fs.access(prepared.data.filePath)).rejects.toThrow();
        prepared.data.write('');
        await expect(fs.access(prepared.data.filePath)).rejects.toThrow();
        prepared.data.write('--- myLump ctx 0 echo\n');
        expect(await fs.readFile(prepared.data.filePath, 'utf-8')).toBe('--- myLump ctx 0 echo\n');
        expect(path.basename(prepared.data.filePath)).toBe('le-abc123.log');

        expect(await fs.readFile(path.join(projectRoot, '.gitignore'), 'utf-8')).toContain(TRANSCRIPTS_GITIGNORE_LINE);
        expect((await prepareLumpTranscriptFile(input)).success).toBe(true);
        const gitignoreAgain = await fs.readFile(path.join(projectRoot, '.gitignore'), 'utf-8');
        expect(gitignoreAgain.match(/\.lumpcode\/\*\*\/transcripts\//g)).toHaveLength(1);
    });
});

describe('listLumpTranscriptFiles and resolveLumpTranscriptFile', () => {
    let projectRoot: string;

    afterEach(async () => {
        if (projectRoot) await removeTempTestDirs({ projectRoot });
    });

    async function writeLog(lumpName: string, discoveryBranch: string, lumpExecutionId: string, ageMs = 0) {
        const filePath = path.join(projectRoot, '.lumpcode', 'lumps', lumpName, 'transcripts', ...discoveryBranch.split('/'), `${lumpExecutionId}.log`);
        await fs.mkdir(path.dirname(filePath), { recursive: true });
        await fs.writeFile(filePath, '--- header\n', 'utf-8');
        const at = new Date(Date.now() - ageMs);
        await fs.utimes(filePath, at, at);
        return filePath;
    }

    async function setup() {
        ({ projectRoot } = await createTempTestDirs({ prefix: 'lump-transcript-list-', remote: false, global: false, mkdirLocalConfig: true }));
    }

    it('lists transcripts by LumpExecution id with their nested discovery branch, newest first', async () => {
        await setup();
        const old = await writeLog('myLump', 'feature/foo', 'le-old000000000000', 60_000);
        const recent = await writeLog('myLump', 'main', 'le-new000000000000');
        await writeLog('other', 'main', 'le-other0000000000');

        const result = await listLumpTranscriptFiles({ projectRoot, lumpName: 'myLump' });

        expect(result.success).toBe(true);
        if (!result.success) return;
        expect(result.data.map(({ modifiedAtMs: _, ...file }) => file)).toEqual([
            { lumpName: 'myLump', discoveryBranch: 'main', lumpExecutionId: 'le-new000000000000', filePath: recent },
            { lumpName: 'myLump', discoveryBranch: 'feature/foo', lumpExecutionId: 'le-old000000000000', filePath: old },
        ]);
        const all = await listLumpTranscriptFiles({ projectRoot });
        if (!all.success) return;
        expect(all.data.map((file) => file.lumpExecutionId).sort()).toEqual(['le-new000000000000', 'le-old000000000000', 'le-other0000000000']);
    });

    it('resolves a LumpExecution id on any discovery branch, of any lump when the lump is not given', async () => {
        await setup();
        const filePath = await writeLog('myLump', 'feature/foo', 'le-target000000000');

        const found = await resolveLumpTranscriptFile({ projectRoot, lumpExecutionId: 'le-target000000000' });
        expect(found.success && found.data?.filePath).toBe(filePath);
        const missing = await resolveLumpTranscriptFile({ projectRoot, lumpExecutionId: 'le-none0000000000', lumpName: 'myLump' });
        expect(missing).toEqual({ success: true, data: undefined });
    });

    it('rejects an invalid lump name', async () => {
        await setup();
        const result = await listLumpTranscriptFiles({ projectRoot, lumpName: '../escape' });
        expect(result.success).toBe(false);
    });
});
