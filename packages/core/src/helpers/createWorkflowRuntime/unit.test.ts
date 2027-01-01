import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  probeAlive,
  waitForPidGone,
  waitForReadyFile,
} from '../../testing/processTreeTestHelpers';
import type {
  AgentCommandFn,
  CommandDescriptor,
  CommandOutputEvent,
  CreateAgentInput,
  ExtractAnswerFn,
  HistoryEntry,
  JsonObject,
  Logger,
} from '../../types';
import { isProjectRoot, isWorkspacePath } from '../../utils';
import { createWorkflowRuntime, type CreateWorkflowRuntimeInput } from './main';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TWO_HOURS = 2 * 60 * 60 * 1000;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function holdCommand(ready: string, release: string, token: string): CommandDescriptor {
  const script = `
        const fs = require('node:fs');
        process.stdout.write(${JSON.stringify(`${token}-1\n`)});
        fs.writeFileSync(${JSON.stringify(ready)}, JSON.stringify({ pids: [process.pid] }) + '\\n');
        const timer = setInterval(() => {
            if (fs.existsSync(${JSON.stringify(release)})) {
                clearInterval(timer);
                process.stdout.write(${JSON.stringify(`${token}-2\n`)});
            }
        }, 20);
    `;
  return { executable: process.execPath, args: ['-e', script] };
}

function hangCommand(ready: string): CommandDescriptor {
  const script = `
        const fs = require('node:fs');
        fs.writeFileSync(${JSON.stringify(ready)}, JSON.stringify({ pids: [process.pid] }) + '\\n');
        setInterval(() => {}, 1000);
    `;
  return { executable: process.execPath, args: ['-e', script] };
}

type SeenCall = {
  prompt: string;
  sessionId: string;
  model?: string;
  extraArgs?: string[];
  options?: Partial<JsonObject>;
};

function makeCommand(
  commandName: string,
  seen: SeenCall[] = [],
): AgentCommandFn {
  const commandFn: AgentCommandFn = (input) => {
    seen.push({
      prompt: input.prompt,
      sessionId: input.sessionId,
      model: input.model,
      extraArgs: input.extraArgs,
      options: input.options,
    });
    return { executable: 'echo', args: [input.prompt] };
  };
  commandFn.commandName = commandName;
  return commandFn;
}

/** A command module whose process writes `OUT` to stdout and `ERR` to stderr, then runs `tail`. */
function answeringModule(extractAnswer: ExtractAnswerFn, tail = '') {
  const command: AgentCommandFn = () => ({
    executable: process.execPath,
    args: ['-e', `process.stdout.write('OUT'); process.stderr.write('ERR'); ${tail}`],
  });
  command.commandName = 'answering';
  return { command, extractAnswer };
}

