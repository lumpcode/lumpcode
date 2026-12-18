import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { sourceContexts, type CodeBasePath } from '@lumpcode/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { initLocalGitRepo } from '../initLocalGitRepo';
import { matchFiles } from './main';

const slug = (file: string) => path.basename(file, path.extname(file));

// contexts: unskip in the impl stage.
describe.skip('matchFiles', () => {
    let projectRoot: string;

    beforeEach(() => {
        projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'match-files-'));
        initLocalGitRepo({ cwd: projectRoot });
        for (const file of ['src/a.ts', 'src/b.ts', 'src/c.md', 'test/a.ts']) {
            fs.mkdirSync(path.join(projectRoot, path.dirname(file)), { recursive: true });
            fs.writeFileSync(path.join(projectRoot, file), '');
        }
    });

    afterEach(() => {
        fs.rmSync(projectRoot, { recursive: true, force: true });
    });

    function source(contexts: unknown, lumpVariables: Record<string, unknown> = {}) {
        return sourceContexts({ contexts, projectRoot, discoveryBranch: 'dev', lumpVariables, trigger: 'cron' });
    }

    it('turns matching files into contexts and skips null and undefined', async () => {
        const result = await source(
            matchFiles(({ path: file, isDir }) => {
                if (isDir) return undefined;
                if (!file.startsWith('src/')) return null;
                return file.endsWith('.ts') ? { name: slug(file), variables: { FILE: file } } : undefined;
            }),
        );

        expect(result).toEqual({
            success: true,
            data: [
                { name: 'a', variables: { FILE: 'src/a.ts' } },
                { name: 'b', variables: { FILE: 'src/b.ts' } },
            ],
        });
    });

    it('merges variables and options for one name, the later match wins, the first match fixes the order', async () => {
        const result = await source(
            matchFiles(({ path: file, isDir }) => {
                if (isDir || !file.endsWith('.ts')) return undefined;
                if (file === 'src/a.ts') return { name: 'a', variables: { SOURCE: file, KIND: 'source' }, options: { priority: 2 } };
                if (file === 'src/b.ts') return { name: 'b', variables: { SOURCE: file } };
                return {
                    name: 'a',
                    variables: { TEST: file, KIND: 'test' },
                    options: { dependsOnContexts: ['b'] },
                };
            }),
        );

        expect(result).toEqual({
            success: true,
            data: [
                {
                    name: 'a',
                    variables: { SOURCE: 'src/a.ts', TEST: 'test/a.ts', KIND: 'test' },
                    options: { priority: 2, dependsOnContexts: ['b'] },
                },
                { name: 'b', variables: { SOURCE: 'src/b.ts' } },
            ],
        });
    });

    it('gives match the ContextsInput, and walks files() in order', async () => {
        const seen: CodeBasePath[] = [];
        const inputs: Array<{ lumpVariables: unknown; discoveryBranch: string; trigger: string; projectRoot: string }> = [];
        let allFiles: CodeBasePath[] = [];

        const result = await source(
            matchFiles(async (file, input) => {
                seen.push(file);
                inputs.push(input);
                allFiles = await input.files();
                return undefined;
            }),
            { ext: '.ts' },
        );

        expect(result).toEqual({ success: true, data: [] });
        expect(seen).toEqual(allFiles);
        expect(seen.map((file) => file.path)).toEqual(expect.arrayContaining(['src/a.ts', 'src/b.ts', 'src/c.md', 'test/a.ts']));
        expect(inputs[0]).toMatchObject({
            projectRoot,
            discoveryBranch: 'dev',
            lumpVariables: { ext: '.ts' },
            trigger: 'cron',
        });
    });

    it('awaits an async match and reads lumpVariables from the input', async () => {
        const result = await source(
            matchFiles(async ({ path: file, isDir }, { lumpVariables }) => {
                await new Promise((resolve) => setTimeout(resolve, 1));
                const ext = (lumpVariables as { ext: string }).ext;
                return !isDir && file.endsWith(ext) ? { name: slug(file), variables: { FILE: file } } : null;
            }),
            { ext: '.md' },
        );

        expect(result).toEqual({ success: true, data: [{ name: 'c', variables: { FILE: 'src/c.md' } }] });
    });
});
