import type { ContextsFn, JsonObject, LumpVariables } from '@lumpcode/core';

/**
 * What a kit helper (`matchFiles`, `fromPathTemplate`) returns: a `ContextsFn`. The intersection
 * is for inference only: TypeScript skips a generic call returning a plain function type when it
 * first infers `defineConfig`'s arguments, so `CV` would fall back to `JsonObject` in `workflow`.
 */
export type ContextsKitFn<
    CV extends JsonObject = JsonObject,
    LV extends LumpVariables = LumpVariables,
> = ContextsFn<CV, LV> & { readonly kit?: true };
