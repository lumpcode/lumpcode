/**
 * The workflow's default agent typed by the lump's `agent` (agent-prompt-options, lean-api decision 6):
 * `agent.prompt()` and `agent.session()` without a command take the options of `agent.command`.
 * Probes import from the package root like an author does.
 */
import * as path from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/** Type-checks one in-memory module in this folder (`@lumpcode/*` and `lumpcode` mapped to sources) and returns its error messages. */
function semanticErrors(source: string): string[] {
  const fileName = path.join(__dirname, '__agent_prompt_options_probe__.ts');
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2020,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    skipLibCheck: true,
    noEmit: true,
    baseUrl: path.join(__dirname, '..'),
    paths: {
      '@lumpcode/cli-utils': ['./src/index.ts'],
      '@lumpcode/cli-types': ['../cli-types/src/index.ts'],
      '@lumpcode/core': ['../../../core/src/index.ts'],
      '@lumpcode/recipes': ['../../../recipes/src/index.ts'],
      'lumpcode': ['../../cli-meta/src/index.ts'],
    },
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

const header = `import {
  defineConfig,
  type Agent, type AgentCommandFn, type AgentCommandModule, type AgentSession, type ClaudeCodePresetOptions,
  type CodexPresetOptions, type JsonObject, type LumpAgentCommand, type LumpJsConfig, type LumpVariables,
  type WorkflowFn,
} from '@lumpcode/cli-utils';
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
type CallOptions<A extends { prompt: (...args: never[]) => unknown }> = NonNullable<Parameters<A['prompt']>[1]>['options'];
type Tier = { tier: 'a' | 'b' };
const tiered = { command: () => null } as AgentCommandModule<Tier>;
`;

/** The template shape of requirement 5: the wrapper's command parameter defaults to its own command. */
const wrapper = `
const COMMAND = 'claude-code';
export function defineLump<
  V extends LumpVariables = LumpVariables,
  RV extends JsonObject = JsonObject,
  CV extends JsonObject = JsonObject,
  C extends LumpAgentCommand = typeof COMMAND,
>(config: LumpJsConfig<V, RV, CV, C>): LumpJsConfig<V, RV, CV, C> {
  return config;
}
`;

// Compiled at run time: the typed default agent lands with the impl.
describe('defineConfig types the default agent (agent-prompt-options)', () => {
  it('a preset tag types agent.prompt and agent.session() options, agent before or after workflow', () => {
    const body = `async ({ agent }) => {
    await agent.prompt('x', { options: { permissions: { permissionMode: 'bypassPermissions' }, outputDetail: 'quiet' } });
    // @ts-expect-error not a permission mode
    await agent.prompt('x', { options: { permissions: { permissionMode: 'bogus' } } });
    // @ts-expect-error the claude-code preset does not declare it
    await agent.prompt('x', { options: { unknownPresetOption: 1 } });
    const typed: Equal<CallOptions<typeof agent>, Partial<ClaudeCodePresetOptions> | undefined> = true;
    const session = await agent.session();
    const sessionTyped: Equal<typeof session, AgentSession<ClaudeCodePresetOptions>> = true;
    await session.prompt('x', { options: { permissions: { permissionMode: 'bypassPermissions' } } });
    // @ts-expect-error not a permission mode
    await session.prompt('x', { options: { permissions: { permissionMode: 'bogus' } } });
    const withModel = await agent.session({ model: 'm' });
    const withModelTyped: Equal<typeof withModel, AgentSession<ClaudeCodePresetOptions>> = true;
    void [typed, sessionTyped, withModelTyped];
  }`;
    expect(semanticErrors(`${header}
export const before = defineConfig({ agent: { command: 'claude-code' }, contexts: [], workflow: ${body} });
export const after = defineConfig({ contexts: [], workflow: ${body}, agent: { command: 'claude-code', model: 'm' } });
`)).toEqual([]);
  }, 60_000);

  it('an explicit tag stays JsonObject unless the author names the type', () => {
    expect(semanticErrors(`${header}
export const c = defineConfig({
  agent: { command: 'claude-code' },
  contexts: [],
  workflow: async ({ agent }) => {
    const tag = await agent.session('codex');
    const tagJson: Equal<typeof tag, AgentSession<JsonObject>> = true;
    const optionTag = await agent.session({ command: 'codex' });
    const optionTagJson: Equal<typeof optionTag, AgentSession<JsonObject>> = true;
    const named = await agent.session<CodexPresetOptions>('codex');
    const namedTyped: Equal<typeof named, AgentSession<CodexPresetOptions>> = true;
    void [tagJson, optionTagJson, namedTyped];
  },
});
`)).toEqual([]);
  }, 60_000);

  it('an imported module or a namespace-shaped { command } types options by its Options', () => {
    expect(semanticErrors(`${header}
declare const namespace: { readonly command: AgentCommandFn<Tier>; readonly setup: () => void };
export const fromModule = defineConfig({
  agent: { command: tiered },
  contexts: [],
  workflow: async ({ agent }) => {
    await agent.prompt('x', { options: { tier: 'a' } });
    // @ts-expect-error tier is 'a' | 'b'
    await agent.prompt('x', { options: { tier: 'c' } });
    const typed: Equal<CallOptions<typeof agent>, Partial<Tier> | undefined> = true;
    void typed;
  },
});
export const fromNamespace = defineConfig({
  agent: { command: namespace },
  contexts: [],
  workflow: async ({ agent }) => {
    await agent.prompt('x', { options: { tier: 'b' } });
    // @ts-expect-error tier is 'a' | 'b'
    await agent.prompt('x', { options: { tier: 'c' } });
  },
});
`)).toEqual([]);
  }, 60_000);

  it('no agent, agent: { model } alone and a custom tag give JsonObject', () => {
    expect(semanticErrors(`${header}
export const none = defineConfig({
  contexts: [],
  workflow: async ({ agent }) => {
    const json: Equal<CallOptions<typeof agent>, Partial<JsonObject> | undefined> = true;
    await agent.prompt('x', { options: { anything: ['json', 1] } });
    void json;
  },
});
export const modelOnly = defineConfig({
  agent: { model: 'm' },
  contexts: [],
  workflow: async ({ agent }) => {
    const json: Equal<CallOptions<typeof agent>, Partial<JsonObject> | undefined> = true;
    void json;
  },
});
export const custom = defineConfig({
  agent: { command: 'my-agent' },
  contexts: [],
  workflow: async ({ agent }) => {
    const json: Equal<CallOptions<typeof agent>, Partial<JsonObject> | undefined> = true;
    await agent.prompt('x', { options: { permissions: { permissionMode: 'anything' } } });
    void json;
  },
});
`)).toEqual([]);
  }, 60_000);

  it('a wrapper whose command defaults to claude-code types a lump without agent, and codex when the lump says so', () => {
    expect(semanticErrors(`${header}${wrapper}
export const plain = defineLump({
  contexts: [],
  workflow: async ({ agent }) => {
    const typed: Equal<CallOptions<typeof agent>, Partial<ClaudeCodePresetOptions> | undefined> = true;
    // @ts-expect-error not a permission mode
    await agent.prompt('x', { options: { permissions: { permissionMode: 'bogus' } } });
    void typed;
  },
});
export const codex = defineLump({
  agent: { command: 'codex' },
  contexts: [],
  workflow: async ({ agent }) => {
    const typed: Equal<CallOptions<typeof agent>, Partial<CodexPresetOptions> | undefined> = true;
    await agent.prompt('x', { options: { permissions: { sandbox: 'workspace-write' } } });
    // @ts-expect-error codex has no permissionMode
    await agent.prompt('x', { options: { permissions: { permissionMode: 'bypassPermissions' } } });
    void typed;
  },
});
`)).toEqual([]);
  }, 60_000);

  it('the repo template types a lump without agent as Claude Code', () => {
    expect(semanticErrors(`${header}
import { defineLump } from '../../../../../.lumpcode/templates/main';
export const plain = defineLump({
  contexts: [],
  workflow: async ({ agent }) => {
    const typed: Equal<CallOptions<typeof agent>, Partial<ClaudeCodePresetOptions> | undefined> = true;
    // @ts-expect-error not a permission mode
    await agent.prompt('x', { options: { permissions: { permissionMode: 'bogus' } } });
    void typed;
  },
});
`)).toEqual([]);
  }, 60_000);

  it('a wrapper whose default command is a string variable gives JsonObject (accepted limit)', () => {
    expect(semanticErrors(`${header}
const COMMAND: string = 'claude-code';
export function defineLump<C extends LumpAgentCommand = typeof COMMAND>(
  config: LumpJsConfig<LumpVariables, JsonObject, JsonObject, C>,
): LumpJsConfig<LumpVariables, JsonObject, JsonObject, C> {
  return config;
}
export const plain = defineLump({
  contexts: [],
  workflow: async ({ agent }) => {
    const json: Equal<CallOptions<typeof agent>, Partial<JsonObject> | undefined> = true;
    void json;
  },
});
`)).toEqual([]);
  }, 60_000);

  it('a typed agent passes as Agent, an untyped WorkflowFn fits, and a typed config is a LumpJsConfig', () => {
    expect(semanticErrors(`${header}${wrapper}
function useAgent(agent: Agent): void { void agent; }
const recipeWorkflow: WorkflowFn = async ({ agent }) => { await agent.prompt('x'); };
export const passes = defineConfig({
  agent: { command: 'claude-code' },
  contexts: [],
  workflow: async ({ agent }) => { useAgent(agent); },
});
export const recipeInConfig = defineConfig({ agent: { command: 'claude-code' }, contexts: [], workflow: recipeWorkflow });
export const recipeInWrapper = defineLump({ contexts: [], workflow: recipeWorkflow });
export const recipeInCodexWrapper = defineLump({ agent: { command: 'codex' }, contexts: [], workflow: recipeWorkflow });
export const bare: LumpJsConfig = passes;
export const bareFromWrapper: LumpJsConfig = recipeInWrapper;
export const reused = defineConfig({ ...passes, agent: { ...passes.agent, model: 'm' } });
export const reusedFits: typeof passes = reused;
`)).toEqual([]);
  }, 60_000);
});

describe('named sessions (lump-sessions)', () => {
  it('lifespan, maxIdleDays and fresh need a name; sessionId is no longer an option', () => {
    expect(semanticErrors(`${header}
export const c = defineConfig({
  agent: { command: 'claude-code' },
  contexts: [],
  workflow: async ({ agent }) => {
    await agent.session({ name: 'writer', lifespan: 'context', maxIdleDays: 14, fresh: true });
    await agent.session('codex', { name: 'reviewer', lifespan: 'ephemeral' });
    await agent.session({ command: tiered, name: 'tiered', options: { tier: 'a' } });
    // @ts-expect-error lifespan needs a name
    await agent.session({ lifespan: 'context' });
    // @ts-expect-error maxIdleDays needs a name
    await agent.session({ maxIdleDays: 3 });
    // @ts-expect-error fresh needs a name
    await agent.session('codex', { fresh: true });
    // @ts-expect-error 'global' is reserved
    await agent.session({ name: 'x', lifespan: 'global' });
    // @ts-expect-error sessionId is no longer an option
    await agent.session({ sessionId: 's' });
  },
});
`)).toEqual([]);
  }, 60_000);

  it('AgentSession has name, lifespan, resumed and delete, and the coordinator pattern type-checks', () => {
    expect(semanticErrors(`${header}
import type { SessionId, SessionLifespan } from '@lumpcode/cli-utils';
export const coordinator = defineConfig({
  agent: { command: 'claude-code' },
  contexts: [{ name: 'umbrella', variables: {} }],
  workflow: async ({ agent }) => {
    const session = await agent.session({ name: 'coordinator', lifespan: 'context', maxIdleDays: 365 });
    const name: Equal<typeof session.name, string | undefined> = true;
    const lifespan: Equal<typeof session.lifespan, SessionLifespan> = true;
    const resumed: Equal<typeof session.resumed, boolean> = true;
    const id: Equal<typeof session.sessionId, SessionId> = true;
    await session.prompt(session.resumed ? 'Address the review comments.' : 'Implement the item.');
    const again = await agent.session({ name: 'coordinator' });
    await again.delete();
    void [name, lifespan, resumed, id];
    return { push: false };
  },
});
`)).toEqual([]);
  }, 60_000);
});
