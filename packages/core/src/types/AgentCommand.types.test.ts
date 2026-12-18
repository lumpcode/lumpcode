/**
 * Type contracts for the agent adapter (agent-command-module / module-type).
 * Replaces the CommandFn cases of typedVariables.types.test.ts (C2, optional sessionId, the null cast).
 */
import * as path from 'node:path';
import ts from 'typescript';
import { describe, expect, it, expectTypeOf } from 'vitest';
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

/** Type-checks one in-memory module next to this folder and returns its error messages. */
function semanticErrors(source: string): string[] {
    const fileName = path.join(__dirname, '__agent_options_probe__.ts');
    const options: ts.CompilerOptions = {
        target: ts.ScriptTarget.ES2020,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        strict: true,
        skipLibCheck: true,
        noEmit: true,
    };
    const host = ts.createCompilerHost(options);
    const { getSourceFile, fileExists, readFile } = host;
    host.fileExists = (f) => f === fileName || fileExists(f);
    host.readFile = (f) => (f === fileName ? source : readFile(f));
    host.getSourceFile = (f, ...rest) =>
        f === fileName ? ts.createSourceFile(f, source, ts.ScriptTarget.ES2020, true) : getSourceFile(f, ...rest);
    const program = ts.createProgram([fileName], options, host);
    return program
        .getSemanticDiagnostics(program.getSourceFile(fileName))
        .map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
}

const probeHeader = `import type { Agent, AgentCommandFn, AgentSession, JsonObject, WorkflowFn, WorkflowInput } from './index';
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
type TierOptions = { tier: 'a' | 'b'; permissions?: { mode: 'plan' | 'edit' } };
type OtherOptions = { depth: number };
declare const agent: Agent<TierOptions>;
declare const bare: Agent;
declare const other: AgentCommandFn<OtherOptions>;
`;

describe('agent command types (module-type)', () => {
    it('JsonObject takes JSON values only', () => {
        expectTypeOf<{ a: [1, 'x', null, { b: true }] }>().toMatchTypeOf<JsonObject>();
        expectTypeOf<{ f: () => void }>().not.toMatchTypeOf<JsonObject>();
        expectTypeOf<TierOptions>().toMatchTypeOf<JsonObject>();
        expectTypeOf<{ dirs?: readonly string[] }>().toMatchTypeOf<JsonObject>();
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

// Compiled at run time: Agent<Options> and WorkflowInput's AO land with the impl.
describe('Agent<Options> types the default command (agent-prompt-options)', () => {
    it('prompt(), session() and session({ model }) take the default Options', () => {
        expect(semanticErrors(`${probeHeader}
export async function check() {
    await agent.prompt('hi', { options: { tier: 'a', permissions: { mode: 'plan' } } });
    // @ts-expect-error TierOptions does not declare effort
    await agent.prompt('hi', { options: { effort: 'high' } });
    // @ts-expect-error tier is 'a' | 'b'
    await agent.prompt('hi', { options: { tier: 'c' } });
    const session = await agent.session();
    const sessionIsTyped: Equal<typeof session, AgentSession<TierOptions>> = true;
    const withModel = await agent.session({ model: 'm', options: { tier: 'b' } });
    const withModelIsTyped: Equal<typeof withModel, AgentSession<TierOptions>> = true;
    // @ts-expect-error TierOptions does not declare effort
    await agent.session({ options: { effort: 'high' } });
    // @ts-expect-error TierOptions does not declare effort
    await session.prompt('hi', { options: { effort: 'high' } });
    return [sessionIsTyped, withModelIsTyped];
}
`)).toEqual([]);
    }, 60_000);

    it('a tag stays JsonObject unless named, a module still infers its own Options, bare Agent is JsonObject', () => {
        expect(semanticErrors(`${probeHeader}
export async function check() {
    const tagged = await agent.session('codex');
    const taggedIsJson: Equal<typeof tagged, AgentSession<JsonObject>> = true;
    const optionTag = await agent.session({ command: 'codex' });
    const optionTagIsJson: Equal<typeof optionTag, AgentSession<JsonObject>> = true;
    const named = await agent.session<OtherOptions>('codex');
    const namedIsTyped: Equal<typeof named, AgentSession<OtherOptions>> = true;
    const fromModule = await agent.session({ command: other }, { options: { depth: 1 } });
    const fromModuleIsTyped: Equal<typeof fromModule, AgentSession<OtherOptions>> = true;
    const fromOption = await agent.session({ command: { command: other } });
    const fromOptionIsTyped: Equal<typeof fromOption, AgentSession<OtherOptions>> = true;
    await bare.prompt('hi', { options: { anything: ['json', 1, null] } });
    const bareSession = await bare.session();
    const bareIsJson: Equal<typeof bareSession, AgentSession<JsonObject>> = true;
    return [taggedIsJson, optionTagIsJson, namedIsTyped, fromModuleIsTyped, fromOptionIsTyped, bareIsJson];
}
`)).toEqual([]);
    }, 60_000);

    it('an options.command that may be undefined still type-checks, as JsonObject (review)', () => {
        expect(semanticErrors(`${probeHeader}
export async function check(command: string | undefined) {
    const maybe = await bare.session({ command, model: 'm' });
    const maybeIsJson: Equal<typeof maybe, AgentSession<JsonObject>> = true;
    const typedMaybe = await agent.session({ command, model: 'm' });
    const typedMaybeIsJson: Equal<typeof typedMaybe, AgentSession<JsonObject>> = true;
    // @ts-expect-error without a command key, the default Options apply
    await agent.session({ options: { effort: 'high' } });
    return [maybeIsJson, typedMaybeIsJson];
}
`)).toEqual([]);
    }, 60_000);

    it('Agent<TierOptions> and Agent are assignable both ways; WorkflowInput takes AO last', () => {
        expect(semanticErrors(`${probeHeader}
export const widened: Agent = agent;
export const narrowed: Agent<TierOptions> = bare;
export function helper(input: { agent: Agent }) { return input.agent; }
export const passed = helper({ agent });
export const typedInput: Equal<WorkflowInput<{}, JsonObject, TierOptions>['agent'], Agent<TierOptions>> = true;
export const defaultInput: Equal<WorkflowInput['agent'], Agent> = true;
export const defaultIsJson: Equal<Agent, Agent<JsonObject>> = true;
export const untyped: WorkflowFn = async () => {};
export const fits: WorkflowFn<{}, JsonObject, JsonObject, TierOptions> = untyped;
export const typedWorkflow: WorkflowFn<{}, JsonObject, JsonObject, TierOptions> = async ({ agent: a }) => {
    await a.prompt('hi', { options: { tier: 'a' } });
};
`)).toEqual([]);
    }, 60_000);
});
