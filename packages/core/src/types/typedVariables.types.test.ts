/**
 * Type-level contracts for dual-bag `<V, RV>` and lump-only `<V>` generics.
 * Source of truth: backlog typed-lump-and-step-variables testPlan §5.1–5.2.
 */
import * as path from 'node:path';

import ts from 'typescript';
import { describe, expect, expectTypeOf, it } from 'vitest';

import type { runLump, RunLumpInput } from '../usages/runLump/main';
import type {
  Agent,
  AgentCommandFn,
  AgentResult,
  AgentSession,
  BranchFn,
  CommandOutputEvent,
  ContextResult,
  GitAddCommitFn,
  GitCommitMessageFn,
  GitCommitMessageFnInput,
  GitPushFn,
  HistoryEntry,
  JsonObject,
  PromptOptions,
  RunLumpFailureData,
  Shell,
  ShellOptions,
  ShellResult,
  TeardownWorkspaceFn,
  WorkflowFn,
  WorkflowResult,
} from './index';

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

/** Refined lump bag */
type V = { model?: string; myHookFlag: boolean };

/** Refined result variables — intentionally different from V (proves independence) */
type RV = { model?: string; newChat?: boolean; stepOnly: number };

describe('core dual-bag <V, RV> (C5–C8)', () => {
  it('C5: RunLumpInput / runLump accept dual bags', () => {
    const input: RunLumpInput<V, RV> = {
      projectRoot: '/tmp',
      baseBranch: 'main',
      lumpVariables: { myHookFlag: true, model: 'auto' },
      branchFn: () => 'lump/x',
      contexts: () => [],
      workflow: async () => ({ variables: { stepOnly: 2 } }),
    };
    expectTypeOf(input.lumpVariables).toEqualTypeOf<V | undefined>();
    expectTypeOf(input.workflow).toEqualTypeOf<WorkflowFn<V, RV>>();
    expectTypeOf<typeof runLump<V, RV>>().toBeFunction();
  });

  it('C6: HistoryEntry refines both bags', () => {
    type Entry = HistoryEntry<V, RV>;
    expectTypeOf<Entry['lumpVariables']>().toEqualTypeOf<V>();
    expectTypeOf<Entry['variables']>().toEqualTypeOf<RV | undefined>();
    // @ts-expect-error stepVariables was renamed to variables
    type _NoStepVariables = Entry['stepVariables'];
  });

  it('C7: default type params keep untyped configs assignable', () => {
    const input: RunLumpInput = {
      projectRoot: '/tmp',
      baseBranch: 'main',
      lumpVariables: { anything: 1 },
      branchFn: () => 'b',
      contexts: () => [],
      workflow: async () => ({ variables: { alsoAnything: true } }),
    };
    expectTypeOf(input).toMatchTypeOf<RunLumpInput>();
  });

  it('C8: V and RV are independent (no RV extends V)', () => {
    type Independent = RunLumpInput<V, RV>;
    const ok: Independent = {
      projectRoot: '/tmp',
      baseBranch: 'main',
      lumpVariables: { myHookFlag: true },
      branchFn: () => 'b',
      contexts: () => [],
      workflow: async () => ({ variables: { stepOnly: 1, newChat: true } }),
    };
    void ok;
    // RV has keys absent from V and vice versa — must compile
    expectTypeOf<V>().not.toMatchTypeOf<RV>();
    expectTypeOf<RV>().not.toMatchTypeOf<V>();
  });
});

