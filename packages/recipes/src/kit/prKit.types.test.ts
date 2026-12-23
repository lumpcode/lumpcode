/**
 * Type contracts for the open-pr-once kit helpers: `openPr` / `listenPrComments` are exported from
 * `@lumpcode/recipes` and `lumpcode`, and compile inside a `claude-code` preset lump's `followup`.
 */
import * as path from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const RECIPES_ROOT = path.join(__dirname, '..', '..');

/** Type-checks one in-memory module next to this folder (`@lumpcode/*` and `lumpcode` mapped to sources). */
function semanticErrors(source: string): string[] {
  const fileName = path.join(__dirname, '__pr_kit_probe__.ts');
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2020,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    skipLibCheck: true,
    noEmit: true,
    baseUrl: RECIPES_ROOT,
    paths: {
      '@lumpcode/cli-utils': ['../apps/cli/cli-utils/src/index.ts'],
      '@lumpcode/cli-types': ['../apps/cli/cli-types/src/index.ts'],
      '@lumpcode/core': ['../core/src/index.ts'],
      '@lumpcode/recipes': ['./src/index.ts'],
      'lumpcode': ['../apps/cli-meta/src/index.ts'],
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

// Compiled at run time: the kit exports land with the impl. open-pr-once: unskip in the impl stage.
describe.skip('PR kit types (open-pr-once)', () => {
  it('exports openPr, listenPrComments and their types from @lumpcode/recipes and lumpcode, the same ones', () => {
    expect(semanticErrors(`${EQUAL}
import * as Recipes from '@lumpcode/recipes';
import * as Meta from 'lumpcode';
export const openPrSame: Equal<typeof Meta.openPr, typeof Recipes.openPr> = true;
export const listenSame: Equal<typeof Meta.listenPrComments, typeof Recipes.listenPrComments> = true;
export const result: Equal<Recipes.OpenPrResult, { id: string; url: string; created: boolean }> = true;
export const resultMeta: Equal<Meta.OpenPrResult, Recipes.OpenPrResult> = true;
export const input: Equal<Meta.OpenPrInput, Recipes.OpenPrInput> = true;
export const ctx: Equal<Meta.OpenPrContext, Recipes.OpenPrContext> = true;
export const listenInput: Equal<Meta.ListenPrCommentsInput, Recipes.ListenPrCommentsInput> = true;
export const listener: Equal<Meta.PrCommentsListener, { stop(): void }> = true;
export const comment: Equal<Meta.PrReviewComment, {
  id: string; body: string; commitSha: string; path?: string; line?: number; author: string; createdAt: string; url: string;
}> = true;
export const prId: Equal<Recipes.ListenPrCommentsInput['prId'], string> = true;
export const keepsOld = Recipes.openPrPostTeardown;
`)).toEqual([]);
  }, 60_000);

  it('openPr, once and listenPrComments compile in a claude-code preset followup (no AO contravariance error)', () => {
    expect(semanticErrors(`${EQUAL}
import { defineConfig, listenPrComments, openPr, type OpenPrResult, type PrReviewComment } from 'lumpcode';
export const config = defineConfig({
  contexts: [{ name: 'a', variables: { FILE: 'src/a.ts' } }],
  agent: { command: 'claude-code' },
  workflow: async () => ({ variables: { note: 'x' } }),
  async followup({ branch, contexts, workspacePath, once, state, onClose, log, git }) {
    if (!branch) return;
    const pr = await once(() => openPr({ provider: 'github', branch, contexts, workspacePath }), 'open-pr');
    const typed: Equal<typeof pr, OpenPrResult> = true;
    const custom = await openPr({
      provider: 'github',
      branch,
      contexts,
      workspacePath,
      lumpName: 'other',
      draftOnFailure: false,
      title: ({ contexts: list }) => list.map((c) => c.context.variables.FILE).join(', '),
      body: ({ branch: b }) => b.baseBranch,
    });
    listenPrComments({ provider: 'github', prId: pr.id, branch, workspacePath, state, onClose, log }, async (comment) => {
      const c: Equal<typeof comment, PrReviewComment> = true;
      const target = await contexts.ofCommit(comment.commitSha);
      if (!target) return;
      await target.agent.session({ name: 'impl', options: { outputDetail: 'quiet' } });
      await git.commit({ message: 'fix: ' + comment.body, context: target });
      await git.push();
      void c;
    });
    // @ts-expect-error prId is the provider-neutral string id
    listenPrComments({ provider: 'github', prId: 42, branch, workspacePath, state }, () => undefined);
    // @ts-expect-error an unsupported provider
    void openPr({ provider: 'gitlab', branch, contexts, workspacePath });
    void typed; void custom;
  },
});
`)).toEqual([]);
  }, 60_000);
});
