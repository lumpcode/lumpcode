import { describe, expect, expectTypeOf, it } from 'vitest';

import type { ProjectRoot } from '../../types';
import { isProjectRoot } from './main';

describe('isProjectRoot', () => {
  it('accepts non-empty paths and narrows the type', () => {
    const candidate: unknown = '/Users/dev/project';
    expect(isProjectRoot(candidate)).toBe(true);
    if (isProjectRoot(candidate)) {
      expectTypeOf(candidate).toEqualTypeOf<ProjectRoot>();
    }
    expect(isProjectRoot('.')).toBe(true);
    expect(isProjectRoot('C:\\repo')).toBe(true);
  });

  it('rejects empty, whitespace-only, NUL-containing, or non-string values', () => {
    expect(isProjectRoot('')).toBe(false);
    expect(isProjectRoot('   ')).toBe(false);
    expect(isProjectRoot('/tmp/\0bad')).toBe(false);
    expect(isProjectRoot(null)).toBe(false);
    expect(isProjectRoot(undefined)).toBe(false);
    expect(isProjectRoot(42)).toBe(false);
  });
});
