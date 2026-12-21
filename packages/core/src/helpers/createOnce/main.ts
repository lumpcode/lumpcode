import type { Logger, Once } from '../../types';

type Entry = {
  firstCallbackSource: string;
  promise: Promise<unknown>;
};

export function createOnce(input: { logger?: Logger } = {}): Once {
  const { logger } = input;
  const entries = new Map<string, Entry>();
  const warnedKeysForBatch = new Set<string>();

  return function once<T>(fn: () => T | Promise<T>, key = 'default'): Promise<T> {
    const stored = entries.get(key);
    if (stored !== undefined) {
      if (!warnedKeysForBatch.has(key) && fn.toString() !== stored.firstCallbackSource) {
        warnedKeysForBatch.add(key);
        logger?.warn(
          `once: key "${key}" was first used with a different callback; returning its stored value.`,
        );
      }
      return stored.promise as Promise<T>;
    }

    const promise = (async () => fn())();
    const entry: Entry = { firstCallbackSource: fn.toString(), promise };
    entries.set(key, entry);
    promise.catch(() => {
      if (entries.get(key) === entry) entries.delete(key);
    });
    return promise;
  };
}
