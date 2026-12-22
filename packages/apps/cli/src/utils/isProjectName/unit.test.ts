import { describe, expect, expectTypeOf, it } from 'vitest';

import type { ProjectName } from '../../types/TaggedIds';
import { isProjectName } from './main';

describe('isProjectName', () => {
  it('accepts valid project names and narrows the type', () => {
    const candidate: unknown = 'lumpcode_cli-1';
    expect(isProjectName(candidate)).toBe(true);
    if (isProjectName(candidate)) {
      expectTypeOf(candidate).toEqualTypeOf<ProjectName>();
    }
    expect(isProjectName('myApp')).toBe(true);
  });

  it('rejects empty strings, spaces, punctuation, slashes, and non-strings', () => {
    expect(isProjectName('')).toBe(false);
    expect(isProjectName('my app')).toBe(false);
    expect(isProjectName('org/repo')).toBe(false);
    expect(isProjectName('repo.git')).toBe(false);
    expect(isProjectName(null)).toBe(false);
    expect(isProjectName(undefined)).toBe(false);
  });
});
