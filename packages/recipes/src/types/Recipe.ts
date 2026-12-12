import type { LumpJsConfig, LumpVariables, JsonObject } from '@lumpcode/cli-utils';

export type Recipe<
    Options,
    V extends LumpVariables = LumpVariables,
    RV extends JsonObject = JsonObject,
> = (options: Options) => LumpJsConfig<V, RV>;

/** Identity helper — must preserve a generic `<V, RV>` function signature. */
export function defineRecipe<R extends (options: never) => LumpJsConfig>(
    recipe: R,
): R {
    return recipe;
}
