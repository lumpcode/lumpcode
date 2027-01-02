import type { AgentResult, ShellResult } from '@lumpcode/core';
import { describe, expect, it } from 'vitest';

import { semanticErrors } from '../testing/semanticErrors';
import { mustSucceed } from './main';

describe('mustSucceed', () => {
  it('returns a succeeded shell result unchanged', () => {
    const result: ShellResult = { output: 'ok', succeeded: true, exitCode: 0, timedOut: false };
    expect(mustSucceed(result)).toBe(result);
    expect(mustSucceed(result, 'ignored when green')).toBe(result);
  });

  it('returns a succeeded agent result unchanged', () => {
    const result: AgentResult = { output: 'done', succeeded: true, exitCode: 0, timedOut: false };
    expect(mustSucceed(result)).toBe(result);
  });

  it('throws the message and the tail of the output, with the result as cause', () => {
    const marker = 'START-MARKER-';
    const output = `${marker}${'x'.repeat(3000)}`;
    const result: ShellResult = { output, succeeded: false, exitCode: 1, timedOut: false };

    const thrown = catchFailure(() => mustSucceed(result, 'lint failed'));

    expect(thrown).toBeInstanceOf(Error);
    expect(thrown.cause).toBe(result);
    expect(thrown.message.startsWith('lint failed')).toBe(true);
    expect(thrown.message.endsWith(output.slice(-2000))).toBe(true);
    expect(thrown.message).not.toContain(marker);
  });

  it('uses a failed message when no message is passed', () => {
    const result: AgentResult = {
      output: 'agent said no',
      succeeded: false,
      exitCode: 1,
      timedOut: false,
    };

    const thrown = catchFailure(() => mustSucceed(result));

    expect(thrown.cause).toBe(result);
    expect(thrown.message).toMatch(/failed/);
    expect(thrown.message.endsWith('agent said no')).toBe(true);
  });

  it('throws when the output is empty', () => {
    const result: ShellResult = { output: '', succeeded: false, exitCode: 1, timedOut: true };

    const thrown = catchFailure(() => mustSucceed(result, 'timed out'));

    expect(thrown.cause).toBe(result);
    expect(thrown.message.startsWith('timed out')).toBe(true);
  });

  it.skip('includes the format error of a failed agent result next to its raw output', () => {
    const result = {
      output: 'Sure! The verdict is keep.',
      error: 'Unexpected token S in JSON',
      succeeded: false as const,
      exitCode: 0,
      timedOut: false,
    };

    const thrown = catchFailure(() => mustSucceed(result, 'triage failed'));

    expect(thrown.cause).toBe(result);
    expect(thrown.message.startsWith('triage failed')).toBe(true);
    expect(thrown.message).toContain('Unexpected token S in JSON');
    expect(thrown.message).toContain('Sure! The verdict is keep.');
  });

  it.skip('narrows AgentResult<T> to output: T and ShellResult to its succeeded branch', () => {
    expect(semanticErrors(`import type { AgentResult, ShellResult } from '@lumpcode/core';
import { mustSucceed } from './mustSucceed';
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
declare const triage: AgentResult<{ verdict: 'keep' | 'drop' }>;
declare const shellResult: ShellResult;
declare const plain: AgentResult;
export const typed: Equal<ReturnType<typeof mustSucceed<typeof triage>>, typeof triage & { succeeded: true }> = true;
export const output: Equal<ReturnType<typeof mustSucceed<typeof triage>>['output'], { verdict: 'keep' | 'drop' }> = true;
export const shell: Equal<ReturnType<typeof mustSucceed<ShellResult>>, ShellResult & { succeeded: true }> = true;
export const text: string = mustSucceed(plain).output;
export const verdict: 'keep' | 'drop' = mustSucceed(triage).output.verdict;
export const shellOutput: string = mustSucceed(shellResult, 'lint failed').output;
`, '__must_succeed_probe__.ts')).toEqual([]);
  }, 60_000);
});

function catchFailure(run: () => unknown): Error {
  try {
    run();
  } catch (error) {
    if (error instanceof Error) {
      return error;
    }
    throw error;
  }
  throw new Error('expected mustSucceed to throw');
}
