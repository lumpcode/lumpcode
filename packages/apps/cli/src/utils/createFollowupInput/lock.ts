import { AsyncLocalStorage } from 'node:async_hooks';

export const FOLLOWUP_CLOSED_MESSAGE = 'Followup is closed';

/**
 * The followup's workspace mutex: exclusive, FIFO, reentrant through `AsyncLocalStorage`.
 * Tracks every entered section and in-flight call so the close can drain them.
 */
export function createFollowupLock() {
  /** The section a call runs in; `active` turns false when it ends, so work it left behind queues. */
  const als = new AsyncLocalStorage<{ active: boolean }>();
  const pending = new Set<Promise<unknown>>();
  let tail: Promise<void> = Promise.resolve();
  let closed = false;

  function track<T>(promise: Promise<T>): Promise<T> {
    pending.add(promise);
    const done = () => void pending.delete(promise);
    promise.then(done, done);
    return promise;
  }

  async function lock<T>(fn: () => Promise<T>): Promise<T> {
    if (als.getStore()?.active) return fn();
    if (closed) throw new Error(FOLLOWUP_CLOSED_MESSAGE);
    const previous = tail;
    let release!: () => void;
    tail = new Promise<void>((resolve) => (release = resolve));
    return track((async () => {
      await previous;
      const section = { active: true };
      try {
        return await als.run(section, fn);
      } finally {
        section.active = false;
        release();
      }
    })());
  }

  return {
    lock,
    track,
    isClosed: () => closed,
    markClosed: () => void (closed = true),
    /** Runs `fn` outside any `lock()` section, so what it starts never counts as reentrant. */
    exit: (fn: () => void) => als.exit(fn),
    async drain(): Promise<void> {
      while (pending.size > 0) await Promise.allSettled([...pending]);
    },
  };
}
