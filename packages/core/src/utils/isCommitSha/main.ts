import type { CommitSha } from '../../types';

const COMMIT_SHA_PATTERN = /^[0-9a-f]{4,64}$/i;

/** True when `value` is a git commit SHA (4 to 64 hex characters, covering abbreviated, SHA-1, and SHA-256 hashes). */
export function isCommitSha(value: unknown): value is CommitSha {
  return typeof value === 'string' && COMMIT_SHA_PATTERN.test(value);
}