describe('core lump-only <V> (C9–C12)', () => {
  it('C9: BranchFn exposes lumpVariables: V only', () => {
    const branch: BranchFn<V> = (params) => {
      expectTypeOf(params.lumpVariables).toEqualTypeOf<V>();
      return 'branch';
    };
    void branch;
    // Must not require a second type parameter
    expectTypeOf<BranchFn<V>>().toBeFunction();
    // @ts-expect-error BranchFn is lump-only — no RV type parameter
    type _BranchNoRV = BranchFn<V, RV>;
  });

  it('C11: GitCommitMessageFn / input refine lumpVariables', () => {
    type Input = GitCommitMessageFnInput<V>;
    expectTypeOf<Input['lumpVariables']>().toEqualTypeOf<V>();
    const fn: GitCommitMessageFn<V> = (params) => {
      expectTypeOf(params.lumpVariables).toEqualTypeOf<V>();
      return 'msg';
    };
    void fn;
  });

  it('C12: git add+commit / push fns stay unparameterized', () => {
    expectTypeOf<GitAddCommitFn>().toBeFunction();
    expectTypeOf<GitPushFn>().toBeFunction();
    // @ts-expect-error GitAddCommitFn must not accept type parameters
    type _NoAddCommitParam = GitAddCommitFn<V>;
    // @ts-expect-error GitPushFn must not accept type parameters
    type _NoPushParam = GitPushFn<V>;
  });
});

describe('dynamic-discovery-branch core type guards (G3t/G4t)', () => {
  // Compiled at run time: ContextsInput replaces GetContextListFnInput in the impl stage.
  // contexts: unskip in the impl stage.
  it('C10, G3t, G5t: ContextsInput carries projectRoot, discoveryBranch, trigger, files() and refines lumpVariables', () => {
    expect(semanticErrors(`import type { BranchName, CodeBasePath, ContextsFn, ContextsInput, LumpTrigger, ProjectRoot } from './index';
type V = { model?: string; myHookFlag: boolean };
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
type Input = ContextsInput<V>;
export const lumpVariables: Equal<Input['lumpVariables'], V> = true;
export const projectRoot: Equal<Input['projectRoot'], ProjectRoot> = true;
export const discoveryBranch: Equal<Input['discoveryBranch'], BranchName> = true;
export const trigger: Equal<Input['trigger'], LumpTrigger> = true;
export const triggers: Equal<LumpTrigger, 'cron' | 'run'> = true;
export const files: Equal<Input['files'], () => Promise<CodeBasePath[]>> = true;
// @ts-expect-error the eager codeBasePaths list is gone: call files()
export type NoCodeBasePaths = Input['codeBasePaths'];
export const fn: ContextsFn<{ FILE: string }, V> = async ({ files, lumpVariables }) =>
  (await files()).map((file) => ({ name: String(lumpVariables.myHookFlag), variables: { FILE: file.path } }));
`)).toEqual([]);
  }, 60_000);

  it('G4t: core RunLumpInput.baseBranch remains string (dynamic-discovery-branch)', () => {
    expectTypeOf<RunLumpInput['baseBranch']>().toEqualTypeOf<string>();
  });
});

