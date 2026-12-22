import type { ContextName } from '../../types';

const VALID_CONTEXT_NAME = /^[A-Za-z0-9_-]+$/;

/** True when `value` is a valid context identifier (`[A-Za-z0-9_-]+`). */
export function isContextName(value: unknown): value is ContextName {
  return typeof value === 'string' && VALID_CONTEXT_NAME.test(value);
}
