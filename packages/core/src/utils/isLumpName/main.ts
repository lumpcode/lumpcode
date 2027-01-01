import type { LumpName } from '../../types';

const VALID_LUMP_NAME = /^[A-Za-z0-9_-]+$/;

/** True when `value` is a valid lump folder name (`[A-Za-z0-9_-]+`). */
export function isLumpName(value: unknown): value is LumpName {
  return typeof value === 'string' && VALID_LUMP_NAME.test(value);
}
