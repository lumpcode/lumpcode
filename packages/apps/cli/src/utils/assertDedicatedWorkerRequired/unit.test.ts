import { describe, expect, it } from 'vitest';

import { expectFailure } from '../../testing';
import { assertDedicatedWorkerRequired, sharedModeNoWorkerMessage } from './main';

describe('assertDedicatedWorkerRequired', () => {
  it('fails shared mode with code sharedModeNoWorker and a message naming the worker', () => {
    const result = assertDedicatedWorkerRequired({ mode: 'shared', command: 'start' });

    expectFailure(result);
    expect(result.data.code).toBe('sharedModeNoWorker');
    expect(result.data.message).toBe(sharedModeNoWorkerMessage('start'));
    expect(result.data.message).toContain('worker');
  });

  it('passes dedicated mode', () => {
    expect(assertDedicatedWorkerRequired({ mode: 'dedicated', command: 'restart' }).success).toBe(true);
  });
});
