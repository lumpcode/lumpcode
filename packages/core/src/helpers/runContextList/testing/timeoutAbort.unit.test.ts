import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  probeAlive,
  waitForPidGone,
  waitForReadyFile,
} from '../../../testing/processTreeTestHelpers';
import type { AgentCommandFn, CommandDescriptor, ShellResult } from '../../../types';
import { runContextList } from '../main';
import {
  contextListParams,
  initTestGitRepo,
  recordingWorkspaceTeardownAndGit,
} from './testHelpers';

function longLivedCommand(readyFile: string): CommandDescriptor {
  const script = `
const fs = require('node:fs');
fs.writeFileSync(${JSON.stringify(readyFile)}, JSON.stringify({ pids: [process.pid] }) + '\\n');
setInterval(() => {}, 60_000);
`;
  return {
    executable: process.execPath,
    args: ['-e', script],
  };
}

describe('runContextList timeout/abort (S1–S7)', () => {
  let projectRoot: string;
  const activePids = new Set<number>();

  beforeEach(async () => {
    projectRoot = await mkdtemp(join(tmpdir(), 'workflow-timeout-abort-'));
    initTestGitRepo(projectRoot);
  });

  afterEach(async () => {
    for (const pid of activePids) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // already gone
      }
    }
    activePids.clear();
    await rm(projectRoot, { recursive: true, force: true });
  });

  async function expectTreeDead(readyFile: string, resultPromise: Promise<unknown>) {
    const { pids } = await waitForReadyFile(readyFile);
    for (const pid of pids) activePids.add(pid);
    await resultPromise;
    for (const pid of pids) {
      await waitForPidGone(pid);
      expect(probeAlive(pid)).toBe(false);
      activePids.delete(pid);
    }
  }

  it('S1: a shell call timeout returns timedOut and the workflow continues; tree is dead', async () => {
    const readyFile = join(projectRoot, 'ready.json');
    const order: string[] = [];
    const seen: ShellResult[] = [];

    const resultPromise = runContextList(contextListParams(projectRoot, {
      workflow: async ({ shell }) => {
        seen.push(await shell(longLivedCommand(readyFile), { timeoutMillis: 2000 }));
        order.push('after-timeout');
        seen.push(await shell('echo reached'));
      },
    }));

    await expectTreeDead(readyFile, resultPromise);
    const result = await resultPromise;
    expect(result.success).toBe(true);
    expect(order).toEqual(['after-timeout']);
    expect(seen[0]).toMatchObject({ succeeded: false, timedOut: true, exitCode: null });
    expect(seen[1]?.output).toContain('reached');
  });

  it('S2: the workflow deadline kills the in-flight shell and stops the run; tree is dead', async () => {
    const readyFile = join(projectRoot, 'ready-deadline.json');
    const order: string[] = [];
    const events: string[] = [];

    const resultPromise = runContextList(contextListParams(projectRoot, {
      ...recordingWorkspaceTeardownAndGit(events),
      timeoutMillis: 2000,
      workflow: async ({ shell }) => {
        await shell(longLivedCommand(readyFile));
        order.push('never');
      },
    }));

    await expectTreeDead(readyFile, resultPromise);
    const result = await resultPromise;
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.data.message).toMatch(/aborted/i);
      expect(result.data.reason).toBe('aborted');
      expect(result.data.contextResults?.[0]?.outcome).toBe('aborted');
    }
    expect(order).toEqual([]);
    expect(events).toEqual(['teardownWorkspaceFn']);
  });

  it('S3: a signal abort kills the in-flight shell and stops the run; tree is dead', async () => {
    const readyFile = join(projectRoot, 'ready-abort.json');
    const controller = new AbortController();
    const order: string[] = [];
    const events: string[] = [];

    const resultPromise = runContextList(contextListParams(projectRoot, {
      ...recordingWorkspaceTeardownAndGit(events),
      signal: controller.signal,
      workflow: async ({ shell }) => {
        await shell(longLivedCommand(readyFile));
        order.push('never');
      },
    }));

    const { pids } = await waitForReadyFile(readyFile);
    for (const pid of pids) activePids.add(pid);
    controller.abort();

    const result = await resultPromise;
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.data.reason).toBe('aborted');
    }
    expect(order).toEqual([]);
    expect(events).toEqual(['teardownWorkspaceFn']);
    for (const pid of pids) {
      await waitForPidGone(pid);
      expect(probeAlive(pid)).toBe(false);
      activePids.delete(pid);
    }
  });

  it('S4: a signal abort kills an in-flight agent prompt; tree is dead', async () => {
    const readyFile = join(projectRoot, 'ready-prompt.json');
    const controller = new AbortController();
    const hangAgent: AgentCommandFn = () => longLivedCommand(readyFile);
    hangAgent.commandName = 'hang-agent';

    const resultPromise = runContextList(contextListParams(projectRoot, {
      signal: controller.signal,
      workflow: async ({ agent }) => {
        const session = await agent.session(hangAgent);
        await session.prompt('wait forever');
      },
    }));

    const { pids } = await waitForReadyFile(readyFile);
    for (const pid of pids) activePids.add(pid);
    controller.abort();

    const result = await resultPromise;
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.data.reason).toBe('aborted');
      expect(result.data.contextResults?.[0]?.outcome).toBe('aborted');
    }
    for (const pid of pids) {
      await waitForPidGone(pid);
      expect(probeAlive(pid)).toBe(false);
      activePids.delete(pid);
    }
  });

  it('S5: an already-aborted signal skips the workflow; workspace teardown still runs', async () => {
    const controller = new AbortController();
    controller.abort();
    const order: string[] = [];
    const events: string[] = [];

    const result = await runContextList(contextListParams(projectRoot, {
      ...recordingWorkspaceTeardownAndGit(events),
      signal: controller.signal,
      workflow: async () => {
        order.push('workflow');
      },
    }));

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.data.message).toMatch(/aborted/i);
      expect(result.data.reason).toBe('aborted');
    }
    expect(order).toEqual([]);
    expect(events).toEqual(['teardownWorkspaceFn']);
  });

  /** What a `fetch` the user code aborted itself rejects with; the run's signal never fired. */
  function ownAbortError(): Error {
    const controller = new AbortController();
    controller.abort();
    return controller.signal.reason as Error;
  }

  it('S6: an AbortError the workflow throws on its own is a thrown error, not a run abort', async () => {
    const events: string[] = [];

    const result = await runContextList(contextListParams(projectRoot, {
      ...recordingWorkspaceTeardownAndGit(events),
      workflow: async () => {
        throw ownAbortError();
      },
    }));

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.data.reason).toBe('workflowThrew');
      expect(result.data.message).toBe(ownAbortError().message);
      expect(result.data.contextResults?.[0]?.outcome).toBe('failed');
    }
    expect(events).toEqual(['teardownWorkspaceFn']);
  });

  it('S7: an AbortError prepare throws on its own is prepareThrew, not a run abort', async () => {
    const result = await runContextList(contextListParams(projectRoot, {
      prepare: async () => {
        throw ownAbortError();
      },
    }));

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.data.reason).toBe('prepareThrew');
      expect(result.data.message).toBe(ownAbortError().message);
    }
  });
});
