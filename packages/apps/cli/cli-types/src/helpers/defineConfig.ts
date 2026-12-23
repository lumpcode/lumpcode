import type { JsonObject, JsonValue, LumpVariables } from '@lumpcode/core';

import type { LumpAgentCommand } from '../../../src/types/LumpAgentConfig';
import type { LumpJsConfig } from '../../../src/types/LumpJsConfig';

/**
 * Types a lump config: infers `V` from `lumpVariables`, `CV` from `contexts`, `C` from
 * `agent.command`, `P` from `prepare` into `workflow`/`finish`, and `FR` from `finish` into
 * `followup`. Explicit `<V, RV, CV>` still works.
 * `L` only keeps `lumpVariables` required in the result when the config sets it, so a lump is
 * reused in one spread: `{ ...base, lumpVariables: { ...base.lumpVariables, key } }`.
 */
export function defineConfig<
  V extends LumpVariables = LumpVariables,
  RV extends JsonObject = JsonObject,
  CV extends JsonObject = JsonObject,
  L extends V | undefined = V | undefined,
  C extends LumpAgentCommand = LumpAgentCommand,
  P = void,
  FR extends JsonValue = JsonValue,
>(
  config: LumpJsConfig<V, RV, CV, C, P, FR> & { lumpVariables?: L },
): undefined extends L
  ? LumpJsConfig<V, RV, CV, C, P, FR>
  : LumpJsConfig<V, RV, CV, C, P, FR> & { lumpVariables: V } {
  return config as never;
}
