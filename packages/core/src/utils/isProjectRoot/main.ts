import type { ProjectRoot } from '../../types';

/** True when `value` is a non-empty filesystem path usable as a project root. */
export function isProjectRoot(value: unknown): value is ProjectRoot {
  return typeof value === 'string' && value.trim().length > 0 && !value.includes('\0');
}
