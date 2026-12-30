/**
 * Type contracts for `WorkflowInput.git`: `Git<never>` across `@lumpcode/core`,
 * `@lumpcode/cli-types` and `lumpcode`, and `createGit` stays out of `LumpJsConfig`.
 */
import { describe, expect, it } from 'vitest';

import { semanticErrors } from '../testing/semanticErrors';

const header = `type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
type FollowupContextShape = { name: string; variables: Record<string, string> };
`;

// Compiled at run time against the sources.
describe('WorkflowInput.git (git-input)', () => {
  it('is Git<never> in @lumpcode/core, @lumpcode/cli-types and lumpcode', () => {
    expect(semanticErrors(`${header}
import type { Git as CoreGit, WorkflowInput as CoreWorkflowInput } from '@lumpcode/core';
import type { Git as CliTypesGit, WorkflowInput as CliTypesWorkflowInput } from '@lumpcode/cli-types';
import type { Git as MetaGit, WorkflowInput as MetaWorkflowInput } from 'lumpcode';
export const core: Equal<CoreWorkflowInput['git'], CoreGit<never>> = true;
export const cliTypes: Equal<CliTypesWorkflowInput['git'], CliTypesGit<never>> = true;
export const meta: Equal<MetaWorkflowInput['git'], MetaGit<never>> = true;
export const sameCliTypes: Equal<CliTypesGit, CoreGit> = true;
export const sameMeta: Equal<MetaGit, CoreGit> = true;
`)).toEqual([]);
  }, 60_000);

  it('a kit helper taking git: Git accepts WorkflowInput.git and Git<FollowupContextShape>', () => {
    expect(semanticErrors(`${header}
import type { Git, WorkflowInput } from 'lumpcode';
declare function kitHelper(input: { git: Git }): Promise<void>;
declare const workflowInput: WorkflowInput;
declare const followupGit: Git<FollowupContextShape>;
export const fromWorkflow = kitHelper({ git: workflowInput.git });
export const fromFollowup = kitHelper({ git: followupGit });
`)).toEqual([]);
  }, 60_000);

  it('RunLumpInput.createGit is optional and LumpJsConfig omits it', () => {
    expect(semanticErrors(`${header}
import type { CreateGitInput, Git, RunLumpInput } from '@lumpcode/core';
import type { LumpJsConfig } from 'lumpcode';
export const createGit: Equal<RunLumpInput['createGit'], ((input: CreateGitInput) => Git<never>) | undefined> = true;
export const omitted: Equal<'createGit' extends keyof LumpJsConfig ? true : false, false> = true;
`)).toEqual([]);
  }, 60_000);
});
