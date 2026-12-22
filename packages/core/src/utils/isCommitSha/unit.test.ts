import { describe, expect, expectTypeOf, it } from 'vitest';

import type { CommitSha } from '../../types';
import { isCommitSha } from './main';

describe('isCommitSha', () => {
  it('accepts abbreviated, SHA-1, and SHA-256 hex hashes and narrows the type', () => {
    const candidate: unknown = '0123456789abcdef0123456789abcdef01234567';
    expect(isCommitSha(candidate)).toBe(true);
    if (isCommitSha(candidate)) {
      expectTypeOf(candidate).toEqualTypeOf<CommitSha>();
    }
    expect(isCommitSha('deadbeef')).toBe(true);
    expect(isCommitSha('abcd')).toBe(true);
    expect(isCommitSha('ABCDEF123456')).toBe(true);
    expect(isCommitSha('a'.repeat(64))).toBe(true);
  });

  it('rejects too-short, too-long, non-hex, whitespace, or non-string values', () => {
    expect(isCommitSha('')).toBe(false);
    expect(isCommitSha('abc')).toBe(false);
    expect(isCommitSha('a'.repeat(65))).toBe(false);
    expect(isCommitSha('deadbeeg')).toBe(false);
    expect(isCommitSha('HEAD')).toBe(false);
    expect(isCommitSha(' deadbeef')).toBe(false);
    expect(isCommitSha(null)).toBe(false);
    expect(isCommitSha(undefined)).toBe(false);
  });
});
