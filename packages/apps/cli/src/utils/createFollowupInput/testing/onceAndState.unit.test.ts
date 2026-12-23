import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildFollowupInput, createFollowupInputFixture, deferred, type FollowupInputFixture } from './testHelpers';

const NOT_JSON: unknown[] = [undefined, () => 1, 10n, new Map([['a', 1]]), { nested: { fn: () => 1 } }, [Symbol('s')]];

// followup-api: unskip in the impl stage.
describe('createFollowupInput: once and state', () => {
  let f: FollowupInputFixture;

  beforeEach(async () => {
    f = await createFollowupInputFixture('followup-input-once-');
    await f.writeRecord();
  });

  afterEach(async () => {
    await f.cleanup();
  });

  describe('once', () => {
    it.skip('persists the value under record.once[key] (default key "default")', async () => {
      const { input } = await buildFollowupInput(f);
      expect(await input.once(() => ({ prId: 7, url: 'u' }))).toEqual({ prId: 7, url: 'u' });
      expect(await input.once(async () => ['x'], 'labels')).toEqual(['x']);
      expect((await f.readRecord())?.once).toEqual({ default: { prId: 7, url: 'u' }, labels: ['x'] });
    });

    it.skip('concurrent callers on one key share one call', async () => {
      const { input } = await buildFollowupInput(f);
      const gate = deferred();
      const fn = vi.fn(async () => {
        await gate.promise;
        return 42;
      });
      const calls = [input.once(fn, 'k'), input.once(fn, 'k'), input.once(fn, 'k')];
      gate.resolve();
      expect(await Promise.all(calls)).toEqual([42, 42, 42]);
      expect(fn).toHaveBeenCalledTimes(1);
    });

    it.skip('later calls, and calls after a relaunch, return a clone without calling fn', async () => {
      const first = await buildFollowupInput(f);
      await first.input.once(() => ({ list: [1] }), 'k');

      const again = vi.fn(() => ({ list: [2] }));
      const sameProcess = await first.input.once(again, 'k');
      sameProcess.list.push(99);
      expect(await first.input.once(again, 'k')).toEqual({ list: [1] });

      const relaunched = await buildFollowupInput(f);
      expect(await relaunched.input.once(again, 'k')).toEqual({ list: [1] });
      expect(again).not.toHaveBeenCalled();
    });

    it.skip('a throw or rejection stores nothing, and the next call runs fn again', async () => {
      const { input } = await buildFollowupInput(f);
      await expect(input.once(() => {
        throw new Error('sync boom');
      }, 'k')).rejects.toThrow('sync boom');
      await expect(input.once(async () => {
        throw new Error('async boom');
      }, 'k')).rejects.toThrow('async boom');
      expect((await f.readRecord())?.once).toEqual({});
      expect(await input.once(() => 'ok', 'k')).toBe('ok');
      expect((await f.readRecord())?.once).toEqual({ k: 'ok' });
    });

    it.skip('rejects a value that is not JSON and stores nothing', async () => {
      const { input } = await buildFollowupInput(f);
      for (const value of NOT_JSON) {
        await expect(input.once(() => value as never, 'k')).rejects.toThrow();
      }
      expect((await f.readRecord())?.once).toEqual({});
      expect(await input.once(() => null, 'k')).toBeNull();
    });

    it.skip('warns once, naming the key, when another callback source uses a key seen in this process', async () => {
      const { input, logger } = await buildFollowupInput(f);
      await input.once(() => 1, 'open-pr-key');
      await input.once(() => 2, 'open-pr-key');
      await input.once(() => 3, 'open-pr-key');
      expect(logger.warnings.filter((message) => message.includes('open-pr-key'))).toHaveLength(1);
    });

    it.skip('does not warn when the same callback source runs again', async () => {
      const { input, logger } = await buildFollowupInput(f);
      const make = () => () => 1;
      await input.once(make(), 'open-pr-key');
      await input.once(make(), 'open-pr-key');
      expect(logger.warnings).toEqual([]);
    });
  });

  describe('state', () => {
    it.skip('get returns undefined for a missing key; set then get returns a clone', async () => {
      const { input } = await buildFollowupInput(f);
      expect(await input.state.get('seen')).toBeUndefined();
      await input.state.set('seen', { ids: [1] });
      const value = await input.state.get<{ ids: number[] }>('seen');
      value?.ids.push(2);
      expect(await input.state.get('seen')).toEqual({ ids: [1] });
      expect((await f.readRecord())?.state).toEqual({ seen: { ids: [1] } });
    });

    it.skip('set overwrites, delete removes, both persisted across a relaunch', async () => {
      const first = await buildFollowupInput(f);
      await first.input.state.set('a', 1);
      await first.input.state.set('a', 2);
      await first.input.state.set('b', 'x');
      await first.input.state.delete('b');
      await first.input.state.delete('never-set');

      const relaunched = await buildFollowupInput(f);
      expect(await relaunched.input.state.get('a')).toBe(2);
      expect(await relaunched.input.state.get('b')).toBeUndefined();
      expect((await f.readRecord())?.state).toEqual({ a: 2 });
    });

    it.skip('rejects a value that is not JSON and keeps the stored one', async () => {
      const { input } = await buildFollowupInput(f);
      await input.state.set('k', 'kept');
      for (const value of NOT_JSON) {
        await expect(input.state.set('k', value as never)).rejects.toThrow();
      }
      expect(await input.state.get('k')).toBe('kept');
    });

    it.skip('concurrent sets on different keys all land (atomic read-modify-write)', async () => {
      const { input } = await buildFollowupInput(f);
      await Promise.all(Array.from({ length: 10 }, (_, i) => input.state.set(`k${i}`, i)));
      expect(Object.keys((await f.readRecord())?.state ?? {}).sort()).toEqual(Array.from({ length: 10 }, (_, i) => `k${i}`).sort());
    });

    it.skip('is stored apart from once: the same key does not collide', async () => {
      const { input } = await buildFollowupInput(f);
      await input.state.set('default', 'from state');
      expect(await input.once(() => 'from once')).toBe('from once');
      expect(await input.state.get('default')).toBe('from state');
      await input.state.delete('default');
      expect(await input.once(() => 'again')).toBe('from once');
      const record = await f.readRecord();
      expect(record?.once).toEqual({ default: 'from once' });
      expect(record?.state).toEqual({});
    });
  });
});
