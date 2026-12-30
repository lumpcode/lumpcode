/**
 * Type contracts for `AgentCommandModule<Options>`. A module literal with
 * `setup` / `teardown` is a type error since 0.12.0 (checked in `typedVariables.types.test.ts`).
 * Module usage in `agent.command` is covered by `LumpAgentConfig.types.test.ts`.
 */
import type { AgentCommandFn, JsonObject, SessionId } from '@lumpcode/core';
import { describe, expect, expectTypeOf, it } from 'vitest';

import { semanticErrors } from '../testing/semanticErrors';
import type { AgentCommandModule } from './AgentCommandModule';

type TierOptions = { tier: string; outputDetail?: 'loud' | 'quiet' };

describe('AgentCommandModule<Options> (A4)', () => {
  it('A4: command input.options is typed by Options', () => {
    const mod: AgentCommandModule<TierOptions> = {
      command: (input) => {
        expectTypeOf(input.options).toEqualTypeOf<Partial<TierOptions>>();
        expectTypeOf(input.sessionId).toEqualTypeOf<SessionId>();
        expectTypeOf(input.model).toEqualTypeOf<string | undefined>();
        return { executable: 'echo', args: [input.options.tier ?? ''] };
      },
      createSession: async () => 'chat-1',
      presentOutput: (start) => {
        expectTypeOf(start.options.tier).toEqualTypeOf<string | undefined>();
        return (input) => input.chunk;
      },
    };
    expectTypeOf(mod.command).toEqualTypeOf<AgentCommandFn<TierOptions>>();
  });

  it('rejects a command that reads an option the module does not declare', () => {
    const mod: AgentCommandModule<TierOptions> = {
      command: (input) => {
        // @ts-expect-error effort is not a TierOptions key
        void input.options.effort;
        return null;
      },
    };
    void mod;
  });

  it('defaults Options to JsonObject', () => {
    expectTypeOf<AgentCommandModule['command']>().toEqualTypeOf<AgentCommandFn<JsonObject>>();
  });

  it.skip('takes an optional extractAnswer from unmixed stdout and stderr, re-exported by cli-types', () => {
    expect(semanticErrors(`
import type { ExtractAnswerFn as CoreFn } from '@lumpcode/core';
import type { ExtractAnswerFn, ExtractAnswerInput } from '@lumpcode/cli-types';
import type { AgentCommandModule } from './AgentCommandModule';
const extractAnswer: ExtractAnswerFn = ({ stdout, stderr }: ExtractAnswerInput) => (stdout || stderr) || undefined;
const fromCore: CoreFn = extractAnswer;
export const withAnswer: AgentCommandModule = { command: () => null, extractAnswer };
export const without: AgentCommandModule = { command: () => null };
export const fn: ExtractAnswerFn | undefined = withAnswer.extractAnswer;
// @ts-expect-error extractAnswer returns a string or undefined
export const wrongReturn: AgentCommandModule = { command: () => null, extractAnswer: () => 42 };
void fromCore;
`)).toEqual([]);
  }, 60_000);
});
