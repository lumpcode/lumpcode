import type { DueItemId } from '../../types/TaggedIds';

const DUE_ITEM_ID_PATTERN = /^cron-[A-Za-z0-9_-]+-\d{8}T\d{6}Z-\d+$/;

/** True when `value` is a valid cron due item id (`cron-<group>-<UTC>-<cyclePosition>`). */
export function isDueItemId(value: unknown): value is DueItemId {
  return typeof value === 'string' && DUE_ITEM_ID_PATTERN.test(value);
}
