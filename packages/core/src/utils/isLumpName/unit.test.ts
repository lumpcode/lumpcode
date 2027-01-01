import { describe, expect, expectTypeOf, it } from 'vitest';

import type { LumpName } from '../../types';
import { isLumpName } from './main';

describe('isLumpName', () => {
  it('accepts valid lump names and narrows the type', () => {
    const candidate: unknown = 'backlog';
    expect(isLumpName(candidate)).toBe(true);
    if (isLumpName(candidate)) {
      expectTypeOf(candidate).toEqualTypeOf<LumpName>();
    }
    expect(isLumpName('ideasToBacklog')).toBe(true);
    expect(isLumpName('add-tests')).toBe(true);
    expect(isLumpName('add_tests_2')).toBe(true);
  });

  it('rejects anything outside [A-Za-z0-9_-] and non-string values', () => {
    for (const value of ['', '   ', ' backlog', 'my lump', 'a/b', 'a\\b', 'a\0b', '.', '..', 'my.lump', 'café', 'a"b']) {
      expect(isLumpName(value)).toBe(false);
    }
    expect(isLumpName(null)).toBe(false);
    expect(isLumpName(undefined)).toBe(false);
  });
});
