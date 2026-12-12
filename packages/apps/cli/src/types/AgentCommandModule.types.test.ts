/**
 * Type contracts for AgentCommandModule<Options> (agent-command-module / module-type).
 * Replaces A4 of typedVariables.types.test.ts (CommandModule<V, SV>).
 *
 * Skipped until the impl stage, and excluded from the vitest typecheck (vitest.config.ts,
 * tsconfig.typecheck.json, cli-utils/tsconfig.typecheck.json) because these types do not exist yet.
 * Impl: remove the exclusions and unskip; do not rewrite.
 */
import { describe, it, expectTypeOf } from 'vitest';
import type { AgentCommandFn, JsonObject, SetupFn, TeardownFn } from '@lumpcode/core';
import type { AgentCommandModule } from './AgentCommandModule';
import type { LumpJsConfig } from './LumpJsConfig';

type TierOptions = { tier: string; outputDetail?: 'loud' | 'quiet' };

describe.skip('AgentCommandModule<Options> (A4)', () => {
    it('A4: command input.options is typed by Options; setup / teardown unchanged', () => {
        const mod: AgentCommandModule<TierOptions> = {
            command: (input) => {
                expectTypeOf(input.options).toEqualTypeOf<Partial<TierOptions>>();
                expectTypeOf(input.sessionId).toEqualTypeOf<string>();
                expectTypeOf(input.model).toEqualTypeOf<string | undefined>();
                return { executable: 'echo', args: [input.options.tier ?? ''] };
            },
            setup: () => ({ sessionId: 'from-setup' }),
            teardown: () => {},
            presentOutput: (start) => {
                expectTypeOf(start.options.tier).toEqualTypeOf<string | undefined>();
                return (input) => input.chunk;
            },
        };
        expectTypeOf(mod.command).toEqualTypeOf<AgentCommandFn<TierOptions>>();
        expectTypeOf(mod.setup).toEqualTypeOf<SetupFn | undefined>();
        expectTypeOf(mod.teardown).toEqualTypeOf<TeardownFn | undefined>();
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

    it('LumpJsConfig.command takes a module or its command', () => {
        const mod = null as unknown as AgentCommandModule<TierOptions>;
        const byModule: LumpJsConfig = { command: mod, workflow: async () => {} };
        const byFunction: LumpJsConfig = { command: mod.command, workflow: async () => {} };
        void byModule;
        void byFunction;
    });
});
