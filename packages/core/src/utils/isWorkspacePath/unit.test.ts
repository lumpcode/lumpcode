import { describe, expect, expectTypeOf, it } from 'vitest';

import type { WorkspacePath } from '../../types';
import { isWorkspacePath } from './main';

describe('isWorkspacePath', () => {
  it('accepts non-empty paths and narrows the type', () => {
    const candidate: unknown = '/repo/.lumpcode/worktrees/lump/backlog/x';
    expect(isWorkspacePath(candidate)).toBe(true);
    if (isWorkspacePath(candidate)) {
      expectTypeOf(candidate).toEqualTypeOf<WorkspacePath>();
    }
    expect(isWorkspacePath('.')).toBe(true);
    expect(isWorkspacePath('lump-wkt/feat')).toBe(true);
  });

  it('rejects empty, whitespace-only, NUL-containing, or non-string values', () => {
    expect(isWorkspacePath('')).toBe(false);
    expect(isWorkspacePath('\t\n')).toBe(false);
    expect(isWorkspacePath('ws\0path')).toBe(false);
    expect(isWorkspacePath(null)).toBe(false);
    expect(isWorkspacePath(undefined)).toBe(false);
    expect(isWorkspacePath({})).toBe(false);
  });
});
