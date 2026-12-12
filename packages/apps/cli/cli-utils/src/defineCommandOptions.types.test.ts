/**
 * defineCommand / defineCommandModule generic over Options (agent-command-module / module-type),
 * from @lumpcode/cli-utils and from @lumpcode/cli-types. Replaces D4 / D6 of
 * defineHelpers.types.test.ts and the defineCommand / defineCommandModule part of S1 in
 * defineHelpers.cli-types.types.test.ts.
 *
 * Skipped until the impl stage, and excluded from the vitest typecheck (vitest.config.ts,
 * tsconfig.typecheck.json) because these types do not exist yet. Impl: remove the exclusions
 * and unskip; do not rewrite.
 */
import { describe, it, expectTypeOf } from 'vitest';
import {
    defineCommand,
    defineCommandModule,
    type AgentCommandFn,
    type AgentCommandInput,
    type AgentCommandModule,
    type JsonObject,
} from '@lumpcode/cli-utils';
import {
    defineCommand as defineCommandFromTypes,
    defineCommandModule as defineCommandModuleFromTypes,
    type AgentCommandModule as AgentCommandModuleFromTypes,
} from '@lumpcode/cli-types';

type TierOptions = { tier: string; permissions?: { mode: 'plan' | 'edit' } };

describe.skip('defineCommand / defineCommandModule <Options>', () => {
    it('D4: defineCommand<Options> types options and requires a sessionId', () => {
        const fn = defineCommand<TierOptions>((input) => {
            expectTypeOf(input).toEqualTypeOf<AgentCommandInput<TierOptions>>();
            expectTypeOf(input.sessionId).toEqualTypeOf<string>();
            expectTypeOf(input.options.tier).toEqualTypeOf<string | undefined>();
            return { executable: 'echo', args: [] };
        });
        expectTypeOf(fn).toEqualTypeOf<AgentCommandFn<TierOptions>>();

        const untyped = defineCommand((input) => {
            expectTypeOf(input.options).toEqualTypeOf<Partial<JsonObject>>();
            return null;
        });
        expectTypeOf(untyped).toEqualTypeOf<AgentCommandFn<JsonObject>>();
    });

    it('D6: defineCommandModule<Options> does not erase to a bare AgentCommandModule', () => {
        const mod = defineCommandModule<TierOptions>({
            command: (input) => {
                expectTypeOf(input.sessionId).toEqualTypeOf<string>();
                expectTypeOf(input.options.permissions).toEqualTypeOf<{ mode: 'plan' | 'edit' } | undefined>();
                // @ts-expect-error effort is not a TierOptions key
                void input.options.effort;
                return { executable: 'echo', args: [] };
            },
            setup: () => ({ sessionId: 'from-setup' }),
        });
        expectTypeOf(mod).toEqualTypeOf<AgentCommandModule<TierOptions>>();
        expectTypeOf(mod).not.toEqualTypeOf<AgentCommandModule>();
    });

    it('S1: the cli-types helpers have the same signatures', () => {
        const fn = defineCommandFromTypes<TierOptions>((input) => {
            expectTypeOf(input.options.tier).toEqualTypeOf<string | undefined>();
            return null;
        });
        const mod = defineCommandModuleFromTypes<TierOptions>({ command: fn });
        expectTypeOf(fn).toEqualTypeOf<AgentCommandFn<TierOptions>>();
        expectTypeOf(mod).toEqualTypeOf<AgentCommandModuleFromTypes<TierOptions>>();
    });
});
