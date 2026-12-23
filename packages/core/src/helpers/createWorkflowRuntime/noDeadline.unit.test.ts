import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CreateWorkflowRuntimeInput } from './main';
import { createWorkflowRuntime } from './main';

/**
 * followup-api: `timeoutMillis: null` lets a followup reuse the workflow runtime without the
 * 2-hour runtime-wide deadline. Typed loosely: `null` joins `timeoutMillis` with the impl stage.
 */
describe('createWorkflowRuntime with timeoutMillis: null (followup-api)', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await realpath(await mkdtemp(join(tmpdir(), 'workflow-runtime-no-deadline-')));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  function input(extra: Record<string, unknown>): CreateWorkflowRuntimeInput {
    return {
      context: { name: 'ctx', variables: {} },
      lumpVariables: {},
      projectRoot: dir,
      workspacePath: dir,
      ...extra,
    } as unknown as CreateWorkflowRuntimeInput;
  }

  it.skip('is exported from the core helpers', async () => {
    const helpers = await import('../index');
    expect((helpers as Record<string, unknown>).createWorkflowRuntime).toBe(createWorkflowRuntime);
  });

  it.skip('creates no deadline signal at all', () => {
    const createTimeoutSignal = vi.fn(() => AbortSignal.timeout(60_000));
    const runtime = createWorkflowRuntime(input({ timeoutMillis: null, createTimeoutSignal }));
    expect(createTimeoutSignal).not.toHaveBeenCalled();
    expect(runtime.signal.aborted).toBe(false);
  });

  it.skip('still aborts on the run signal: a running shell call rejects', async () => {
    const controller = new AbortController();
    const runtime = createWorkflowRuntime(input({ timeoutMillis: null, signal: controller.signal }));
    const call = runtime.shell({ executable: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'] });
    setTimeout(() => controller.abort(), 100);
    await expect(call).rejects.toThrow();
    expect(runtime.signal.aborted).toBe(true);
  }, 20_000);

  it.skip('still honors a per-call timeoutMillis', async () => {
    const runtime = createWorkflowRuntime(input({ timeoutMillis: null }));
    const result = await runtime.shell(
      { executable: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'] },
      { timeoutMillis: 200 },
    );
    expect(result).toMatchObject({ succeeded: false, timedOut: true });
    expect(runtime.signal.aborted).toBe(false);
  }, 20_000);

  it.skip('a numeric timeoutMillis keeps its deadline', () => {
    const seen: number[] = [];
    createWorkflowRuntime(input({
      timeoutMillis: 1500,
      createTimeoutSignal: (millis: number) => {
        seen.push(millis);
        return AbortSignal.timeout(60_000);
      },
    }));
    expect(seen).toEqual([1500]);
  });
});
