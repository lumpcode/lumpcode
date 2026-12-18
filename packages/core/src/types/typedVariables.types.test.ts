/**
 * Type-level contracts for dual-bag `<V, RV>` and lump-only `<V>` generics.
 * Source of truth: backlog typed-lump-and-step-variables testPlan §5.1–5.2.
 */
import * as path from 'node:path';
import ts from 'typescript';
import { describe, expect, it, expectTypeOf } from 'vitest';
import type {
  Agent,
  AgentResult,
  AgentSession,
  AgentCommandFn,
  BranchFn,
  CommandOutputEvent,
  ContextResult,
  RunLumpFailureData,
  GetContextListFn,
  GetContextListFnInput,
  LumpTrigger,
  GitAddCommitFn,
  GitCommitMessageFn,
  GitCommitMessageFnInput,
  GitPushFn,
  HistoryEntry,
  JsonObject,
  PromptOptions,
  Shell,
  ShellOptions,
  ShellResult,
  TeardownWorkspaceFn,
  WorkflowFn,
  WorkflowResult,
} from './index';
import type { RunLumpInput, runLump } from '../usages/runLump/main';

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
      getContextListFn: () => [],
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
      getContextListFn: () => [],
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
      getContextListFn: () => [],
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

  it('C10: GetContextListFn / input refine lumpVariables', () => {
    type Input = GetContextListFnInput<V>;
    expectTypeOf<Input['lumpVariables']>().toEqualTypeOf<V>();
    const fn: GetContextListFn<V> = (params) => {
      expectTypeOf(params.lumpVariables).toEqualTypeOf<V>();
      return [];
    };
    void fn;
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
  it('G3t: core GetContextListFnInput has no discoveryBranch (dynamic-discovery-branch)', () => {
    type Input = GetContextListFnInput<V>;
    // @ts-expect-error discoveryBranch must not exist on core GetContextListFnInput
    type _NoDiscovery = Input['discoveryBranch'];
  });

  it('G5t: core GetContextListFnInput carries trigger: cron | run', () => {
    type Input = GetContextListFnInput<V>;
    expectTypeOf<Input['trigger']>().toEqualTypeOf<LumpTrigger>();
    expectTypeOf<LumpTrigger>().toEqualTypeOf<'cron' | 'run'>();
  });

  it('G4t: core RunLumpInput.baseBranch remains string (dynamic-discovery-branch)', () => {
    expectTypeOf<RunLumpInput['baseBranch']>().toEqualTypeOf<string>();
  });
});

describe('workflow API types', () => {
  it('WorkflowFn infers lumpVariables and variables', () => {
    const workflowOnly: RunLumpInput<V, RV> = {
      projectRoot: '/tmp',
      baseBranch: 'main',
      branchFn: () => 'b',
      getContextListFn: () => [],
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
    const missing: RunLumpInput = { projectRoot: '/tmp', baseBranch: 'main', branchFn: () => 'b', getContextListFn: () => [] };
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

  // Compiled at run time: WorkflowInput has no once until the impl stage. workflow-once: unskip in the impl stage.
  it.skip('WorkflowInput.once returns a promise of the callback value and takes a fn without argument', () => {
    expect(semanticErrors(`import type { WorkflowInput } from './index';
declare const input: WorkflowInput;
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
const one = input.once(() => 1);
export const isNumber: Equal<typeof one, Promise<number>> = true;
const text = input.once(async () => 'x', 'k');
export const isString: Equal<typeof text, Promise<string>> = true;
// @ts-expect-error fn takes no argument
export const withArg = input.once((value: number) => value);
// @ts-expect-error the key is a string
export const numericKey = input.once(() => 1, 2);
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
      expectTypeOf(agent.session({ command, sessionId: 's' })).toEqualTypeOf<Promise<AgentSession>>();
      expectTypeOf(agent.prompt('hi')).toEqualTypeOf<Promise<AgentResult>>();
    };
    void checkCalls;

    // @ts-expect-error authors never pass a signal to shell
    type _ShellSignal = ShellOptions['signal'];
    // @ts-expect-error authors never pass a signal to a prompt
    type _PromptSignal = PromptOptions['signal'];
  });
});
