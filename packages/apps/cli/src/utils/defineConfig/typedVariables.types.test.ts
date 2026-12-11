/**
 * Type-level defineConfig cases (CLI-local helper). Identity runtime tests stay in unit.test.ts.
 */
import { describe, it, expectTypeOf } from 'vitest';
import type { LumpJsConfig } from '../../types';
import { defineConfig } from './main';

type V = { model?: string; myHookFlag: boolean };
type SV = { model?: string; newChat?: boolean; stepOnly: number };

describe('defineConfig types (CLI)', () => {
  it('defineConfig<V, SV> returns LumpJsConfig<V, SV> without erasing bags', () => {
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

    // @ts-expect-error — workflow is required
    defineConfig<V, SV>({ lumpVariables: { myHookFlag: true } });
  });

  it('untyped defineConfig remains assignable (defaults)', () => {
    const untyped = defineConfig({
      baseBranch: 'main',
      lumpVariables: { anything: 1 },
      workflow: async () => ({ variables: { alsoAnything: true } }),
    });
    expectTypeOf(untyped).toMatchTypeOf<LumpJsConfig>();
  });
});
