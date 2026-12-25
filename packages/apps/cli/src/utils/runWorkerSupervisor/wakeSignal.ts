/**
 * Wakes the supervisor loop. A wake that lands while the loop is busy is kept as `pending`, so
 * the loop runs again at once instead of sleeping through it.
 */
export type WakeSignal = {
  wake: () => void;
  /** Wakes the loop after `ms` (clamped at 0). */
  wakeAt: (ms: number) => void;
  /** Called at the start of each loop iteration: wakes before this point are handled by it. */
  clearPending: () => void;
  /** Resolves on the next wake, or at once if one is pending or `signal` is aborted. */
  sleepUnlessPending: (signal: AbortSignal) => Promise<void>;
  /** Clears the timers `wakeAt` set. */
  dispose: () => void;
};

export function createWakeSignal(): WakeSignal {
  let pending = false;
  let notify: () => void = () => undefined;
  const timers = new Set<NodeJS.Timeout>();

  const wake = () => {
    pending = true;
    notify();
  };

  return {
    wake,
    wakeAt: (ms) => {
      const timer = setTimeout(() => {
        timers.delete(timer);
        wake();
      }, Math.max(0, ms));
      timers.add(timer);
    },
    clearPending: () => {
      pending = false;
    },
    sleepUnlessPending: async (signal) => {
      if (signal.aborted || pending) return;
      await new Promise<void>((resolve) => (notify = resolve));
      notify = () => undefined;
    },
    dispose: () => {
      for (const timer of timers) clearTimeout(timer);
    },
  };
}
