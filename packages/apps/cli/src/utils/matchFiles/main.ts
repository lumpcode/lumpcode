import type {
    CodeBasePath,
    Context,
    ContextsInput,
    JsonObject,
    LumpVariables,
    Maybe,
    MaybePromise,
} from '@lumpcode/core';

import type { ContextsKitFn } from '../../types/ContextsKitFn';

/**
 * Kit helper: a `contexts` function that walks `input.files()` in order and keeps what `match`
 * returns (`null` or `undefined`: no context for that file). Same name: variables and options
 * merge shallowly, the later match wins, the first match fixes the order.
 */
export function matchFiles<
    CV extends JsonObject = JsonObject,
    LV extends LumpVariables = LumpVariables,
>(
    match: (file: CodeBasePath, input: ContextsInput<LV>) => MaybePromise<Maybe<Context<CV>>>,
): ContextsKitFn<CV, LV> {
    return async (input) => {
        const byName = new Map<string, Context<CV>>();
        for (const file of await input.files()) {
            const matched = await match(file, input);
            if (matched == null) continue;
            const current = byName.get(matched.name);
            const options = current?.options || matched.options
                ? { ...current?.options, ...matched.options }
                : undefined;
            byName.set(matched.name, {
                name: matched.name,
                variables: { ...current?.variables, ...matched.variables } as CV,
                ...(options ? { options } : {}),
            });
        }
        return [...byName.values()];
    };
}
