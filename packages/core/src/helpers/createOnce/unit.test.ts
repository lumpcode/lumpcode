import { describe, expect, it, vi } from 'vitest';

import type { Logger } from '../../types';
import { createOnce } from './main';

function warnLogger(warnings: string[]): Logger {
    const logger: Logger = {
        error: () => {},
        warn: (message) => {
            warnings.push(message);
        },
        info: () => {},
        verbose: () => {},
        child: () => logger,
    };
    return logger;
}

const warning = (key: string) =>
    `once: key "${key}" was first used with a different callback; returning its stored value.`;

describe('createOnce', () => {
    it('runs fn on the first call and returns the stored value, same identity, on the next', async () => {
        const once = createOnce();
        const fn = vi.fn(() => ({ port: 3000 }));

        const first = await once(fn);
        const second = await once(fn);

        expect(first).toEqual({ port: 3000 });
        expect(second).toBe(first);
        expect(fn).toHaveBeenCalledTimes(1);
    });

    it("uses the key 'default' when none is given", async () => {
        const once = createOnce();
        const fn = () => 'value';

        await once(fn);

        const other = vi.fn(fn);
        await expect(once(other, 'default')).resolves.toBe('value');
        expect(other).not.toHaveBeenCalled();
    });

    it('keeps two keys independent', async () => {
        const once = createOnce();
        const a = vi.fn(() => 'a');
        const b = vi.fn(() => 'b');

        await expect(once(a, 'a')).resolves.toBe('a');
        await expect(once(b, 'b')).resolves.toBe('b');
        await expect(once(a, 'a')).resolves.toBe('a');
        expect(a).toHaveBeenCalledTimes(1);
        expect(b).toHaveBeenCalledTimes(1);
    });

    it('shares the in-flight promise between concurrent calls: fn runs once', async () => {
        const once = createOnce();
        let release!: (value: number) => void;
        const fn = vi.fn(() => new Promise<number>((resolve) => {
            release = resolve;
        }));

        const first = once(fn);
        const second = once(fn);
        release(42);

        await expect(Promise.all([first, second])).resolves.toEqual([42, 42]);
        expect(fn).toHaveBeenCalledTimes(1);
    });

    it('resolves a sync fn and an async fn', async () => {
        const once = createOnce();

        await expect(once(() => 1, 'sync')).resolves.toBe(1);
        await expect(once(async () => 'two', 'async')).resolves.toBe('two');
    });

    it('stores nothing when fn throws: the caller gets the error and the next call runs fn again', async () => {
        const once = createOnce();
        let calls = 0;
        const fn = () => {
            calls += 1;
            if (calls === 1) throw new Error('first failed');
            return calls;
        };

        await expect(once(fn)).rejects.toThrow('first failed');
        await expect(once(fn)).resolves.toBe(2);
        await expect(once(fn)).resolves.toBe(2);
        expect(calls).toBe(2);
    });

    it('gives a rejection to every concurrent waiter, stores nothing, and reruns fn next time', async () => {
        const once = createOnce();
        let reject!: (error: Error) => void;
        const failing = vi.fn(() => new Promise<string>((_resolve, rejectFn) => {
            reject = rejectFn;
        }));

        const first = once(failing, 'k');
        const second = once(failing, 'k');
        reject(new Error('rejected'));

        await expect(first).rejects.toThrow('rejected');
        await expect(second).rejects.toThrow('rejected');
        expect(failing).toHaveBeenCalledTimes(1);

        const retry = vi.fn(async () => 'ok');
        await expect(once(retry, 'k')).resolves.toBe('ok');
        expect(retry).toHaveBeenCalledTimes(1);
    });

    it('returns the stored value for a different callback on a used key and warns once per key', async () => {
        const warnings: string[] = [];
        const once = createOnce({ logger: warnLogger(warnings) });

        await once(() => 'first', 'k');
        const other = vi.fn(() => 'second');

        await expect(once(other, 'k')).resolves.toBe('first');
        await expect(once(other, 'k')).resolves.toBe('first');
        await expect(once(() => 'third', 'k')).resolves.toBe('first');

        expect(other).not.toHaveBeenCalled();
        expect(warnings).toEqual([warning('k')]);
    });

    it('warns separately for each key', async () => {
        const warnings: string[] = [];
        const once = createOnce({ logger: warnLogger(warnings) });

        await once(() => 1, 'a');
        await once(() => 2, 'b');
        await once(() => 3, 'a');
        await once(() => 4, 'b');

        expect(warnings).toEqual([warning('a'), warning('b')]);
    });

    it('warns once per key for the whole batch, even when a rejection empties the key in between', async () => {
        const warnings: string[] = [];
        const once = createOnce({ logger: warnLogger(warnings) });
        let reject!: (error: Error) => void;
        const first = once(() => new Promise<string>((_resolve, rejectFn) => {
            reject = rejectFn;
        }), 'k');
        const joined = once(() => 'other', 'k');
        reject(new Error('rejected'));
        await expect(first).rejects.toThrow('rejected');
        await expect(joined).rejects.toThrow('rejected');

        await expect(once(() => 'retry', 'k')).resolves.toBe('retry');
        await expect(once(() => 'different again', 'k')).resolves.toBe('retry');

        expect(warnings).toEqual([warning('k')]);
    });

    it('does not warn for the same source text with another captured value', async () => {
        const warnings: string[] = [];
        const once = createOnce({ logger: warnLogger(warnings) });
        const make = (port: number) => () => port;

        await expect(once(make(3000), 'server')).resolves.toBe(3000);
        await expect(once(make(4000), 'server')).resolves.toBe(3000);

        expect(warnings).toEqual([]);
    });

    it('does not throw on a different callback without a logger', async () => {
        const once = createOnce();

        await once(() => 'first', 'k');

        await expect(once(() => 'second', 'k')).resolves.toBe('first');
    });
});
