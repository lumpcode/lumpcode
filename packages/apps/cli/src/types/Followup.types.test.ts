/**
 * Type contracts for `followup` in `LumpJsConfig` / `defineConfig` (followup-api): `V`, `CV`, `RV`
 * and `AgentOptionsOf<C>` flow into `FollowupInput`, and every package exports the `Followup*` types.
 */
import * as path from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const CLI_ROOT = path.join(__dirname, '..', '..');

/** Type-checks one in-memory module next to this folder (`@lumpcode/*` and `lumpcode` mapped to sources) and returns its error messages. */
function semanticErrors(source: string): string[] {
  const fileName = path.join(__dirname, '__followup_probe__.ts');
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

const EQUAL = 'type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;';

// Compiled at run time: `followup` and the `Followup*` types land with the impl. followup-api: unskip in the impl stage.
describe('followup types (followup-api)', () => {
  it('exports every Followup* type from core, cli-types, cli-utils and lumpcode, the same types', () => {
    expect(semanticErrors(`${EQUAL}
import type * as Core from '@lumpcode/core';
import type * as CliTypes from '@lumpcode/cli-types';
import type * as CliUtils from '@lumpcode/cli-utils';
import type * as Meta from 'lumpcode';
export const input: Equal<CliTypes.FollowupInput, Core.FollowupInput> = true;
export const inputUtils: Equal<CliUtils.FollowupInput, Core.FollowupInput> = true;
export const inputMeta: Equal<Meta.FollowupInput, Core.FollowupInput> = true;
export const fn: Equal<CliTypes.FollowupFn, Core.FollowupFn> = true;
export const ctx: Equal<CliTypes.FollowupContext, Core.FollowupContext> = true;
export const ctxs: Equal<CliTypes.FollowupContexts, Core.FollowupContexts> = true;
export const branch: Equal<Meta.FollowupBranch, Core.FollowupBranch> = true;
export const state: Equal<Meta.FollowupState, Core.FollowupState> = true;
export const reason: Equal<Meta.FollowupCloseReason, 'merged' | 'branchDeleted' | 'closed'> = true;
export const prepIn: Equal<Meta.PrepareInput, Core.PrepareInput> = true;
export const prepFn: Equal<Meta.PrepareFn, Core.PrepareFn> = true;
export const finIn: Equal<Meta.FinishInput, Core.FinishInput> = true;
export const finFn: Equal<Meta.FinishFn, Core.FinishFn> = true;
export const finBranch: Equal<Meta.FinishBranch, Core.FinishBranch> = true;
export const finCtx: Equal<Meta.FinishContext, Core.FinishContext> = true;
`)).toEqual([]);
  }, 60_000);

  it('pins the FollowupInput shape of the umbrella Interfaces section', () => {
    expect(semanticErrors(`${EQUAL}
import type {
  BranchName, FollowupBranch, FollowupContext, FollowupInput, Git, JsonValue, ProjectRoot, Shell, WorkspacePath,
} from '@lumpcode/core';
type I = FollowupInput;
export const branch: Equal<I['branch'], FollowupBranch | undefined> = true;
export const branchName: Equal<FollowupBranch['name'], BranchName> = true;
export const isClosed: Equal<FollowupBranch['isClosed'], () => Promise<boolean>> = true;
export const projectRoot: Equal<I['projectRoot'], ProjectRoot> = true;
export const workspacePath: Equal<I['workspacePath'], WorkspacePath> = true;
export const shell: Equal<I['shell'], Shell> = true;
export const git: Equal<I['git'], Git<FollowupContext>> = true;
export const close: Equal<I['close'], () => Promise<void>> = true;
declare const i: I;
export const once: Promise<number> = i.once(() => 1, 'key');
export const onceDefault: Promise<{ a: string[] }> = i.once(async () => ({ a: ['x'] }));
export const stateGet: Promise<JsonValue | undefined> = i.state.get('k');
export const ofCommit: Promise<FollowupContext | undefined> = i.contexts.ofCommit('abc');
export const first: FollowupContext | undefined = i.contexts[0];
i.onClose(({ reason }) => { const r: 'merged' | 'branchDeleted' | 'closed' = reason; void r; });
export const locked: Promise<string> = i.lock(async () => 'x');
// @ts-expect-error contexts are read-only
i.contexts.push(i.contexts[0]!);
// @ts-expect-error once stores JSON only
void i.once(() => new Date());
`)).toEqual([]);
  }, 60_000);

  it('defineConfig infers V, CV, RV and the preset options inside followup (CLI defineConfig)', () => {
    expect(semanticErrors(`${EQUAL}
import type { Git } from '@lumpcode/core';
import { defineConfig } from '../utils/defineConfig';
export const config = defineConfig({
  lumpVariables: { reviewer: 'bot', retries: 2 },
  contexts: [{ name: 'a', variables: { FILE: 'src/a.ts' } }],
  agent: { command: 'claude-code' },
  workflow: async () => ({ variables: { prNumber: 3 } }),
  async followup({ lumpVariables, contexts, git, branch }) {
    const bag: Equal<typeof lumpVariables, { reviewer: string; retries: number }> = true;
    const [target] = contexts;
    if (!target) return;
    const file: Equal<typeof target.context.variables.FILE, string> = true;
    const kept: Git = git;
    const session = await target.agent.session({ name: 'impl', options: { outputDetail: 'quiet' } });
    // @ts-expect-error an option the claude-code preset does not take
    await target.agent.session({ name: 'impl', options: { notAnOption: true } });
    // @ts-expect-error a key absent from the context variables
    void target.context.variables.OTHER;
    await git.commit({ message: 'fix: review', context: target });
    void bag; void file; void kept; void session; void branch?.name;
  },
});
`)).toEqual([]);
  }, 60_000);

  it('RV types the context results; a non-function followup is rejected', () => {
    expect(semanticErrors(`${EQUAL}
import { defineConfig } from '../utils/defineConfig';
type RV = { prNumber: number };
export const typed = defineConfig<{ x: number }, RV>({
  lumpVariables: { x: 1 },
  contexts: [],
  workflow: async () => ({ variables: { prNumber: 1 } }),
  async followup({ contexts }) {
    const variables = contexts[0]?.result.variables;
    const pr: Equal<NonNullable<typeof variables>['prNumber'], number> = true;
    void pr;
  },
});
export const bad = defineConfig({
  contexts: [],
  workflow: async () => undefined,
  // @ts-expect-error followup is a function
  followup: './followup.ts',
});
`)).toEqual([]);
  }, 60_000);

  it('the cli-types defineConfig types followup identically', () => {
    expect(semanticErrors(`${EQUAL}
import { defineConfig } from '@lumpcode/cli-types';
import { defineConfig as fromUtils } from '@lumpcode/cli-utils';
import type { FollowupFn } from '@lumpcode/cli-types';
const followup: FollowupFn<{ reviewer: string }> = async ({ lumpVariables }) => { void lumpVariables.reviewer; };
export const config = defineConfig({
  lumpVariables: { reviewer: 'bot' },
  contexts: [{ name: 'a', variables: { FILE: 'a' } }],
  workflow: async () => undefined,
  followup,
});
export const same = fromUtils({
  lumpVariables: { reviewer: 'bot' },
  contexts: [{ name: 'a', variables: { FILE: 'a' } }],
  workflow: async () => undefined,
  async followup({ lumpVariables, contexts }) {
    const bag: Equal<typeof lumpVariables, { reviewer: string }> = true;
    const file: Equal<NonNullable<typeof contexts[0]>['context']['variables']['FILE'], string> = true;
    void bag; void file;
  },
});
`)).toEqual([]);
  }, 60_000);
});
