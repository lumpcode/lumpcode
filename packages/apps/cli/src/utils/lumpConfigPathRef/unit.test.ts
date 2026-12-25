import { describe, expect, it } from 'vitest';

import { isCommandFileRef } from './main';

describe('lumpConfigPathRef', () => {
  describe('isCommandFileRef', () => {
    it('returns true for command module paths without whitespace', () => {
      expect(isCommandFileRef('./agents/custom.ts')).toBe(true);
      expect(isCommandFileRef('agents/custom.js')).toBe(true);
    });

    it('returns false for command tags', () => {
      expect(isCommandFileRef('claude-code')).toBe(false);
      expect(isCommandFileRef('my-agent')).toBe(false);
    });
  });
});
