import { describe, expect, it } from 'vitest';

import { assertValidLumpName, isValidLumpName } from './main';

describe('isValidLumpName', () => {
  it('accepts a simple lump name', () => {
    expect(isValidLumpName('add-tests')).toBe(true);
  });

  it('rejects names outside [A-Za-z0-9_-]', () => {
    expect(isValidLumpName('')).toBe(false);
    expect(isValidLumpName('a/b')).toBe(false);
    expect(isValidLumpName('..')).toBe(false);
    expect(isValidLumpName('café')).toBe(false);
  });
});

describe('assertValidLumpName', () => {
  it('returns ok for valid names', () => {
    expect(assertValidLumpName('my-lump')).toEqual({ ok: true });
  });

  it('returns a message for invalid names', () => {
    expect(assertValidLumpName('')).toEqual({ ok: false, message: 'Lump name must not be empty' });
    expect(assertValidLumpName('my lump')).toEqual({
      ok: false,
      message: 'Lump name "my lump" must use only letters, digits, - and _',
    });
  });
});
