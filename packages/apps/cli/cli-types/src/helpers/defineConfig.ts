import type { LumpVariables, JsonObject } from '@lumpcode/core';

import type { LumpJsConfig } from '../../../src/types/LumpJsConfig';

/**
 * Types a lump config: infers `V` from `lumpVariables` and `CV` (the context variables) from
 * `contexts`, so `workflow` sees both typed. Explicit `<V, RV, CV>` still works.
 * `L` only keeps `lumpVariables` required in the result when the config sets it, so a lump is
 * reused in one spread: `{ ...base, lumpVariables: { ...base.lumpVariables, key } }`.
 */
export function defineConfig<
  V extends LumpVariables = LumpVariables,
  RV extends JsonObject = JsonObject,
  CV extends JsonObject = JsonObject,
  L extends V | undefined = V | undefined,
>(
  config: LumpJsConfig<V, RV, CV> & { lumpVariables?: L },
): undefined extends L ? LumpJsConfig<V, RV, CV> : LumpJsConfig<V, RV, CV> & { lumpVariables: V } {
  return config as never;
}
