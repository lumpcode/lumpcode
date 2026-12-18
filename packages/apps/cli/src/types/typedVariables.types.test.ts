/**
 * Type-level contracts for CLI authoring types (A1–A6; A4 is in AgentCommandModule.types.test.ts).
 * Source of truth: backlog typed-lump-and-step-variables testPlan §5.3.
 */
import * as path from 'node:path';
import ts from 'typescript';
import { describe, expect, it, expectTypeOf } from 'vitest';
import type { WorkflowFn } from '@lumpcode/core';
import type { AgentCommandModule } from './AgentCommandModule';
import type { ContextMatchFn } from './ContextMatchFn';
import type { LumpJsConfig } from './LumpJsConfig';
import type { PostTeardownWorkspaceFn } from './PostTeardownWorkspaceFn';

/** Type-checks one in-memory module next to this folder and returns its error messages. */
function semanticErrors(source: string): string[] {
  const fileName = path.join(__dirname, '__probe__.ts');
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2020,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    skipLibCheck: true,
    noEmit: true,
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

type V = { model?: string; myHookFlag: boolean };
type RV = { model?: string; newChat?: boolean; stepOnly: number };

describe('CLI authoring types <V, RV> (A1–A6)', () => {
  it('A1: LumpJsConfig<V, RV> accepts refined bags and requires workflow', () => {
    const workflow: WorkflowFn<V, RV> = async ({ lumpVariables }) => {
      expectTypeOf(lumpVariables).toEqualTypeOf<V>();
      return { variables: { stepOnly: 1, newChat: true, model: 'auto' } };
    };
    const config: LumpJsConfig<V, RV> = {
      baseBranch: 'main',
      lumpVariables: { myHookFlag: true, model: 'auto' },
      workflow,
    };
    expectTypeOf(config.lumpVariables).toEqualTypeOf<V | undefined>();

    // @ts-expect-error — workflow is required
    const noWorkflow: LumpJsConfig<V, RV> = { lumpVariables: { myHookFlag: true } };
    void noWorkflow;
  });

  // Compiled at run time: the @ts-expect-error lines check the fields LumpJsConfig rejects.
  it('A1: LumpJsConfig rejects module path strings and skipCommitAndPush', () => {
    expect(semanticErrors(`import type { LumpJsConfig } from './LumpJsConfig';
const workflow = async () => {};
// @ts-expect-error a function field takes a function, not a module path
export const pathWorkflow: LumpJsConfig = { workflow: './workflow.ts' };
// @ts-expect-error disabled is a boolean or a function, not a module path
export const pathDisabled: LumpJsConfig = { disabled: './off.ts', workflow };
// @ts-expect-error skipCommitAndPush was removed in 0.12.0
export const skip: LumpJsConfig = { skipCommitAndPush: true, workflow };
export const branch: LumpJsConfig = { baseBranch: 'main', workflow };
`)).toEqual([]);
  }, 60_000);

  // Compiled at run time: the @ts-expect-error lines only hold once setup / teardown are gone.
  it('A4: an AgentCommandModule literal with setup or teardown is a type error', () => {
    expect(semanticErrors(`import type { AgentCommandModule } from './AgentCommandModule';
const command = () => null;
// @ts-expect-error setup was removed in 0.12.0: createSession alone creates sessions
export const withSetup: AgentCommandModule = { command, setup: () => ({ sessionId: 'chat-1' }) };
// @ts-expect-error teardown was removed in 0.12.0
export const withTeardown: AgentCommandModule = { command, teardown: () => {} };
export const current: AgentCommandModule = { command, createSession: async () => 'chat-1' };
`)).toEqual([]);
  }, 60_000);

  it('A5: ContextMatchFn<V> refines lumpVariables', () => {
    const match: ContextMatchFn<V> = (params) => {
      expectTypeOf(params.lumpVariables).toEqualTypeOf<V>();
      return { contextName: 'c', filePathVariableName: 'FILE' };
    };
    void match;
  });

  it('A6: untyped defaults remain assignable', () => {
    const config: LumpJsConfig = {
      baseBranch: 'main',
      lumpVariables: { anything: 1 },
      workflow: async () => ({ variables: { alsoAnything: true } }),
    };
    const mod: AgentCommandModule = {
      command: () => ({ executable: 'echo', args: [] }),
    };
    expectTypeOf(config).toMatchTypeOf<LumpJsConfig>();
    expectTypeOf(mod).toMatchTypeOf<AgentCommandModule>();
  });

  it('postTeardownWorkspaceFn carries V', () => {
    const postTeardown: PostTeardownWorkspaceFn<V> = (input) => {
      expectTypeOf(input.lumpVariables).toEqualTypeOf<V>();
      expectTypeOf(input.workspacePath).toEqualTypeOf<string>();
      return { command: 'echo done' };
    };
    const config: LumpJsConfig<V, RV> = {
      lumpVariables: { myHookFlag: true },
      postTeardownWorkspaceFn: postTeardown,
      workflow: async () => {},
    };
    expectTypeOf(config.postTeardownWorkspaceFn).toEqualTypeOf<LumpJsConfig<V, RV>['postTeardownWorkspaceFn']>();
  });

  // Compiled at run time: the @ts-expect-error lines only hold once postSetupWorkspace* are gone.
  // workflow-once: unskip in the impl stage.
  it.skip('LumpJsConfig has no postSetupWorkspaceFn or postSetupWorkspaceCommand, the hook input no workspaceStrategy', () => {
    expect(semanticErrors(`import type { LumpJsConfig } from './LumpJsConfig';
import type { PostSetupWorkspaceFnInput } from './PostSetupWorkspaceFnInput';
const workflow = async () => {};
// @ts-expect-error postSetupWorkspaceFn was removed in 0.12.0: once in the workflow
export const withFn: LumpJsConfig = { postSetupWorkspaceFn: () => {}, workflow };
// @ts-expect-error postSetupWorkspaceCommand was removed in 0.12.0
export const withCommand: LumpJsConfig = { postSetupWorkspaceCommand: 'npm i', workflow };
// @ts-expect-error workspaceStrategy was removed in 0.12.0
export type NoStrategy = PostSetupWorkspaceFnInput['workspaceStrategy'];
`)).toEqual([]);
  }, 60_000);
});
