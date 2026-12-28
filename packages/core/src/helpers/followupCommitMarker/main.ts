import { appendCommitTrailer } from '../appendCommitTrailer';

/** Marker prefix of followup commits; never matches the run's `LUMP: ` status marker. */
export const LUMP_FOLLOWUP_COMMIT_PREFIX = 'LUMP followup: ';

/** Git trailer key of followup commits (`LUMP-Followup: <lumpName> - <contextName>`). */
export const LUMP_FOLLOWUP_TRAILER_KEY = 'LUMP-Followup';

const CONTEXT_NAME_CHAR = '[A-Za-z0-9_-]';

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Appends the `LUMP-Followup: <lumpName> - <contextName>` trailer to `message` unless it already names the context. */
export function formatFollowupCommitMessage(input: {
  message: string;
  lumpName: string;
  contextName: string;
}): string {
  const { message, lumpName, contextName } = input;
  if (parseFollowupCommitContexts({ message, lumpName }).includes(contextName)) return message;
  return appendCommitTrailer({ message, trailer: `${LUMP_FOLLOWUP_TRAILER_KEY}: ${lumpName} - ${contextName}` });
}

/**
 * Unique context names after `LUMP-Followup: <lumpName> - ` or legacy `LUMP followup: <lumpName> - ` in `message`,
 * in order of appearance and end-bounded on `[A-Za-z0-9_-]`.
 */
export function parseFollowupCommitContexts(input: { message: string; lumpName: string }): string[] {
  const keys = [`${LUMP_FOLLOWUP_TRAILER_KEY}: `, LUMP_FOLLOWUP_COMMIT_PREFIX].map(escapeRegExp).join('|');
  const pattern = new RegExp(
    `(?:${keys})${escapeRegExp(input.lumpName)} - (${CONTEXT_NAME_CHAR}+)(?!${CONTEXT_NAME_CHAR})`,
    'g',
  );
  return [...new Set([...input.message.matchAll(pattern)].map((match) => match[1]!))];
}