describe('createWorkflowRuntime', () => {
  let projectRoot: string;
  let events: CommandOutputEvent[];
  let info: string[];
  let logger: Logger;
  const activePids = new Set<number>();

  function runtimeInput(extra: Partial<CreateWorkflowRuntimeInput> = {}): CreateWorkflowRuntimeInput {
    if (!isProjectRoot(projectRoot) || !isWorkspacePath(projectRoot)) {
      throw new Error(`Invalid test projectRoot: ${projectRoot}`);
    }
    return {
      context: { name: 'ctx', variables: {} },
      lumpVariables: {},
      projectRoot,
      workspacePath: projectRoot,
      onCommandOutput: (event) => { events.push(event); },
      logger,
      ...extra,
    };
  }

  function track(pids: number[]) {
    for (const pid of pids) activePids.add(pid);
  }

  async function releasePids(pids: number[]) {
    for (const pid of pids) {
      await waitForPidGone(pid);
      expect(probeAlive(pid)).toBe(false);
      activePids.delete(pid);
    }
  }

  beforeEach(async () => {
    projectRoot = await realpath(await mkdtemp(join(tmpdir(), 'workflow-runtime-')));
    events = [];
    info = [];
    logger = {
      error: () => {},
      warn: () => {},
      info: (message) => { info.push(message); },
      verbose: () => {},
      child: () => logger,
    };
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

  it('runs a string through sh and a descriptor directly', async () => {
    const runtime = createWorkflowRuntime(runtimeInput());

    const viaShell = await runtime.shell('echo a && echo b');
    expect(viaShell.succeeded).toBe(true);
    expect(viaShell.exitCode).toBe(0);
    expect(viaShell.timedOut).toBe(false);
    expect(viaShell.output).toMatch(/a\s+b/s);

    const viaDirect = await runtime.shell({ executable: 'echo', args: ['a && echo b'] });
    expect(viaDirect.succeeded).toBe(true);
    expect(viaDirect.output.trim()).toBe('a && echo b');

    const shellStart = events.find((event) => event.kind === 'start');
    expect(shellStart && shellStart.kind === 'start' && shellStart.executable).toBe('sh');
    expect(shellStart && shellStart.kind === 'start' && shellStart.callKind).toBe('shell');
  });

  it('joins stdout and stderr in the result output', async () => {
    const runtime = createWorkflowRuntime(runtimeInput());
    const result = await runtime.shell({
      executable: process.execPath,
      args: ['-e', 'process.stdout.write("OUT"); process.stderr.write("ERR");'],
    });
    expect(result.succeeded).toBe(true);
    expect(result.output).toContain('OUT');
    expect(result.output).toContain('ERR');
  });

  it('returns a failed result for a non-zero exit', async () => {
    const runtime = createWorkflowRuntime(runtimeInput());
    const result = await runtime.shell('exit 2');
    expect(result.succeeded).toBe(false);
    expect(result.exitCode).toBe(2);
    expect(result.timedOut).toBe(false);
  });

  it('defaults cwd to the workspace and merges env over process.env', async () => {
    const runtime = createWorkflowRuntime(runtimeInput());
    const cwd = await runtime.shell('pwd');
    expect(cwd.output.trim()).toBe(projectRoot);

    const marked = await runtime.shell('printf %s "$WORKFLOW_MARK"', {
      env: { WORKFLOW_MARK: 'from-workflow' },
    });
    expect(marked.succeeded).toBe(true);
    expect(marked.output).toBe('from-workflow');
  });

  it('uses the command text as the shell label unless one is passed', async () => {
    const runtime = createWorkflowRuntime(runtimeInput());
    await runtime.shell('echo ok');
    const start = events.find((event) => event.kind === 'start');
    expect(start && start.kind === 'start' && start.label).toBe('echo ok');

    events.length = 0;
    await runtime.shell('echo ok', { label: 'custom' });
    const labeled = events.find((event) => event.kind === 'start');
    expect(labeled && labeled.kind === 'start' && labeled.label).toBe('custom');
  });

  it('returns timedOut for a call timeout and leaves the workflow signal open', async () => {
    const ready = join(projectRoot, 'call-timeout.json');
    const runtime = createWorkflowRuntime(runtimeInput({
      createTimeoutSignal: () => AbortSignal.timeout(60_000),
    }));
    const pending = runtime.shell(hangCommand(ready), { timeoutMillis: 2000 });
    const { pids } = await waitForReadyFile(ready);
    track(pids);

    const result = await pending;
    expect(result.timedOut).toBe(true);
    expect(result.succeeded).toBe(false);
    expect(result.exitCode).toBeNull();
    expect(runtime.signal.aborted).toBe(false);
    await releasePids(pids);

    const again = await runtime.shell('echo still-open');
    expect(again.succeeded).toBe(true);
    expect(again.output).toContain('still-open');
  });

  it('keeps a timeoutMillis beyond the 32-bit timer range as a long limit, not an immediate timeout', async () => {
    const thirtyDays = 30 * 24 * 60 * 60 * 1000;
    const runtime = createWorkflowRuntime(runtimeInput({ timeoutMillis: thirtyDays }));
    const result = await runtime.shell('sleep 0.2', { timeoutMillis: thirtyDays });
    expect(result).toMatchObject({ succeeded: true, timedOut: false });
    expect(runtime.signal.aborted).toBe(false);
  });

  it('accepts Infinity as a workflow and call timeoutMillis', async () => {
    const runtime = createWorkflowRuntime(runtimeInput({ timeoutMillis: Number.POSITIVE_INFINITY }));
    const result = await runtime.shell('sleep 0.2', { timeoutMillis: Number.POSITIVE_INFINITY });
    expect(result).toMatchObject({ succeeded: true, timedOut: false });
    expect(runtime.signal.aborted).toBe(false);
  });

  it('aborts in-flight calls when the workflow times out', async () => {
    const ready = join(projectRoot, 'workflow-timeout.json');
    const runtime = createWorkflowRuntime(runtimeInput({ timeoutMillis: 2000 }));
    const pending = runtime.shell(hangCommand(ready));
    const { pids } = await waitForReadyFile(ready);
    track(pids);

    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(runtime.signal.aborted).toBe(true);
    await expect(runtime.shell('echo later')).rejects.toMatchObject({ name: 'AbortError' });
    await releasePids(pids);
  });

  it('aborts in-flight calls when the run signal aborts', async () => {
    const ready = join(projectRoot, 'abort.json');
    const controller = new AbortController();
    const runtime = createWorkflowRuntime(runtimeInput({
      signal: controller.signal,
      createTimeoutSignal: () => AbortSignal.timeout(60_000),
    }));
    expect(runtime.signal.aborted).toBe(false);

    const pending = runtime.shell(hangCommand(ready));
    const { pids } = await waitForReadyFile(ready);
    track(pids);
    controller.abort();

    expect(runtime.signal.aborted).toBe(true);
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    await expect(runtime.shell('echo later')).rejects.toMatchObject({ name: 'AbortError' });
    await releasePids(pids);
  });

  it('streams chunks while a single call is in flight', async () => {
    const ready = join(projectRoot, 'stream.json');
    const release = join(projectRoot, 'stream-go');
    const runtime = createWorkflowRuntime(runtimeInput());
    const pending = runtime.shell(holdCommand(ready, release, 'AAA'));
    const { pids } = await waitForReadyFile(ready);
    track(pids);

    await vi.waitFor(() => {
      expect(events.some((event) => event.kind === 'chunk' && event.chunk.includes('AAA-1'))).toBe(true);
    });
    expect(probeAlive(pids[0]!)).toBe(true);

    await writeFile(release, 'go');
    const result = await pending;
    expect(result.output).toContain('AAA-1');
    expect(result.output).toContain('AAA-2');
    await releasePids(pids);
  });

  it('buffers parallel chunks until each call ends, in end order', async () => {
    const readyA = join(projectRoot, 'ready-a.json');
    const readyB = join(projectRoot, 'ready-b.json');
    const releaseA = join(projectRoot, 'go-a');
    const releaseB = join(projectRoot, 'go-b');
    const runtime = createWorkflowRuntime(runtimeInput());

    const a = runtime.shell(holdCommand(readyA, releaseA, 'AAA'));
    const readyAPids = await waitForReadyFile(readyA);
    track(readyAPids.pids);
    await delay(200);
    expect(events.filter((event) => event.kind === 'chunk')).toEqual([]);
    expect(events.filter((event) => event.kind === 'start')).toHaveLength(1);

    const b = runtime.shell(holdCommand(readyB, releaseB, 'BBB'));
    const readyBPids = await waitForReadyFile(readyB);
    track(readyBPids.pids);
    await delay(200);
    expect(events.filter((event) => event.kind === 'chunk')).toEqual([]);
    expect(events.filter((event) => event.kind === 'start')).toHaveLength(2);
    expect(events.filter((event) => event.kind === 'start').every((event) => (
      event.kind === 'start' && event.callKind === 'shell'
    ))).toBe(true);

    await writeFile(releaseB, 'go');
    await b;
    const afterB = events.filter((event) => event.kind === 'chunk').map((event) => (
      event.kind === 'chunk' ? event.chunk : ''
    )).join('');
    expect(afterB).toContain('BBB-1');
    expect(afterB).toContain('BBB-2');
    expect(afterB).not.toContain('AAA');
    expect(probeAlive(readyAPids.pids[0]!)).toBe(true);

    await writeFile(releaseA, 'go');
    await a;
    const chunks = events.filter((event) => event.kind === 'chunk').map((event) => (
      event.kind === 'chunk' ? event.chunk : ''
    )).join('');
    const b1 = chunks.indexOf('BBB-1');
    const b2 = chunks.indexOf('BBB-2');
    const a1 = chunks.indexOf('AAA-1');
    const a2 = chunks.indexOf('AAA-2');
    expect(b1).toBeGreaterThanOrEqual(0);
    expect(b2).toBeGreaterThan(b1);
    expect(a1).toBeGreaterThan(b2);
    expect(a2).toBeGreaterThan(a1);
    await releasePids([...readyAPids.pids, ...readyBPids.pids]);
  });

  it('tags each parallel call\'s start, chunks and end with the same callId', async () => {
    const runtime = createWorkflowRuntime(runtimeInput());
    await Promise.all([runtime.shell('echo AAA'), runtime.shell('echo BBB')]);

    const idOf = (label: string) => events.find((event) => event.kind === 'start' && event.label === label)?.callId;
    const [aId, bId] = [idOf('echo AAA'), idOf('echo BBB')];
    expect(typeof aId).toBe('number');
    expect(typeof bId).toBe('number');
    expect(aId).not.toBe(bId);
    const chunkIds = (token: string) => [...new Set(events.flatMap((event) => (
      event.kind === 'chunk' && event.chunk.includes(token) ? [event.callId] : []
    )))];
    expect(chunkIds('AAA')).toEqual([aId]);
    expect(chunkIds('BBB')).toEqual([bId]);
    expect(events.filter((event) => event.kind === 'end').map((event) => event.callId).sort()).toEqual([aId, bId].sort());
  });

  it('opens sessions from a function argument or from options.command', async () => {
    const seen: SeenCall[] = [];
    const commandFn = makeCommand('echo-agent', seen);
    const runtime = createWorkflowRuntime(runtimeInput());
    const byArg = await runtime.agent.session(commandFn);
    const byOption = await runtime.agent.session({ command: commandFn });

    expect(byArg.command).toBe('echo-agent');
    expect(byArg.sessionId).toMatch(UUID);
    expect(byOption.command).toBe('echo-agent');
    expect(byOption.sessionId).toMatch(UUID);
    expect(byOption.sessionId).not.toBe(byArg.sessionId);

    const prompted = await byArg.prompt('hi');
    expect(prompted.succeeded).toBe(true);
    expect(prompted.output).toContain('hi');
    expect(seen[0]?.sessionId).toBe(byArg.sessionId);
  });

  it('uses the runtime command as the default session', async () => {
    const seen: string[] = [];
    const commandFn: AgentCommandFn = ({ sessionId }) => {
      seen.push(sessionId ?? '');
      return { executable: 'echo', args: ['ok'] };
    };
    commandFn.commandName = 'echo-agent';
    const runtime = createWorkflowRuntime(runtimeInput({ command: commandFn }));

    const session = await runtime.agent.session();
    expect(session.command).toBe('echo-agent');
    expect(session.sessionId).toMatch(UUID);

    const other = await runtime.agent.session();
    expect(other.sessionId).not.toBe(session.sessionId);

    await runtime.agent.prompt('one');
    await runtime.agent.prompt('two');
    expect(seen).toHaveLength(2);
    expect(seen[0]).toMatch(UUID);
    expect(seen[1]).toBe(seen[0]);
  });

  it('rejects a string command tag', async () => {
    const runtime = createWorkflowRuntime(runtimeInput());
    await expect(runtime.agent.session('cursor')).rejects.toThrow(
      'Command tags like "cursor" need a host that resolves them (the Lumpcode CLI); pass a command function or module.',
    );
  });

  it('rejects a command passed both ways', async () => {
    const commandFn = makeCommand('echo-agent');
    const runtime = createWorkflowRuntime(runtimeInput());
    await expect(runtime.agent.session(commandFn, { command: commandFn })).rejects.toThrow(
      'Pass the command once: as the first argument or as options.command.',
    );
  });

  it('gives the same session for one name and a new one for each anonymous call', async () => {
    const seen: SeenCall[] = [];
    const runtime = createWorkflowRuntime(runtimeInput({ command: makeCommand('named', seen) }));

    const first = await runtime.agent.session({ name: 'impl' });
    const second = await runtime.agent.session({ name: 'impl', lifespan: 'ephemeral' });
    const anonymousA = await runtime.agent.session();
    const anonymousB = await runtime.agent.session();
    const byDefaultName = await runtime.agent.session({ name: 'default' });
    await runtime.agent.prompt('default prompt');

    expect(second).toBe(first);
    expect(first).toMatchObject({ name: 'impl', lifespan: 'ephemeral', resumed: false });
    expect(anonymousA.sessionId).not.toBe(anonymousB.sessionId);
    expect(anonymousA).toMatchObject({ name: undefined, lifespan: 'ephemeral', resumed: false });
    expect(seen[0]?.sessionId).toBe(byDefaultName.sessionId);
    await expect(runtime.agent.session({ name: 'impl', lifespan: 'context' })).rejects.toThrow(
      "Session \"impl\" is ephemeral; it cannot be opened as 'context'.",
    );
  });

  it('starts a new session with fresh, and after delete(); resumed stays false', async () => {
    const runtime = createWorkflowRuntime(runtimeInput({ command: makeCommand('named') }));

    const first = await runtime.agent.session({ name: 'writer', lifespan: 'context' });
    const fresh = await runtime.agent.session({ name: 'writer', lifespan: 'context', fresh: true });
    expect(fresh.sessionId).not.toBe(first.sessionId);
    expect(fresh).toMatchObject({ lifespan: 'context', resumed: false });
    expect(await runtime.agent.session({ name: 'writer' })).toBe(fresh);

    await fresh.delete();
    await expect(fresh.prompt('after delete')).rejects.toThrow('Session "writer" was deleted.');
    const next = await runtime.agent.session({ name: 'writer' });
    expect(next.sessionId).not.toBe(fresh.sessionId);
    expect(next).toMatchObject({ lifespan: 'ephemeral', resumed: false });
  });

  it('runs the onScopeEnd callbacks of a host agent once, in order, logging a throw', async () => {
    const order: string[] = [];
    const warn = vi.fn();
    const runtime = createWorkflowRuntime(runtimeInput({
      logger: { info: () => {}, warn, error: () => {}, verbose: () => {} } as unknown as Logger,
      createAgent: (agentInput: CreateAgentInput) => {
        agentInput.onScopeEnd(async () => {
          order.push('first');
          throw new Error('boom');
        });
        agentInput.onScopeEnd(async () => {
          order.push('second');
        });
        return {
          session: async () => {
            throw new Error('unused');
          },
          prompt: async () => {
            throw new Error('unused');
          },
        } as never;
      },
    }));

    await runtime.endScope();
    await runtime.endScope();

    expect(order).toEqual(['first', 'second']);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain('boom');
  });

  it('rejects a second prompt on a session that is already running', async () => {
    const ready = join(projectRoot, 'busy.json');
    const release = join(projectRoot, 'busy-go');
    const commandFn: AgentCommandFn = () => holdCommand(ready, release, 'BUSY');
    commandFn.commandName = 'busy-agent';
    const runtime = createWorkflowRuntime(runtimeInput());
    const session = await runtime.agent.session(commandFn);
    const first = session.prompt('one');
    const { pids } = await waitForReadyFile(ready);
    track(pids);

    await expect(session.prompt('two')).rejects.toThrow(
      `Session ${session.sessionId} is already running a prompt.`,
    );

    await writeFile(release, 'go');
    await first;
    await releasePids(pids);
  });

  it('labels a prompt with the first line, capped at 60 characters', async () => {
    const commandFn = makeCommand('echo-agent');
    const runtime = createWorkflowRuntime(runtimeInput({ command: commandFn }));
    const text = `${'x'.repeat(80)}\nsecond line`;
    await runtime.agent.prompt(text);
    const start = events.find((event) => event.kind === 'start');
    expect(start && start.kind === 'start' && start.label).toBe('x'.repeat(60));
    expect(start && start.kind === 'start' && start.callKind).toBe('prompt');
  });

  it('writes log to the logger and emits a log event', async () => {
    const runtime = createWorkflowRuntime(runtimeInput());
    runtime.log('working');
    expect(info).toContain('working');
    expect(events).toContainEqual({ kind: 'log', contextName: 'ctx', message: 'working' });
  });

  it('uses a 2 hour deadline when timeoutMillis is omitted', () => {
    const seen: number[] = [];
    const runtime = createWorkflowRuntime(runtimeInput({
      createTimeoutSignal: (millis) => {
        seen.push(millis);
        return AbortSignal.timeout(60_000);
      },
    }));
    expect(seen).toEqual([TWO_HOURS]);
    expect(runtime.signal.aborted).toBe(false);
  });

  it('passes an explicit timeoutMillis to the deadline signal', () => {
    const seen: number[] = [];
    createWorkflowRuntime(runtimeInput({
      timeoutMillis: 1500,
      createTimeoutSignal: (millis) => {
        seen.push(millis);
        return AbortSignal.timeout(60_000);
      },
    }));
    expect(seen).toEqual([1500]);
  });

  it('gives createAgent a runAgentCall that locks one prompt per session', async () => {
    const readyA = join(projectRoot, 'host-a.json');
    const readyB = join(projectRoot, 'host-b.json');
    const releaseA = join(projectRoot, 'host-a-go');
    const releaseB = join(projectRoot, 'host-b-go');
    let runAgentCall: CreateAgentInput['runAgentCall'] | undefined;
    createWorkflowRuntime(runtimeInput({
      createAgent: (input) => {
        runAgentCall = input.runAgentCall;
        expect(input.context.name).toBe('ctx');
        expect(input.workspacePath).toBe(projectRoot);
        return {
          session: async () => { throw new Error('unused'); },
          prompt: async () => { throw new Error('unused'); },
        };
      },
    }));
    expect(runAgentCall).toEqual(expect.any(Function));

    const commandFn: AgentCommandFn = ({ sessionId }) => holdCommand(
      sessionId === 'a' ? readyA : readyB,
      sessionId === 'a' ? releaseA : releaseB,
      sessionId === 'a' ? 'AAA' : 'BBB',
    );
    commandFn.commandName = 'host';
    const call = runAgentCall!;
    const first = call({
      commandFn,
      commandName: 'host',
      prompt: 'one',
      sessionId: 'a',
    });
    const second = call({
      commandFn,
      commandName: 'host',
      prompt: 'two',
      sessionId: 'b',
    });
    const pidsA = await waitForReadyFile(readyA);
    const pidsB = await waitForReadyFile(readyB);
    track([...pidsA.pids, ...pidsB.pids]);

    await expect(call({
      commandFn,
      commandName: 'host',
      prompt: 'three',
      sessionId: 'a',
    })).rejects.toThrow('Session a is already running a prompt.');

    await writeFile(releaseA, 'go');
    await writeFile(releaseB, 'go');
    await first;
    await second;
    await releasePids([...pidsA.pids, ...pidsB.pids]);
  });
});

describe('createWorkflowRuntime agent command input', () => {
  let projectRoot: string;
  let events: CommandOutputEvent[];
  let history: HistoryEntry[];

  function runtimeInput(extra: Partial<CreateWorkflowRuntimeInput> = {}): CreateWorkflowRuntimeInput {
    if (!isProjectRoot(projectRoot) || !isWorkspacePath(projectRoot)) {
      throw new Error(`Invalid test projectRoot: ${projectRoot}`);
    }
    return {
      context: { name: 'ctx', variables: {} },
      lumpVariables: {},
      projectRoot,
      workspacePath: projectRoot,
      onCommandOutput: (event) => { events.push(event); },
      onHistoryEntry: (entry) => { history.push(entry); },
      ...extra,
    };
  }

  beforeEach(async () => {
    projectRoot = await realpath(await mkdtemp(join(tmpdir(), 'workflow-runtime-input-')));
    events = [];
    history = [];
  });

  afterEach(async () => {
    await rm(projectRoot, { recursive: true, force: true });
  });

  it('layers model, extraArgs and options call over session, options per top-level key', async () => {
    const seen: SeenCall[] = [];
    const runtime = createWorkflowRuntime(runtimeInput({ command: makeCommand('layered', seen) }));
    const session = await runtime.agent.session({
      model: 'session',
      extraArgs: ['--session'],
      options: { permissions: { tier: 'session' }, outputDetail: 'loud' },
    });

    await session.prompt('one', { model: 'call', options: { outputDetail: 'quiet' } });
    await session.prompt('two');
    await session.prompt('three', { options: { permissions: { other: true } } });

    expect(seen[0]).toEqual({
      prompt: 'one',
      sessionId: session.sessionId,
      model: 'call',
      extraArgs: ['--session'],
      options: { permissions: { tier: 'session' }, outputDetail: 'quiet' },
    });
    expect(seen[1]).toMatchObject({
      model: 'session',
      extraArgs: ['--session'],
      options: { permissions: { tier: 'session' }, outputDetail: 'loud' },
    });
    expect(seen[2]?.options).toEqual({ permissions: { other: true }, outputDetail: 'loud' });
  });

  it('reads no lumpVariables key for agent settings and passes empty options', async () => {
    const seen: SeenCall[] = [];
    const runtime = createWorkflowRuntime(runtimeInput({
      command: makeCommand('plain', seen),
      lumpVariables: {
        model: 'lump',
        extraArgs: ['--lump'],
        agentPermissions: { tier: 'lump' },
        outputDetail: 'quiet',
      },
    }));

    await runtime.agent.prompt('hi');

    expect(seen).toEqual([{ prompt: 'hi', sessionId: expect.stringMatching(UUID), options: {} }]);
  });

  it('opens a session from a { command } module object', async () => {
    const seen: SeenCall[] = [];
    const module = { command: makeCommand('module-agent', seen), presentOutput: () => () => undefined };
    const runtime = createWorkflowRuntime(runtimeInput({ command: module }));

    const byArg = await runtime.agent.session(module, { label: 'given' });
    const byOption = await runtime.agent.session({ command: module });
    await byArg.prompt('by-arg');
    await byOption.prompt('by-option');
    await runtime.agent.prompt('by-default');

    expect(byArg.command).toBe('module-agent');
    expect(byOption.command).toBe('module-agent');
    expect(seen.map((call) => call.sessionId)).toEqual([
      byArg.sessionId,
      byOption.sessionId,
      expect.stringMatching(UUID),
    ]);
  });

  it('records the layered model, extraArgs and options on the history entry and the start event', async () => {
    const runtime = createWorkflowRuntime(runtimeInput({ command: makeCommand('recorded') }));
    const session = await runtime.agent.session({ model: 'session', options: { tier: 'session' } });

    await session.prompt('hi', { extraArgs: ['--call'] });

    const recorded = { model: 'session', extraArgs: ['--call'], options: { tier: 'session' } };
    expect(history[0]).toMatchObject({ kind: 'prompt', sessionId: session.sessionId, ...recorded });
    const start = events.find((event) => event.kind === 'start');
    expect(start).toMatchObject({ kind: 'start', callKind: 'prompt', ...recorded });
  });

  it('records a prompt history entry with exactly the call, context and session fields', async () => {
    const runtime = createWorkflowRuntime(runtimeInput({ command: makeCommand('keys') }));
    const session = await runtime.agent.session({ model: 'm1' });

    await session.prompt('hi');

    expect(Object.keys(history[0]!).sort()).toEqual([
      'command',
      'commandResult',
      'commandSucceeded',
      'context',
      'kind',
      'label',
      'lumpVariables',
      'model',
      'projectRoot',
      'prompt',
      'sessionId',
    ]);
  });

  it('a command that skips (returns null) runs no process and writes no history entry', async () => {
    const skip: AgentCommandFn = () => null;
    skip.commandName = 'skipper';
    const runtime = createWorkflowRuntime(runtimeInput({ command: skip }));

    const result = await runtime.agent.prompt('hello');

    expect(result).toEqual({ output: '', succeeded: true, exitCode: 0, timedOut: false });
    expect(events.filter((event) => event.kind === 'start' || event.kind === 'end')).toEqual([]);
    expect(history).toEqual([]);
  });

  it('gives createAgent a runAgentCall that passes model, extraArgs and options to the command', async () => {
    const seen: SeenCall[] = [];
    let runAgentCall: CreateAgentInput['runAgentCall'] | undefined;
    createWorkflowRuntime(runtimeInput({
      createAgent: (input) => {
        runAgentCall = input.runAgentCall;
        return {
          session: async () => { throw new Error('unused'); },
          prompt: async () => { throw new Error('unused'); },
        };
      },
    }));

    await runAgentCall!({
      commandFn: makeCommand('host', seen),
      commandName: 'host',
      prompt: 'hi',
      sessionId: 'host-session',
      model: 'm1',
      extraArgs: ['--x'],
      options: { tier: 'call' },
    });

    expect(seen).toEqual([{
      prompt: 'hi',
      sessionId: 'host-session',
      model: 'm1',
      extraArgs: ['--x'],
      options: { tier: 'call' },
    }]);
    expect(history[0]).toMatchObject({ model: 'm1', extraArgs: ['--x'], options: { tier: 'call' } });
  });

  it('gives extractAnswer unmixed stdout and stderr and returns its answer, while history and chunks stay raw', async () => {
    const inputs: Array<{ stdout: string; stderr: string }> = [];
    const module = answeringModule((input) => {
      inputs.push(input);
      return 'ANSWER';
    });
    const runtime = createWorkflowRuntime(runtimeInput({ command: module }));

    const byDefault = await runtime.agent.prompt('hi');
    const bySession = await (await runtime.agent.session(module, { label: 'given' })).prompt('hi');

    expect(byDefault).toEqual({ output: 'ANSWER', succeeded: true, exitCode: 0, timedOut: false });
    expect(bySession.output).toBe('ANSWER');
    expect(inputs).toEqual([{ stdout: 'OUT', stderr: 'ERR' }, { stdout: 'OUT', stderr: 'ERR' }]);
    expect(history.map((entry) => entry.commandResult)).toEqual(['OUTERR', 'OUTERR']);
    const chunks = events.flatMap((event) => (event.kind === 'chunk' ? [event.chunk] : []));
    expect(chunks.join('')).toContain('OUT');
    expect(chunks.join('')).toContain('ERR');
  });

  it("keeps an extracted '', and falls back to the raw output on undefined, a non-string, a throw or a rejection (logged)", async () => {
    const warnings: string[] = [];
    const logger: Logger = {
      error: () => {},
      warn: (message) => { warnings.push(message); },
      info: () => {},
      verbose: () => {},
      child: () => logger,
    };
    const extractors: ExtractAnswerFn[] = [
      () => '',
      () => undefined,
      () => 42 as unknown as string,
      () => { throw new Error('bad ndjson'); },
      (async () => { throw new Error('async extractor'); }) as unknown as ExtractAnswerFn,
    ];

    const outputs: string[] = [];
    for (const extract of extractors) {
      const runtime = createWorkflowRuntime(runtimeInput({ command: answeringModule(extract), logger }));
      const result = await runtime.agent.prompt('hi');
      expect(result.succeeded).toBe(true);
      outputs.push(result.output);
    }

    await new Promise((resolve) => setImmediate(resolve));

    expect(outputs).toEqual(['', 'OUTERR', 'OUTERR', 'OUTERR', 'OUTERR']);
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain('bad ndjson');
    expect(warnings[1]).toContain('async extractor');
  });

  it('calls no extractAnswer on a failed, timed-out or skipped prompt', async () => {
    const extract = vi.fn<ExtractAnswerFn>(() => 'ANSWER');
    const failing = createWorkflowRuntime(runtimeInput({ command: answeringModule(extract, 'process.exit(3);') }));
    const hanging = createWorkflowRuntime(runtimeInput({ command: answeringModule(extract, 'setInterval(() => {}, 1000);') }));
    const skip: AgentCommandFn = () => null;
    skip.commandName = 'skipper';
    const skipped = createWorkflowRuntime(runtimeInput({ command: { command: skip, extractAnswer: extract } }));

    const failed = await failing.agent.prompt('hi');
    const timedOut = await hanging.agent.prompt('hi', { timeoutMillis: 500 });

    expect(failed).toEqual({ output: 'OUTERR', succeeded: false, exitCode: 3, timedOut: false });
    expect(timedOut).toMatchObject({ output: 'OUTERR', succeeded: false, timedOut: true });
    expect(await skipped.agent.prompt('hi')).toEqual({ output: '', succeeded: true, exitCode: 0, timedOut: false });
    expect(extract).not.toHaveBeenCalled();
  });

  it('gives createAgent a runAgentCall that applies the extractAnswer it is passed', async () => {
    let runAgentCall: CreateAgentInput['runAgentCall'] | undefined;
    createWorkflowRuntime(runtimeInput({
      createAgent: (input) => {
        runAgentCall = input.runAgentCall;
        return {
          session: async () => { throw new Error('unused'); },
          prompt: async () => { throw new Error('unused'); },
        };
      },
    }));
    const module = answeringModule(({ stdout }) => `answer:${stdout}`);

    const result = await runAgentCall!({
      commandFn: module.command,
      commandName: 'host',
      prompt: 'hi',
      sessionId: 'host-session',
      extractAnswer: module.extractAnswer,
    });

    expect(result.output).toBe('answer:OUT');
    expect(history[0]?.commandResult).toBe('OUTERR');
  });
});
