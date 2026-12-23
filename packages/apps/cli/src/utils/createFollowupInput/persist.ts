import type { FollowupState, JsonValue, Logger, MaybePromise } from '@lumpcode/core';

import type { FollowupRegistry } from '../followupRegistry';

/** Throws unless `value` is plain JSON (no `undefined`, functions, bigints, symbols, class instances, non-finite numbers). */
export function assertJsonValue(value: unknown, label = 'value'): asserts value is JsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number') {
    if (Number.isFinite(value)) return;
    throw new Error(`${label} is not JSON: ${value}`);
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertJsonValue(item, `${label}[${index}]`));
    return;
  }
  if (typeof value === 'object') {
    const proto = Object.getPrototypeOf(value) as unknown;
    if (proto !== Object.prototype && proto !== null) throw new Error(`${label} is not JSON: a ${value.constructor?.name ?? 'class'} instance`);
    for (const [key, item] of Object.entries(value)) assertJsonValue(item, `${label}.${key}`);
    return;
  }
  throw new Error(`${label} is not JSON: ${typeof value}`);
}

type PersistInput = { registry: FollowupRegistry; id: string; logger: Logger };

function stored(values: Record<string, JsonValue> | undefined, key: string): { found: boolean; value?: JsonValue } {
  return values && Object.hasOwn(values, key) ? { found: true, value: values[key] } : { found: false };
}

/** `once`: persisted in `record.once[key]`; concurrent callers share one call; a throw or non-JSON value stores nothing. */
export function createFollowupOnce({ registry, id, logger }: PersistInput) {
  const inFlight = new Map<string, Promise<JsonValue>>();
  const sources = new Map<string, string>();
  const warned = new Set<string>();

  function checkSource(key: string, source: string): void {
    const seen = sources.get(key);
    if (seen === undefined) sources.set(key, source);
    else if (seen !== source && !warned.has(key)) {
      warned.add(key);
      logger.warn(`once("${key}") got another callback than earlier in this process; the value stored under "${key}" is returned`);
    }
  }

  async function run(fn: () => MaybePromise<JsonValue>, key: string): Promise<JsonValue> {
    const existing = stored((await registry.read(id))?.once, key);
    if (existing.found) return existing.value!;
    const value = await fn();
    assertJsonValue(value, `once("${key}")`);
    await registry.update(id, (record) => ({ ...record, once: { ...record.once, [key]: value } }));
    return value;
  }

  return async function once<T extends JsonValue>(fn: () => MaybePromise<T>, key = 'default'): Promise<T> {
    checkSource(key, fn.toString());
    let pending = inFlight.get(key);
    if (!pending) {
      const started = run(fn, key);
      pending = started;
      inFlight.set(key, started);
      const clear = () => void (inFlight.get(key) === started && inFlight.delete(key));
      started.then(clear, clear);
    }
    return structuredClone(await pending) as T;
  };
}

/** `state`: JSON values in `record.state`, each write a locked read-modify-write. */
export function createFollowupState({ registry, id }: PersistInput): FollowupState {
  return {
    async get<T extends JsonValue = JsonValue>(key: string): Promise<T | undefined> {
      const value = stored((await registry.read(id))?.state, key);
      return value.found ? (structuredClone(value.value) as T) : undefined;
    },
    async set(key, value) {
      assertJsonValue(value, `state "${key}"`);
      await registry.update(id, (record) => ({ ...record, state: { ...record.state, [key]: value } }));
    },
    async delete(key) {
      await registry.update(id, (record) => {
        const { [key]: _removed, ...state } = record.state ?? {};
        return { ...record, state };
      });
    },
  };
}
