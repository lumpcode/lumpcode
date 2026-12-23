import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildFollowupInput, createFollowupInputFixture, deferred, type FollowupInputFixture } from './testHelpers';

const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

// followup-api: unskip in the impl stage.
describe('createFollowupInput: lock, close and onClose', () => {
  let f: FollowupInputFixture;

  beforeEach(async () => {
    f = await createFollowupInputFixture('followup-input-lock-');
    await f.writeRecord();
  });

  afterEach(async () => {
    await f.cleanup();
  });

  describe('lock', () => {
    it('returns the callback value and is reentrant: a nested lock does not deadlock', async () => {
      const { input } = await buildFollowupInput(f);
      const value = await input.lock(async () => {
        const inner = await input.lock(async () => input.lock(async () => 'deep'));
        return `outer:${inner}`;
      });
      expect(value).toBe('outer:deep');
    });

    it('is exclusive: concurrent top-level callers run one at a time, in FIFO order', async () => {
      const { input } = await buildFollowupInput(f);
      const events: string[] = [];
      const gate = deferred();
      const first = input.lock(async () => {
        events.push('1:start');
        await gate.promise;
        events.push('1:end');
      });
      const second = input.lock(async () => {
        events.push('2:start');
        events.push('2:end');
      });
      const third = input.lock(async () => {
        events.push('3:start');
        events.push('3:end');
      });
      await tick();
      expect(events).toEqual(['1:start']);
      gate.resolve();
      await Promise.all([first, second, third]);
      expect(events).toEqual(['1:start', '1:end', '2:start', '2:end', '3:start', '3:end']);
    });

    it('releases on a throw: the error propagates and the next caller runs', async () => {
      const { input } = await buildFollowupInput(f);
      await expect(input.lock(async () => {
        throw new Error('boom');
      })).rejects.toThrow('boom');
      expect(await input.lock(async () => 'next')).toBe('next');
    });

    it('a nested lock does not take the slot of a queued top-level caller', async () => {
      const { input } = await buildFollowupInput(f);
      const events: string[] = [];
      const gate = deferred();
      const outer = input.lock(async () => {
        await gate.promise;
        await input.lock(async () => {
          events.push('nested');
        });
        events.push('outer:end');
      });
      const queued = input.lock(async () => {
        events.push('queued');
      });
      await tick();
      gate.resolve();
      await Promise.all([outer, queued]);
      expect(events).toEqual(['nested', 'outer:end', 'queued']);
    });

    it('work a section left behind (a timer, a listener) queues once the section ended, it is not reentrant', async () => {
      const { input } = await buildFollowupInput(f);
      const events: string[] = [];
      // Wrapped: resolving with the promise itself would adopt it.
      const leftover = deferred<{ call: Promise<unknown> }>();
      await input.lock(async () => {
        setTimeout(() => leftover.resolve({ call: input.lock(async () => events.push('leftover')) }), 50);
      });
      const gate = deferred();
      const holder = input.lock(async () => {
        events.push('holder:start');
        await gate.promise;
        events.push('holder:end');
      });
      const { call: late } = await leftover.promise;
      await tick();
      expect(events).toEqual(['holder:start']);
      gate.resolve();
      await Promise.all([holder, late]);
      expect(events).toEqual(['holder:start', 'holder:end', 'leftover']);
    });

    it('work a section left behind is refused once the followup is closed', async () => {
      const { input, markClosed } = await buildFollowupInput(f);
      const fire = deferred();
      const late = deferred<{ call: Promise<unknown> }>();
      await input.lock(async () => {
        void fire.promise.then(() => late.resolve({ call: input.lock(async () => 'late') }));
      });
      markClosed();
      fire.resolve();
      await expect((await late.promise).call).rejects.toThrow('Followup is closed');
    });
  });

  describe('close', () => {
    it('marks closed synchronously, persists closeRequest once, schedules the close once, resolves without waiting', async () => {
      const { input, scheduleClose } = await buildFollowupInput(f);
      const closing = input.close();
      await expect(input.lock(async () => 'late')).rejects.toThrow('Followup is closed');
      await closing;
      await input.close();

      const record = await f.readRecord();
      expect(record?.closeRequest).toEqual({ reason: 'closed', requestedAt: expect.any(String) });
      expect(scheduleClose).toHaveBeenCalledTimes(1);
      expect(await input.branch?.isClosed()).toBe(true);
    });

    it('keeps an existing closeRequest (the first reason wins)', async () => {
      await f.writeRecord({ closeRequest: { reason: 'merged', requestedAt: '2026-01-01T00:00:00.000Z' } });
      const { input } = await buildFollowupInput(f);
      await input.close();
      expect((await f.readRecord())?.closeRequest).toEqual({ reason: 'merged', requestedAt: '2026-01-01T00:00:00.000Z' });
    });

    it('close() inside lock(): the close runs outside the lock, drains the section, then refuses new entries', async () => {
      const created = await buildFollowupInput(f);
      const { input, drain, scheduleClose } = created;
      const events: string[] = [];
      scheduleClose.mockImplementation(() => {
        void drain().then(() => events.push('drained'));
      });

      await input.lock(async () => {
        await input.close();
        events.push('close resolved');
        // Still inside the active section: nested entries keep working.
        await input.lock(async () => events.push('nested after close'));
        await tick();
        events.push('section end');
      });
      await vi.waitFor(() => expect(events).toContain('drained'));

      expect(events).toEqual(['close resolved', 'nested after close', 'section end', 'drained']);
      await expect(input.lock(async () => 'new')).rejects.toThrow('Followup is closed');
    });

    it('drain waits for every queued section that entered before the close', async () => {
      const { input, drain, markClosed } = await buildFollowupInput(f);
      const gate = deferred();
      const events: string[] = [];
      const active = input.lock(async () => {
        await gate.promise;
        events.push('active end');
      });
      await tick();
      markClosed();
      const drained = drain().then(() => events.push('drained'));
      await tick();
      expect(events).toEqual([]);
      gate.resolve();
      await Promise.all([active, drained]);
      expect(events).toEqual(['active end', 'drained']);
    });

    it('drain resolves at once when nothing runs', async () => {
      const { drain, markClosed } = await buildFollowupInput(f);
      markClosed();
      await expect(drain()).resolves.toBeUndefined();
    });
  });

  describe('onClose', () => {
    it('keeps the handlers in registration order, also those added after close()', async () => {
      const { input, onClose } = await buildFollowupInput(f);
      const first = vi.fn();
      const second = vi.fn();
      input.onClose(first);
      await input.close();
      input.onClose(second);
      expect(onClose).toEqual([first, second]);
      expect(first).not.toHaveBeenCalled();
    });
  });
});
