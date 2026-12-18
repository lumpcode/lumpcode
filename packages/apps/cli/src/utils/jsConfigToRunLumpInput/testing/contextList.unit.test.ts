import { describe, it, expect, vi } from 'vitest';

import type { LumpJsConfig } from '../../../types';
import * as validateModule from '../../validateLumpJsConfigFields/main';
import { removedFieldsMessage, REMOVED_IN_0_12, validateLumpJsConfigFields } from '../../validateLumpJsConfigFields/main';
import {
    assertFailure,
    assertSuccess,
    DEFAULT_TEST_LOCAL_CONFIG,
    makeGitProject,
    resolveJsConf,
    sourcedContexts,
} from './testHelpers';

/** A config whose only sourcing field is `contexts`. */
function withContexts(contexts: unknown): Partial<LumpJsConfig> {
    return { contexts } as Partial<LumpJsConfig>;
}

/** The load path: the field check (getJsConfigFromLumpName), then jsConfigToRunLumpInput. */
async function loadAndResolve(config: Record<string, unknown>) {
    const checked = validateLumpJsConfigFields({
        config: config as LumpJsConfig,
        lumpName: 'my-lump',
        localConfigFolderPath: DEFAULT_TEST_LOCAL_CONFIG,
    });
    if (!checked.success) return checked;
    return resolveJsConf(checked.data);
}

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

});

// contexts-migrate: unskip in the impl stage. The old sourcing fields are removed: the load fails
// at the removed-field check, naming the field and contexts; with no contexts, CONTEXTS_REQUIRED.
describe.skip('jsConfigToRunLumpInput old sourcing fields removed', () => {
    const { CONTEXTS_REQUIRED } = validateModule as unknown as { CONTEXTS_REQUIRED: string };
    const workflow = async () => ({ message: 'done' });
    const list = [{ name: 'a', variables: { FILE: 'a.ts' } }];

    it('fails with CONTEXTS_REQUIRED when contexts is missing', async () => {
        assertFailure(await resolveJsConf({ contexts: undefined } as Partial<LumpJsConfig>), CONTEXTS_REQUIRED);
        assertFailure(await loadAndResolve({ workflow }), CONTEXTS_REQUIRED);
    });

    for (const [field, value] of [
        ['getContextListFn', () => list],
        ['contextMatchFn', () => ({ contextName: 'a', filePathVariableName: 'FILE' })],
        ['contextListJson', { FILE: 'src/{NAME}.ts' }],
        ['contextListJson', './contextList.json'],
        ['contextOptionsFn', () => ({ priority: 1 })],
    ] as const) {
        it(`fails ${field} (${typeof value}) at the removed-field check, naming it and contexts`, async () => {
            const entry = REMOVED_IN_0_12.find((candidate) => candidate.field === field);
            expect(entry?.replacement).toMatch(/contexts|fromPathTemplate/);
            for (const config of [{ workflow, [field]: value }, { workflow, contexts: list, [field]: value }]) {
                assertFailure(await loadAndResolve(config), removedFieldsMessage([entry!]));
            }
        });
    }
});

describe('jsConfigToRunLumpInput trigger', () => {
    it('sets the RunLumpInput trigger (default run) so runLump forwards it', async () => {
        expect(assertSuccess(await resolveJsConf({})).trigger).toBe('run');
        expect(assertSuccess(await resolveJsConf({}, { trigger: 'cron' })).trigger).toBe('cron');
    });
});
