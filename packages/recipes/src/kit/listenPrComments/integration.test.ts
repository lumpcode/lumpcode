import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import type { BranchName, FollowupBranch, FollowupInput, FollowupState, JsonValue, WorkspacePath } from '@lumpcode/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type FakeGh, type FakeGhCall, ghComment, installFakeGh } from '../testing/fakeGh';
import { listenPrComments, type PrCommentsListener, type PrReviewComment } from './main';

const describePosix = process.platform === 'win32' ? describe.skip : describe;
const POLL_MS = 25;
/** Longer than a few fake `gh` spawns, so an in-flight poll settles. */
const SETTLE_MS = 500;
const STATE_KEY = 'listen-pr-comments';

/** In-memory `FollowupState`; share the instance to simulate a host restart. */
function memoryState(): FollowupState & { values: Map<string, JsonValue> } {
  const values = new Map<string, JsonValue>();
  return {
    values,
    get: async <T extends JsonValue = JsonValue>(key: string) => structuredClone(values.get(key)) as T | undefined,
    set: async (key, value) => {
      values.set(key, structuredClone(value));
    },
    delete: async (key) => {
      values.delete(key);
    },
  };
}

function closableBranch(): FollowupBranch & { close(): void } {
  let closed = false;
  return {
    name: 'lump/backlog/foo' as BranchName,
    baseBranch: 'dev' as BranchName,
    isClosed: async () => closed,
    close: () => {
      closed = true;
    },
  };
}

