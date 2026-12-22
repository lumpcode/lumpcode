import { describe, expect, expectTypeOf, it } from 'vitest';

import type { BranchName } from '../../types';
import { isBranchName } from './main';

describe('isBranchName', () => {
  it('accepts valid concrete git branch names and narrows the type', () => {
    const candidate: unknown = 'feature/login-flow';
    expect(isBranchName(candidate)).toBe(true);
    if (isBranchName(candidate)) {
      expectTypeOf(candidate).toEqualTypeOf<BranchName>();
    }
    expect(isBranchName('main')).toBe(true);
    expect(isBranchName('ver/0.12.0')).toBe(true);
    expect(isBranchName('lump/backlog/le-abc_1')).toBe(true);
  });

  it('rejects globs, git-invalid ref names, empty strings, and non-strings', () => {
    expect(isBranchName('')).toBe(false);
    expect(isBranchName('feature/*')).toBe(false);
    expect(isBranchName('release/?')).toBe(false);
    expect(isBranchName('main branch')).toBe(false);
    expect(isBranchName('a..b')).toBe(false);
    expect(isBranchName('a//b')).toBe(false);
    expect(isBranchName('/main')).toBe(false);
    expect(isBranchName('main/')).toBe(false);
    expect(isBranchName('main.')).toBe(false);
    expect(isBranchName('.hidden')).toBe(false);
    expect(isBranchName('dir/.hidden')).toBe(false);
    expect(isBranchName('foo.lock')).toBe(false);
    expect(isBranchName('dir/foo.lock')).toBe(false);
    expect(isBranchName('@')).toBe(false);
    expect(isBranchName('foo@{0}')).toBe(false);
    expect(isBranchName('a~1')).toBe(false);
    expect(isBranchName('a^2')).toBe(false);
    expect(isBranchName('a:b')).toBe(false);
    expect(isBranchName('a\\b')).toBe(false);
    expect(isBranchName('a[0]')).toBe(false);
    expect(isBranchName(null)).toBe(false);
    expect(isBranchName(undefined)).toBe(false);
  });
});
