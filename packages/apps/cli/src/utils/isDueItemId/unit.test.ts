import { describe, expect, expectTypeOf, it } from 'vitest';

import type { DueItemId } from '../../types/TaggedIds';
import { isDueItemId } from './main';

describe('isDueItemId', () => {
  it('accepts valid due item ids and narrows the type', () => {
    const candidate: unknown = 'cron-nightly-20261213T100000Z-0';
    expect(isDueItemId(candidate)).toBe(true);
    if (isDueItemId(candidate)) {
      expectTypeOf(candidate).toEqualTypeOf<DueItemId>();
    }
    expect(isDueItemId('cron-my_group-1-20261213T000000Z-12')).toBe(true);
  });

  it('rejects malformed timestamps, wrong prefixes, and non-strings', () => {
    expect(isDueItemId('')).toBe(false);
    expect(isDueItemId('le-abc123')).toBe(false);
    expect(isDueItemId('cron--20261213T100000Z-0')).toBe(false);
    expect(isDueItemId('cron-g-2026-12-13T10:00:00Z-0')).toBe(false);
    expect(isDueItemId('cron-g-20261213T100000Z-x')).toBe(false);
    expect(isDueItemId(null)).toBe(false);
    expect(isDueItemId(undefined)).toBe(false);
  });
});
