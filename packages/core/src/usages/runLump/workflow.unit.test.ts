import { execSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { load as loadYaml } from 'js-yaml';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getContextStatus } from '../../helpers/getContextStatus';
import {
  recordingGitFns,
  stubBranchFn,
  stubGitAddCommit,
  stubGitCommitMessage,
  stubGitPush,
} from '../../helpers/runContextList/testing/testHelpers';
import {
  probeAlive,
  waitForPidGone,
  waitForReadyFile,
} from '../../testing/processTreeTestHelpers';
import type { AgentCommandFn, CommandDescriptor, CommandOutputEvent, Context, ContextResult, WorkflowFn } from '../../types';
import { shellSingleQuote } from '../../utils';
import {
  defaultGitAddCommitFn,
  defaultGitCommitMessageFn,
  defaultGitPushFn,
} from './defaultInjectedFns';
import { runLump } from './main';

/** A literal list as `contexts`. */
const listed = (list: Context[]) => ({ contexts: list });

function hangCommand(ready: string): CommandDescriptor {
  const script = `
        const fs = require('node:fs');
        fs.writeFileSync(${JSON.stringify(ready)}, JSON.stringify({ pids: [process.pid] }) + '\\n');
        setInterval(() => {}, 1000);
    `;
  return { executable: process.execPath, args: ['-e', script] };
}

