import { describe, expect, expectTypeOf, it } from 'vitest';

import type { SessionId } from '../../types';
import { isSessionId } from './main';

describe('isSessionId', () => {
  it('accepts valid session ids and narrows the type', () => {
    const candidate: unknown = '550e8400-e29b-41d4-a716-446655440000';
    expect(isSessionId(candidate)).toBe(true);
    if (isSessionId(candidate)) {
      expectTypeOf(candidate).toEqualTypeOf<SessionId>();
    }
    expect(isSessionId('ses_abc123')).toBe(true);
    expect(isSessionId('chat-1')).toBe(true);
  });

  it('rejects empty, padded, control-char, or non-string values', () => {
    expect(isSessionId('')).toBe(false);
    expect(isSessionId('   ')).toBe(false);
    expect(isSessionId(' chat-1')).toBe(false);
    expect(isSessionId('chat-1 ')).toBe(false);
    expect(isSessionId('chat\n1')).toBe(false);
    expect(isSessionId('chat\u00001')).toBe(false);
    expect(isSessionId(null)).toBe(false);
    expect(isSessionId(undefined)).toBe(false);
    expect(isSessionId(123)).toBe(false);
  });
});