describe('workflow API types', () => {
  it('WorkflowFn infers lumpVariables and variables', () => {
    // Without the sourcing field, which the contexts impl stage renames.
    const workflowOnly: Omit<RunLumpInput<V, RV>, 'getContextListFn' | 'contexts'> = {
      projectRoot: '/tmp',
      baseBranch: 'main',
      branchFn: () => 'b',
      workflow: async (input) => {
        expectTypeOf(input.lumpVariables).toEqualTypeOf<V>();
        expectTypeOf(input.signal).toEqualTypeOf<AbortSignal>();
        expectTypeOf(input.agent).toEqualTypeOf<Agent>();
        expectTypeOf(input.shell).toEqualTypeOf<Shell>();
        return { variables: { stepOnly: 1, newChat: true }, message: 'done' };
      },
    };
    expectTypeOf(workflowOnly.workflow).toEqualTypeOf<WorkflowFn<V, RV>>();
    expectTypeOf<NonNullable<RunLumpInput<V, RV>['createAgent']>>().toBeFunction();
    expectTypeOf<RunLumpInput<V, RV>['timeoutMillis']>().toEqualTypeOf<number | undefined>();
  });

  it('WorkflowResult<RV> types variables and rejects a non-JSON value', () => {
    expectTypeOf<WorkflowResult<RV>['variables']>().toEqualTypeOf<RV | undefined>();
    expectTypeOf<WorkflowResult['variables']>().toEqualTypeOf<JsonObject | undefined>();
    const ok: WorkflowResult<RV> = { variables: { stepOnly: 1 } };
    void ok;
    // @ts-expect-error stepOnly is a number in RV
    const wrongType: WorkflowResult<RV> = { variables: { stepOnly: 'one' } };
    void wrongType;
    // @ts-expect-error a function is not a JSON value
    const notJson: WorkflowResult = { variables: { fn: () => 1 } };
    void notJson;
    // @ts-expect-error RV must extend JsonObject
    type _NotJsonRV = WorkflowResult<{ when: Date }>;
  });

  it('RunLumpInput requires workflow and has no steps', () => {
    // @ts-expect-error workflow is required
    const missing: RunLumpInput = { projectRoot: '/tmp', baseBranch: 'main', branchFn: () => 'b', contexts: [] };
    void missing;
    // @ts-expect-error steps was removed
    type _NoSteps = RunLumpInput['steps'];
  });

  // Compiled at run time: the @ts-expect-error lines only hold once contextRunState is gone.
  it('WorkflowInput, CreateAgentInput and BranchFn carry no context run state', () => {
    expect(semanticErrors(`import type { BranchFn, CreateAgentInput, WorkflowInput } from './index';
// @ts-expect-error contextRunState was removed in 0.12.0
export type NoWorkflowState = WorkflowInput['contextRunState'];
// @ts-expect-error contextRunState was removed in 0.12.0
export type NoAgentState = CreateAgentInput['contextRunState'];
// @ts-expect-error contextRunStateList was removed in 0.12.0
export type NoBranchStates = Parameters<BranchFn>[0]['contextRunStateList'];
export const branch: BranchFn = ({ contextList, lumpVariables }) => String(contextList.length) + String(lumpVariables);
`)).toEqual([]);
  }, 60_000);

  it('WorkflowInput has prepareResult (no once) and PrepareFn / FinishFn / FollowupInput carry P and FR', () => {
    expect(semanticErrors(`import type { FinishFn, FollowupInput, JsonObject, PrepareFn, WorkflowInput } from './index';
type V = { flag: boolean };
type CV = { FILE: string };
type RV = { count: number };
type P = { close: () => Promise<void> };
type FR = { prId: string };
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
declare const input: WorkflowInput<V, CV, JsonObject, P>;
export const hasPrepareResult: Equal<typeof input.prepareResult, P> = true;
// @ts-expect-error once was removed from WorkflowInput in favor of prepare/finish
export type NoWorkflowOnce = WorkflowInput['once'];
export const prep: PrepareFn<V, CV, P> = async ({ contexts, lumpVariables }) => {
  void contexts[0]?.variables.FILE;
  void lumpVariables.flag;
  return { close: async () => {} };
};
export const fin: FinishFn<V, RV, CV, P, FR> = async ({ branch, contexts, prepareResult, failed }) => {
  void branch?.name;
  void contexts[0]?.result.variables?.count;
  void failed;
  await prepareResult.close();
  return { prId: '1' };
};
declare const follow: FollowupInput<V, RV, CV, JsonObject, FR>;
export const hasFinishResult: Equal<typeof follow.finishResult, FR | undefined> = true;
`)).toEqual([]);
  }, 60_000);

  // Compiled at run time: Contexts, CV and JSON context variables land in the impl stage.
  // contexts: unskip in the impl stage.
  it('Contexts<CV, LV> is a list or a function, WorkflowInput<V, CV> types context.variables, variables are JSON', () => {
    expect(semanticErrors(`import type { Context, Contexts, JsonObject, WorkflowInput } from './index';
import type { RunLumpInput } from '../usages/runLump/main';
type V = { testCommand: string };
type CV = { FILE: string; meta: { size: number; tags: string[] } };
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
const one: Context<CV> = { name: 'a', variables: { FILE: 'a.ts', meta: { size: 1, tags: [] } } };
export const list: Contexts<CV, V> = [one];
export const sync: Contexts<CV, V> = ({ lumpVariables }) => [{ ...one, name: lumpVariables.testCommand }];
export const later: Contexts<CV, V> = async ({ files }) => (await files()).map(() => one);
// @ts-expect-error FILE is a string in CV
export const wrong: Contexts<CV, V> = [{ name: 'a', variables: { FILE: 1, meta: { size: 1, tags: [] } } }];
declare const input: WorkflowInput<V, CV>;
export const file: Equal<typeof input.context.variables.FILE, string> = true;
export const size: Equal<typeof input.context.variables.meta.size, number> = true;
export const lump: Equal<typeof input.lumpVariables, V> = true;
declare const untyped: WorkflowInput;
export const json: Equal<typeof untyped.context, Context> = true;
export const nested: Context = { name: 'n', variables: { a: { b: [1, 'x', null, { c: true }] } } };
// @ts-expect-error a Date is not a JSON value
export const dated: Context = { name: 'd', variables: { when: new Date() } };
// @ts-expect-error a function is not a JSON value
export const withFn: Context = { name: 'f', variables: { run: () => 1 } };
// @ts-expect-error CV must extend JsonObject
export type NotJsonCV = Context<{ when: Date }>;
export const input3: Pick<RunLumpInput<V, JsonObject, CV>, 'contexts' | 'discoveryBranch'> = { contexts: list, discoveryBranch: 'dev' };
`)).toEqual([]);
  }, 60_000);

  it('history, events, shell, and context results match the contract', () => {
    expectTypeOf<HistoryEntry<V, RV>['kind']>().toEqualTypeOf<
      'prompt' | 'shell' | 'workflow'
    >();
    expectTypeOf<HistoryEntry<V, RV>['workflowResult']>().toEqualTypeOf<WorkflowResult<RV> | undefined>();
    expectTypeOf<CommandOutputEvent['kind']>().toEqualTypeOf<'start' | 'chunk' | 'end' | 'log' | 'workflowEnd'>();
    expectTypeOf<Extract<CommandOutputEvent, { kind: 'start' }>['callKind']>().toEqualTypeOf<
      'prompt' | 'shell' | undefined
    >();
    expectTypeOf<Extract<CommandOutputEvent, { kind: 'end' }>['exitCode']>().toEqualTypeOf<
      number | null | undefined
    >();
    expectTypeOf<ContextResult<RV>['outcome']>().toEqualTypeOf<'pushed' | 'notPushed' | 'failed' | 'aborted'>();
    expectTypeOf<ContextResult<RV>['result']['succeeded']>().toEqualTypeOf<boolean>();
    expectTypeOf<ContextResult<RV>['result']['variables']>().toEqualTypeOf<RV | undefined>();
    expectTypeOf<RunLumpFailureData['contextResults']>().toEqualTypeOf<ContextResult[] | undefined>();
    type WorkspaceHookInput = Parameters<TeardownWorkspaceFn>[0];
    expectTypeOf<WorkspaceHookInput['contextResults']>().toEqualTypeOf<ContextResult[]>();

    const shell = null as unknown as Shell;
    const agent = null as unknown as Agent;
    const command = null as unknown as AgentCommandFn;
    // Not called: these values are null, and expectTypeOf evaluates its argument.
    const checkCalls = () => {
      expectTypeOf(shell('echo ok')).toEqualTypeOf<Promise<ShellResult>>();
      expectTypeOf(shell({ executable: 'echo', args: ['ok'] })).toEqualTypeOf<Promise<ShellResult>>();
      expectTypeOf(agent.session()).toEqualTypeOf<Promise<AgentSession>>();
      expectTypeOf(agent.session(command, { model: 'auto' })).toEqualTypeOf<Promise<AgentSession>>();
      expectTypeOf(agent.session({ command, name: 's' })).toEqualTypeOf<Promise<AgentSession>>();
      expectTypeOf(agent.prompt('hi')).toEqualTypeOf<Promise<AgentResult>>();
    };
    void checkCalls;

    // @ts-expect-error authors never pass a signal to shell
    type _ShellSignal = ShellOptions['signal'];
    // @ts-expect-error authors never pass a signal to a prompt
    type _PromptSignal = PromptOptions['signal'];
  });
});
