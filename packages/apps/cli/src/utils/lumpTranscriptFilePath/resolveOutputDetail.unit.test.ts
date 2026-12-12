import { describe, expect, it, vi } from 'vitest';

import { resolveOutputDetail } from './resolveOutputDetail';

describe('resolveOutputDetail', () => {
    it('defaults to loud when nothing is passed', () => {
        expect(resolveOutputDetail({})).toBe('loud');
        expect(resolveOutputDetail()).toBe('loud');
    });
});

// Skipped until the impl stage (agent-command-module / module-type). Unskip; do not rewrite.
describe.skip('resolveOutputDetail from options', () => {
    it('is loud when options omit outputDetail and quiet when they set it', () => {
        expect(resolveOutputDetail({ options: {} })).toBe('loud');
        expect(resolveOutputDetail({ options: { outputDetail: 'quiet' } })).toBe('quiet');
        expect(resolveOutputDetail({ options: { outputDetail: 'loud', permissions: { mode: 'plan' } } })).toBe('loud');
    });

    it('warns and falls back to loud for an invalid value', () => {
        const warn = vi.fn();
        expect(resolveOutputDetail({ options: { outputDetail: 'verbose' }, logger: { warn } })).toBe('loud');
        expect(warn).toHaveBeenCalledWith(expect.stringMatching(/outputDetail[\s\S]*verbose/));

        warn.mockClear();
        expect(resolveOutputDetail({ options: { outputDetail: 1 }, logger: { warn } })).toBe('loud');
        expect(warn).toHaveBeenCalledWith(expect.stringMatching(/outputDetail[\s\S]*1/));
    });

    it('falls back to loud without a logger', () => {
        expect(resolveOutputDetail({ options: { outputDetail: 'verbose' } })).toBe('loud');
    });
});
