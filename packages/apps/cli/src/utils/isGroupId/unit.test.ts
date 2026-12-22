import { describe, expect, expectTypeOf, it } from 'vitest';

import type { GroupId } from '../../types/TaggedIds';
import { isGroupId } from './main';

describe('isGroupId', () => {
  it('accepts valid group ids and narrows the type', () => {
    const candidate: unknown = 'nightly_runs-1';
    expect(isGroupId(candidate)).toBe(true);
    if (isGroupId(candidate)) {
      expectTypeOf(candidate).toEqualTypeOf<GroupId>();
    }
    expect(isGroupId('default')).toBe(true);
  });

  it('rejects empty strings, whitespace, dots, slashes, and non-strings', () => {
    expect(isGroupId('')).toBe(false);
    expect(isGroupId('night ly')).toBe(false);
    expect(isGroupId('a/b')).toBe(false);
    expect(isGroupId('a.b')).toBe(false);
    expect(isGroupId(null)).toBe(false);
    expect(isGroupId(undefined)).toBe(false);
  });
});
