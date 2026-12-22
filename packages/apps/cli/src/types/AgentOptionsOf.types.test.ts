/**
 * Type contracts for AgentOptionsOf (agent-prompt-options, lean-api decision 6): the one mapping from
 * a command type to its options, used by `agent.options` and by the workflow's default agent.
 */
import * as path from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const CLI_ROOT = path.join(__dirname, '..', '..');

/** Type-checks one in-memory module next to this folder (`@lumpcode/*` and `lumpcode` mapped to sources) and returns its error messages. */
function semanticErrors(source: string): string[] {
  const fileName = path.join(__dirname, '__agent_options_of_probe__.ts');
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

const header = `import type {
  AgentCommandFn, AgentCommandModule, AgentOptionsOf, AntigravityPresetOptions, ClaudeCodePresetOptions, CodexPresetOptions,
  CopilotPresetOptions, DshPresetOptions, GrokPresetOptions, JsonObject, LumpAgentCommand,
  LumpAgentConfig, OpenCodePresetOptions,
} from 'lumpcode';
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
type Tier = { tier: 'a' | 'b' };
`;

// Compiled at run time: AgentOptionsOf lands with the impl.
describe('AgentOptionsOf (agent-prompt-options)', () => {
  it('a built-in tag gives its preset options, a module or namespace its O, anything else JsonObject', () => {
    expect(semanticErrors(`${header}
export const antigravity: Equal<AgentOptionsOf<'antigravity'>, AntigravityPresetOptions> = true;
export const claude: Equal<AgentOptionsOf<'claude-code'>, ClaudeCodePresetOptions> = true;
export const codex: Equal<AgentOptionsOf<'codex'>, CodexPresetOptions> = true;
export const copilot: Equal<AgentOptionsOf<'copilot'>, CopilotPresetOptions> = true;
export const grok: Equal<AgentOptionsOf<'grok'>, GrokPresetOptions> = true;
export const deepseekHarness: Equal<AgentOptionsOf<'deepseek-harness'>, DshPresetOptions> = true;
export const opencode: Equal<AgentOptionsOf<'opencode'>, OpenCodePresetOptions> = true;
export const module: Equal<AgentOptionsOf<AgentCommandModule<Tier>>, Tier> = true;
declare const namespace: { readonly command: AgentCommandFn<Tier>; readonly other: string };
export const namespaced: Equal<AgentOptionsOf<typeof namespace>, Tier> = true;
export const custom: Equal<AgentOptionsOf<'my-agent'>, JsonObject> = true;
export const wideString: Equal<AgentOptionsOf<string>, JsonObject> = true;
export const wide: Equal<AgentOptionsOf<LumpAgentCommand>, JsonObject> = true;
`)).toEqual([]);
  }, 60_000);

  it('LumpAgentConfig options are Partial<AgentOptionsOf<C>>, and cli-types exports the same type', () => {
    expect(semanticErrors(`${header}
import type { AgentOptionsOf as FromCliTypes } from '@lumpcode/cli-types';
import type { AgentOptionsOf as FromCliUtils } from '@lumpcode/cli-utils';
export const claude: Equal<LumpAgentConfig<'claude-code'>['options'], Partial<AgentOptionsOf<'claude-code'>> | undefined> = true;
export const module: Equal<LumpAgentConfig<AgentCommandModule<Tier>>['options'], Partial<Tier> | undefined> = true;
export const custom: Equal<LumpAgentConfig<'my-agent'>['options'], Partial<JsonObject> | undefined> = true;
export const cliTypes: Equal<FromCliTypes<'codex'>, AgentOptionsOf<'codex'>> = true;
export const cliUtils: Equal<FromCliUtils<AgentCommandModule<Tier>>, Tier> = true;
`)).toEqual([]);
  }, 60_000);
});
