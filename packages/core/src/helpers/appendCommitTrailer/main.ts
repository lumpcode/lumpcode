const TRAILER_LINE = /^[A-Za-z0-9-]+:\s.+/;

function isTrailerBlock(paragraph: string): boolean {
  const lines = paragraph.split('\n').filter((line) => line.trim().length > 0);
  return lines.length > 0 && lines.every((line) => TRAILER_LINE.test(line));
}

/**
 * Appends `trailer` to the trimmed `message` as a git trailer: joins an existing trailer block (only when the message
 * has at least two paragraphs), otherwise separates it with a blank line. Callers own domain-specific dedup.
 */
export function appendCommitTrailer(input: { message: string; trailer: string }): string {
  const message = input.message.replace(/\r\n/g, '\n').trim();
  if (message.length === 0) return input.trailer;
  const paragraphs = message.split(/\n[ \t]*\n/);
  const joinsTrailerBlock = paragraphs.length >= 2 && isTrailerBlock(paragraphs[paragraphs.length - 1]!);
  return `${message}${joinsTrailerBlock ? '\n' : '\n\n'}${input.trailer}`;
}
