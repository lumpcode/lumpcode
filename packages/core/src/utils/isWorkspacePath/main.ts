import type { WorkspacePath } from '../../types';

/** True when `value` is a non-empty filesystem path usable as a workspace path. */
export function isWorkspacePath(value: unknown): value is WorkspacePath {
  return typeof value === 'string' && value.trim().length > 0 && !value.includes('\0');
}
