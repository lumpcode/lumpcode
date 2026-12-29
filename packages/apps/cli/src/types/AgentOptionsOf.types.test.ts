/**
 * Type contracts for `AgentOptionsOf`: the mapping from a command type to its options,
 * used by `agent.options` and by the workflow's default agent.
 */
import { describe, expect, it } from 'vitest';

import { semanticErrors } from '../testing/semanticErrors';

const header = `import type {
  AgentCommandFn, AgentCommandModule, AgentOptionsOf, AntigravityPresetOptions, ClaudeCodePresetOptions, CodexPresetOptions,
  CopilotPresetOptions, DshPresetOptions, GrokPresetOptions, JsonObject, LumpAgentCommand,
  LumpAgentConfig, OpenCodePresetOptions,
} from 'lumpcode';
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
type Tier = { tier: 'a' | 'b' };
`;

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
