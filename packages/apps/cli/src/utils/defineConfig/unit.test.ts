import { describe, it, expect } from 'vitest';
import { defineConfig } from './main';

describe('defineConfig', () => {
    it('returns the same config object', () => {
        const config = { baseBranch: 'main', maximumNumberOfConcurrentBranches: 2, workflow: async () => {} };

        expect(defineConfig(config)).toBe(config);
    });

    it('preserves every field on the config', () => {
        const config = {
            baseBranch: 'develop',
            keepHistory: true,
            agent: { command: 'claude' },
            workflow: async () => {},
            maximumNumberOfConcurrentBranches: 4,
        };

        expect(defineConfig(config)).toEqual(config);
    });
});
