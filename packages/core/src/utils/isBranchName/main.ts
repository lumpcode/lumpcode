import type { BranchName } from '../../types';

// Matches git-check-ref-format disallowed characters (ASCII control chars, DEL, space, ~ ^ : ? * [ \).
// eslint-disable-next-line no-control-regex
const FORBIDDEN_BRANCH_CHARS = /[\x00-\x20\x7f~^:?*[\\]/;

/** True when `value` is a valid concrete git branch name (not empty, not a glob pattern). */
export function isBranchName(value: unknown): value is BranchName {
  if (typeof value !== 'string' || value.length === 0) return false;
  if (value === '@' || value.startsWith('/') || value.endsWith('/') || value.endsWith('.')) return false;
  if (value.includes('//') || value.includes('..') || value.includes('@{')) return false;
  if (FORBIDDEN_BRANCH_CHARS.test(value)) return false;

  const segments = value.split('/');
  for (const segment of segments) {
    if (segment.length === 0 || segment.startsWith('.') || segment.endsWith('.lock')) {
      return false;
    }
  }
  return true;
}
