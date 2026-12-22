import type { LumpName } from '../../types';

/** True when `value` is a valid lump folder name (non-empty, trimmed, no path separators, not `.` or `..`). */
export function isLumpName(value: unknown): value is LumpName {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed !== value) return false;
  if (value.includes('/') || value.includes('\\') || value.includes('\0')) return false;
  return value !== '.' && value !== '..';
}