const isCommentsApi = (call: FakeGhCall) => call.args[0] === 'api' && call.args.some((a) => a.includes('/pulls/42/comments'));
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// open-pr-once: unskip in the impl stage.
describePosix.skip('listenPrComments (github, fake gh on PATH)', () => {
  let gh: FakeGh;
  let workspacePath: WorkspacePath;
  let listeners: PrCommentsListener[];

  beforeEach(async () => {
    gh = await installFakeGh();
    workspacePath = (await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'listen-pr-ws-')))) as WorkspacePath;
    listeners = [];
  });

  afterEach(async () => {
    listeners.forEach((listener) => listener.stop());
    await gh.cleanup();
    await fs.rm(workspacePath, { recursive: true, force: true });
  });

  function listen(
    overrides: Partial<Parameters<typeof listenPrComments>[0]> & { state: FollowupState },
    handler: (comment: PrReviewComment) => void | Promise<void>,
  ): PrCommentsListener {
    const listener = listenPrComments({
      provider: 'github',
      prId: '42',
      branch: closableBranch(),
      workspacePath,
      pollIntervalMs: POLL_MS,
      ...overrides,
    }, handler);
    listeners.push(listener);
    return listener;
  }

  const setComments = (pages: ReturnType<typeof ghComment>[][]) => gh.updateState((state) => {
    state.comments['42'] = pages;
  });
  const apiCalls = async () => (await gh.calls()).filter(isCommentsApi);

  it('delivers review comments chronologically with commitSha and maps the GitHub fields', async () => {
    await setComments([[
      ghComment({ id: 30, created_at: '2026-12-01T10:02:00Z', commit_id: 'sha-c', body: 'third' }),
      ghComment({ id: 20, created_at: '2026-12-01T10:00:00Z', commit_id: null, original_commit_id: 'sha-orig', line: null, original_line: 9 }),
      ghComment({ id: 10, created_at: '2026-12-01T10:00:00Z', commit_id: 'sha-a', body: 'first', path: 'src/x.ts', line: 4, user: { login: 'alice' }, html_url: 'https://github.com/org/repo/pull/42#discussion_r10' }),
      ghComment({ id: 40, created_at: '2026-12-01T09:00:00Z', commit_id: null, original_commit_id: null }),
    ]]);
    const seen: PrReviewComment[] = [];

    listen({ state: memoryState() }, (comment) => {
      seen.push(comment);
    });

    await vi.waitFor(() => expect(seen).toHaveLength(3), { timeout: 5_000 });
    expect(seen.map((c) => c.id)).toEqual(['10', '20', '30']);
    expect(seen[0]).toEqual({
      id: '10',
      body: 'first',
      commitSha: 'sha-a',
      path: 'src/x.ts',
      line: 4,
      author: 'alice',
      createdAt: '2026-12-01T10:00:00Z',
      url: 'https://github.com/org/repo/pull/42#discussion_r10',
    });
    expect(seen[1]).toMatchObject({ id: '20', commitSha: 'sha-orig', line: 9 });
    const [call] = await apiCalls();
    expect(call!.args).toContain('--paginate');
    expect(call!.args).toContain('repos/{owner}/{repo}/pulls/42/comments');
    expect(call!.cwd).toBe(workspacePath);
  });

  it('parses multi-page --paginate output', async () => {
    await setComments([
      [ghComment({ id: 1, created_at: '2026-12-01T10:00:00Z' }), ghComment({ id: 2, created_at: '2026-12-01T10:01:00Z' })],
      [ghComment({ id: 3, created_at: '2026-12-01T10:02:00Z' })],
    ]);
    const seen: string[] = [];

    listen({ state: memoryState() }, (comment) => {
      seen.push(comment.id);
    });

    await vi.waitFor(() => expect(seen).toEqual(['1', '2', '3']), { timeout: 5_000 });
  });

  it('records a handled id in state only after the handler resolves, under the default and a custom key', async () => {
    await setComments([[ghComment({ id: 5 })]]);
    const state = memoryState();
    const duringHandler: Array<JsonValue | undefined> = [];
    let done = false;

    listen({ state }, async () => {
      duringHandler.push(await state.get(STATE_KEY));
      await sleep(10);
      done = true;
    });

    await vi.waitFor(() => expect(state.values.get(STATE_KEY)).toEqual(['5']), { timeout: 5_000 });
    expect(done).toBe(true);
    expect(duringHandler[0] ?? []).not.toContain('5');

    const custom = memoryState();
    listen({ state: custom, stateKey: 'pr-42' }, () => undefined);
    await vi.waitFor(() => expect(custom.values.get('pr-42')).toEqual(['5']), { timeout: 5_000 });
    expect(custom.values.has(STATE_KEY)).toBe(false);
  });

  it('a restart with the same state skips handled ids and delivers only new comments', async () => {
    await setComments([[ghComment({ id: 1, created_at: '2026-12-01T10:00:00Z' })]]);
    const state = memoryState();
    const first: string[] = [];
    const firstListener = listen({ state }, (comment) => {
      first.push(comment.id);
    });
    await vi.waitFor(() => expect(state.values.get(STATE_KEY)).toEqual(['1']), { timeout: 5_000 });
    firstListener.stop();

    await setComments([[
      ghComment({ id: 1, created_at: '2026-12-01T10:00:00Z' }),
      ghComment({ id: 2, created_at: '2026-12-01T10:05:00Z' }),
    ]]);
    const second: string[] = [];
    listen({ state }, (comment) => {
      second.push(comment.id);
    });

    await vi.waitFor(() => expect(second).toEqual(['2']), { timeout: 5_000 });
    await sleep(SETTLE_MS);
    expect(first).toEqual(['1']);
    expect(second).toEqual(['2']);
    expect(state.values.get(STATE_KEY)).toEqual(expect.arrayContaining(['1', '2']));
  });

  it('a throwing handler logs, leaves the id unrecorded, and the comment is retried on the next poll', async () => {
    await setComments([[ghComment({ id: 7 })]]);
    const state = memoryState();
    const log = vi.fn();
    let attempts = 0;

    listen({ state, log }, () => {
      attempts += 1;
      if (attempts === 1) throw new Error('handler boom');
    });

    await vi.waitFor(() => expect(state.values.get(STATE_KEY)).toEqual(['7']), { timeout: 5_000 });
    expect(attempts).toBe(2);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('handler boom'));
  });

  it('survives a transient gh api failure: logs it and delivers on the next poll', async () => {
    await setComments([[ghComment({ id: 9 })]]);
    await gh.updateState((state) => {
      state.failures.push({ includes: ['api'], stderr: 'HTTP 502: Bad Gateway', times: 1 });
    });
    const log = vi.fn();
    const seen: string[] = [];

    listen({ state: memoryState(), log }, (comment) => {
      seen.push(comment.id);
    });

    await vi.waitFor(() => expect(seen).toEqual(['9']), { timeout: 5_000 });
    expect(log).toHaveBeenCalledWith(expect.stringContaining('HTTP 502'));
    expect((await apiCalls()).length).toBeGreaterThanOrEqual(2);
  });

  it('does not overlap polls: the next poll waits for the slow handler of the prior cycle', async () => {
    await setComments([[ghComment({ id: 1 })]]);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered = false;

    listen({ state: memoryState() }, async () => {
      entered = true;
      await gate;
    });

    await vi.waitFor(() => expect(entered).toBe(true), { timeout: 5_000 });
    await sleep(SETTLE_MS);
    expect(await apiCalls()).toHaveLength(1);
    release();
    await vi.waitFor(async () => expect((await apiCalls()).length).toBeGreaterThanOrEqual(2), { timeout: 5_000 });
  });

  it('stops polling once branch.isClosed() resolves true', async () => {
    const branch = closableBranch();
    listen({ state: memoryState(), branch }, () => undefined);
    await vi.waitFor(async () => expect((await apiCalls()).length).toBeGreaterThanOrEqual(1), { timeout: 5_000 });

    branch.close();
    await sleep(SETTLE_MS);
    const settled = (await apiCalls()).length;
    await sleep(SETTLE_MS);
    expect(await apiCalls()).toHaveLength(settled);
  });

  it('checks branch.isClosed() before each comment: no callback once the branch closed mid-cycle', async () => {
    await setComments([[
      ghComment({ id: 1, created_at: '2026-12-01T10:00:00Z' }),
      ghComment({ id: 2, created_at: '2026-12-01T10:01:00Z' }),
    ]]);
    const branch = closableBranch();
    const seen: string[] = [];

    listen({ state: memoryState(), branch }, (comment) => {
      seen.push(comment.id);
      branch.close();
    });

    await vi.waitFor(() => expect(seen).toEqual(['1']), { timeout: 5_000 });
    await sleep(SETTLE_MS);
    expect(seen).toEqual(['1']);
  });

  it('never polls when the branch is already closed', async () => {
    const branch = closableBranch();
    branch.close();
    const handler = vi.fn();

    listen({ state: memoryState(), branch }, handler);

    await sleep(SETTLE_MS);
    expect(await apiCalls()).toHaveLength(0);
    expect(handler).not.toHaveBeenCalled();
  });

  it('registers an onClose handler that stops polling', async () => {
    const handlers: Array<Parameters<FollowupInput['onClose']>[0]> = [];
    const onClose: FollowupInput['onClose'] = (handler) => {
      handlers.push(handler);
    };

    listen({ state: memoryState(), onClose }, () => undefined);
    expect(handlers).toHaveLength(1);
    await vi.waitFor(async () => expect((await apiCalls()).length).toBeGreaterThanOrEqual(1), { timeout: 5_000 });

    await handlers[0]!({ reason: 'merged' });
    await sleep(SETTLE_MS);
    const settled = (await apiCalls()).length;
    await sleep(SETTLE_MS);
    expect(await apiCalls()).toHaveLength(settled);
  });

  it('stop() ends polling, and a stop before the first tick polls nothing', async () => {
    listen({ state: memoryState() }, () => undefined).stop();
    await sleep(SETTLE_MS);
    expect(await apiCalls()).toHaveLength(0);

    const listener = listen({ state: memoryState() }, () => undefined);
    await vi.waitFor(async () => expect((await apiCalls()).length).toBeGreaterThanOrEqual(1), { timeout: 5_000 });
    listener.stop();
    await sleep(SETTLE_MS);
    const settled = (await apiCalls()).length;
    await sleep(SETTLE_MS);
    expect(await apiCalls()).toHaveLength(settled);
  });
});
