import { describe, expect, it } from 'vitest';

import {
  formatFollowupCommitMessage,
  LUMP_FOLLOWUP_COMMIT_PREFIX,
  parseFollowupCommitContexts,
} from './main';

describe('followupCommitMarker', () => {
  it('exports the canonical prefix', () => {
    expect(LUMP_FOLLOWUP_COMMIT_PREFIX).toBe('LUMP followup: ');
  });

  describe('formatFollowupCommitMessage', () => {
    it('appends the marker to a single-line message', () => {
      expect(
        formatFollowupCommitMessage({ message: 'Address review', lumpName: 'backlog', contextName: 'git-input' }),
      ).toBe('Address review - LUMP followup: backlog - git-input');
    });

    it('trims trailing whitespace on line 1 before appending', () => {
      expect(
        formatFollowupCommitMessage({ message: 'Address review  \t', lumpName: 'backlog', contextName: 'ctx' }),
      ).toBe('Address review - LUMP followup: backlog - ctx');
    });

    it('appends to line 1 only and keeps body lines verbatim', () => {
      const message = 'Fix lint\n\nBody line one  \n  indented body line\n';
      expect(formatFollowupCommitMessage({ message, lumpName: 'backlog', contextName: 'ctx_1' })).toBe(
        'Fix lint - LUMP followup: backlog - ctx_1\n\nBody line one  \n  indented body line\n',
      );
    });

    it('never contains the run marker `LUMP: `', () => {
      for (const message of ['x', 'LUMP followup', 'multi\nline', 'trailing ']) {
        const formatted = formatFollowupCommitMessage({ message, lumpName: 'my-lump', contextName: 'ctx' });
        expect(formatted).not.toContain('LUMP: ');
        expect(formatted).toContain(`${LUMP_FOLLOWUP_COMMIT_PREFIX}my-lump - ctx`);
      }
    });

    it('round-trips through parseFollowupCommitContexts', () => {
      const formatted = formatFollowupCommitMessage({ message: 'Work\n\nbody', lumpName: 'my-lump', contextName: 'a-b_c' });
      expect(parseFollowupCommitContexts({ message: formatted, lumpName: 'my-lump' })).toEqual(['a-b_c']);
    });
  });

  describe('parseFollowupCommitContexts', () => {
    it('returns [] when the message has no marker for the lump', () => {
      expect(parseFollowupCommitContexts({ message: 'plain commit', lumpName: 'my-lump' })).toEqual([]);
      expect(
        parseFollowupCommitContexts({ message: 'x - LUMP followup: other - ctx', lumpName: 'my-lump' }),
      ).toEqual([]);
    });

    it('ignores the run marker `LUMP: <lump> - <ctx>`', () => {
      expect(parseFollowupCommitContexts({ message: 'LUMP: my-lump - ctx', lumpName: 'my-lump' })).toEqual([]);
    });

    it('end-bounds the context name on [A-Za-z0-9_-]', () => {
      expect(
        parseFollowupCommitContexts({ message: 'x - LUMP followup: my-lump - ctx-1.extra', lumpName: 'my-lump' }),
      ).toEqual(['ctx-1']);
      expect(
        parseFollowupCommitContexts({ message: 'x - LUMP followup: my-lump - ctx_2)', lumpName: 'my-lump' }),
      ).toEqual(['ctx_2']);
    });

    it('does not match a lump whose name only shares a prefix', () => {
      expect(
        parseFollowupCommitContexts({ message: 'x - LUMP followup: my-lump-two - ctx', lumpName: 'my-lump' }),
      ).toEqual([]);
    });

    it('escapes regex characters in the lump name', () => {
      expect(
        parseFollowupCommitContexts({ message: 'x - LUMP followup: aXb - ctx', lumpName: 'a.b' }),
      ).toEqual([]);
    });

    it('extracts every marker anywhere in the message (squash or rebase)', () => {
      const squashed = [
        'Squashed followups (#42)',
        '',
        '* Fix lint - LUMP followup: my-lump - ctx-a',
        '* Address review - LUMP followup: my-lump - ctx-b',
        '* Other - LUMP followup: other-lump - ctx-c',
        '* Again - LUMP followup: my-lump - ctx-a',
      ].join('\n');
      expect(parseFollowupCommitContexts({ message: squashed, lumpName: 'my-lump' })).toEqual([
        'ctx-a',
        'ctx-b',
        'ctx-a',
      ]);
    });
  });
});
