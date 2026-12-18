import { describe, it, expect, vi, beforeEach } from 'vitest';

import type { ContextMatchFn, LumpJsConfig } from '../../../types';
import {
    assertFailure,
    assertSuccess,
    makeGitProject,
    resolveJsConf,
    resolveWithFixtures,
    sourcedContexts,
    stubGetContextListFn,
} from './testHelpers';

/** A config whose only sourcing field is `contexts` (makeConfig defaults to getContextListFn). */
function withContexts(contexts: unknown): Partial<LumpJsConfig> {
    return { getContextListFn: undefined, contexts } as Partial<LumpJsConfig>;
}

const COMPONENT_FILES = {
    'src/components/button/index.ts': 'export {};\n',
    'src/components/form/index.ts': 'export {};\n',
};

const COMPONENT_CONTEXTS = [
    {
        name: 'button',
        variables: { FOLDER: 'src/components/button/', INDEX: 'src/components/button/index.ts' },
    },
    {
        name: 'form',
        variables: { FOLDER: 'src/components/form/', INDEX: 'src/components/form/index.ts' },
    },
];

// contexts: unskip in the impl stage.
describe('jsConfigToRunLumpInput contexts field', () => {
    it('sources a literal list', async () => {
        const projectRoot = await makeGitProject();
        const list = [
            { name: 'a', variables: { FILE: 'a.ts', meta: { depth: 2, tags: ['x'] } } },
            { name: 'b', variables: {}, options: { priority: 1, dependsOnContexts: ['a'] } },
        ];
        const data = assertSuccess(await resolveJsConf(withContexts(list)));
        expect(await sourcedContexts(data, { projectRoot })).toEqual(list);
    });

    it('sources a sync and an async function', async () => {
        const projectRoot = await makeGitProject();
        const list = [{ name: 'a', variables: { FILE: 'a.ts' } }];
        for (const contexts of [() => list, async () => list]) {
            const data = assertSuccess(await resolveJsConf(withContexts(contexts)));
            expect(await sourcedContexts(data, { projectRoot })).toEqual(list);
        }
    });

    it('calls the author function once per RunLumpInput (memo), again for a new one', async () => {
        const projectRoot = await makeGitProject();
        const contexts = vi.fn(async () => [{ name: 'a', variables: {} }]);

        const first = assertSuccess(await resolveJsConf(withContexts(contexts)));
        await sourcedContexts(first, { projectRoot });
        await sourcedContexts(first, { projectRoot });
        expect(contexts).toHaveBeenCalledTimes(1);

        const second = assertSuccess(await resolveJsConf(withContexts(contexts)));
        await sourcedContexts(second, { projectRoot });
        expect(contexts).toHaveBeenCalledTimes(2);
    });

    it('does not keep a throw in the memo: the next sourcing of the same RunLumpInput calls the function again', async () => {
        const projectRoot = await makeGitProject();
        const contexts = vi.fn()
            .mockRejectedValueOnce(new Error('flaky'))
            .mockResolvedValue([{ name: 'a', variables: {} }]);

        const data = assertSuccess(await resolveJsConf(withContexts(contexts)));
        await expect(sourcedContexts(data, { projectRoot })).rejects.toThrow('flaky');
        expect(await sourcedContexts(data, { projectRoot })).toEqual([{ name: 'a', variables: {} }]);
        expect(await sourcedContexts(data, { projectRoot })).toEqual([{ name: 'a', variables: {} }]);
        expect(contexts).toHaveBeenCalledTimes(2);
    });

    it('sets RunLumpInput.discoveryBranch, and the discovery branch, trigger and lumpVariables reach the function', async () => {
        const projectRoot = await makeGitProject({ 'a.ts': 'export {};\n' });
        const seen: unknown[] = [];
        const data = assertSuccess(await resolveJsConf(
            {
                ...withContexts(async (input: { discoveryBranch: string; trigger: string; lumpVariables: unknown; projectRoot: string; files: () => Promise<Array<{ path: string }>> }) => {
                    seen.push({
                        discoveryBranch: input.discoveryBranch,
                        trigger: input.trigger,
                        lumpVariables: input.lumpVariables,
                        projectRoot: input.projectRoot,
                        files: (await input.files()).map((file) => file.path),
                    });
                    return [];
                }),
                lumpVariables: { lang: 'ts' },
            },
            { effectiveDiscoveryBranch: 'dev', trigger: 'cron' },
        ));
        expect((data as { discoveryBranch?: string }).discoveryBranch).toBe('dev');
        await sourcedContexts(data, { projectRoot, trigger: 'cron' });
        expect(seen).toEqual([{
            discoveryBranch: 'dev',
            trigger: 'cron',
            lumpVariables: { lang: 'ts' },
            projectRoot,
            files: ['a.ts'],
        }]);
    });

    it('fails when no sourcing field is set, naming contexts first', async () => {
        assertFailure(
            await resolveJsConf({ getContextListFn: undefined, contextMatchFn: undefined, contextListJson: undefined }),
            'Either contexts, getContextListFn, contextMatchFn or contextListJson must be provided.',
        );
    });
});

