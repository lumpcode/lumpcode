import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { waitForReadyFile } from '../../testing/processTreeTestHelpers';
import type {
  AgentCommandFn,
  AgentResult,
  AgentSession,
  CommandDescriptor,
  CommandOutputEvent,
  HistoryEntry,
  JsonObject,
  Logger,
} from '../../types';
import { failure, isProjectRoot, isWorkspacePath, success } from '../../utils';
import { createWorkflowRuntime, type CreateWorkflowRuntimeInput } from './main';

/** A scripted step: an answer on stdout with an exit code, a hang until timeout/abort, or a skipped command. */
type Step = { answer: string; exitCode?: number } | { hang: string } | 'skip';
type Seen = { prompt: string; sessionId: string; answerSchema: unknown };

const TRIAGE_SCHEMA: JsonObject = { type: 'object', properties: { verdict: { type: 'string' } }, required: ['verdict'] };

function stepDescriptor(step: Exclude<Step, 'skip'>, onCleanup: () => void): CommandDescriptor {
  const script = 'hang' in step
    ? `require('node:fs').writeFileSync(${JSON.stringify(step.hang)}, JSON.stringify({ pids: [process.pid] })); setInterval(() => {}, 1000);`
    : `process.stdout.write(${JSON.stringify(step.answer)}); process.exitCode = ${step.exitCode ?? 0};`;
  return { executable: process.execPath, args: ['-e', script], cleanup: onCleanup };
}

/** A command that plays `steps` in order, recording what each call received and each cleanup. */
function scriptedCommand(steps: Step[]) {
  const seen: Seen[] = [];
  const log: string[] = [];
  const commandFn: AgentCommandFn = (input) => {
    const index = seen.length;
    seen.push({ prompt: input.prompt, sessionId: input.sessionId, answerSchema: input.answerSchema });
    log.push(`command ${index}`);
    const step = steps[index];
    if (step === undefined) throw new Error(`Unexpected call ${index}`);
    if (step === 'skip') return null;
    return stepDescriptor(step, () => void log.push(`cleanup ${index}`));
  };
  commandFn.commandName = 'scripted';
  return { commandFn, seen, log };
}

/** A Standard JSON Schema v1 whose validate runs `check`; `input` records the jsonSchema calls. */
function standardSchema<T>(
  check: (value: unknown) => { value: T } | { issues: Array<{ message: string; path?: Array<PropertyKey | { key: PropertyKey }> }> },
  options: { async?: boolean } = {},
) {
  const inputCalls: unknown[] = [];
  const schema = {
    '~standard': {
      version: 1 as const,
      vendor: 'test',
      validate: (value: unknown) => (options.async ? Promise.resolve(check(value)) : check(value)),
      jsonSchema: {
        input: (target: { target: 'draft-2020-12' }) => {
          inputCalls.push(target);
          return TRIAGE_SCHEMA;
        },
      },
    },
  };
  return { schema, inputCalls };
}

const verdictSchema = (options?: { async?: boolean }) => standardSchema<{ verdict: string; checked: true }>(
  (value) => {
    const verdict = (value as { verdict?: unknown } | null)?.verdict;
    return typeof verdict === 'string'
      ? { value: { verdict, checked: true } }
      : { issues: [{ message: 'Expected string', path: ['verdict'] }] };
  },
  options,
);

