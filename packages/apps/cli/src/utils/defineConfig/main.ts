import { LumpVariables, JsonObject } from "@lumpcode/core";
import type { LumpAgentCommand, LumpJsConfig } from "../../types";

/**
 * Same signature as the cli-types `defineConfig`: infers `V` from `lumpVariables`, `CV` from
 * `contexts` and `C` from `agent.command` (types `agent.options`); `L` keeps `lumpVariables` required in the result when the config sets it.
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
