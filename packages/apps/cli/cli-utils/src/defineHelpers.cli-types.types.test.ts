/**
 * Same `define*` call patterns against `@lumpcode/cli-types`:
 * package must remain importable and signatures match `@lumpcode/cli-utils`.
 * `defineCommand` / `defineCommandModule` are in `defineCommandOptions.types.test.ts`.
 */
import {
  defineConfig,
  type LumpJsConfig,
} from '@lumpcode/cli-types';
import { describe, expectTypeOf, it } from 'vitest';

type V = { model?: string; myHookFlag: boolean };
type RV = { model?: string; newChat?: boolean; stepOnly: number };

describe('soft-align @lumpcode/cli-types define* (S1–S2)', () => {
  it('S2: package remains importable', async () => {
    await expect(import('@lumpcode/cli-types')).resolves.toBeTypeOf('object');
  });

  it('S1: defineConfig accepts <V, RV>', () => {
    const cfg = defineConfig<V, RV>({
      lumpVariables: { myHookFlag: true, model: 'auto' },
      contexts: [],
      workflow: async ({ lumpVariables }) => {
        expectTypeOf(lumpVariables).toEqualTypeOf<V>();
        return { message: 'ok' };
      },
    });
    expectTypeOf(cfg).toEqualTypeOf<LumpJsConfig<V, RV>>();
  });
});