describe('runLump workflow', () => {
  let projectRoot: string;
  let remoteDir: string | undefined;
  const activePids = new Set<number>();

  function common(extra: Record<string, unknown> = {}) {
    return {
      projectRoot,
      baseBranch: 'main',
      branchFn: stubBranchFn,
      ...listed([{ name: 'ctx', variables: {} }]),
      gitAddCommitFn: stubGitAddCommit,
      gitPushFn: stubGitPush,
      gitCommitMessageFn: stubGitCommitMessage,
      getKeepHistoryFilePathFn: () => undefined as string | undefined,
      setupWorkspaceFn: async () => ({ command: '', workspacePath: projectRoot }),
      teardownWorkspaceFn: async () => '',
      ...extra,
    };
  }

  function captured(extra: Record<string, unknown> = {}) {
    const seen = { setup: [] as ContextResult[], teardown: [] as ContextResult[] };
    return {
      seen,
      input: {
        ...common(extra),
        setupWorkspaceFn: async (hookInput: { contextResults: ContextResult[] }) => {
          seen.setup = [...hookInput.contextResults];
          return { command: '', workspacePath: projectRoot };
        },
        teardownWorkspaceFn: async (hookInput: { contextResults: ContextResult[] }) => {
          seen.teardown = [...hookInput.contextResults];
          return '';
        },
      },
    };
  }

  async function attachRemote() {
    remoteDir = await mkdtemp(join(tmpdir(), 'workflow-remote-'));
    execSync('git init --bare', { cwd: remoteDir, stdio: 'pipe' });
    execSync(`git remote add origin ${shellSingleQuote(remoteDir)}`, { cwd: projectRoot, stdio: 'pipe' });
    execSync('git push -u origin main', { cwd: projectRoot, stdio: 'pipe' });
  }

  async function runReal(workflow: WorkflowFn) {
    await attachRemote();
    const seen = { setup: [] as ContextResult[], teardown: [] as ContextResult[] };
    const result = await runLump({
      ...common(),
      gitAddCommitFn: defaultGitAddCommitFn,
      gitPushFn: defaultGitPushFn,
      gitCommitMessageFn: defaultGitCommitMessageFn,
      setupWorkspaceFn: async (hookInput: { branchName: string; contextResults: ContextResult[] }) => {
        seen.setup = [...hookInput.contextResults];
        return {
          command: `git switch -C ${shellSingleQuote(hookInput.branchName)}`,
          workspacePath: projectRoot,
        };
      },
      teardownWorkspaceFn: async (hookInput: { contextResults: ContextResult[] }) => {
        seen.teardown = [...hookInput.contextResults];
        return 'git switch main';
      },
      workflow,
    });
    return { result, seen };
  }

  async function contextStatus(contextName = 'ctx') {
    return getContextStatus({
      contextName,
      gitCommitMessageFn: defaultGitCommitMessageFn,
      projectRoot,
      baseBranch: 'main',
    });
  }

  beforeEach(async () => {
    projectRoot = await mkdtemp(join(tmpdir(), 'workflow-run-'));
    execSync(
      'git init -b main && git config user.email "test@test.com" && git config user.name "Test" && git commit --allow-empty -m "init"',
      { cwd: projectRoot, stdio: 'pipe' },
    );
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
    if (remoteDir) {
      await rm(remoteDir, { recursive: true, force: true });
      remoteDir = undefined;
    }
  });

  it('runs shell, commits, pushes, and leaves the context branchPushed', async () => {
    const { result, seen } = await runReal(async ({ shell }) => {
      const ran = await shell('echo ok');
      expect(ran.succeeded).toBe(true);
      expect(ran.output).toContain('ok');
    });

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.result.contextResults).toEqual([
      expect.objectContaining({
        outcome: 'pushed',
        result: expect.objectContaining({ succeeded: true, push: true }),
      }),
    ]);
    expect(seen.setup).toEqual([]);
    expect(seen.teardown.map((entry) => entry.outcome)).toEqual(['pushed']);
    expect(await contextStatus()).toBe('branchPushed');
  });

  it('still pushes when the workflow reports succeeded false', async () => {
    const { result, seen } = await runReal(async () => ({
      succeeded: false,
      message: 'tests still red',
    }));

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.result.contextResults?.[0]).toMatchObject({
      outcome: 'pushed',
      result: { succeeded: false, push: true, message: 'tests still red' },
    });
    expect(seen.teardown[0]?.result.message).toBe('tests still red');
    expect(await contextStatus()).toBe('branchPushed');
  });

  it('normalizes an empty object the same way as a void return', async () => {
    const events: string[] = [];
    const { seen, input } = captured({
      ...recordingGitFns(events),
      workflow: async () => ({}),
    });
    const result = await runLump(input);

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.result.contextResults?.[0]).toMatchObject({
      outcome: 'pushed',
      result: { succeeded: true, push: true },
    });
    expect(seen.setup).toEqual([]);
    expect(events).toEqual(expect.arrayContaining(['gitAddCommit', 'gitPush']));
  });

  it('discards instead of committing when push is false, succeeds, and the context stays toDo', async () => {
    const events: string[] = [];
    const { seen, input } = captured({
      ...recordingGitFns(events),
      workflow: async () => ({ push: false, message: 'hold' }),
    });
    const result = await runLump(input);

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.result.contextResults?.[0]).toMatchObject({
      outcome: 'notPushed',
      result: { succeeded: true, push: false, message: 'hold' },
    });
    expect(seen.teardown[0]?.outcome).toBe('notPushed');
    expect(events.filter((event) => event === 'gitDiscard')).toHaveLength(1);
    expect(events).not.toContain('gitAddCommit');
    expect(events).not.toContain('gitPush');
    expect(await contextStatus()).toBe('toDo');
  });

  it('commits and pushes the second context of a branch when the first returns push: false', async () => {
    const events: string[] = [];
    const result = await runLump({
      ...common({ ...recordingGitFns(events) }),
      numberOfContextsPerBranch: 2,
      ...listed([{ name: 'first', variables: {} }, { name: 'second', variables: {} }]),
      workflow: async ({ context }) => {
        events.push(`walk:${context.name}`);
        return context.name === 'first' ? { push: false } : undefined;
      },
    });

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.result.contextResults?.map((entry) => entry.outcome)).toEqual(['notPushed', 'pushed']);
    expect(events).toEqual(['walk:first', 'gitDiscard', 'walk:second', 'gitAddCommit', 'gitPush']);
  });

  it('stays toDo when the workflow throws', async () => {
    const events: string[] = [];
    const { seen, input } = captured({
      ...recordingGitFns(events),
      workflow: async () => {
        throw new Error('boom');
      },
    });
    const result = await runLump(input);

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.data.reason).toBe('workflowThrew');
    expect(result.data.message).toContain('boom');
    expect(result.data.contextResults?.[0]).toMatchObject({
      outcome: 'failed',
      result: { succeeded: false, push: false },
    });
    expect(result.data.contextResults?.[0]?.result.message).toContain('boom');
    expect(seen.teardown[0]?.outcome).toBe('failed');
    expect(events).not.toContain('gitAddCommit');
    expect(await contextStatus()).toBe('toDo');
  });

  it('a failing shell returns a result and the workflow can still push', async () => {
    const events: string[] = [];
    const result = await runLump({
      ...common({ ...recordingGitFns(events) }),
      workflow: async ({ shell }) => {
        const failed = await shell('exit 4');
        expect(failed.succeeded).toBe(false);
        expect(failed.exitCode).toBe(4);
        expect(failed.timedOut).toBe(false);
      },
    });

    expect(result.success).toBe(true);
    expect(events).toContain('gitPush');
  });

  it('takes the abort path when the run signal aborts', async () => {
    const ready = join(projectRoot, 'abort.json');
    const events: string[] = [];
    const controller = new AbortController();
    const { seen, input } = captured({
      ...recordingGitFns(events),
      signal: controller.signal,
      workflow: async ({ shell }) => {
        await shell(hangCommand(ready));
      },
    });
    const resultPromise = runLump(input);
    const { pids } = await waitForReadyFile(ready);
    for (const pid of pids) activePids.add(pid);
    controller.abort();

    const result = await resultPromise;
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.data.reason).toBe('aborted');
    expect(result.data.contextResults?.[0]?.outcome).toBe('aborted');
    expect(seen.teardown[0]?.outcome).toBe('aborted');
    expect(events).not.toContain('gitAddCommit');
    expect(await contextStatus()).toBe('toDo');
    for (const pid of pids) {
      await waitForPidGone(pid);
      expect(probeAlive(pid)).toBe(false);
      activePids.delete(pid);
    }
  });

  it('aborts a workflow that exceeds timeoutMillis', async () => {
    const ready = join(projectRoot, 'deadline.json');
    const events: string[] = [];
    const { input } = captured({
      ...recordingGitFns(events),
      timeoutMillis: 2000,
      workflow: async ({ shell }) => {
        await shell(hangCommand(ready));
      },
    });
    const resultPromise = runLump(input);
    const { pids } = await waitForReadyFile(ready);
    for (const pid of pids) activePids.add(pid);

    const result = await resultPromise;
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.data.reason).toBe('aborted');
    expect(result.data.reason).not.toBe('workflowThrew');
    expect(result.data.contextResults?.[0]?.outcome).toBe('aborted');
    expect(events).not.toContain('gitAddCommit');
    for (const pid of pids) {
      await waitForPidGone(pid);
      expect(probeAlive(pid)).toBe(false);
      activePids.delete(pid);
    }
  });

  it('does not commit or push a workflow that catches its timeout and returns', async () => {
    const ready = join(projectRoot, 'deadline-caught.json');
    const events: string[] = [];
    const { input } = captured({
      ...recordingGitFns(events),
      timeoutMillis: 2000,
      workflow: async ({ shell }) => {
        try {
          await shell(hangCommand(ready));
          return { succeeded: true };
        } catch (error) {
          return { succeeded: false, message: String(error) };
        }
      },
    });
    const resultPromise = runLump(input);
    const { pids } = await waitForReadyFile(ready);
    for (const pid of pids) activePids.add(pid);

    const result = await resultPromise;
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.data.reason).toBe('aborted');
    expect(result.data.contextResults?.[0]?.outcome).toBe('aborted');
    expect(events).not.toContain('gitAddCommit');
    expect(events).not.toContain('gitPush');
    for (const pid of pids) {
      await waitForPidGone(pid);
      activePids.delete(pid);
    }
  });

  it('does not push when the run signal aborts during a workflow that returns anyway', async () => {
    const events: string[] = [];
    const controller = new AbortController();
    const { input } = captured({
      ...recordingGitFns(events),
      signal: controller.signal,
      workflow: async () => {
        controller.abort();
        return { succeeded: true };
      },
    });

    const result = await runLump(input);
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.data.reason).toBe('aborted');
    expect(result.data.contextResults?.[0]?.outcome).toBe('aborted');
    expect(events).not.toContain('gitPush');
  });

  it('records shell and workflow history, variables, and output events', async () => {
    const info: string[] = [];
    const events: CommandOutputEvent[] = [];
    const historyPath = join(projectRoot, 'history.yaml');
    const result = await runLump({
      ...common({
        getKeepHistoryFilePathFn: () => historyPath,
        onCommandOutput: (event: CommandOutputEvent) => { events.push(event); },
        logger: {
          error: () => {},
          warn: () => {},
          info: (message: string) => { info.push(message); },
          verbose: () => {},
          child() { return this; },
        },
      }),
      workflow: async ({ shell, log }) => {
        log('working');
        await shell('echo ok');
        return { message: 'done', variables: { marker: 'from-workflow' } };
      },
    });

    expect(result.success).toBe(true);
    expect(info).toContain('working');
    expect(events).toContainEqual({ kind: 'log', contextName: 'ctx', message: 'working' });

    const start = events.find((event) => event.kind === 'start');
    expect(start).toMatchObject({
      kind: 'start',
      callKind: 'shell',
      label: 'echo ok',
      executable: 'sh',
    });
    expect(events.some((event) => event.kind === 'chunk' && event.chunk.includes('ok'))).toBe(true);
    const end = events.find((event) => event.kind === 'end');
    expect(end).toMatchObject({ kind: 'end', succeeded: true, exitCode: 0, timedOut: false });

    const workflowEnd = events.find((event) => event.kind === 'workflowEnd');
    expect(workflowEnd && workflowEnd.kind === 'workflowEnd' && workflowEnd.result).toMatchObject({
      succeeded: true,
      push: true,
      message: 'done',
      variables: { marker: 'from-workflow' },
    });

    const history = loadYaml(await readFile(historyPath, 'utf8')) as Array<Record<string, unknown>>;
    const shellEntry = history.find((entry) => entry.kind === 'shell');
    const workflowEntry = history.at(-1);
    expect(shellEntry).toMatchObject({
      kind: 'shell',
      label: 'echo ok',
      command: 'echo ok',
    });
    expect(String(shellEntry?.commandResult)).toContain('ok');
    expect(workflowEntry).toMatchObject({
      kind: 'workflow',
      variables: { marker: 'from-workflow' },
      workflowResult: {
        succeeded: true,
        push: true,
        message: 'done',
        variables: { marker: 'from-workflow' },
      },
    });
  });

  it('gives parallel shells their own start events', async () => {
    const events: CommandOutputEvent[] = [];
    const result = await runLump({
      ...common({
        onCommandOutput: (event: CommandOutputEvent) => { events.push(event); },
      }),
      workflow: async ({ shell }) => {
        const [first, second] = await Promise.all([
          shell('echo A'),
          shell('echo B'),
        ]);
        expect(first.output).toContain('A');
        expect(second.output).toContain('B');
      },
    });

    expect(result.success).toBe(true);
    expect(events.filter((event) => event.kind === 'start').map((event) => (
      event.kind === 'start' ? event.label : undefined
    ))).toEqual(['echo A', 'echo B']);
  });

  it('runs a default-agent prompt through the executor', async () => {
    const historyPath = join(projectRoot, 'history.yaml');
    const commandFn: AgentCommandFn = ({ prompt, sessionId }) => {
      expect(sessionId).toMatch(/^[0-9a-f-]{36}$/i);
      return { executable: 'echo', args: [prompt] };
    };
    commandFn.commandName = 'echo-agent';
    const result = await runLump({
      ...common({ getKeepHistoryFilePathFn: () => historyPath }),
      workflow: async ({ agent }) => {
        const session = await agent.session(commandFn);
        const prompted = await session.prompt('hello');
        expect(prompted.succeeded).toBe(true);
        expect(prompted.output).toContain('hello');
        expect(session.command).toBe('echo-agent');
      },
    });

    expect(result.success).toBe(true);
    const history = loadYaml(await readFile(historyPath, 'utf8')) as Array<Record<string, unknown>>;
    expect(history.find((entry) => entry.kind === 'prompt')).toMatchObject({
      kind: 'prompt',
      command: 'echo-agent',
      label: 'hello',
    });
  });

  it('records a host agent prompt from runAgentCall', async () => {
    const historyPath = join(projectRoot, 'history.yaml');
    const events: CommandOutputEvent[] = [];
    const commandFn: AgentCommandFn = () => ({ executable: 'echo', args: ['from-host'] });
    commandFn.commandName = 'host-agent';
    const result = await runLump({
      ...common({
        getKeepHistoryFilePathFn: () => historyPath,
        onCommandOutput: (event: CommandOutputEvent) => { events.push(event); },
      }),
      createAgent: ({ runAgentCall }) => ({
        async session() {
          return {
            command: 'host-agent',
            sessionId: 'host-session',
            prompt: (text: string) => runAgentCall({
              commandFn,
              commandName: 'host-agent',
              prompt: text,
              sessionId: 'host-session',
              model: 'auto',
              label: 'host prompt',
            }),
          };
        },
        async prompt() {
          throw new Error('unused');
        },
      }),
      workflow: async ({ agent }) => {
        const session = await agent.session();
        await session.prompt('implement it');
      },
    });

    expect(result.success).toBe(true);
    const history = loadYaml(await readFile(historyPath, 'utf8')) as Array<Record<string, unknown>>;
    expect(history.find((entry) => entry.kind === 'prompt')).toMatchObject({
      kind: 'prompt',
      label: 'host prompt',
      command: 'host-agent',
      sessionId: 'host-session',
      model: 'auto',
    });
    const start = events.find((event) => event.kind === 'start');
    expect(start).toMatchObject({
      kind: 'start',
      callKind: 'prompt',
      sessionId: 'host-session',
      label: 'host prompt',
    });
  });

  it('records one context result per context, in run order', async () => {
    const events: string[] = [];
    const { seen, input } = captured({
      ...recordingGitFns(events),
      numberOfContextsPerBranch: 2,
      ...listed([
        { name: 'one', variables: {} },
        { name: 'two', variables: {} },
      ]),
      workflow: async ({ context }) => ({ message: context.name }),
    });
    const result = await runLump(input);

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.result.contextResults?.map((entry) => entry.context.name)).toEqual(['one', 'two']);
    expect(result.data.result.contextResults?.map((entry) => entry.result.message)).toEqual(['one', 'two']);
    expect(result.data.result.contextResults?.every((entry) => entry.outcome === 'pushed')).toBe(true);
    expect(seen.setup).toEqual([]);
    expect(seen.teardown.map((entry) => entry.context.name)).toEqual(['one', 'two']);
    expect(events.filter((event) => event === 'gitAddCommit')).toHaveLength(2);
    expect(events.filter((event) => event === 'gitPush')).toHaveLength(1);
  });

  describe('prepare and finish across the contexts of one branch', () => {
    const three = [
      { name: 'one', variables: {} },
      { name: 'two', variables: {} },
      { name: 'three', variables: {} },
    ];

    function runBatch<P = void>(
      workflow: WorkflowFn<Record<string, unknown>, Record<string, never>, Record<string, never>, Record<string, never>, P>,
      extra: Record<string, unknown> = {},
    ) {
      return runLump({
        ...common(),
        numberOfContextsPerBranch: 3,
        ...listed(three),
        branchFn: async ({ contextList }: { contextList: Array<{ name: string }> }) =>
          `lump/test/${contextList.map((context) => context.name).join('-')}`,
        gitAddCommitFn: defaultGitAddCommitFn,
        gitPushFn: defaultGitPushFn,
        gitCommitMessageFn: defaultGitCommitMessageFn,
        setupWorkspaceFn: async (hookInput: { branchName: string }) => ({
          command: `git switch -C ${shellSingleQuote(hookInput.branchName)}`,
          workspacePath: projectRoot,
        }),
        teardownWorkspaceFn: async () => 'git switch main',
        workflow: workflow as WorkflowFn,
        ...extra,
      });
    }

    it('runs prepare once for three contexts, passes prepareResult to workflows and finish, and returns finishResult', async () => {
      await attachRemote();
      const order: string[] = [];
      const handle = { destroyed: false };

      const result = await runBatch<typeof handle>(
        async ({ context, prepareResult }) => {
          order.push(`workflow:${context.name}:${String(prepareResult === handle)}`);
        },
        {
          prepare: async ({ contexts }: { contexts: readonly { name: string }[] }) => {
            order.push(`prepare:${contexts.map((c) => c.name).join(',')}`);
            return handle;
          },
          finish: async ({ branch, contexts, prepareResult, failed }: {
            branch?: { name: string; baseBranch: string };
            contexts: readonly { context: { name: string }; pushed: boolean }[];
            prepareResult: typeof handle;
            failed: boolean;
          }) => {
            prepareResult.destroyed = true;
            order.push(`finish:${branch?.name ?? 'none'}:${contexts.filter((c) => c.pushed).length}:failed=${failed}`);
            return { pr: '123' };
          },
        },
      );

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(handle.destroyed).toBe(true);
      expect(result.data.result.finishResult).toEqual({ pr: '123' });
      expect(order).toEqual([
        'prepare:one,two,three',
        'workflow:one:true',
        'workflow:two:true',
        'workflow:three:true',
        'finish:lump/test/one-two-three:3:failed=false',
      ]);
      for (const context of three) expect(await contextStatus(context.name)).toBe('branchPushed');
    });

    it('skips workflows and finish when prepare throws, returning reason prepareThrew', async () => {
      await attachRemote();
      const ran: string[] = [];

      const result = await runBatch(
        async ({ context }) => {
          ran.push(`workflow:${context.name}`);
        },
        {
          prepare: async () => {
            throw new Error('db boot failed');
          },
          finish: async () => {
            ran.push('finish');
          },
        },
      );

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.data.reason).toBe('prepareThrew');
      expect(result.data.message).toContain('db boot failed');
      expect(ran).toEqual([]);
    });

    it('still runs finish with branch undefined and failed true when a workflow throws', async () => {
      await attachRemote();
      const handle = { destroyed: false };
      let seen: { branch: unknown; failed: boolean; pushed: boolean[] } | undefined;

      const result = await runBatch<typeof handle>(
        async ({ context }) => {
          if (context.name === 'two') throw new Error('boom');
        },
        {
          prepare: () => handle,
          finish: ({ branch, contexts, prepareResult, failed }: {
            branch: unknown;
            contexts: readonly { pushed: boolean }[];
            prepareResult: typeof handle;
            failed: boolean;
          }) => {
            prepareResult.destroyed = true;
            seen = { branch, failed, pushed: contexts.map((c) => c.pushed) };
          },
        },
      );

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.data.reason).toBe('workflowThrew');
      expect(handle.destroyed).toBe(true);
      expect(seen).toEqual({ branch: undefined, failed: true, pushed: [false, false] });
    });

    it('runs finish with branch undefined and failed false when every context returns push: false', async () => {
      await attachRemote();
      let seen: { branch: unknown; failed: boolean; pushed: boolean[] } | undefined;

      const result = await runBatch(
        async () => ({ push: false }),
        {
          finish: ({ branch, contexts, failed }: {
            branch: unknown;
            contexts: readonly { pushed: boolean }[];
            failed: boolean;
          }) => {
            seen = { branch, failed, pushed: contexts.map((c) => c.pushed) };
            return { ok: true };
          },
        },
      );

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(seen).toEqual({ branch: undefined, failed: false, pushed: [false, false, false] });
      expect(result.data.result.finishResult).toEqual({ ok: true });
    });

    it('logs finish throws and timeouts without failing the run, and ignores non-JSON finishResult', async () => {
      await attachRemote();
      const errors: string[] = [];
      const warnings: string[] = [];
      const logger = {
        error: (message: string) => { errors.push(message); },
        warn: (message: string) => { warnings.push(message); },
        info: () => {},
        verbose: () => {},
        child() { return this; },
      };

      const threw = await runBatch(async () => {}, {
        numberOfContextsPerBranch: 1,
        ...listed([three[0]]),
        logger,
        finish: async () => {
          throw new Error('finish boom');
        },
      });
      expect(threw.success).toBe(true);
      if (threw.success) expect(threw.data.result.finishResult).toBeUndefined();
      expect(errors.some((e) => e.includes('finish boom'))).toBe(true);

      const timedOut = await runBatch(async () => {}, {
        numberOfContextsPerBranch: 1,
        ...listed([three[1]]),
        logger,
        finishTimeoutMillis: 30,
        finish: async () => new Promise<void>(() => {}),
      });
      expect(timedOut.success).toBe(true);
      expect(errors.some((e) => e.includes('timed out'))).toBe(true);

      const nonJson = await runBatch(async () => {}, {
        numberOfContextsPerBranch: 1,
        ...listed([three[2]]),
        logger,
        finish: async () => ({ bad: () => 1 }),
      });
      expect(nonJson.success).toBe(true);
      if (nonJson.success) expect(nonJson.data.result.finishResult).toBeUndefined();
      expect(warnings.some((w) => w.includes('non-JSON'))).toBe(true);
    });

    it('handles synchronous throws in prepare and finish without leaking abort listeners or unhandled rejections', async () => {
      await attachRemote();
      const unhandled: unknown[] = [];
      const onUnhandled = (reason: unknown) => {
        unhandled.push(reason);
      };
      process.on('unhandledRejection', onUnhandled);
      try {
        const controller = new AbortController();
        const prepThrew = await runBatch(async () => {}, {
          numberOfContextsPerBranch: 1,
          ...listed([three[0]]),
          signal: controller.signal,
          prepare: () => {
            throw new Error('sync prepare boom');
          },
        });
        expect(prepThrew.success).toBe(false);
        if (!prepThrew.success) expect(prepThrew.data.reason).toBe('prepareThrew');
        controller.abort();

        const finThrew = await runBatch(async () => {}, {
          numberOfContextsPerBranch: 1,
          ...listed([three[0]]),
          finishTimeoutMillis: 25,
          finish: () => {
            throw new Error('sync finish boom');
          },
        });
        expect(finThrew.success).toBe(true);
        await new Promise((resolve) => setTimeout(resolve, 60));
        expect(unhandled).toEqual([]);
      } finally {
        process.off('unhandledRejection', onUnhandled);
      }
    });
  });
});
