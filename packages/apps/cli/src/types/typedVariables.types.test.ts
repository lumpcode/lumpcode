/**
 * Type-level contracts for CLI authoring types (A1–A6).
 * Source of truth: backlog typed-lump-and-step-variables testPlan §5.3.
 */
import { describe, it, expectTypeOf } from 'vitest';
import type { CommandFn, SetupFn, TeardownFn, WorkflowFn } from '@lumpcode/core';
import type { CommandModule } from './CommandModule';
import type { ContextMatchFn } from './ContextMatchFn';
import type { LumpJsConfig } from './LumpJsConfig';
import type { PostSetupWorkspaceFn } from './PostSetupWorkspaceFn';
import type { PostTeardownWorkspaceFn } from './PostTeardownWorkspaceFn';

type V = { model?: string; myHookFlag: boolean };
type SV = { model?: string; newChat?: boolean; stepOnly: number };

describe('CLI authoring types <V, SV> (A1–A6)', () => {
  it('A1: LumpJsConfig<V, SV> accepts refined bags and requires workflow', () => {
    const workflow: WorkflowFn<V, SV> = async ({ lumpVariables }) => {
      expectTypeOf(lumpVariables).toEqualTypeOf<V>();
      return { variables: { stepOnly: 1, newChat: true, model: 'auto' } };
    };
    const config: LumpJsConfig<V, SV> = {
      baseBranch: 'main',
      lumpVariables: { myHookFlag: true, model: 'auto' },
      workflow,
    };
    expectTypeOf(config.lumpVariables).toEqualTypeOf<V | undefined>();

    // @ts-expect-error — workflow is required
    const noWorkflow: LumpJsConfig<V, SV> = { lumpVariables: { myHookFlag: true } };
    void noWorkflow;
  });

  it('A4: CommandModule command is dual-generic; setup/teardown lump-only', () => {
    const command: CommandFn<V, SV> = (params) => {
      expectTypeOf(params.lumpVariables).toEqualTypeOf<V>();
      expectTypeOf(params.stepVariables).toEqualTypeOf<SV | undefined>();
      return { executable: 'echo', args: [] };
    };
    const setup: SetupFn<V> = (params) => {
      expectTypeOf(params.lumpVariables).toEqualTypeOf<V>();
      return {};
    };
    const teardown: TeardownFn<V> = (params) => {
      expectTypeOf(params.lumpVariables).toEqualTypeOf<V>();
    };
    const mod: CommandModule<V, SV> = { command, setup, teardown };
    expectTypeOf(mod.command).toEqualTypeOf<CommandFn<V, SV>>();
    expectTypeOf(mod.setup).toEqualTypeOf<SetupFn<V> | undefined>();
    expectTypeOf(mod.teardown).toEqualTypeOf<TeardownFn<V> | undefined>();
  });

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
    const mod: CommandModule = {
      command: () => ({ executable: 'echo', args: [] }),
    };
    expectTypeOf(config).toMatchTypeOf<LumpJsConfig>();
    expectTypeOf(mod).toMatchTypeOf<CommandModule>();
  });

  it('post workspace hooks carry V', () => {
    const postSetup: PostSetupWorkspaceFn<V> = (input) => {
      expectTypeOf(input.lumpVariables).toEqualTypeOf<V>();
      expectTypeOf(input.workspacePath).toEqualTypeOf<string>();
      return { command: 'npm i' };
    };
    const postTeardown: PostTeardownWorkspaceFn<V> = (input) => {
      expectTypeOf(input.lumpVariables).toEqualTypeOf<V>();
    };
    const config: LumpJsConfig<V, SV> = {
      lumpVariables: { myHookFlag: true },
      postSetupWorkspaceFn: postSetup,
      postTeardownWorkspaceFn: postTeardown,
      workflow: async () => {},
    };
    expectTypeOf(config.postSetupWorkspaceFn).toEqualTypeOf<
      LumpJsConfig<V, SV>['postSetupWorkspaceFn']
    >();
  });
});
