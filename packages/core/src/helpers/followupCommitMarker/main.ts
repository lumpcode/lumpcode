/** Marker prefix of followup commits; never matches the run's `LUMP: ` status marker. */
export const LUMP_FOLLOWUP_COMMIT_PREFIX = 'LUMP followup: ';

/** Git trailer key of followup commits (`LUMP-Followup: <lumpName> - <contextName>`). */
export const LUMP_FOLLOWUP_TRAILER_KEY = 'LUMP-Followup';

const CONTEXT_NAME_CHAR = '[A-Za-z0-9_-]';

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Appends ` - LUMP followup: <lumpName> - <contextName>` to line 1 of `message`, keeping body lines verbatim. */
export function formatFollowupCommitMessage(input: {
  message: string;
  lumpName: string;
  contextName: string;
}): string {
  const [firstLine = '', ...body] = input.message.split('\n');
  const marked = `${firstLine.trimEnd()} - ${LUMP_FOLLOWUP_COMMIT_PREFIX}${input.lumpName} - ${input.contextName}`;
  return [marked, ...body].join('\n');
}

/** Every context name after `LUMP followup: <lumpName> - ` in `message`, end-bounded on `[A-Za-z0-9_-]`. */
export function parseFollowupCommitContexts(input: { message: string; lumpName: string }): string[] {
  const prefix = `${LUMP_FOLLOWUP_COMMIT_PREFIX}${input.lumpName} - `;
  const pattern = new RegExp(`${escapeRegExp(prefix)}(${CONTEXT_NAME_CHAR}+)(?!${CONTEXT_NAME_CHAR})`, 'g');
  return [...input.message.matchAll(pattern)].map((match) => match[1]!);
}
