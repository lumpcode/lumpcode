/**
 * Type contracts for the PR kit helpers: `openPr` / `listenPrComments` are exported from
 * `@lumpcode/recipes` and `lumpcode`, and compile inside a `claude-code` preset lump's `finish` and `followup`.
 */
import { describe, expect, it } from 'vitest';

import { semanticErrors as probe } from './testing/semanticErrors';

const semanticErrors = (source: string) => probe(source, '__pr_kit_probe__.ts');

const EQUAL = 'type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;';

describe('PR kit types (open-pr-once)', () => {
  it('exports openPr, listenPrComments and their types from @lumpcode/recipes and lumpcode, the same ones', () => {
    expect(semanticErrors(`${EQUAL}
import * as Recipes from '@lumpcode/recipes';
import * as Meta from 'lumpcode';
export const openPrSame: Equal<typeof Meta.openPr, typeof Recipes.openPr> = true;
export const listenSame: Equal<typeof Meta.listenPrComments, typeof Recipes.listenPrComments> = true;
export const result: Equal<Recipes.OpenPrResult, { succeeded: true; id: string; url: string; created: boolean } | { succeeded: false; error: string }> = true;
export const resultMeta: Equal<Meta.OpenPrResult, Recipes.OpenPrResult> = true;
export const input: Equal<Meta.OpenPrInput, Recipes.OpenPrInput> = true;
export const ctx: Equal<Meta.OpenPrContext, Recipes.OpenPrContext> = true;
export const listenInput: Equal<Meta.ListenPrCommentsInput, Recipes.ListenPrCommentsInput> = true;
export const listener: Equal<Meta.PrCommentsListener, { stop(): void }> = true;
export const comment: Equal<Meta.PrReviewComment, {
  id: string; body: string; commitSha: string; path?: string; line?: number; author: string; createdAt: string; url: string;
}> = true;
export const prId: Equal<Recipes.ListenPrCommentsInput['prId'], string> = true;
export const providers: Equal<Recipes.OpenPrProvider, 'github'> = true;
export const providersMeta: Equal<typeof Meta.OPEN_PR_PROVIDERS, typeof Recipes.OPEN_PR_PROVIDERS> = true;
// @ts-expect-error openPrPostTeardown was removed: open the PR in finish with openPr
export const removed = Recipes.openPrPostTeardown;
`)).toEqual([]);
  }, 60_000);

  it('openPr works in finish (flowing finishResult into followup) and in followup with listenPrComments', () => {
    expect(semanticErrors(`${EQUAL}
import { defineConfig, listenPrComments, openPr, type OpenPrResult, type PrReviewComment } from 'lumpcode';
export const config = defineConfig({
  contexts: [{ name: 'a', variables: { FILE: 'src/a.ts' } }],
  agent: { command: 'claude-code' },
  async prepare() {
    return { token: 'ok' };
  },
  async workflow({ prepareResult }) {
    const t: Equal<typeof prepareResult, { token: string }> = true;
    void t;
    return { variables: { note: 'x' } };
  },
  async finish({ branch, contexts, workspacePath, prepareResult, signal }) {
    void prepareResult.token;
    if (!branch) return;
    return openPr({ provider: 'github', branch, contexts, workspacePath, signal });
  },
  async followup({ branch, contexts, finishResult, workspacePath, state, onClose, log, git }) {
    if (!branch) return;
    const fromFinish: Equal<typeof finishResult, OpenPrResult | undefined> = true;
    void fromFinish;
    if (!finishResult?.succeeded) return;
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
    listenPrComments({ provider: 'github', prId: finishResult.id, branch, workspacePath, state, onClose, log }, async (comment) => {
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
    void custom;
  },
});
`)).toEqual([]);
  }, 60_000);
});
