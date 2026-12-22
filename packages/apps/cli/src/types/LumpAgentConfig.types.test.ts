/**
 * Type contracts for the lump's `agent` field (agent-config, lean-api decision 6): `agent.options`
 * is typed by the preset tag or the imported module, and the top-level `command` is gone.
 */
import * as path from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const CLI_ROOT = path.join(__dirname, '..', '..');

/** Type-checks one in-memory module next to this folder (`@lumpcode/*` and `lumpcode` mapped to sources) and returns its error messages. */
function semanticErrors(source: string): string[] {
  const fileName = path.join(__dirname, '__agent_probe__.ts');
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2020,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    skipLibCheck: true,
    noEmit: true,
    baseUrl: CLI_ROOT,
    paths: {
      '@lumpcode/cli-utils': ['./cli-utils/src/index.ts'],
      '@lumpcode/cli-types': ['./cli-types/src/index.ts'],
      '@lumpcode/core': ['../../core/src/index.ts'],
      '@lumpcode/recipes': ['../../recipes/src/index.ts'],
      'lumpcode': ['../cli-meta/src/index.ts'],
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

const header = `import { defineConfig, type AgentCommandModule, type JsonObject, type LumpJsConfig } from '@lumpcode/cli-utils';
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
const workflow = async () => {};
const tiered = { command: () => null } as AgentCommandModule<{ tier: 'a' | 'b'; depth?: number }>;
`;

/** Each bad snippet is a type error that names `mention`. */
function expectTypeError(snippet: string, mention: string | RegExp): void {
  const errors = semanticErrors(`${header}${snippet}`);
  expect(errors, snippet).not.toEqual([]);
  expect(errors.join('\n'), snippet).toMatch(mention);
}

// Compiled at run time: LumpJsConfig.agent and the options typing land with the impl.
describe('LumpJsConfig.agent (agent-config)', () => {
  it('a built-in tag types options by its preset: claude-code accepts bypassPermissions', () => {
    expect(semanticErrors(`${header}
export const claude = defineConfig({
  agent: {
    command: 'claude-code',
    model: 'sonnet',
    extraArgs: ['--effort', 'high'],
    options: { permissions: { permissionMode: 'bypassPermissions', allowedTools: ['Read'] }, outputDetail: 'quiet' },
  },
  contexts: [],
  workflow,
});
export const grok = defineConfig({
  agent: { command: 'grok', options: { permissions: { sandbox: 'strict', disallowedTools: ['Bash(git push:*)'] } } },
  contexts: [],
  workflow,
});
export const antigravity = defineConfig({
  agent: {
    command: 'antigravity',
    model: 'gemini-4-neon-high',
    options: { permissions: { mode: 'plan', sandbox: true, deny: ['write_file(.env)'] }, outputDetail: 'quiet' },
  },
  contexts: [],
  workflow,
});
export const deepseekHarness = defineConfig({
  agent: {
    command: 'deepseek-harness',
    options: { permissions: { permissionMode: 'danger-full-access', approvalPolicy: 'never', addDirs: ['/repo/.git'] }, outputDetail: 'quiet' },
  },
  contexts: [],
  workflow,
});
export const noOptions = defineConfig({ agent: { command: 'copilot' }, contexts: [], workflow });
export const noAgent = defineConfig({ contexts: [], workflow });
`)).toEqual([]);
  }, 60_000);

  it('rejects a preset value or key the preset does not declare', () => {
    expectTypeError(`export const c = defineConfig({
  agent: { command: 'claude-code', options: { permissions: { permissionMode: 'bogus' } } },
  contexts: [],
  workflow,
});`, /bogus/);
    expectTypeError(`export const c = defineConfig({
  agent: { command: 'claude-code', options: { unknownPresetOption: 1 } },
  contexts: [],
  workflow,
});`, /unknownPresetOption/);
    expectTypeError(`export const c = defineConfig({
  agent: { command: 'grok', options: { permissions: { sandbox: 1 } } },
  contexts: [],
  workflow,
});`, /number/);
    expectTypeError(`export const c = defineConfig({
  agent: { command: 'grok', options: { permissions: { cursorConfigDir: '.cursor' } } },
  contexts: [],
  workflow,
});`, /cursorConfigDir/);
    expectTypeError(`export const c = defineConfig({
  agent: { command: 'copilot', options: { permissions: { cursorConfigDir: '.cursor' } } },
  contexts: [],
  workflow,
});`, /cursorConfigDir/);
    expectTypeError(`export const c = defineConfig({
  agent: { command: 'antigravity', options: { permissions: { mode: 'bogus' } } },
  contexts: [],
  workflow,
});`, /bogus/);
    expectTypeError(`export const c = defineConfig({
  agent: { command: 'deepseek-harness', options: { permissions: { approvalPolicy: 'always' } } },
  contexts: [],
  workflow,
});`, /always/);
    expectTypeError(`export const c = defineConfig({
  agent: { command: 'deepseek-harness', options: { permissions: { sandbox: 'strict' } } },
  contexts: [],
  workflow,
});`, /sandbox/);
  }, 60_000);

  it('an imported module types options as Partial<O>', () => {
    expect(semanticErrors(`${header}
export const a = defineConfig({ agent: { command: tiered, options: { tier: 'a' } }, contexts: [], workflow });
export const partial = defineConfig({ agent: { command: tiered, options: { depth: 2 } }, contexts: [], workflow });
export const typed: LumpJsConfig = { agent: { command: tiered, model: 'm' }, contexts: [], workflow };
`)).toEqual([]);
    expectTypeError(`export const c = defineConfig({ agent: { command: tiered, options: { tier: 'c' } }, contexts: [], workflow });`, /"c"/);
    expectTypeError(`export const c = defineConfig({ agent: { command: tiered, options: { permissions: {} } }, contexts: [], workflow });`, /permissions/);
  }, 60_000);

  it('a custom tag or no command types options as JsonObject', () => {
    expect(semanticErrors(`${header}
export const custom = defineConfig({
  agent: { command: 'my-agent', options: { anything: { nested: [1, 'two', null] } } },
  contexts: [],
  workflow,
});
export const modelOnly = defineConfig({ agent: { model: 'm', options: { tier: 'x' } }, contexts: [], workflow });
type Options = NonNullable<NonNullable<LumpJsConfig['agent']>['options']>;
// agent-prompt-options: options are Partial<AgentOptionsOf<C>>, so a custom tag gives Partial<JsonObject>.
export const json: Equal<Options, Partial<JsonObject>> = true;
`)).toEqual([]);
    expectTypeError(`export const c = defineConfig({ agent: { command: 'my-agent', options: { fn: () => 1 } }, contexts: [], workflow });`, /fn|=>/);
  }, 60_000);

  it('rejects the top-level command, a bare function as agent.command and bad shapes', () => {
    expectTypeError(`export const c = defineConfig({ command: 'claude-code', contexts: [], workflow });`, /command/);
    expectTypeError(`export const c: LumpJsConfig = { command: 'claude-code', contexts: [], workflow };`, /command/);
    expectTypeError(`export const c = defineConfig({ agent: { command: () => null }, contexts: [], workflow });`, /command|=>/);
    expectTypeError(`export const c = defineConfig({ agent: { command: 'grok', model: 1 }, contexts: [], workflow });`, /number/);
    expectTypeError(`export const c = defineConfig({ agent: { command: 'grok', extraArgs: '--x' }, contexts: [], workflow });`, /string\[\]/);
  }, 60_000);

  it('exports LumpAgentConfig from cli-types and the lumpcode root, the same type', () => {
    expect(semanticErrors(`${header}
import type { LumpAgentConfig as FromCliTypes } from '@lumpcode/cli-types';
import type { LumpAgentConfig as FromRoot } from 'lumpcode';
export const same: Equal<FromCliTypes, FromRoot> = true;
export const field: Equal<NonNullable<LumpJsConfig['agent']>['model'], string | undefined> = true;
`)).toEqual([]);
  }, 60_000);
});
