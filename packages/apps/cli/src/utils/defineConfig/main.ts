import { LumpVariables, JsonObject } from "@lumpcode/core";
import { LumpJsConfig } from "../../types";

export function defineConfig<
    V extends LumpVariables = LumpVariables,
    RV extends JsonObject = JsonObject,
>(config: NoInfer<LumpJsConfig<V, RV>>): LumpJsConfig<V, RV> {
    return config;
}
