import { describe, expect, expectTypeOf, it } from 'vitest';

import type { ContextName } from '../../types';
import { isContextName } from './main';

describe('isContextName', () => {
  it('accepts alphanumeric, underscore, and hyphen names and narrows the type', () => {
    const candidate: unknown = 'ticket_01-alpha';
    expect(isContextName(candidate)).toBe(true);
    if (isContextName(candidate)) {
      expectTypeOf(candidate).toEqualTypeOf<ContextName>();
    }
    expect(isContextName('A')).toBe(true);
    expect(isContextName('ctx-123')).toBe(true);
  });

  it('rejects empty strings, whitespace, punctuation, slashes, and non-strings', () => {
    expect(isContextName('')).toBe(false);
    expect(isContextName('ctx 1')).toBe(false);
    expect(isContextName('ctx/1')).toBe(false);
    expect(isContextName('ctx.1')).toBe(false);
    expect(isContextName('ctx:1')).toBe(false);
    expect(isContextName(null)).toBe(false);
    expect(isContextName(undefined)).toBe(false);
    expect(isContextName(1)).toBe(false);
  });
});
