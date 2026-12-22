import type { SessionId } from '../../types';

const CONTROL_CHARS = /[\0\r\n]/;

/** True when `value` is a non-empty agent session id without surrounding whitespace or control characters. */
export function isSessionId(value: unknown): value is SessionId {
  return typeof value === 'string'
    && value.length > 0
    && value.trim() === value
    && !CONTROL_CHARS.test(value);
}
