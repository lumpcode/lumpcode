import { describe, it, expect } from 'vitest';

import { resolveLumpDisabled } from './main';

describe('resolveLumpDisabled', () => {
    it('returns false when disabled is undefined', async () => {
        const result = await resolveLumpDisabled(undefined);
        expect(result.success).toBe(true);
        if (result.success) expect(result.data.disabled).toBe(false);
    });

    it('returns true for boolean true', async () => {
        const result = await resolveLumpDisabled(true);
        expect(result.success).toBe(true);
        if (result.success) expect(result.data.disabled).toBe(true);
    });

    it('resolves sync function', async () => {
        const result = await resolveLumpDisabled(() => true);
        expect(result.success).toBe(true);
        if (result.success) expect(result.data.disabled).toBe(true);
    });

    it('resolves async function', async () => {
        const result = await resolveLumpDisabled(async () => true);
        expect(result.success).toBe(true);
        if (result.success) expect(result.data.disabled).toBe(true);
    });
});
