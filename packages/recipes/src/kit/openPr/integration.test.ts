import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import type { BranchName, FollowupBranch, WorkspacePath } from '@lumpcode/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { type FakeGh, type FakeGhCall, flagValue, installFakeGh } from '../testing/fakeGh';
import { openPr, type OpenPrContext } from './main';

const describePosix = process.platform === 'win32' ? describe.skip : describe;

function followupBranch(name = 'lump/backlog/foo', baseBranch = 'dev'): FollowupBranch {
  return {
    name: name as BranchName,
    baseBranch: baseBranch as BranchName,
    isClosed: async () => false,
  };
}

function ctx(input: { name: string; pushed?: boolean; succeeded?: boolean; message?: string }): OpenPrContext {
  const { name, pushed = true, succeeded = true, message } = input;
  return {
    context: { name, variables: {} },
    pushed,
    result: { succeeded, push: pushed, ...(message === undefined ? {} : { message }) },
  };
}

const isCreate = (call: FakeGhCall) => call.args[0] === 'pr' && call.args[1] === 'create';
const isList = (call: FakeGhCall) => call.args[0] === 'pr' && call.args[1] === 'list';

describePosix('openPr (github, fake gh on PATH)', () => {
  let gh: FakeGh;
  let workspacePath: WorkspacePath;

  beforeEach(async () => {
    gh = await installFakeGh();
    workspacePath = (await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'open-pr-ws-')))) as WorkspacePath;
  });

  afterEach(async () => {
    await gh.cleanup();
    await fs.rm(workspacePath, { recursive: true, force: true });
  });

  async function createdPr() {
    const create = (await gh.calls()).find(isCreate);
    expect(create).toBeDefined();
    const args = create!.args;
    return {
      base: flagValue(args, '--base'),
      head: flagValue(args, '--head'),
      title: flagValue(args, '--title'),
      body: flagValue(args, '--body'),
      draft: args.includes('--draft'),
      cwd: create!.cwd,
    };
  }

  it('returns the open PR for (head, base) with created: false and never calls gh pr create', async () => {
    await gh.updateState((state) => {
      state.prs.push({
        number: 123,
        url: 'https://github.com/org/repo/pull/123',
        head: 'lump/backlog/foo',
        base: 'dev',
        state: 'open',
        draft: false,
        title: 't',
        body: 'b',
      });
    });

    const pr = await openPr({ provider: 'github', branch: followupBranch(), contexts: [ctx({ name: 'foo' })], workspacePath });

    expect(pr).toEqual({ succeeded: true, id: '123', url: 'https://github.com/org/repo/pull/123', created: false });
    const calls = await gh.calls();
    expect(calls.some(isCreate)).toBe(false);
    const list = calls.find(isList)!;
    expect(flagValue(list.args, '--head')).toBe('lump/backlog/foo');
    expect(flagValue(list.args, '--base')).toBe('dev');
    expect(flagValue(list.args, '--state')).toBe('open');
    expect(list.cwd).toBe(workspacePath);
  });

  it('ignores a closed PR for the same head and base and creates a new one', async () => {
    await gh.updateState((state) => {
      state.nextNumber = 8;
      state.prs.push({
        number: 7,
        url: 'https://github.com/org/repo/pull/7',
        head: 'lump/backlog/foo',
        base: 'dev',
        state: 'closed',
        draft: false,
        title: 't',
        body: 'b',
      });
    });

    const pr = await openPr({ provider: 'github', branch: followupBranch(), contexts: [ctx({ name: 'foo' })], workspacePath });

    expect(pr).toEqual({ succeeded: true, id: '8', url: 'https://github.com/org/repo/pull/8', created: true });
  });

  it('creates the PR with the default title and body, in workspacePath, and returns created: true', async () => {
    const pr = await openPr({
      provider: 'github',
      branch: followupBranch('lump/backlog/foo', 'feature/foo'),
      contexts: [ctx({ name: 'foo_req', succeeded: true }), ctx({ name: 'foo', succeeded: true })],
      workspacePath,
    });

    expect(pr).toEqual({ succeeded: true, id: '1', url: 'https://github.com/org/repo/pull/1', created: true });
    expect(await createdPr()).toEqual({
      base: 'feature/foo',
      head: 'lump/backlog/foo',
      title: 'LUMP: backlog - foo_req, foo',
      body: 'LUMP contexts: foo_req, foo',
      draft: false,
      cwd: workspacePath,
    });
  });

  it('lists each message, then the contexts not pushed; the title names the pushed ones; notPushed failures never draft', async () => {
    await openPr({
      provider: 'github',
      branch: followupBranch(),
      contexts: [
        ctx({ name: 'a', succeeded: true, message: 'done' }),
        ctx({ name: 'b', pushed: false, succeeded: false, message: 'left out' }),
        ctx({ name: 'c', pushed: false }),
      ],
      workspacePath,
    });

    const pr = await createdPr();
    expect(pr.title).toBe('LUMP: backlog - a');
    expect(pr.body).toBe(
      ['### a', 'done', '', '### b', 'left out', '', '### Not pushed (still toDo)', '- b', '- c'].join('\n'),
    );
    expect(pr.draft).toBe(false);
  });

  it('opens a draft when a pushed context did not succeed', async () => {
    await openPr({
      provider: 'github',
      branch: followupBranch(),
      contexts: [ctx({ name: 'a', succeeded: true }), ctx({ name: 'b', succeeded: false })],
      workspacePath,
    });

    expect((await createdPr()).draft).toBe(true);
  });

  it('does not draft when draftOnFailure is false', async () => {
    await openPr({
      provider: 'github',
      branch: followupBranch(),
      contexts: [ctx({ name: 'a', succeeded: false, message: 'Still red.' })],
      workspacePath,
      draftOnFailure: false,
    });

    const pr = await createdPr();
    expect(pr.draft).toBe(false);
    expect(pr.body).toBe('### a\nStill red.');
  });

  it('falls back to the branch name as label, and to "LUMP: <label>" off a lump/<lumpName>/ branch', async () => {
    await openPr({
      provider: 'github',
      branch: followupBranch('feature/manual', 'dev'),
      contexts: [ctx({ name: 'x', pushed: false })],
      workspacePath,
    });

    const pr = await createdPr();
    expect(pr.title).toBe('LUMP: feature/manual');
    expect(pr.body).toBe('### Not pushed (still toDo)\n- x');
  });

  it('uses an explicit lumpName over the branch prefix', async () => {
    await openPr({
      provider: 'github',
      branch: followupBranch(),
      contexts: [ctx({ name: 'foo' })],
      workspacePath,
      lumpName: 'customLump',
    });

    expect((await createdPr()).title).toBe('LUMP: customLump - foo');
  });

  it('infers lumpName from a <branchPrefix><lumpName>/ branch when branchPrefix is passed', async () => {
    await openPr({
      provider: 'github',
      branch: followupBranch('auto/backlog/foo'),
      contexts: [ctx({ name: 'foo' })],
      workspacePath,
      branchPrefix: 'auto/',
    });

    expect((await createdPr()).title).toBe('LUMP: backlog - foo');
  });

  it('infers lumpName using branchPrefix from workspacePath/.lumpcode/project.json when omitted', async () => {
    const lumpcodeDir = path.join(workspacePath, '.lumpcode');
    await fs.mkdir(lumpcodeDir, { recursive: true });
    await fs.writeFile(path.join(lumpcodeDir, 'project.json'), JSON.stringify({ projectName: 'demo', branchPrefix: 'auto/' }));

    await openPr({
      provider: 'github',
      branch: followupBranch('auto/backlog/foo'),
      contexts: [ctx({ name: 'foo' })],
      workspacePath,
    });

    expect((await createdPr()).title).toBe('LUMP: backlog - foo');
  });

  it('passes branch and contexts to the title and body overrides', async () => {
    await openPr({
      provider: 'github',
      branch: followupBranch(),
      contexts: [ctx({ name: 'a' }), ctx({ name: 'b', pushed: false })],
      workspacePath,
      title: ({ branch, contexts }) => `${branch.name} (${contexts.length})`,
      body: ({ branch, contexts }) => `into ${branch.baseBranch}: ${contexts.map((c) => c.context.name).join('+')}`,
    });

    const pr = await createdPr();
    expect(pr.title).toBe('lump/backlog/foo (2)');
    expect(pr.body).toBe('into dev: a+b');
  });

  it('is resumable: a second call after a crash past gh pr create returns the same PR with created: false', async () => {
    const input = { provider: 'github' as const, branch: followupBranch(), contexts: [ctx({ name: 'foo' })], workspacePath };

    const first = await openPr(input);
    const second = await openPr(input);

    expect(first).toEqual({ succeeded: true, id: '1', url: 'https://github.com/org/repo/pull/1', created: true });
    expect(second).toEqual({ succeeded: true, id: '1', url: 'https://github.com/org/repo/pull/1', created: false });
    expect((await gh.calls()).filter(isCreate)).toHaveLength(1);
    expect((await gh.readState()).prs).toHaveLength(1);
  });

  it('retries transient gh pr list failures and succeeds once gh recovers', async () => {
    await gh.updateState((state) => {
      state.failures.push({ includes: ['pr', 'list'], stderr: 'HTTP 502: Bad Gateway', times: 2 });
    });

    const pr = await openPr({
      provider: 'github',
      branch: followupBranch(),
      contexts: [ctx({ name: 'foo' })],
      workspacePath,
      retryDelayMs: 5,
    });

    expect(pr).toEqual({ succeeded: true, id: '1', url: 'https://github.com/org/repo/pull/1', created: true });
    expect((await gh.calls()).filter(isList)).toHaveLength(3);
    expect((await gh.calls()).filter(isCreate)).toHaveLength(1);
  });

  it('returns { succeeded: false, error } with gh stderr after exhausting retries when gh pr list fails', async () => {
    await gh.updateState((state) => {
      state.failures.push({ includes: ['pr', 'list'], stderr: 'HTTP 401: Bad credentials', times: 10 });
    });

    const pr = await openPr({
      provider: 'github',
      branch: followupBranch(),
      contexts: [ctx({ name: 'foo' })],
      workspacePath,
      retries: 2,
      retryDelayMs: 5,
    });

    expect(pr.succeeded).toBe(false);
    if (!pr.succeeded) expect(pr.error).toMatch(/HTTP 401: Bad credentials/);
    expect((await gh.calls()).filter(isList)).toHaveLength(3);
    expect((await gh.calls()).some(isCreate)).toBe(false);
  });

  it('returns { succeeded: false, error } with gh stderr when gh pr create fails', async () => {
    await gh.updateState((state) => {
      state.failures.push({ includes: ['pr', 'create'], stderr: 'GraphQL: base branch missing', times: 10 });
    });

    const pr = await openPr({
      provider: 'github',
      branch: followupBranch(),
      contexts: [ctx({ name: 'foo' })],
      workspacePath,
      retries: 1,
      retryDelayMs: 5,
    });

    expect(pr.succeeded).toBe(false);
    if (!pr.succeeded) expect(pr.error).toMatch(/GraphQL: base branch missing/);
  });

  it('returns { succeeded: false, error } when gh pr list prints invalid JSON', async () => {
    await gh.updateState((state) => {
      state.rawStdout.push({ includes: ['pr', 'list'], stdout: 'not json' });
    });

    const pr = await openPr({
      provider: 'github',
      branch: followupBranch(),
      contexts: [ctx({ name: 'foo' })],
      workspacePath,
      retries: 0,
    });

    expect(pr.succeeded).toBe(false);
    expect((await gh.calls()).some(isCreate)).toBe(false);
  });

  it('aborts retries early when signal aborts', async () => {
    await gh.updateState((state) => {
      state.failures.push({ includes: ['pr', 'list'], stderr: 'HTTP 503', times: 10 });
    });
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 20);

    const pr = await openPr({
      provider: 'github',
      branch: followupBranch(),
      contexts: [ctx({ name: 'foo' })],
      workspacePath,
      retries: 5,
      retryDelayMs: 500,
      signal: controller.signal,
    });

    expect(pr.succeeded).toBe(false);
    expect((await gh.calls()).filter(isList).length).toBeLessThanOrEqual(2);
  });

  it('returns { succeeded: false, error } when gh pr create prints no PR url, and a later call finds it through gh pr list', async () => {
    const input = {
      provider: 'github' as const,
      branch: followupBranch(),
      contexts: [ctx({ name: 'foo' })],
      workspacePath,
      retries: 0,
    };
    await gh.updateState((state) => {
      state.rawStdout.push({ includes: ['pr', 'create'], stdout: 'Warning: 1 uncommitted change\n' });
      state.prs.push({
        number: 7,
        url: 'https://github.com/org/repo/pull/7',
        head: 'lump/backlog/foo',
        base: 'dev',
        state: 'closed',
        draft: false,
        title: 't',
        body: 'b',
      });
    });

    const first = await openPr(input);
    expect(first.succeeded).toBe(false);
    if (!first.succeeded) expect(first.error).toMatch(/printed no PR url/);
    expect((await gh.calls()).some((call) => call.args[0] === 'pr' && call.args[1] === 'view')).toBe(false);

    await gh.updateState((state) => {
      state.rawStdout = [];
      state.prs[0]!.state = 'open';
    });
    expect(await openPr(input)).toEqual({ succeeded: true, id: '7', url: 'https://github.com/org/repo/pull/7', created: false });
  });
});
