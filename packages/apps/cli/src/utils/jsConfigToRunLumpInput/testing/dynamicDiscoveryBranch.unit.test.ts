import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { describe, it, expect, vi, beforeEach, onTestFinished } from 'vitest';

import { getCodeBasePaths, type Context } from '@lumpcode/core';

import type { LumpJsConfig } from '../../../types';
import { fromPathTemplate } from '../../fromPathTemplate';
import { initLocalGitRepo } from '../../initLocalGitRepo';
import { matchFiles } from '../../matchFiles';
import {
    assertFailure,
    assertSuccess,
    resolveJsConf,
    sourcedContexts,
    stubContexts,
    type RunLumpInputWithContexts,
} from './testHelpers';

// Post-impl: jsConfigToRunLumpInput gains optional effectiveDiscoveryBranch (concrete discovery bind).
describe('jsConfigToRunLumpInput dynamic-discovery-branch author bind + baseBranch (B*)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    const DISCOVERY = 'feature/a';

    async function makeProjectRoot(files: Record<string, string> = {}): Promise<string> {
        const projectRoot = await mkdtemp(path.join(tmpdir(), 'lump-base-branch-'));
        onTestFinished(() => rm(projectRoot, { recursive: true, force: true }));
        for (const [rel, contents] of Object.entries(files)) {
            const abs = path.join(projectRoot, rel);
            await mkdir(path.dirname(abs), { recursive: true });
            await writeFile(abs, contents);
        }
        // getCodeBasePaths lists files with git.
        initLocalGitRepo({ cwd: projectRoot });
        return projectRoot;
    }

    function projectResolveOpts(projectRoot: string) {
        return {
            effectiveDiscoveryBranch: DISCOVERY,
            localConfigFolderPath: path.join(projectRoot, '.lumpcode'),
        };
    }

    type BaseBranchFnInput = {
        effectiveDiscoveryBranch: string;
        contexts: Context[];
    };

    type BaseBranchFn = (input: BaseBranchFnInput) => string | Promise<string>;

    it('B1: omit baseBranch uses concrete effectiveDiscoveryBranch as RunLumpInput.baseBranch', async () => {
        const data = assertSuccess(
            await resolveJsConf(
                { contexts: stubContexts },
                { effectiveDiscoveryBranch: DISCOVERY, projectBaseBranch: 'main' },
            ),
        );
        expect(data.baseBranch).toBe(DISCOVERY);
    });

    it('B2: string baseBranch exact passes through to core input', async () => {
        const data = assertSuccess(
            await resolveJsConf(
                { baseBranch: 'exec/line', contexts: stubContexts },
                { effectiveDiscoveryBranch: DISCOVERY },
            ),
        );
        expect(data.baseBranch).toBe('exec/line');
    });

    it('B3: pattern string baseBranch fails at resolve', async () => {
        assertFailure(
            await resolveJsConf(
                { baseBranch: 'feature/*', contexts: stubContexts },
                { effectiveDiscoveryBranch: DISCOVERY },
            ),
            'baseBranch must be a concrete branch name, not a pattern (got "feature/*")',
        );
    });

    it('B3b: BaseBranchFn returning a pattern fails at resolve and names the value', async () => {
        const projectRoot = await makeProjectRoot();
        const baseBranchFn: BaseBranchFn = () => 'exec/*';
        assertFailure(
            await resolveJsConf(
                {
                    baseBranch: baseBranchFn as LumpJsConfig['baseBranch'],
                    contexts: stubContexts,
                },
                projectResolveOpts(projectRoot),
            ),
            'baseBranch function must return a non-empty concrete branch name, not a pattern (got "exec/*")',
        );
    });

    it('B4: BaseBranchFn sees pre-status raw contexts and returned string becomes baseBranch', async () => {
        const projectRoot = await makeProjectRoot();
        const recordedArgs: BaseBranchFnInput[] = [];
        const rawContexts: Context[] = [{ name: 'ctx-a', variables: { FILE: 'a.ts' } }];
        const authorContexts = vi.fn(() => rawContexts);
        const baseBranchFn: BaseBranchFn = (input) => {
            recordedArgs.push(input);
            return rawContexts[0] ? `exec/${rawContexts[0].name}` : input.effectiveDiscoveryBranch;
        };

        const data = assertSuccess(
            await resolveJsConf(
                {
                    contexts: authorContexts,
                    baseBranch: baseBranchFn as LumpJsConfig['baseBranch'],
                },
                projectResolveOpts(projectRoot),
            ),
        );

        expect(recordedArgs).toHaveLength(1);
        expect(recordedArgs[0]).toEqual({
            effectiveDiscoveryBranch: DISCOVERY,
            contexts: rawContexts,
        });
        expect(data.baseBranch).toBe('exec/ctx-a');
    });

    it('B5: BaseBranchFn still called when author returns empty contexts', async () => {
        const projectRoot = await makeProjectRoot();
        const recordedArgs: BaseBranchFnInput[] = [];
        const authorContexts = vi.fn(() => [] as Context[]);
        const baseBranchFn: BaseBranchFn = (input) => {
            recordedArgs.push(input);
            return input.effectiveDiscoveryBranch;
        };

        const data = assertSuccess(
            await resolveJsConf(
                {
                    contexts: authorContexts,
                    baseBranch: baseBranchFn as LumpJsConfig['baseBranch'],
                },
                projectResolveOpts(projectRoot),
            ),
        );

        expect(recordedArgs).toHaveLength(1);
        expect(recordedArgs[0]).toEqual({
            effectiveDiscoveryBranch: DISCOVERY,
            contexts: [],
        });
        expect(data.baseBranch).toBe(DISCOVERY);
    });

    // contexts: unskip in the impl stage. B6 to B10 read RunLumpInput.contexts through sourceContexts.
    it('B6: author contexts function invoked once after bind, however often the contexts are sourced', async () => {
        const projectRoot = await makeProjectRoot();
        let authorCalls = 0;
        const authorContexts = vi.fn(({ discoveryBranch }: { discoveryBranch: string }) => {
            authorCalls += 1;
            expect(discoveryBranch).toBe(DISCOVERY);
            return [{ name: 'ctx-a', variables: { FILE: 'a.ts' } }];
        });

        const data = assertSuccess(
            await resolveJsConf({ contexts: authorContexts }, { effectiveDiscoveryBranch: DISCOVERY }),
        );

        await sourcedContexts(data, { projectRoot });
        await sourcedContexts(data, { projectRoot });
        expect(authorCalls).toBe(1);
    });

    it('B8: matchFiles receives discoveryBranch through ContextsInput', async () => {
        const projectRoot = await makeProjectRoot({ 'src/Button.ts': 'export {}\n' });
        const receivedDiscoveryBranches: string[] = [];
        const contexts = matchFiles((codeBasePath, { discoveryBranch }) => {
            receivedDiscoveryBranches.push(discoveryBranch);
            if (!codeBasePath.path.endsWith('.ts')) return null;
            return { name: 'Button', variables: { FILE: codeBasePath.path } };
        });

        const data = assertSuccess(
            await resolveJsConf({ contexts }, { effectiveDiscoveryBranch: DISCOVERY }),
        );

        await expect(sourcedContexts(data, { projectRoot })).resolves.toEqual([
            { name: 'Button', variables: { FILE: 'src/Button.ts' } },
        ]);
        // One match invocation per files() entry: the src directory and src/Button.ts.
        expect(receivedDiscoveryBranches).toEqual([DISCOVERY, DISCOVERY]);
    });

    it('B9: function baseBranch sees path-template contexts from the project scan', async () => {
        const projectRoot = await makeProjectRoot({ 'src/index.ts': 'export {}\n' });
        const seen: Context[][] = [];
        const indexContext: Context = { name: 'index', variables: { FILE: 'src/index.ts' } };
        const baseBranchFn: BaseBranchFn = ({ contexts }) => {
            seen.push(contexts);
            return contexts.some((ctx) => ctx.name === 'index') ? 'dev' : 'main';
        };

        const data = assertSuccess(
            await resolveJsConf(
                {
                    contexts: fromPathTemplate({ FILE: 'src/{NAME}.ts' }),
                    baseBranch: baseBranchFn as LumpJsConfig['baseBranch'],
                },
                projectResolveOpts(projectRoot),
            ),
        );

        expect(data.baseBranch).toBe('dev');
        expect(seen).toEqual([[indexContext]]);
    });

    it('B9b: the contexts a function baseBranch saw are the ones sourced later, without a second author call', async () => {
        const projectRoot = await makeProjectRoot({ 'src/index.ts': 'export {}\n' });
        const contexts = vi.fn(async ({ files }: { files: () => Promise<Array<{ path: string; isDir: boolean }>> }) =>
            (await files())
                .filter((file) => !file.isDir)
                .map((file) => ({ name: path.basename(file.path, '.ts'), variables: { FILE: file.path } })));
        const baseBranchFn: BaseBranchFn = ({ contexts: seen }) => (seen.length > 0 ? 'dev' : 'main');

        const data = assertSuccess(
            await resolveJsConf(
                {
                    contexts,
                    baseBranch: baseBranchFn as LumpJsConfig['baseBranch'],
                } as Partial<LumpJsConfig>,
                projectResolveOpts(projectRoot),
            ),
        );

        expect(data.baseBranch).toBe('dev');
        await expect(sourcedContexts(data, { projectRoot })).resolves.toEqual([
            { name: 'index', variables: { FILE: 'src/index.ts' } },
        ]);
        expect(contexts).toHaveBeenCalledOnce();
    });

    it('B10: string baseBranch does not scan and does not pin an empty context list', async () => {
        const missingRoot = path.join(tmpdir(), `lump-no-scan-${process.pid}-${Date.now()}`);
        const data = assertSuccess(
            await resolveJsConf(
                {
                    baseBranch: 'release',
                    contexts: fromPathTemplate({ FILE: 'src/{NAME}.ts' }),
                },
                {
                    effectiveDiscoveryBranch: DISCOVERY,
                    localConfigFolderPath: path.join(missingRoot, '.lumpcode'),
                },
            ),
        );

        expect(data.baseBranch).toBe('release');
        const projectRoot = await makeProjectRoot({ 'src/index.ts': 'export {}\n' });
        await expect(sourcedContexts(data, { projectRoot })).resolves.toEqual([
            { name: 'index', variables: { FILE: 'src/index.ts' } },
        ]);
    });

    it('B12: the concrete discovery branch reaches a contexts function', async () => {
        const projectRoot = await makeProjectRoot();
        const seen: string[] = [];
        const data = assertSuccess(
            await resolveJsConf(
                {
                    contexts: ({ discoveryBranch }: { discoveryBranch: string }) => {
                        seen.push(discoveryBranch);
                        return [];
                    },
                } as Partial<LumpJsConfig>,
                { effectiveDiscoveryBranch: DISCOVERY },
            ),
        );

        expect((data as RunLumpInputWithContexts).discoveryBranch).toBe(DISCOVERY);
        await sourcedContexts(data, { projectRoot });
        expect(seen).toEqual([DISCOVERY]);
    });

    it('B13: function baseBranch with a contexts function that skips files() resolves with no scan', async () => {
        const missingRoot = path.join(tmpdir(), `lump-no-files-${process.pid}-${Date.now()}`);
        const baseBranchFn: BaseBranchFn = ({ contexts }) => `exec/${contexts[0]!.name}`;
        const data = assertSuccess(
            await resolveJsConf(
                {
                    contexts: async () => [{ name: 'only', variables: {} }],
                    baseBranch: baseBranchFn as LumpJsConfig['baseBranch'],
                } as Partial<LumpJsConfig>,
                {
                    effectiveDiscoveryBranch: DISCOVERY,
                    localConfigFolderPath: path.join(missingRoot, '.lumpcode'),
                },
            ),
        );
        expect(data.baseBranch).toBe('exec/only');
    });

    it('B11: function baseBranch fails resolve when the project scan fails', async () => {
        const missingRoot = path.join(tmpdir(), `lump-missing-scan-${process.pid}-${Date.now()}`);
        const scan = await getCodeBasePaths({ cwd: missingRoot });
        expect(scan.success).toBe(false);
        if (scan.success) throw new Error('unreachable');

        const baseBranchFn: BaseBranchFn = () => 'dev';
        const result = await resolveJsConf(
            {
                baseBranch: baseBranchFn as LumpJsConfig['baseBranch'],
                contexts: async ({ files }) => {
                    await files();
                    return stubContexts;
                },
            },
            {
                effectiveDiscoveryBranch: DISCOVERY,
                localConfigFolderPath: path.join(missingRoot, '.lumpcode'),
            },
        );
        // The contexts function calls files(): the scan failure names its reason.
        expect(result.success).toBe(false);
        if (result.success) throw new Error('unreachable');
        expect(result.data).toContain(scan.data.message);
    });
});