describe('createWorkflowRuntime answerFormat', () => {
  let projectRoot: string;
  let events: CommandOutputEvent[];
  let history: HistoryEntry[];
  let warnings: string[];
  let logger: Logger;

  function runtimeWith(commandFn: AgentCommandFn, extra: Partial<CreateWorkflowRuntimeInput> = {}) {
    if (!isProjectRoot(projectRoot) || !isWorkspacePath(projectRoot)) throw new Error(`Invalid projectRoot: ${projectRoot}`);
    return createWorkflowRuntime({
      context: { name: 'ctx', variables: {} },
      lumpVariables: {},
      projectRoot,
      workspacePath: projectRoot,
      command: commandFn,
      logger,
      onCommandOutput: (event) => { events.push(event); },
      onHistoryEntry: (entry) => { history.push(entry); },
      ...extra,
    });
  }

  /** Untyped prompt: normalization tests pass values the types reject. */
  function promptWith(session: AgentSession, text: string, options: Record<string, unknown>): Promise<AgentResult<unknown>> {
    return (session.prompt as (t: string, o: Record<string, unknown>) => Promise<AgentResult<unknown>>)(text, options);
  }

  beforeEach(async () => {
    projectRoot = await realpath(await mkdtemp(join(tmpdir(), 'answer-format-')));
    events = [];
    history = [];
    warnings = [];
    logger = {
      error: () => {},
      warn: (message) => { warnings.push(message); },
      info: () => {},
      verbose: () => {},
      child: () => logger,
    };
  });

  afterEach(async () => {
    await rm(projectRoot, { recursive: true, force: true });
  });

  it('rejects invalid answerFormat values up front, before any command runs', async () => {
    const { commandFn, seen } = scriptedCommand([]);
    const session = await runtimeWith(commandFn).agent.session();
    const { schema } = verdictSchema();
    const zodV3Like = { '~standard': { version: 1, vendor: 'zod', validate: () => ({ value: 1 }) } };

    for (const answerFormat of [null, 'schema', 42, [TRIAGE_SCHEMA]]) {
      await expect(promptWith(session, 'hi', { answerFormat })).rejects.toThrow(/answerFormat/);
    }
    for (const retries of [-1, 1.5, Number.NaN]) {
      await expect(promptWith(session, 'hi', { answerFormat: { schema, retries } })).rejects.toThrow(/retries/);
    }
    await expect(promptWith(session, 'hi', { answerFormat: zodV3Like })).rejects.toThrow(
      /Standard JSON Schema v1.*plain JSON Schema/s,
    );
    await expect(promptWith(session, 'hi', { answerFormat: TRIAGE_SCHEMA })).rejects.toThrow(/validateJsonSchema/);
    expect(seen).toEqual([]);
    expect(events).toEqual([]);
  });

  it.each([{ async: false }, { async: true }])(
    'returns the Standard Schema value (transforms applied) and passes its draft-2020-12 JSON Schema to the command (async: $async)',
    async ({ async }) => {
      const { commandFn, seen } = scriptedCommand([{ answer: '{"verdict":"keep"}' }]);
      const { schema, inputCalls } = verdictSchema({ async });

      const result = await promptWith(await runtimeWith(commandFn).agent.session(), 'triage', { answerFormat: schema });

      expect(result).toEqual({ output: { verdict: 'keep', checked: true }, succeeded: true, exitCode: 0, timedOut: false });
      expect(inputCalls).toEqual([{ target: 'draft-2020-12' }]);
      expect(seen[0]?.answerSchema).toEqual(TRIAGE_SCHEMA);
    },
  );

  it('accepts a callable Standard Schema (ArkType types are functions), bare or wrapped', async () => {
    const { commandFn } = scriptedCommand([{ answer: '{"verdict":"a"}' }, { answer: '{"verdict":"b"}' }]);
    const { schema } = verdictSchema();
    const callable = Object.assign(() => {}, schema);
    const session = await runtimeWith(commandFn).agent.session();

    const bare = await promptWith(session, 'one', { answerFormat: callable });
    const wrapped = await promptWith(session, 'two', { answerFormat: { schema: callable, retries: 0 } });

    expect([bare.output, wrapped.output]).toEqual([{ verdict: 'a', checked: true }, { verdict: 'b', checked: true }]);
  });

  it('strips one outer markdown fence but never extracts JSON from prose', async () => {
    const { schema } = verdictSchema();
    const answers = ['```json\n{"verdict":"a"}\n```', '```\n{"verdict":"b"}\n```', 'Here it is: {"verdict":"c"}'];
    const { commandFn } = scriptedCommand(answers.map((answer) => ({ answer })));
    const session = await runtimeWith(commandFn).agent.session();

    const results = [];
    for (const answer of answers) results.push(await promptWith(session, answer, { answerFormat: { schema, retries: 0 } }));

    expect(results.map((result) => result.output)).toEqual([
      { verdict: 'a', checked: true },
      { verdict: 'b', checked: true },
      'Here it is: {"verdict":"c"}',
    ]);
    expect(results[2]).toMatchObject({ succeeded: false, error: expect.any(String) });
  });

  it('validates a plain JSON Schema with the injected validateJsonSchema and returns its data or its reason', async () => {
    const calls: Array<{ schema: JsonObject; value: unknown }> = [];
    const validateJsonSchema = async (schema: JsonObject, value: unknown) => {
      calls.push({ schema, value });
      return (value as { verdict?: unknown }).verdict === 'keep' ? success({ verdict: 'KEEP' }) : failure('verdict: must be keep');
    };
    const { commandFn } = scriptedCommand([{ answer: '{"verdict":"keep"}' }, { answer: '{"verdict":"drop"}' }]);
    const session = await runtimeWith(commandFn, { validateJsonSchema }).agent.session();

    const kept = await promptWith(session, 'one', { answerFormat: TRIAGE_SCHEMA });
    const dropped = await promptWith(session, 'two', { answerFormat: { schema: TRIAGE_SCHEMA, retries: 0 } });

    expect(kept).toEqual({ output: { verdict: 'KEEP' }, succeeded: true, exitCode: 0, timedOut: false });
    expect(dropped).toEqual({
      output: '{"verdict":"drop"}',
      error: expect.stringContaining('verdict: must be keep'),
      succeeded: false,
      exitCode: 0,
      timedOut: false,
    });
    expect(calls).toEqual([
      { schema: TRIAGE_SCHEMA, value: { verdict: 'keep' } },
      { schema: TRIAGE_SCHEMA, value: { verdict: 'drop' } },
    ]);
  });

  it('formats Standard Schema issues with their path segments', async () => {
    const { schema } = standardSchema(() => ({
      issues: [{ message: 'Expected string', path: ['meta', { key: 'tag' }] }, { message: 'Too short' }],
    }));
    const { commandFn } = scriptedCommand([{ answer: '{"meta":{"tag":1}}' }]);

    const result = await promptWith(await runtimeWith(commandFn).agent.session(), 'x', { answerFormat: { schema, retries: 0 } });

    expect(result).toMatchObject({ succeeded: false, error: expect.stringContaining('meta.tag: Expected string') });
    expect(result).toMatchObject({ error: expect.stringContaining('Too short') });
  });

  it('repairs a mismatch in the same session, one start/end/history cycle per attempt', async () => {
    const { commandFn, seen, log } = scriptedCommand([{ answer: 'not json' }, { answer: '{"verdict":"keep"}' }]);
    const { schema } = verdictSchema();

    const result = await promptWith(await runtimeWith(commandFn).agent.session(), 'triage', { answerFormat: schema, label: 'triage' });

    expect(result).toEqual({ output: { verdict: 'keep', checked: true }, succeeded: true, exitCode: 0, timedOut: false });
    expect(seen[1]?.sessionId).toBe(seen[0]?.sessionId);
    expect(seen[1]?.answerSchema).toEqual(TRIAGE_SCHEMA);
    expect(seen[1]?.prompt).toContain('Your previous answer did not match the required JSON Schema');
    expect(seen[1]?.prompt).toContain('Do not edit files or run tools.');
    expect(seen[1]?.prompt).toContain(JSON.stringify(TRIAGE_SCHEMA));
    expect(log).toEqual(['command 0', 'cleanup 0', 'command 1', 'cleanup 1']);
    expect(history.map((entry) => entry.label)).toEqual(['triage', 'triage (format retry 1/2)']);
    expect(events.filter((event) => event.kind === 'start').map((event) => event.kind === 'start' && event.label)).toEqual([
      'triage',
      'triage (format retry 1/2)',
    ]);
    expect(events.filter((event) => event.kind === 'end')).toHaveLength(2);
  });

  it.each([
    { retries: undefined, calls: 3 },
    { retries: 1, calls: 2 },
    { retries: 0, calls: 1 },
  ])('returns the raw last answer and the reason when $calls attempt(s) all mismatch (retries: $retries)', async ({ retries, calls }) => {
    const { commandFn, seen } = scriptedCommand([{ answer: 'first' }, { answer: 'second' }, { answer: 'third' }]);
    const { schema } = verdictSchema();
    const answerFormat = retries === undefined ? schema : { schema, retries };

    const result = await promptWith(await runtimeWith(commandFn).agent.session(), 'x', { answerFormat });

    expect(seen).toHaveLength(calls);
    expect(result).toEqual({
      output: ['first', 'second', 'third'][calls - 1],
      error: expect.any(String),
      succeeded: false,
      exitCode: 0,
      timedOut: false,
    });
  });

  it('never repairs a non-zero exit, and stops when a repair turn exits non-zero', async () => {
    const { schema } = verdictSchema();
    const first = scriptedCommand([{ answer: 'boom', exitCode: 3 }]);
    const second = scriptedCommand([{ answer: 'nope' }, { answer: 'crash', exitCode: 4 }]);

    const failedTurn1 = await promptWith(await runtimeWith(first.commandFn).agent.session(), 'x', { answerFormat: schema });
    const failedRepair = await promptWith(await runtimeWith(second.commandFn).agent.session(), 'x', { answerFormat: schema });

    expect(first.seen).toHaveLength(1);
    expect(failedTurn1).toEqual({ output: 'boom', succeeded: false, exitCode: 3, timedOut: false });
    expect(second.seen).toHaveLength(2);
    expect(failedRepair).toEqual({ output: 'crash', succeeded: false, exitCode: 4, timedOut: false });
  });

  it('never repairs a timeout, and stops when a repair turn times out', async () => {
    const { schema } = verdictSchema();
    const first = scriptedCommand([{ hang: join(projectRoot, 'a.json') }]);
    const second = scriptedCommand([{ answer: 'nope' }, { hang: join(projectRoot, 'b.json') }]);

    const timedOut = await promptWith(await runtimeWith(first.commandFn).agent.session(), 'x', { answerFormat: schema, timeoutMillis: 1000 });
    const repairTimedOut = await promptWith(await runtimeWith(second.commandFn).agent.session(), 'x', { answerFormat: schema, timeoutMillis: 2000 });

    expect(first.seen).toHaveLength(1);
    expect(timedOut).toMatchObject({ succeeded: false, timedOut: true });
    expect(second.seen).toHaveLength(2);
    expect(repairTimedOut).toEqual({ output: '', succeeded: false, exitCode: null, timedOut: true });
  }, 15_000);

  it('does not start a repair turn once the call timeoutMillis is spent', async () => {
    const { commandFn: quick, seen } = scriptedCommand([{ answer: 'late' }, { answer: '{"verdict":"keep"}' }]);
    const slowCommand: AgentCommandFn = async (input) => {
      await new Promise((resolve) => setTimeout(resolve, 400));
      return quick(input);
    };
    const { schema } = verdictSchema();

    const result = await promptWith(await runtimeWith(slowCommand).agent.session(), 'x', { answerFormat: schema, timeoutMillis: 300 });

    expect(seen).toHaveLength(1);
    expect(result).toEqual({ output: 'late', error: expect.any(String), succeeded: false, exitCode: 0, timedOut: false });
  });

  it('gives a repair turn only the rest of the call timeoutMillis', async () => {
    const { commandFn: quick, seen } = scriptedCommand([{ answer: 'nope' }, { hang: join(projectRoot, 'ready.json') }]);
    const slowFirstCall: AgentCommandFn = async (input) => {
      if (seen.length === 0) await new Promise((resolve) => setTimeout(resolve, 800));
      return quick(input);
    };
    const { schema } = verdictSchema();
    const startedAt = Date.now();

    const result = await promptWith(await runtimeWith(slowFirstCall).agent.session(), 'x', { answerFormat: schema, timeoutMillis: 1500 });

    expect(seen).toHaveLength(2);
    expect(result).toMatchObject({ succeeded: false, timedOut: true });
    // The full 1500 ms again would end near 2300 ms.
    expect(Date.now() - startedAt).toBeLessThan(2000);
  }, 10_000);

  it('never repairs an abort; the prompt rejects and the descriptor is cleaned up', async () => {
    const ready = join(projectRoot, 'ready.json');
    const { commandFn, seen, log } = scriptedCommand([{ hang: ready }]);
    const controller = new AbortController();
    const { schema } = verdictSchema();

    const pending = promptWith(await runtimeWith(commandFn, { signal: controller.signal }).agent.session(), 'x', { answerFormat: schema });
    await waitForReadyFile(ready);
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(seen).toHaveLength(1);
    expect(log).toEqual(['command 0', 'cleanup 0']);
  });

  it('fails a skipped command instead of returning an empty success', async () => {
    const { commandFn, seen } = scriptedCommand(['skip']);
    const { schema } = verdictSchema();

    const result = await promptWith(await runtimeWith(commandFn).agent.session(), 'x', { answerFormat: schema });

    expect(seen).toHaveLength(1);
    expect(result).toEqual({
      output: '',
      error: 'Prompt was skipped (no command executed); cannot satisfy answerFormat.',
      succeeded: false,
      exitCode: 0,
      timedOut: false,
    });
  });

  it('keeps the session busy between Turn 1 and its repair turn', async () => {
    const { commandFn, seen } = scriptedCommand([{ answer: 'nope' }, { answer: '{"verdict":"keep"}' }]);
    const { schema } = verdictSchema();
    let concurrent: Promise<unknown> | undefined;
    const runtime = runtimeWith(commandFn, {
      onHistoryEntry: (entry) => {
        history.push(entry);
        concurrent ??= session.prompt('interleaved').catch((error: unknown) => error);
      },
    });
    const session = await runtime.agent.session();

    const result = await promptWith(session, 'x', { answerFormat: schema });

    expect(result.succeeded).toBe(true);
    expect(await concurrent).toMatchObject({ message: expect.stringContaining('is already running a prompt') });
    expect(seen.map((call) => call.prompt)).not.toContain('interleaved');
  });
});

