import { describe, expect, it } from 'vitest';

import { GROUP_ID_CHARSET, groupConfigSchema, groupIdFromPath, parseGroupConfigFile } from './main';

function parsed(path: string, text: string) {
    const result = parseGroupConfigFile({ path, text });
    if (!result.success) throw new Error(result.data);
    return result.data;
}

function error(path: string, text: string): string {
    const result = parseGroupConfigFile({ path, text });
    if (result.success) throw new Error(`expected a failure for ${text}`);
    return result.data;
}

describe('parseGroupConfigFile', () => {
    it('parses JSON with the id from the file stem, defaults applied and $schema dropped', () => {
        const group = parsed(
            '.lumpcode/groups/nightly.json',
            JSON.stringify({ $schema: 'https://lumpcode.com/schemas/groupConfig.schema.json', discoveryBranch: 'main', include: ['api-*'], weights: { api: 3 } }),
        );
        expect(group.id).toBe('nightly');
        expect(group.config).toEqual({
            discoveryBranch: 'main',
            include: ['api-*'],
            weights: { api: 3 },
            cron: { expression: '*/5 * * * *', timezone: 'UTC' },
            disabled: false,
        });
        expect(group.warnings).toEqual([]);
    });

    it('parses .yml and .yaml', () => {
        const text = 'discoveryBranch: dev\nexclude:\n  - docs\ncron: "0 * * * *"\ndisabled: true\n';
        for (const path of ['.lumpcode/groups/g.yml', '.lumpcode/groups/g.yaml']) {
            expect(parsed(path, text).config).toEqual({
                discoveryBranch: 'dev',
                exclude: ['docs'],
                weights: {},
                cron: { expression: '0 * * * *', timezone: 'UTC' },
                disabled: true,
            });
        }
    });

    it('rejects a glob discoveryBranch', () => {
        expect(error('.lumpcode/groups/g.json', '{"discoveryBranch":"feature/*"}')).toContain('discoveryBranch');
        expect(error('.lumpcode/groups/g.json', '{"discoveryBranch":"rel?"}')).toContain('no * or ?');
    });

    it('rejects weights outside 1 to 10 or not integers', () => {
        for (const weight of [0, 11, 1.5, -1]) {
            expect(error('.lumpcode/groups/g.json', JSON.stringify({ discoveryBranch: 'main', weights: { a: weight } }))).toContain('weights');
        }
        expect(parsed('.lumpcode/groups/g.json', JSON.stringify({ discoveryBranch: 'main', weights: { a: 1, b: 10 } })).config.weights).toEqual({ a: 1, b: 10 });
    });

    it('normalizes cron as a string and as { expression, timezone } the same way', () => {
        const fromString = parsed('.lumpcode/groups/a.json', JSON.stringify({ discoveryBranch: 'main', cron: '0 6 * * *' })).config.cron;
        const fromObject = parsed('.lumpcode/groups/b.json', JSON.stringify({ discoveryBranch: 'main', cron: { expression: '0 6 * * *' } })).config.cron;
        expect(fromString).toEqual({ expression: '0 6 * * *', timezone: 'UTC' });
        expect(fromObject).toEqual(fromString);
        expect(
            parsed('.lumpcode/groups/c.json', JSON.stringify({ discoveryBranch: 'main', cron: { expression: '0 6 * * *', timezone: 'Europe/Paris' } })).config.cron,
        ).toEqual({ expression: '0 6 * * *', timezone: 'Europe/Paris' });
    });

    it('an omitted cron is every 5 minutes in UTC', () => {
        expect(parsed('.lumpcode/groups/g.json', '{"discoveryBranch":"main"}').config.cron).toEqual({ expression: '*/5 * * * *', timezone: 'UTC' });
    });

    it('rejects an invalid cron expression or timezone', () => {
        expect(error('.lumpcode/groups/g.json', JSON.stringify({ discoveryBranch: 'main', cron: 'every day' }))).toContain('invalid cron expression');
        expect(
            error('.lumpcode/groups/g.json', JSON.stringify({ discoveryBranch: 'main', cron: { expression: '0 * * * *', timezone: 'Mars/Olympus' } })),
        ).toContain('unknown timezone');
    });

    it('rejects an unknown key, invalid JSON and invalid YAML', () => {
        expect(error('.lumpcode/groups/g.json', JSON.stringify({ discoveryBranch: 'main', cronSetup: '* * * * *' }))).toContain('cronSetup');
        expect(error('.lumpcode/groups/g.json', '{ nope')).toContain('invalid JSON');
        expect(error('.lumpcode/groups/g.yml', 'discoveryBranch: [unclosed')).toContain('invalid YAML');
        expect(error('.lumpcode/groups/g.json', '{}')).toContain('discoveryBranch');
    });

    it('accepts and ignores maxRunsPerTrigger with a warning', () => {
        const group = parsed('.lumpcode/groups/g.json', JSON.stringify({ discoveryBranch: 'main', maxRunsPerTrigger: 3 }));
        expect(group.config).not.toHaveProperty('maxRunsPerTrigger');
        expect(group.warnings).toEqual([expect.stringContaining('maxRunsPerTrigger is ignored')]);
    });

    it('takes ids in [a-zA-Z0-9_-] only, and .json / .yml / .yaml files only', () => {
        expect(GROUP_ID_CHARSET.test('nightly_api-2')).toBe(true);
        expect(GROUP_ID_CHARSET.test('night.ly')).toBe(false);
        expect(error('.lumpcode/groups/night ly.json', '{"discoveryBranch":"main"}')).toContain('[a-zA-Z0-9_-]');
        expect(error('.lumpcode/groups/g.toml', '')).toContain('.json, .yml or .yaml');
        expect(groupIdFromPath('.lumpcode/groups/a-b.yaml')).toBe('a-b');
        expect(groupIdFromPath('.lumpcode/groups/README.md')).toBeUndefined();
    });

    it('the schema alone validates a parsed object', () => {
        expect(groupConfigSchema.safeParse({ discoveryBranch: 'main', disabled: 'yes' }).success).toBe(false);
    });
});
