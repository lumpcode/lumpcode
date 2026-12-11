import { describe, expect, it } from 'vitest';

import { resolveAgentCallSettings } from './main';

const lumpVariables = {
    model: 'lump-model',
    extraArgs: ['--lump'],
    agentPermissions: { tier: 'lump', mode: 'plan' },
    outputDetail: 'quiet',
};

// Skipped until the impl stage (agent-command-module / module-type). Unskip; do not rewrite.
describe.skip('resolveAgentCallSettings', () => {
    it('maps the lump level: agentPermissions to options.permissions, outputDetail to options.outputDetail', () => {
        expect(resolveAgentCallSettings({ lumpVariables })).toEqual({
            model: 'lump-model',
            extraArgs: ['--lump'],
            options: {
                permissions: { tier: 'lump', mode: 'plan' },
                outputDetail: 'quiet',
            },
        });
    });

    it('takes the call over the session over the lump level for model and extraArgs', () => {
        expect(resolveAgentCallSettings({
            lumpVariables,
            session: { model: 'session-model', extraArgs: ['--session'] },
            call: { model: 'call-model' },
        })).toMatchObject({ model: 'call-model', extraArgs: ['--session'] });

        expect(resolveAgentCallSettings({
            lumpVariables,
            session: { model: 'session-model' },
            call: { extraArgs: ['--call'] },
        })).toMatchObject({ model: 'session-model', extraArgs: ['--call'] });

        expect(resolveAgentCallSettings({
            lumpVariables,
            session: { extraArgs: [] },
        })).toMatchObject({ model: 'lump-model', extraArgs: [] });
    });

    it('layers options per top-level key without a deep merge', () => {
        const settings = resolveAgentCallSettings({
            lumpVariables,
            session: { options: { permissions: { tier: 'session' } } },
            call: { options: { outputDetail: 'loud', tier: 'call' } },
        });
        expect(settings.options).toEqual({
            permissions: { tier: 'session' },
            outputDetail: 'loud',
            tier: 'call',
        });
    });

    it('keeps the lump permissions when a call sets only outputDetail', () => {
        const settings = resolveAgentCallSettings({
            lumpVariables,
            call: { options: { outputDetail: 'loud' } },
        });
        expect(settings.options).toEqual({
            permissions: { tier: 'lump', mode: 'plan' },
            outputDetail: 'loud',
        });
    });

    it('gives empty options when no level sets anything', () => {
        expect(resolveAgentCallSettings({ lumpVariables: {} })).toEqual({ options: {} });
        expect(resolveAgentCallSettings({ lumpVariables: { unrelated: 1 }, session: {}, call: {} }))
            .toEqual({ options: {} });
    });

    it('throws when the chosen extraArgs is not an array of strings', () => {
        expect(() => resolveAgentCallSettings({ lumpVariables: { extraArgs: '--flag' } }))
            .toThrow('extraArgs must be an array of strings');
        expect(() => resolveAgentCallSettings({
            lumpVariables: {},
            call: { extraArgs: [1] as unknown as string[] },
        })).toThrow('extraArgs must be an array of strings');
        expect(resolveAgentCallSettings({
            lumpVariables: { extraArgs: '--flag' },
            call: { extraArgs: ['--call'] },
        }).extraArgs).toEqual(['--call']);
    });
});
