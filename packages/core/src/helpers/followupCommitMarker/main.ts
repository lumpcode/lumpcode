/** Marker prefix of followup commits; never matches the run's `LUMP: ` status marker. */
export const LUMP_FOLLOWUP_COMMIT_PREFIX = 'LUMP followup: ';

/** Appends ` - LUMP followup: <lumpName> - <contextName>` to line 1 of `message`, keeping body lines verbatim. */
export function formatFollowupCommitMessage(_input: {
  message: string;
  lumpName: string;
  contextName: string;
}): string {
  throw new Error('not implemented');
}

/** Every context name after `LUMP followup: <lumpName> - ` in `message`, end-bounded on `[A-Za-z0-9_-]`. */
export function parseFollowupCommitContexts(_input: { message: string; lumpName: string }): string[] {
  throw new Error('not implemented');
}
