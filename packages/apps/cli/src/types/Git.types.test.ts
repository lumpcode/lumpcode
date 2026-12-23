/**
 * Type contracts for `WorkflowInput.git` (git-input): `Git<never>` across `@lumpcode/core`,
 * `@lumpcode/cli-types` and `lumpcode`, and `createGit` stays out of `LumpJsConfig`.
 */
import * as path from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const CLI_ROOT = path.join(__dirname, '..', '..');

/** Type-checks one in-memory module next to this folder (`@lumpcode/*` and `lumpcode` mapped to sources) and returns its error messages. */
function semanticErrors(source: string): string[] {
  const fileName = path.join(__dirname, '__git_input_probe__.ts');
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2020,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    skipLibCheck: true,
    noEmit: true,
    baseUrl: CLI_ROOT,
    paths: {
      '@lumpcode/cli-utils': ['./cli-utils/src/index.ts'],
      '@lumpcode/cli-types': ['./cli-types/src/index.ts'],
      '@lumpcode/core': ['../../core/src/index.ts'],
      '@lumpcode/recipes': ['../../recipes/src/index.ts'],
      'lumpcode': ['../cli-meta/src/index.ts'],
    },
  };
  const host = ts.createCompilerHost(options);
  const { getSourceFile, fileExists, readFile } = host;
  host.fileExists = (f) => f === fileName || fileExists(f);
  host.readFile = (f) => (f === fileName ? source : readFile(f));
  host.getSourceFile = (f, ...rest) =>
    f === fileName ? ts.createSourceFile(f, source, ts.ScriptTarget.ES2020, true) : getSourceFile(f, ...rest);
  const program = ts.createProgram([fileName], options, host);
  return program
    .getSemanticDiagnostics(program.getSourceFile(fileName))
    .map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
}

const header = `type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
type FollowupContextShape = { name: string; variables: Record<string, string> };
`;

// Compiled at run time: WorkflowInput.git lands with the impl. git-input: unskip in the impl stage.
describe('WorkflowInput.git (git-input)', () => {
  it.skip('is Git<never> in @lumpcode/core, @lumpcode/cli-types and lumpcode', () => {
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

  it.skip('a kit helper taking git: Git accepts WorkflowInput.git and Git<FollowupContextShape>', () => {
    expect(semanticErrors(`${header}
import type { Git, WorkflowInput } from 'lumpcode';
declare function kitHelper(input: { git: Git }): Promise<void>;
declare const workflowInput: WorkflowInput;
declare const followupGit: Git<FollowupContextShape>;
export const fromWorkflow = kitHelper({ git: workflowInput.git });
export const fromFollowup = kitHelper({ git: followupGit });
`)).toEqual([]);
  }, 60_000);

  it.skip('RunLumpInput.createGit is optional and LumpJsConfig omits it', () => {
    expect(semanticErrors(`${header}
import type { CreateGitInput, Git, RunLumpInput } from '@lumpcode/core';
import type { LumpJsConfig } from 'lumpcode';
export const createGit: Equal<RunLumpInput['createGit'], ((input: CreateGitInput) => Git<never>) | undefined> = true;
export const omitted: Equal<'createGit' extends keyof LumpJsConfig ? true : false, false> = true;
`)).toEqual([]);
  }, 60_000);
});
