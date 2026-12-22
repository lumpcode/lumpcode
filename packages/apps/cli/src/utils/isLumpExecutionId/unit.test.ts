import { describe, expect, expectTypeOf, it } from 'vitest';

import type { LumpExecutionId } from '../../types/TaggedIds';
import { isLumpExecutionId } from './main';

describe('isLumpExecutionId', () => {
  it('accepts valid LumpExecution ids and narrows the type', () => {
    const candidate: unknown = 'le-abc123def456';
    expect(isLumpExecutionId(candidate)).toBe(true);
    if (isLumpExecutionId(candidate)) {
      expectTypeOf(candidate).toEqualTypeOf<LumpExecutionId>();
    }
    expect(isLumpExecutionId('le-a_1-b')).toBe(true);
  });

  it('rejects missing prefix, invalid characters, empty suffix, and non-strings', () => {
    expect(isLumpExecutionId('')).toBe(false);
    expect(isLumpExecutionId('le-')).toBe(false);
    expect(isLumpExecutionId('cron-g-20261213T100000Z-0')).toBe(false);
    expect(isLumpExecutionId('le-bad/id')).toBe(false);
    expect(isLumpExecutionId('le-bad id')).toBe(false);
    expect(isLumpExecutionId(null)).toBe(false);
    expect(isLumpExecutionId(undefined)).toBe(false);
  });
});
