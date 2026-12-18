import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { CodeBasePath } from '../../types';
import { execAsync } from '../execAsync';
import { sourceContexts } from './main';

async function git(cwd: string, cmd: string) {
    return execAsync(`git ${cmd}`, { cwd });
}

const filePaths = (files: CodeBasePath[]) => files.filter((file) => !file.isDir).map((file) => file.path);

// contexts: unskip in the impl stage.
describe.skip('sourceContexts', () => {
    let projectRoot: string;
    let outsideGit: string;

    beforeEach(async () => {
        projectRoot = await mkdtemp(join(tmpdir(), 'source-contexts-'));
        outsideGit = await mkdtemp(join(tmpdir(), 'source-contexts-nogit-'));
        await git(projectRoot, 'init -b main');
        await git(projectRoot, 'config user.email "test@test.com"');
        await git(projectRoot, 'config user.name "Test"');
        await writeFile(join(projectRoot, 'a.ts'), 'a');
        await writeFile(join(projectRoot, 'b.ts'), 'b');
        await git(projectRoot, 'add .');
        await git(projectRoot, 'commit -m "init"');
    });

    afterEach(async () => {
        await rm(projectRoot, { recursive: true, force: true });
        await rm(outsideGit, { recursive: true, force: true });
    });

    const base = () => ({
        projectRoot,
        discoveryBranch: 'main',
        lumpVariables: {},
        trigger: 'run' as const,
    });

    it('returns a literal list, validated', async () => {
        const result = await sourceContexts({
            ...base(),
            contexts: [{ name: 'a', variables: { FILE: 'a.ts', meta: { size: 1 } } }],
        });

        expect(result).toEqual({ success: true, data: [{ name: 'a', variables: { FILE: 'a.ts', meta: { size: 1 } } }] });
    });

    it('fails a literal list with validateContexts’ message', async () => {
        const result = await sourceContexts({ ...base(), contexts: [{ name: 'bad name', variables: {} }] });

        expect(result.success).toBe(false);
        if (result.success) return;
        expect(result.data).toContain('Invalid context name(s): bad name');
    });

    it('awaits a sync or async function', async () => {
        const sync = await sourceContexts({ ...base(), contexts: () => [{ name: 'sync', variables: {} }] });
        const asynchronous = await sourceContexts({ ...base(), contexts: async () => [{ name: 'async', variables: {} }] });

        expect(sync).toEqual({ success: true, data: [{ name: 'sync', variables: {} }] });
        expect(asynchronous).toEqual({ success: true, data: [{ name: 'async', variables: {} }] });
    });

    it('fails when the function returns something that is not a list', async () => {
        const result = await sourceContexts({ ...base(), contexts: async () => ({ name: 'a', variables: {} }) });

        expect(result).toEqual({ success: false, data: 'contexts must return a list of contexts (got object).' });
    });

    it('passes projectRoot, discoveryBranch, lumpVariables and trigger to the function', async () => {
        const seen: unknown[] = [];

        await sourceContexts({
            projectRoot,
            discoveryBranch: 'lump/feature/base',
            lumpVariables: { testCommand: 'npm test', retries: 2 },
            trigger: 'cron',
            contexts: (input: Record<string, unknown>) => {
                const { files, ...rest } = input;
                expect(typeof files).toBe('function');
                seen.push(rest);
                return [];
            },
        });

        expect(seen).toEqual([
            {
                projectRoot,
                discoveryBranch: 'lump/feature/base',
                lumpVariables: { testCommand: 'npm test', retries: 2 },
                trigger: 'cron',
            },
        ]);
    });

    it('does not walk the repo when the function never calls files()', async () => {
        const result = await sourceContexts({
            ...base(),
            projectRoot: outsideGit,
            contexts: async () => [{ name: 'no-walk', variables: {} }],
        });

        expect(result).toEqual({ success: true, data: [{ name: 'no-walk', variables: {} }] });
    });

    it('rejects with the scan error when files() runs outside a git repo', async () => {
        await expect(
            sourceContexts({
                ...base(),
                projectRoot: outsideGit,
                contexts: async ({ files }: { files: () => Promise<CodeBasePath[]> }) => {
                    await files();
                    return [];
                },
            }),
        ).rejects.toThrow(/^Failed to get code base paths: /);
    });

    it('lists the repo files and scans once for two files() calls in one evaluation', async () => {
        let first: string[] = [];
        let second: string[] = [];

        const result = await sourceContexts({
            ...base(),
            contexts: async ({ files }: { files: () => Promise<CodeBasePath[]> }) => {
                first = filePaths(await files());
                await writeFile(join(projectRoot, 'c.ts'), 'c');
                second = filePaths(await files());
                return first.map((path) => ({ name: path.replace('.ts', ''), variables: { FILE: path } }));
            },
        });

        expect(first).toEqual(['a.ts', 'b.ts']);
        expect(second).toEqual(first);
        expect(result.success).toBe(true);
        if (!result.success) return;
        expect(result.data.map((context) => context.name)).toEqual(['a', 'b']);
    });

    it('scans again in a new evaluation', async () => {
        const listed: string[][] = [];
        const contexts = async ({ files }: { files: () => Promise<CodeBasePath[]> }) => {
            listed.push(filePaths(await files()));
            return [];
        };

        await sourceContexts({ ...base(), contexts });
        await writeFile(join(projectRoot, 'c.ts'), 'c');
        await sourceContexts({ ...base(), contexts });

        expect(listed).toEqual([['a.ts', 'b.ts'], ['a.ts', 'b.ts', 'c.ts']]);
    });

    it('propagates an author throw', async () => {
        await expect(
            sourceContexts({
                ...base(),
                contexts: async () => {
                    throw new Error('list.json is missing');
                },
            }),
        ).rejects.toThrow('list.json is missing');
    });
});
