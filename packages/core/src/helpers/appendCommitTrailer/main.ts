/**
 * Appends `trailer` to `message` as a git trailer: joins an existing trailer block (only when the message has
 * at least two paragraphs), otherwise separates it with a blank line. Callers own domain-specific dedup.
 */
export function appendCommitTrailer(_input: { message: string; trailer: string }): string {
  throw new Error('appendCommitTrailer: not implemented');
}
