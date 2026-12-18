import type { LumpVariables, JsonObject } from '@lumpcode/core';

import type { LumpAgentCommand } from '../../../src/types/LumpAgentConfig';
import type { LumpJsConfig } from '../../../src/types/LumpJsConfig';

/**
 * Types a lump config: infers `V` from `lumpVariables` and `CV` (the context variables) from
 * `contexts`, so `workflow` sees both typed, and `C` from `agent.command`, so `agent.options` is typed
 * by the preset or module. Explicit `<V, RV, CV>` still works.
 * `L` only keeps `lumpVariables` required in the result when the config sets it, so a lump is
 * reused in one spread: `{ ...base, lumpVariables: { ...base.lumpVariables, key } }`.
 */
export function defineConfig<
  V extends LumpVariables = LumpVariables,
  RV extends JsonObject = JsonObject,
  CV extends JsonObject = JsonObject,
  L extends V | undefined = V | undefined,
  C extends LumpAgentCommand = LumpAgentCommand,
>(
  config: LumpJsConfig<V, RV, CV, C> & { lumpVariables?: L },
): undefined extends L ? LumpJsConfig<V, RV, CV> : LumpJsConfig<V, RV, CV> & { lumpVariables: V } {
  return config as never;
}
