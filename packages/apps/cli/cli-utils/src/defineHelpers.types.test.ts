/**
 * define* helpers from @lumpcode/cli-utils (canonical consumer home) — D1–D10.
 * D4 / D6 (defineCommand / defineCommandModule) are in defineCommandOptions.types.test.ts.
 */
import { describe, it, expectTypeOf } from 'vitest';
import type {
  BranchFn,
  GitAddCommitFn,
  GitCommitMessageFn,
  GitPushFn,
  SetupFn,
  TeardownFn,
} from '@lumpcode/core';
import {
  defineBranchFn,
  defineCommandSetup,
  defineCommandTeardown,
  defineConfig,
  defineContextMatchFn,
  defineContextOptionsFn,
  defineGetContextListFn,
  defineGitAddCommitFn,
  defineGitCommitMessageFn,
  defineGitPushFn,
  defineSetupFn,
  defineTeardownFn,
  type ContextMatchFn,
  type GetContextListFn,
  type LumpJsConfig,
} from '@lumpcode/cli-utils';

type V = { model?: string; myHookFlag: boolean };
type RV = { model?: string; newChat?: boolean; stepOnly: number };

describe('define* helpers @lumpcode/cli-utils (D1–D10)', () => {
  it('D1: defineConfig<V, RV> returns LumpJsConfig<V, RV>; excess keys error', () => {
    const cfg = defineConfig<V, RV>({
      baseBranch: 'main',
      lumpVariables: { myHookFlag: true, model: 'auto' },
      workflow: async ({ lumpVariables }) => {
        expectTypeOf(lumpVariables).toEqualTypeOf<V>();
        return { variables: { stepOnly: 1, newChat: true, model: 'auto' } };
      },
    });
    expectTypeOf(cfg).toEqualTypeOf<LumpJsConfig<V, RV>>();
    expectTypeOf(cfg.lumpVariables).toEqualTypeOf<V | undefined>();

    defineConfig<V, RV>({
      // @ts-expect-error — closed V
      lumpVariables: { myHookFlag: true, notALumpKey: 1 },
      workflow: async () => {},
    });
  });

  it('D7: lump-only define* refine V without forcing RV', () => {
    const setup = defineCommandSetup<V>((params) => {
      expectTypeOf(params.lumpVariables).toEqualTypeOf<V>();
      return {};
    });
    const teardown = defineCommandTeardown<V>((params) => {
      expectTypeOf(params.lumpVariables).toEqualTypeOf<V>();
    });
    const setupFn = defineSetupFn<V>((params) => {
      expectTypeOf(params.lumpVariables).toEqualTypeOf<V>();
      return {};
    });
    const teardownFn = defineTeardownFn<V>((params) => {
      expectTypeOf(params.lumpVariables).toEqualTypeOf<V>();
    });
    const branch = defineBranchFn<V>((params) => {
      expectTypeOf(params.lumpVariables).toEqualTypeOf<V>();
      return 'b';
    });
    const getList = defineGetContextListFn<V>((params) => {
      expectTypeOf(params.lumpVariables).toEqualTypeOf<V>();
      expectTypeOf(params.discoveryBranch).toEqualTypeOf<string>();
      return [];
    });
    const commitMsg = defineGitCommitMessageFn<V>((params) => {
      expectTypeOf(params.lumpVariables).toEqualTypeOf<V>();
      return 'm';
    });
    const match = defineContextMatchFn<V>((params) => {
      expectTypeOf(params.lumpVariables).toEqualTypeOf<V>();
      expectTypeOf(params.discoveryBranch).toEqualTypeOf<string>();
      return { contextName: 'c', filePathVariableName: 'F' };
    });
    expectTypeOf(setup).toEqualTypeOf<SetupFn<V>>();
    expectTypeOf(teardown).toEqualTypeOf<TeardownFn<V>>();
    expectTypeOf(setupFn).toEqualTypeOf<SetupFn<V>>();
    expectTypeOf(teardownFn).toEqualTypeOf<TeardownFn<V>>();
    expectTypeOf(branch).toEqualTypeOf<BranchFn<V>>();
    expectTypeOf(getList).toEqualTypeOf<GetContextListFn<V>>();
    expectTypeOf(commitMsg).toEqualTypeOf<GitCommitMessageFn<V>>();
    expectTypeOf(match).toEqualTypeOf<ContextMatchFn<V>>();
  });

  it('D8: git / contextOptions helpers stay unparameterized', () => {
    const addCommit = defineGitAddCommitFn((input) =>
      ({ success: true as const, data: `git add . && git commit -m ${input.commitMessage}` }),
    );
    const push = defineGitPushFn(() => ({ success: true as const, data: 'git push' }));
    const opts = defineContextOptionsFn(() => undefined);
    expectTypeOf(addCommit).toEqualTypeOf<GitAddCommitFn>();
    expectTypeOf(push).toEqualTypeOf<GitPushFn>();
    void opts;
    // @ts-expect-error — no new type params on defineGitAddCommitFn
    defineGitAddCommitFn<V>(() => ({ success: true as const, data: 'git add' }));
  });

  it('D9: defineConfig without type args stays assignable', () => {
    const cfg = defineConfig({
      baseBranch: 'main',
      lumpVariables: { anything: 1 },
      workflow: async () => ({ variables: { alsoAnything: true } }),
    });
    expectTypeOf(cfg).toMatchTypeOf<LumpJsConfig>();
  });

  it('D10: erasure guard — return is LumpJsConfig<V, RV> not bare LumpJsConfig', () => {
    const cfg = defineConfig<V, RV>({
      lumpVariables: { myHookFlag: true },
      workflow: async () => ({ variables: { stepOnly: 1 } }),
    });
    expectTypeOf(cfg).toEqualTypeOf<LumpJsConfig<V, RV>>();
    expectTypeOf(cfg).not.toEqualTypeOf<LumpJsConfig>();
  });
});

describe('dynamic-discovery-branch author discoveryBranch types (G1t/G2t)', () => {
  it('G1t/G2t: author GetContextListFn / ContextMatchFn require discoveryBranch', () => {
    const getList = defineGetContextListFn<V>((params) => {
      expectTypeOf(params.discoveryBranch).toEqualTypeOf<string>();
      return [];
    });
    const match = defineContextMatchFn<V>((params) => {
      expectTypeOf(params.discoveryBranch).toEqualTypeOf<string>();
      return { contextName: 'c', filePathVariableName: 'F' };
    });
    expectTypeOf(getList).toEqualTypeOf<GetContextListFn<V>>();
    expectTypeOf(match).toEqualTypeOf<ContextMatchFn<V>>();
  });
});
