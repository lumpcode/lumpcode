import { describe, expect, it } from 'vitest';

import { commitMessageIncludesMarker } from '../../utils';
import {
  formatFollowupCommitMessage,
  LUMP_FOLLOWUP_COMMIT_PREFIX,
  LUMP_FOLLOWUP_TRAILER_KEY,
  parseFollowupCommitContexts,
} from './main';

describe('followupCommitMarker', () => {
  it('exports the canonical prefix', () => {
    expect(LUMP_FOLLOWUP_COMMIT_PREFIX).toBe('LUMP followup: ');
  });

  it.skip('exports the LUMP-Followup trailer key', () => {
    expect(LUMP_FOLLOWUP_TRAILER_KEY).toBe('LUMP-Followup');
  });

  describe('formatFollowupCommitMessage', () => {
    it.skip('appends a LUMP-Followup trailer after a blank line, leaving line 1 unchanged', () => {
      expect(
        formatFollowupCommitMessage({ message: 'Address review', lumpName: 'backlog', contextName: 'git-input' }),
      ).toBe('Address review\n\nLUMP-Followup: backlog - git-input');
    });

    it.skip('keeps a blank line after a single-line Conventional Commit subject', () => {
      expect(
        formatFollowupCommitMessage({ message: 'fix: review', lumpName: 'backlog', contextName: 'ctx' }),
      ).toBe('fix: review\n\nLUMP-Followup: backlog - ctx');
    });

    it.skip('appends after a body and strips trailing whitespace', () => {
      const message = 'Fix lint  \n\nBody line one\n  indented body line\n';
      expect(formatFollowupCommitMessage({ message, lumpName: 'backlog', contextName: 'ctx_1' })).toBe(
        'Fix lint  \n\nBody line one\n  indented body line\n\nLUMP-Followup: backlog - ctx_1',
      );
    });

    it.skip('joins an existing trailer block', () => {
      const message = 'fix: review\n\nBody.\n\nCo-authored-by: Jane <jane@example.com>';
      expect(formatFollowupCommitMessage({ message, lumpName: 'backlog', contextName: 'ctx' })).toBe(
        `${message}\nLUMP-Followup: backlog - ctx`,
      );
    });

    it.skip('does not duplicate a LUMP-Followup trailer or a legacy line already naming the context', () => {
      for (const message of [
        'fix: review\n\nLUMP-Followup: backlog - ctx',
        'fix: review - LUMP followup: backlog - ctx',
      ]) {
        expect(formatFollowupCommitMessage({ message, lumpName: 'backlog', contextName: 'ctx' })).toBe(message);
      }
    });

    it.skip('still appends when the message only names another context or lump', () => {
      const message = 'fix: review\n\nLUMP-Followup: other - ctx\nLUMP-Followup: backlog - ctx-2';
      expect(formatFollowupCommitMessage({ message, lumpName: 'backlog', contextName: 'ctx' })).toBe(
        `${message}\nLUMP-Followup: backlog - ctx`,
      );
    });

    it.skip('never matches the run marker `LUMP: ` (status and open-branch counting)', () => {
      for (const message of ['x', 'LUMP followup', 'multi\nline', 'trailing ', 'feat: y']) {
        const formatted = formatFollowupCommitMessage({ message, lumpName: 'my-lump', contextName: 'ctx' });
        expect(formatted).not.toContain('LUMP: ');
        expect(commitMessageIncludesMarker(formatted, 'LUMP: my-lump - ctx')).toBe(false);
        expect(formatted).toContain(`${LUMP_FOLLOWUP_TRAILER_KEY}: my-lump - ctx`);
      }
    });

    it.skip('round-trips through parseFollowupCommitContexts', () => {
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

    it('parses legacy line-1 suffixes', () => {
      expect(
        parseFollowupCommitContexts({ message: 'Fix lint - LUMP followup: my-lump - ctx-a', lumpName: 'my-lump' }),
      ).toEqual(['ctx-a']);
    });

    it.skip('parses the LUMP-Followup trailer', () => {
      expect(
        parseFollowupCommitContexts({ message: 'fix: lint\n\nLUMP-Followup: my-lump - ctx-a', lumpName: 'my-lump' }),
      ).toEqual(['ctx-a']);
      expect(
        parseFollowupCommitContexts({ message: 'fix: lint\n\nLUMP-Followup: my-lump-two - ctx-a', lumpName: 'my-lump' }),
      ).toEqual([]);
    });

    it.skip('extracts every marker (new and legacy) in a squash, deduplicated in order of appearance', () => {
      const squashed = [
        'Squashed followups (#42)',
        '',
        '* Fix lint - LUMP followup: my-lump - ctx-a',
        '',
        '* fix: review',
        '',
        'LUMP-Followup: my-lump - ctx-b',
        '',
        '* Other - LUMP followup: other-lump - ctx-c',
        '* Again - LUMP followup: my-lump - ctx-a',
        'LUMP-Followup: my-lump - ctx-c',
        'LUMP-Followup: my-lump - ctx-b',
      ].join('\n');
      expect(parseFollowupCommitContexts({ message: squashed, lumpName: 'my-lump' })).toEqual([
        'ctx-a',
        'ctx-b',
        'ctx-c',
      ]);
    });
  });
});
