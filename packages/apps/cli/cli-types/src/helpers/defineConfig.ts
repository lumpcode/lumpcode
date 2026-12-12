import type { LumpVariables, JsonObject } from '@lumpcode/core';

import type { LumpJsConfig } from '../../../src/types/LumpJsConfig';

export function defineConfig<
  V extends LumpVariables = LumpVariables,
  RV extends JsonObject = JsonObject,
>(config: NoInfer<LumpJsConfig<V, RV>>): LumpJsConfig<V, RV> {
  return config;
}
