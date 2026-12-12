/**
 * Type-level defineConfig cases (CLI-local helper). Identity runtime tests stay in unit.test.ts.
 */
import { describe, it, expectTypeOf } from 'vitest';
import type { LumpJsConfig } from '../../types';
import { defineConfig } from './main';

type V = { model?: string; myHookFlag: boolean };
type RV = { model?: string; newChat?: boolean; stepOnly: number };

describe('defineConfig types (CLI)', () => {
  it('defineConfig<V, RV> returns LumpJsConfig<V, RV> without erasing bags', () => {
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

    // @ts-expect-error — workflow is required
    defineConfig<V, RV>({ lumpVariables: { myHookFlag: true } });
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
