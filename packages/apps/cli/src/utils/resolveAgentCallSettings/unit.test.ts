import { describe, expect, it } from 'vitest';

import type { AgentCallSettingsLayer } from './main';
import { resolveAgentCallSettings as resolveToday } from './main';

/** The impl stage takes `lump` (the lump's agent minus command) instead of `lumpVariables`. */
const resolveAgentCallSettings = resolveToday as unknown as (input: {
    lump?: AgentCallSettingsLayer;
    session?: AgentCallSettingsLayer;
    call?: AgentCallSettingsLayer;
}) => ReturnType<typeof resolveToday>;

const lump: AgentCallSettingsLayer = {
    model: 'lump-model',
    extraArgs: ['--lump'],
    options: { permissions: { tier: 'lump', mode: 'plan' }, outputDetail: 'quiet' },
};

// agent-config: unskip in the impl stage.
describe.skip('resolveAgentCallSettings', () => {
    it('takes the lump layer as it is when no session or call sets anything', () => {
        expect(resolveAgentCallSettings({ lump })).toEqual({
            model: 'lump-model',
            extraArgs: ['--lump'],
            options: {
                permissions: { tier: 'lump', mode: 'plan' },
                outputDetail: 'quiet',
            },
        });
    });

    it('takes the call over the session over the lump for model and extraArgs', () => {
        expect(resolveAgentCallSettings({
            lump,
            session: { model: 'session-model', extraArgs: ['--session'] },
            call: { model: 'call-model' },
        })).toMatchObject({ model: 'call-model', extraArgs: ['--session'] });

        expect(resolveAgentCallSettings({
            lump,
            session: { model: 'session-model' },
            call: { extraArgs: ['--call'] },
        })).toMatchObject({ model: 'session-model', extraArgs: ['--call'] });

        expect(resolveAgentCallSettings({
            lump,
            session: { extraArgs: [] },
        })).toMatchObject({ model: 'lump-model', extraArgs: [] });
    });

    it('layers options per top-level key without a deep merge', () => {
        const settings = resolveAgentCallSettings({
            lump,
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
            lump,
            call: { options: { outputDetail: 'loud' } },
        });
        expect(settings.options).toEqual({
            permissions: { tier: 'lump', mode: 'plan' },
            outputDetail: 'loud',
        });
    });

    it('gives empty options when no layer sets anything', () => {
        expect(resolveAgentCallSettings({})).toEqual({ options: {} });
        expect(resolveAgentCallSettings({ lump: {}, session: {}, call: {} })).toEqual({ options: {} });
    });

    it('reads no lumpVariables: preset keys passed beside the layers reach no setting', () => {
        const input = {
            lumpVariables: { model: 'x', extraArgs: ['--x'], agentPermissions: { mode: 'x' }, outputDetail: 'loud' },
        };
        expect(resolveAgentCallSettings(input as Parameters<typeof resolveAgentCallSettings>[0]))
            .toEqual({ options: {} });
    });

    it('throws when the chosen extraArgs is not an array of strings', () => {
        expect(() => resolveAgentCallSettings({ lump: { extraArgs: '--flag' as unknown as string[] } }))
            .toThrow('extraArgs must be an array of strings');
        expect(() => resolveAgentCallSettings({
            call: { extraArgs: [1] as unknown as string[] },
        })).toThrow('extraArgs must be an array of strings');
        expect(resolveAgentCallSettings({
            lump: { extraArgs: '--flag' as unknown as string[] },
            call: { extraArgs: ['--call'] },
        }).extraArgs).toEqual(['--call']);
    });
});
