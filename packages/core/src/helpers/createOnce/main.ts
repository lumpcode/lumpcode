import type { Logger, Once } from '../../types';

type Entry = {
    /** Source text of the first callback stored for the key. */
    source: string;
    promise: Promise<unknown>;
};

/**
 * The batch's once store: `once(fn, key = 'default')` runs `fn` on the first call with a key
 * and returns its stored value on every later call. Concurrent calls share the in-flight promise.
 * A throw or rejection stores nothing: every waiter gets the error, the next call reruns `fn`.
 * Values stay in memory, never persisted.
 */
export function createOnce(input: { logger?: Logger } = {}): Once {
    const { logger } = input;
    const entries = new Map<string, Entry>();
    // Per key for the whole batch: a rejection that empties a key does not reset it.
    const warnedKeys = new Set<string>();

    return function once<T>(fn: () => T | Promise<T>, key = 'default'): Promise<T> {
        const stored = entries.get(key);
        if (stored !== undefined) {
            if (!warnedKeys.has(key) && fn.toString() !== stored.source) {
                warnedKeys.add(key);
                logger?.warn(
                    `once: key "${key}" was first used with a different callback; returning its stored value.`,
                );
            }
            return stored.promise as Promise<T>;
        }

        const promise = (async () => fn())();
        const entry: Entry = { source: fn.toString(), promise };
        entries.set(key, entry);
        promise.catch(() => {
            if (entries.get(key) === entry) entries.delete(key);
        });
        return promise;
    };
}
