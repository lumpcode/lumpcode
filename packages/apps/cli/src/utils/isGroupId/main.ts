import type { GroupId } from '../../types/TaggedIds';

const GROUP_ID_PATTERN = /^[A-Za-z0-9_-]+$/;

/** True when `value` is a valid group id (`[A-Za-z0-9_-]+`). */
export function isGroupId(value: unknown): value is GroupId {
  return typeof value === 'string' && GROUP_ID_PATTERN.test(value);
}
