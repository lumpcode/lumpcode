import type { LumpExecutionId } from '../../types/TaggedIds';

const LUMP_EXECUTION_ID_PATTERN = /^le-[A-Za-z0-9_-]+$/;

/** True when `value` is a valid LumpExecution id (`le-[A-Za-z0-9_-]+`). */
export function isLumpExecutionId(value: unknown): value is LumpExecutionId {
  return typeof value === 'string' && LUMP_EXECUTION_ID_PATTERN.test(value);
}
