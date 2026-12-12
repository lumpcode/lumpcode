/**
 * Type contracts for the agent adapter (agent-command-module / module-type).
 * Replaces the CommandFn cases of typedVariables.types.test.ts (C2, optional sessionId, the null cast).
 *
 * Skipped until the impl stage, and excluded from the vitest typecheck (vitest.config.ts,
 * tsconfig.typecheck.json) because these types do not exist yet. Impl: remove both exclusions
 * and unskip; do not rewrite.
 */
import { describe, it, expectTypeOf } from 'vitest';
import type {
    Agent,
    AgentCommandFn,
    AgentCommandInput,
    AgentSession,
    JsonObject,
    PromptOptions,
    SessionOptions,
} from './index';

type TierOptions = { tier: string; permissions?: { mode: 'plan' | 'edit' } };

describe.skip('agent command types (module-type)', () => {
    it('JsonObject takes JSON values only', () => {
        expectTypeOf<{ a: [1, 'x', null, { b: true }] }>().toMatchTypeOf<JsonObject>();
        expectTypeOf<{ f: () => void }>().not.toMatchTypeOf<JsonObject>();
        expectTypeOf<TierOptions>().toMatchTypeOf<JsonObject>();
    });

    it('AgentCommandInput requires a sessionId and carries the layered settings', () => {
        expectTypeOf<AgentCommandInput['sessionId']>().toEqualTypeOf<string>();
        expectTypeOf<AgentCommandInput['model']>().toEqualTypeOf<string | undefined>();
        expectTypeOf<AgentCommandInput['extraArgs']>().toEqualTypeOf<string[] | undefined>();
        expectTypeOf<AgentCommandInput['options']>().toEqualTypeOf<Partial<JsonObject>>();
        expectTypeOf<AgentCommandInput<TierOptions>['options']>().toEqualTypeOf<Partial<TierOptions>>();

        // @ts-expect-error sessionId is required
        const missing: AgentCommandInput = {
            prompt: 'x',
            options: {},
            context: { name: 'c', variables: {} },
            lumpVariables: {},
            projectRoot: '/project',
            workspacePath: '/workspace',
        };
        void missing;
    });

    it('AgentCommandFn<Options> types input.options', () => {
        const fn: AgentCommandFn<TierOptions> = (input) => {
            expectTypeOf(input.sessionId).toEqualTypeOf<string>();
            expectTypeOf(input.options.tier).toEqualTypeOf<string | undefined>();
            expectTypeOf(input.options.permissions).toEqualTypeOf<{ mode: 'plan' | 'edit' } | undefined>();
            return { executable: 'echo', args: [input.options.tier ?? ''] };
        };
        const untyped: AgentCommandFn = () => null;
        expectTypeOf(fn).parameter(0).toEqualTypeOf<AgentCommandInput<TierOptions>>();
        void untyped;
    });

    it('PromptOptions and SessionOptions take the module options', () => {
        expectTypeOf<PromptOptions<TierOptions>['options']>().toEqualTypeOf<Partial<TierOptions> | undefined>();
        expectTypeOf<SessionOptions<TierOptions>['options']>().toEqualTypeOf<Partial<TierOptions> | undefined>();
        expectTypeOf<SessionOptions['sessionId']>().toEqualTypeOf<string | undefined>();
    });

    it('agent.session infers Options from a function or a { command } module', () => {
        const agent = null as unknown as Agent;
        const tiered = null as unknown as AgentCommandFn<TierOptions>;
        const module = { command: tiered, setup: () => ({ sessionId: 'from-setup' }) };
        // Not called: these values are null, and expectTypeOf evaluates its argument.
        const check = async () => {
            expectTypeOf(await agent.session(tiered)).toEqualTypeOf<AgentSession<TierOptions>>();
            const session = await agent.session(module, { options: { tier: 'session' } });
            expectTypeOf(session).toEqualTypeOf<AgentSession<TierOptions>>();
            expectTypeOf(await agent.session({ command: module })).toEqualTypeOf<AgentSession<TierOptions>>();

            await session.prompt('hi', { options: { tier: 'call', permissions: { mode: 'plan' } } });
            // @ts-expect-error the module does not declare `effort`
            await session.prompt('hi', { options: { effort: 'high' } });
            // @ts-expect-error tier is a string
            await session.prompt('hi', { options: { tier: 1 } });
        };
        void check;
    });

    it('a tag gives JsonObject options unless the author names the type', () => {
        const agent = null as unknown as Agent;
        const check = async () => {
            const tagged = await agent.session('claude-code');
            expectTypeOf(tagged).toEqualTypeOf<AgentSession<JsonObject>>();
            await tagged.prompt('hi', { options: { anything: ['json', 1, null] } });
            // @ts-expect-error tag options are JSON values
            await tagged.prompt('hi', { options: { fn: () => 1 } });

            const named = await agent.session<TierOptions>('claude-code');
            expectTypeOf(named).toEqualTypeOf<AgentSession<TierOptions>>();
            expectTypeOf(agent.prompt('hi', { options: { any: 'json' } })).toBeObject();
        };
        void check;
    });
});
