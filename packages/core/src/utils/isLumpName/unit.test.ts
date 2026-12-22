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
  });

  it('rejects empty, padded, path-traversal, separator-containing, or non-string values', () => {
    expect(isLumpName('')).toBe(false);
    expect(isLumpName('   ')).toBe(false);
    expect(isLumpName(' backlog')).toBe(false);
    expect(isLumpName('backlog ')).toBe(false);
    expect(isLumpName('a/b')).toBe(false);
    expect(isLumpName('a\\b')).toBe(false);
    expect(isLumpName('a\0b')).toBe(false);
    expect(isLumpName('.')).toBe(false);
    expect(isLumpName('..')).toBe(false);
    expect(isLumpName(null)).toBe(false);
    expect(isLumpName(undefined)).toBe(false);
  });
});
