import { describe, expect, it } from 'vitest';

import { appendCommitTrailer } from './main';

const trailer = 'LUMP: my-lump - ctx';

describe('appendCommitTrailer', () => {
  it('separates a plain subject from the trailer with a blank line', () => {
    expect(appendCommitTrailer({ message: 'Add retry', trailer })).toBe(`Add retry\n\n${trailer}`);
  });

  it('keeps a blank line after a single-line subject that looks like `Key: value`', () => {
    expect(appendCommitTrailer({ message: 'feat: add retry', trailer })).toBe(`feat: add retry\n\n${trailer}`);
    expect(appendCommitTrailer({ message: 'JIRA-123: fix auth', trailer })).toBe(`JIRA-123: fix auth\n\n${trailer}`);
  });

  it('keeps a blank line after a subject preceded by blank lines (git drops leading blank lines)', () => {
    expect(appendCommitTrailer({ message: '\n \nfix: review', trailer })).toBe(`fix: review\n\n${trailer}`);
  });

  it('appends after a multi-paragraph body whose last paragraph is prose', () => {
    const message = 'feat: add retry\n\nRetries the call three times.\nBacks off: exponentially.';
    expect(appendCommitTrailer({ message, trailer })).toBe(`${message}\n\n${trailer}`);
  });

  it('joins an existing trailer block (Co-authored-by) without a blank line', () => {
    const message = 'feat: add retry\n\nBody.\n\nCo-authored-by: Jane <jane@example.com>';
    expect(appendCommitTrailer({ message, trailer })).toBe(`${message}\n${trailer}`);
  });

  it('joins a trailer block that is the second paragraph (subject + trailers)', () => {
    const message = 'fix: review\n\nLUMP: my-lump - other\nReviewed-by: Bob <bob@example.com>';
    expect(appendCommitTrailer({ message, trailer: 'LUMP-Followup: my-lump - ctx' })).toBe(
      `${message}\nLUMP-Followup: my-lump - ctx`,
    );
  });

  it('treats a last paragraph with one non-trailer line as prose', () => {
    const message = 'feat: x\n\nCo-authored-by: Jane <jane@example.com>\nand some prose';
    expect(appendCommitTrailer({ message, trailer })).toBe(`${message}\n\n${trailer}`);
  });

  it('splits paragraphs on blank lines that contain only spaces or tabs', () => {
    const message = 'feat: x\n \t\nCo-authored-by: Jane <jane@example.com>';
    expect(appendCommitTrailer({ message, trailer })).toBe(`${message}\n${trailer}`);
  });

  it('normalizes CRLF and strips trailing whitespace and blank lines', () => {
    expect(appendCommitTrailer({ message: 'feat: x\r\n\r\nBody line\r\n\r\n  \n', trailer })).toBe(
      `feat: x\n\nBody line\n\n${trailer}`,
    );
  });

  it('returns the trailer alone for an empty or whitespace-only message', () => {
    expect(appendCommitTrailer({ message: '', trailer })).toBe(trailer);
    expect(appendCommitTrailer({ message: '  \n\r\n\t', trailer })).toBe(trailer);
  });
});
