/**
 * define* helpers from @lumpcode/cli-utils (canonical consumer home) — D1–D10.
 */
import { describe, it, expectTypeOf } from 'vitest';
import type {
  BranchFn,
  CommandFn,
  GitAddCommitFn,
  GitCommitMessageFn,
  GitPushFn,
  SetupFn,
  TeardownFn,
} from '@lumpcode/core';
import {
  defineBranchFn,
  defineCommand,
  defineCommandModule,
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
  type CommandModule,
  type ContextMatchFn,
  type GetContextListFn,
  type LumpJsConfig,
} from '@lumpcode/cli-utils';

type V = { model?: string; myHookFlag: boolean };
type SV = { model?: string; newChat?: boolean; stepOnly: number };

describe('define* helpers @lumpcode/cli-utils (D1–D10)', () => {
  it('D1: defineConfig<V, SV> returns LumpJsConfig<V, SV>; excess keys error', () => {
    const cfg = defineConfig<V, SV>({
      baseBranch: 'main',
      lumpVariables: { myHookFlag: true, model: 'auto' },
      workflow: async ({ lumpVariables }) => {
        expectTypeOf(lumpVariables).toEqualTypeOf<V>();
        return { variables: { stepOnly: 1, newChat: true, model: 'auto' } };
      },
    });
    expectTypeOf(cfg).toEqualTypeOf<LumpJsConfig<V, SV>>();
    expectTypeOf(cfg.lumpVariables).toEqualTypeOf<V | undefined>();

    defineConfig<V, SV>({
      // @ts-expect-error — closed V
      lumpVariables: { myHookFlag: true, notALumpKey: 1 },
      workflow: async () => {},
    });
  });

  it('D4: defineCommand preserves CommandFn<V, SV>', () => {
    const fn = defineCommand<V, SV>((params) => {
      expectTypeOf(params.lumpVariables).toEqualTypeOf<V>();
      expectTypeOf(params.stepVariables).toEqualTypeOf<SV | undefined>();
      return { executable: 'echo', args: [] };
    });
    expectTypeOf(fn).toEqualTypeOf<CommandFn<V, SV>>();
  });

  it('D6: defineCommandModule<V, SV> does not erase to bare CommandModule', () => {
    const mod = defineCommandModule<V, SV>({
      command: (params) => {
        expectTypeOf(params.lumpVariables).toEqualTypeOf<V>();
        expectTypeOf(params.stepVariables).toEqualTypeOf<SV | undefined>();
        return { executable: 'echo', args: [] };
      },
      setup: (params) => {
        expectTypeOf(params.lumpVariables).toEqualTypeOf<V>();
        return {};
      },
      teardown: (params) => {
        expectTypeOf(params.lumpVariables).toEqualTypeOf<V>();
      },
    });
    expectTypeOf(mod).toEqualTypeOf<CommandModule<V, SV>>();
    expectTypeOf(mod.command).toEqualTypeOf<CommandFn<V, SV>>();
  });

  it('D7: lump-only define* refine V without forcing SV', () => {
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

  it('D10: erasure guard — return is LumpJsConfig<V, SV> not bare LumpJsConfig', () => {
    const cfg = defineConfig<V, SV>({
      lumpVariables: { myHookFlag: true },
      workflow: async () => ({ variables: { stepOnly: 1 } }),
    });
    expectTypeOf(cfg).toEqualTypeOf<LumpJsConfig<V, SV>>();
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
