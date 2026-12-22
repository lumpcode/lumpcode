import type { ProjectName } from '../../types/TaggedIds';

const PROJECT_NAME_PATTERN = /^[A-Za-z0-9_-]+$/;

/** True when `value` is a valid project name (`[A-Za-z0-9_-]+`). */
export function isProjectName(value: unknown): value is ProjectName {
  return typeof value === 'string' && PROJECT_NAME_PATTERN.test(value);
}