// contexts: unskip in the impl stage. The old fields become a contexts function (resolveLegacyContexts)
// and source the same contexts as before, through sourceContexts on a real tree.
describe('jsConfigToRunLumpInput old sourcing fields through contexts', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('sources a getContextListFn', async () => {
        const projectRoot = await makeGitProject();
        const data = assertSuccess(await resolveJsConf({ getContextListFn: stubGetContextListFn }));
        expect(await sourcedContexts(data, { projectRoot })).toEqual([{ name: 'ctx1', variables: { FILE: 'a.ts' } }]);
    });

    it('gives getContextListFn the files() list as codeBasePaths', async () => {
        const projectRoot = await makeGitProject({ 'src/a.ts': 'export {};\n' });
        const getContextListFn = vi.fn(() => []);
        const data = assertSuccess(await resolveJsConf({ getContextListFn }));
        await sourcedContexts(data, { projectRoot });
        expect(getContextListFn.mock.calls[0]![0]).toMatchObject({
            codeBasePaths: [{ isDir: true, path: 'src' }, { isDir: false, path: 'src/a.ts' }],
        });
    });

    it('sources an inline contextListJson template', async () => {
        const projectRoot = await makeGitProject(COMPONENT_FILES);
        const data = assertSuccess(await resolveJsConf({
            getContextListFn: undefined,
            contextMatchFn: undefined,
            contextListJson: {
                FOLDER: 'src/components/{COMPONENT_NAME}/',
                INDEX: 'src/components/{COMPONENT_NAME}/index.ts',
            },
        }));
        expect(await sourcedContexts(data, { projectRoot })).toEqual(COMPONENT_CONTEXTS);
    });

    it('sources a static inline contextListJson', async () => {
        const projectRoot = await makeGitProject();
        const list = [{
            name: 'README',
            variables: { FILE: 'README.md' },
            options: { priority: 0, dependsOnContexts: ['other'] },
        }];
        const data = assertSuccess(await resolveJsConf({
            getContextListFn: undefined,
            contextMatchFn: undefined,
            contextListJson: list,
        }));
        expect(await sourcedContexts(data, { projectRoot })).toEqual(list);
    });

    it('ignores contextOptionsFn when contextListJson is a ContextList', async () => {
        const projectRoot = await makeGitProject();
        const list = [{ name: 'README', variables: { FILE: 'README.md' } }];
        const data = assertSuccess(await resolveJsConf({
            getContextListFn: undefined,
            contextMatchFn: undefined,
            contextListJson: list,
            contextOptionsFn: () => ({ priority: 9 }),
        }));
        expect(await sourcedContexts(data, { projectRoot })).toEqual(list);
    });

    it('applies contextOptionsFn to a template', async () => {
        const projectRoot = await makeGitProject(COMPONENT_FILES);
        const data = assertSuccess(await resolveJsConf({
            getContextListFn: undefined,
            contextMatchFn: undefined,
            contextListJson: { INDEX: 'src/components/{COMPONENT_NAME}/index.ts' },
            contextOptionsFn: (context) => (context.name === 'form' ? { priority: 2, dependsOnContexts: ['button'] } : null),
        }));
        expect(await sourcedContexts(data, { projectRoot })).toEqual([
            { name: 'button', variables: { INDEX: 'src/components/button/index.ts' } },
            {
                name: 'form',
                variables: { INDEX: 'src/components/form/index.ts' },
                options: { priority: 2, dependsOnContexts: ['button'] },
            },
        ]);
    });

    it('sources nothing from an empty ContextList or an empty template object', async () => {
        const projectRoot = await makeGitProject({ 'README.md': '# hi\n' });
        for (const contextListJson of [[], {}] as const) {
            const data = assertSuccess(await resolveJsConf({
                getContextListFn: undefined,
                contextMatchFn: undefined,
                contextListJson,
            }));
            expect(await sourcedContexts(data, { projectRoot })).toEqual([]);
        }
    });

    it('sources a ContextList JSON file', async () => {
        const projectRoot = await makeGitProject();
        const data = assertSuccess(await resolveWithFixtures({
            getContextListFn: undefined,
            contextMatchFn: undefined,
            contextListJson: './staticContextList.json',
        }));
        expect(await sourcedContexts(data, { projectRoot })).toEqual([
            { name: 'README', variables: { FILE: 'README.md' }, options: { priority: 1 } },
        ]);
    });

    it('sources a contextListJson template file', async () => {
        const projectRoot = await makeGitProject(COMPONENT_FILES);
        const data = assertSuccess(await resolveWithFixtures({
            getContextListFn: undefined,
            contextMatchFn: undefined,
            contextListJson: './contextList.json',
        }));
        expect(await sourcedContexts(data, { projectRoot })).toEqual(COMPONENT_CONTEXTS);
    });

    it('maps contextMatchFn matches to contexts, one call per file, codeBasePaths the files() list', async () => {
        const projectRoot = await makeGitProject({
            'src/Button.ts': 'export {};\n',
            'src/readme.md': '# hi\n',
            'src/Input.ts': 'export {};\n',
        });
        const received: Array<{ path: string; codeBasePaths: unknown }> = [];
        const contextMatchFn: ContextMatchFn = ({ codeBasePath, codeBasePaths, lumpVariables }) => {
            received.push({ path: codeBasePath.path, codeBasePaths });
            if (!codeBasePath.path.endsWith('.ts')) return null;
            return {
                contextName: codeBasePath.path.replace(/^src\//, '').replace(/\.ts$/, ''),
                filePathVariableName: 'FILE',
                moreContextVariables: { EXTRA: (lumpVariables as { lang?: string }).lang ?? 'ts' },
                contextOptions: { priority: 1 },
            };
        };
        const data = assertSuccess(await resolveJsConf({
            getContextListFn: undefined,
            contextMatchFn,
            lumpVariables: { lang: 'typescript' },
        }));
        const contexts = await sourcedContexts(data, { projectRoot });

        expect(received.map((entry) => entry.path)).toEqual(['src', 'src/Button.ts', 'src/Input.ts', 'src/readme.md']);
        expect(new Set(received.map((entry) => entry.codeBasePaths)).size).toBe(1);
        expect(contexts).toEqual([
            { name: 'Button', variables: { FILE: 'src/Button.ts', EXTRA: 'typescript' }, options: { priority: 1 } },
            { name: 'Input', variables: { FILE: 'src/Input.ts', EXTRA: 'typescript' }, options: { priority: 1 } },
        ]);
    });

    it('merges contextMatchFn matches that share a contextName into one context', async () => {
        const projectRoot = await makeGitProject({ 'src/Button.ts': 'export {};\n', 'src/Input.ts': 'export {};\n' });
        const contextMatchFn: ContextMatchFn = ({ codeBasePath }) => {
            if (!codeBasePath.path.endsWith('.ts')) return null;
            return {
                contextName: 'components',
                filePathVariableName: codeBasePath.path.includes('Button') ? 'BUTTON' : 'INPUT',
            };
        };
        const data = assertSuccess(await resolveJsConf({ getContextListFn: undefined, contextMatchFn }));
        expect(await sourcedContexts(data, { projectRoot })).toEqual([
            { name: 'components', variables: { BUTTON: 'src/Button.ts', INPUT: 'src/Input.ts' } },
        ]);
    });

    it('fails sourcing when an old field returns an invalid context name (validateContexts)', async () => {
        const projectRoot = await makeGitProject();
        const data = assertSuccess(await resolveJsConf({
            getContextListFn: () => [{ name: 'bad name', variables: {} }],
        }));
        await expect(sourcedContexts(data, { projectRoot })).rejects.toThrow(/Invalid context name\(s\): bad name/);
    });

    it('passes the trigger and the discovery branch to getContextListFn', async () => {
        const projectRoot = await makeGitProject();
        const seen: unknown[] = [];
        const data = assertSuccess(await resolveJsConf(
            {
                getContextListFn: (input) => {
                    seen.push({ trigger: input.trigger, discoveryBranch: input.discoveryBranch });
                    return [];
                },
            },
            { effectiveDiscoveryBranch: 'dev', trigger: 'cron' },
        ));
        await sourcedContexts(data, { projectRoot, trigger: 'cron' });
        expect(seen).toEqual([{ trigger: 'cron', discoveryBranch: 'dev' }]);
    });

    it('passes the trigger to contextMatchFn', async () => {
        const projectRoot = await makeGitProject({ 'a.ts': 'export {};\n', 'b.ts': 'export {};\n' });
        const triggers: string[] = [];
        const contextMatchFn: ContextMatchFn = ({ codeBasePath, trigger }) => {
            triggers.push(trigger);
            return { contextName: codeBasePath.path.replace('.ts', ''), filePathVariableName: 'FILE' };
        };
        const data = assertSuccess(await resolveJsConf(
            { getContextListFn: undefined, contextMatchFn },
            { trigger: 'cron' },
        ));
        await sourcedContexts(data, { projectRoot, trigger: 'cron' });
        expect(triggers).toEqual(['cron', 'cron']);
    });
});

describe('jsConfigToRunLumpInput contextListJson resolve errors', () => {
    it('should fail resolve when a template value has no placeholder', async () => {
        assertFailure(
            await resolveJsConf({
                getContextListFn: undefined,
                contextMatchFn: undefined,
                contextListJson: { FILE: 'README.md' },
            }),
            'contextListJson template value for "FILE" must contain a {PLACEHOLDER} or $modifier{…} token, or use a ContextList array',
        );
    });

    it('should fail resolve when a ContextList item has extra keys', async () => {
        assertFailure(
            await resolveJsConf({
                getContextListFn: undefined,
                contextMatchFn: undefined,
                contextListJson: [{ name: 'a', variables: { FILE: 'a.ts' }, extra: 1 }] as never,
            }),
            'contextListJson[0] has unknown keys: extra',
        );
    });
});

describe('jsConfigToRunLumpInput trigger', () => {
    it('sets the RunLumpInput trigger (default run) so runLump forwards it', async () => {
        expect(assertSuccess(await resolveJsConf({})).trigger).toBe('run');
        expect(assertSuccess(await resolveJsConf({}, { trigger: 'cron' })).trigger).toBe('cron');
    });
});
