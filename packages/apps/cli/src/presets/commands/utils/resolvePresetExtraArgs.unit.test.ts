import { describe, expect, it } from 'vitest';

import { resolvePresetExtraArgs } from './resolvePresetExtraArgs.js';

describe('resolvePresetExtraArgs', () => {
    it('returns [] when the input does not set extraArgs', () => {
        expect(resolvePresetExtraArgs({})).toEqual([]);
    });
});

// Skipped until the impl stage (agent-command-module / module-type). Unskip; do not rewrite.
describe.skip('resolvePresetExtraArgs from the command input', () => {
    it('returns input.extraArgs', () => {
        expect(resolvePresetExtraArgs({ extraArgs: ['-c', 'model_reasoning_effort=high'] }))
            .toEqual(['-c', 'model_reasoning_effort=high']);
        expect(resolvePresetExtraArgs({ extraArgs: [] })).toEqual([]);
    });

    it('throws when input.extraArgs is not an array of strings', () => {
        expect(() => resolvePresetExtraArgs({ extraArgs: '--flag' })).toThrow('extraArgs must be an array of strings');
        expect(() => resolvePresetExtraArgs({ extraArgs: ['--flag', 1] })).toThrow('extraArgs must be an array of strings');
        expect(() => resolvePresetExtraArgs({ extraArgs: null })).toThrow('extraArgs must be an array of strings');
    });
});
