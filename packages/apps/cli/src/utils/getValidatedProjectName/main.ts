import type { Failure, Success } from '@lumpcode/core';

import type { ProjectName } from '../../types/TaggedIds';
import { getProjectName } from '../getProjectName';
import { validateLumpcodeProjectRoot } from '../validateLumpcodeProjectRoot';

/** Checks that `projectRoot` is a Lumpcode project root (`.lumpcode/` + git), then reads `projectName` from `project.json`. */
export async function getValidatedProjectName(input: {
  projectRoot: string;
  localConfigFolderPath: string;
}): Promise<Success<ProjectName> | Failure<string>> {
  const validation = await validateLumpcodeProjectRoot({ cwd: input.projectRoot });
  if (!validation.success) return validation;
  return getProjectName(input);
}
