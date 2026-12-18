import { describe, expect, it } from 'vitest';

import { validateContexts } from './main';

function errorOf(contexts: unknown): string {
    const result = validateContexts(contexts);
    if (result.success) throw new Error(`expected a failure, got ${JSON.stringify(result.data)}`);
    return result.data;
}

class Point {
    constructor(public x: number) {}
}

// contexts: unskip in the impl stage.
describe.skip('validateContexts', () => {
    it('returns the list when every context is valid', () => {
        const contexts = [
            { name: 'Context_1', variables: { FILE: 'a.ts' } },
            { name: 'context-2', variables: {}, options: { priority: 2, dependsOnContexts: ['Context_1'] } },
        ];

        const result = validateContexts(contexts);

        expect(result).toEqual({ success: true, data: contexts });
    });

    it('fails when contexts did not return an array', () => {
        expect(errorOf({ name: 'a', variables: {} })).toBe('contexts must return a list of contexts (got object).');
        expect(errorOf(undefined)).toBe('contexts must return a list of contexts (got undefined).');
    });

    it('fails on an item without a string name, naming its index', () => {
        expect(errorOf([{ name: 'a', variables: {} }, { variables: {} }])).toBe(
            'contexts[1] is not a context (needs a name and variables).',
        );
        expect(errorOf(['a'])).toBe('contexts[0] is not a context (needs a name and variables).');
        expect(errorOf([{ name: 3, variables: {} }])).toBe('contexts[0] is not a context (needs a name and variables).');
    });

    it('keeps the invalid-name message', () => {
        expect(
            errorOf([
                { name: 'valid-name', variables: {} },
                { name: 'bad name', variables: {} },
                { name: 'bad@name', variables: {} },
            ]),
        ).toBe(
            'Invalid context name(s): bad name, bad@name. Context names must contain only letters, digits, underscores (_), and hyphens (-).',
        );
    });

    it('keeps the duplicate-name message', () => {
        expect(
            errorOf([
                { name: 'alpha', variables: {} },
                { name: 'beta', variables: {} },
                { name: 'alpha', variables: {} },
            ]),
        ).toBe('Duplicate context name(s): alpha. Context names must be unique.');
    });

    it('fails when variables is not a plain object', () => {
        for (const variables of [undefined, null, ['a'], 'FILE', new Date(0)]) {
            expect(errorOf([{ name: 'ctx', variables }])).toBe('Context "ctx": variables must be a JSON object.');
        }
    });

    it('accepts nested objects, arrays and every JSON scalar', () => {
        const variables = {
            FILE: 'src/a.ts',
            count: 2,
            ratio: -0.5,
            enabled: false,
            missing: null,
            tags: ['a', 1, true, null, { deep: ['x'] }],
            meta: { owner: { team: 'core', size: 3 }, list: [] },
        };

        const result = validateContexts([{ name: 'ctx', variables }]);

        expect(result.success).toBe(true);
        if (!result.success) return;
        expect(result.data[0]!.variables).toEqual(variables);
    });

    it.each([
        ['a Date', { when: new Date(0) }, 'variables.when'],
        ['a function', { run: () => 1 }, 'variables.run'],
        ['NaN', { score: Number.NaN }, 'variables.score'],
        ['Infinity', { score: Number.POSITIVE_INFINITY }, 'variables.score'],
        ['a class instance', { origin: new Point(1) }, 'variables.origin'],
        ['a bigint', { big: BigInt(1) }, 'variables.big'],
        ['a nested Date', { meta: { owner: { since: new Date(0) } } }, 'variables.meta.owner.since'],
    ])('rejects %s, naming the context and the path', (_label, variables, path) => {
        const message = errorOf([{ name: 'ok', variables: {} }, { name: 'ctx', variables }]);

        expect(message.startsWith(`Context "ctx": ${path} is not a JSON value (got `)).toBe(true);
        expect(message.endsWith(').')).toBe(true);
    });

    it('rejects a non-JSON value inside an array, naming the context and the array', () => {
        const message = errorOf([{ name: 'ctx', variables: { list: ['a', new Map()] } }]);

        expect(message).toMatch(/^Context "ctx": variables\.list\S* is not a JSON value \(got .+\)\.$/);
    });

    it('drops a key whose value is undefined, as JSON.stringify does', () => {
        const result = validateContexts([{ name: 'ctx', variables: { FILE: 'a.ts', gone: undefined, meta: { also: undefined, kept: 1 } } }]);

        expect(result.success).toBe(true);
        if (!result.success) return;
        expect(result.data[0]!.variables).toEqual({ FILE: 'a.ts', meta: { kept: 1 } });
        expect(Object.keys(result.data[0]!.variables)).toEqual(['FILE', 'meta']);
    });

    it('rejects options.priority that is not a number', () => {
        expect(errorOf([{ name: 'ctx', variables: {}, options: { priority: '1' } }])).toMatch(
            /^Context "ctx": options\.priority /,
        );
    });

    it('rejects options.dependsOnContexts that is not an array of strings', () => {
        expect(errorOf([{ name: 'ctx', variables: {}, options: { dependsOnContexts: 'other' } }])).toMatch(
            /^Context "ctx": options\.dependsOnContexts /,
        );
        expect(errorOf([{ name: 'ctx', variables: {}, options: { dependsOnContexts: ['other', 2] } }])).toMatch(
            /^Context "ctx": options\.dependsOnContexts /,
        );
    });
});