describe('CommandDescriptor.cleanup', () => {
  let projectRoot: string;
  let warnings: string[];

  function runtime(extra: Partial<CreateWorkflowRuntimeInput> = {}) {
    if (!isProjectRoot(projectRoot) || !isWorkspacePath(projectRoot)) throw new Error(`Invalid projectRoot: ${projectRoot}`);
    const logger: Logger = {
      error: () => {},
      warn: (message) => { warnings.push(message); },
      info: () => {},
      verbose: () => {},
      child: () => logger,
    };
    return createWorkflowRuntime({ context: { name: 'ctx', variables: {} }, lumpVariables: {}, projectRoot, workspacePath: projectRoot, logger, ...extra });
  }

  beforeEach(async () => {
    projectRoot = await realpath(await mkdtemp(join(tmpdir(), 'descriptor-cleanup-')));
    warnings = [];
  });

  afterEach(async () => {
    await rm(projectRoot, { recursive: true, force: true });
  });

  it.each([
    { name: 'exit 0', step: (): Step => ({ answer: 'ok' }), expected: { succeeded: true } },
    { name: 'a non-zero exit', step: (): Step => ({ answer: 'no', exitCode: 2 }), expected: { succeeded: false, exitCode: 2 } },
    { name: 'a timeout', step: (root: string): Step => ({ hang: join(root, 'ready.json') }), expected: { succeeded: false, timedOut: true } },
  ])('runs once after a prompt settles with $name', async ({ step, expected }) => {
    const { commandFn, log } = scriptedCommand([step(projectRoot)]);

    const result = await runtime({ command: commandFn }).agent.prompt('x', { timeoutMillis: 1000 });

    expect(result).toMatchObject(expected);
    expect(log).toEqual(['command 0', 'cleanup 0']);
  });

  it('logs a throwing cleanup as a warning without changing the prompt or shell result', async () => {
    const throwing = () => {
      throw new Error('rm failed');
    };
    const commandFn: AgentCommandFn = () => ({ executable: 'echo', args: ['ok'], cleanup: throwing });
    const rt = runtime({ command: commandFn });

    const prompted = await rt.agent.prompt('x');
    const shelled = await rt.shell({ executable: 'echo', args: ['ok'], cleanup: throwing });

    expect(prompted).toEqual({ output: 'ok\n', succeeded: true, exitCode: 0, timedOut: false });
    expect(shelled).toEqual({ output: 'ok\n', succeeded: true, exitCode: 0, timedOut: false });
    expect(warnings).toHaveLength(2);
    expect(warnings.every((warning) => warning.includes('rm failed'))).toBe(true);
  });

  it('runs after a shell descriptor settles, on success and on failure', async () => {
    const cleaned: string[] = [];
    const rt = runtime();

    const ok = await rt.shell({ executable: 'sh', args: ['-c', 'exit 0'], cleanup: () => void cleaned.push('ok') });
    const failed = await rt.shell({
      executable: 'sh',
      args: ['-c', 'exit 5'],
      cleanup: async () => {
        await Promise.resolve();
        cleaned.push('failed');
      },
    });

    expect([ok.succeeded, failed.exitCode]).toEqual([true, 5]);
    expect(cleaned).toEqual(['ok', 'failed']);
  });
});
