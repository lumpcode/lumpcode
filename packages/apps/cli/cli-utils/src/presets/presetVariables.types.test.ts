/**
 * Closed preset contracts (P1–P12 cursor/copilot; T1–T9 claude-code/opencode/codex):
 * lump variables and per-call options.
 * Source files live under cli-utils/src/presets/ (barrel-exported from package root).
 */
import { describe, it, expectTypeOf } from 'vitest';
import {
  defineConfig,
  type ClaudeCodeAgentPermissions,
  type ClaudeCodePresetLumpVariables,
  type ClaudeCodePresetOptions,
  type CodexAgentPermissions,
  type CodexPresetLumpVariables,
  type CodexPresetOptions,
  type CopilotAgentPermissions,
  type CopilotPresetLumpVariables,
  type CopilotPresetOptions,
  type CursorAgentPermissions,
  type CursorPresetLumpVariables,
  type CursorPresetOptions,
  type GrokPresetOptions,
  type OpenCodeAgentPermissions,
  type OpenCodePresetLumpVariables,
  type OpenCodePresetOptions,
  type PresetExtraArgsVariables,
  type OutputDetail,
} from '@lumpcode/cli-utils';
import type { JsonObject } from '@lumpcode/core';

type Extra = { customKey: string };

const validCursorLump = {
  model: 'auto',
  agentPermissions: { cursorConfigDir: '.cursor' },
} as const;

const validCopilotLump = {
  model: 'auto',
  agentPermissions: {
    writablePaths: ['src/**'],
    denyShell: ['git commit'],
  },
} as const;

const validClaudeCodeLump = {
  model: 'sonnet',
  agentPermissions: {
    permissionMode: 'acceptEdits',
    allowedTools: ['Read'],
    disallowedTools: ['Bash(git commit *)'],
    bare: true,
    addDirs: ['/tmp'],
  },
} as const;

const validOpenCodeLump = {
  model: 'provider/model',
  agentPermissions: {
    auto: true,
    agent: 'build',
  },
} as const;

const validCodexLump = {
  model: 'auto',
  agentPermissions: {
    sandbox: 'workspace-write',
    dangerouslyBypassApprovalsAndSandbox: false,
    addDirs: ['/tmp'],
  },
} as const;


const excessKeyBag = {
  model: 'auto',
  unknownPresetOption: 1,
} as const;

describe('preset contracts from @lumpcode/cli-utils (P1–P12)', () => {
  it('P1: seven preset type names resolve from package root', () => {
    expectTypeOf<CursorAgentPermissions>().not.toBeNever();
    expectTypeOf<CopilotAgentPermissions>().not.toBeNever();
    expectTypeOf<CursorPresetLumpVariables>().not.toBeNever();
    expectTypeOf<CopilotPresetLumpVariables>().not.toBeNever();
    expectTypeOf<CursorPresetOptions>().not.toBeNever();
    expectTypeOf<CopilotPresetOptions>().not.toBeNever();
  });

  it('P2: OutputDetail is loud | quiet', () => {
    expectTypeOf<OutputDetail>().toEqualTypeOf<'loud' | 'quiet'>();
  });

  it('P3: CursorAgentPermissions / CopilotAgentPermissions exact fields', () => {
    expectTypeOf<CursorAgentPermissions>().toEqualTypeOf<{
      cursorConfigDir?: string;
    }>();
    expectTypeOf<CopilotAgentPermissions>().toEqualTypeOf<{
      writablePaths?: readonly string[];
      denyShell?: readonly string[];
    }>();
  });

  it('P4: lump contracts are model, agentPermissions, and extraArgs', () => {
    expectTypeOf<CursorPresetLumpVariables>().toEqualTypeOf<
      {
        model?: string;
        agentPermissions?: CursorAgentPermissions;
      } & PresetExtraArgsVariables
    >();
    expectTypeOf<CopilotPresetLumpVariables>().toEqualTypeOf<
      {
        model?: string;
        agentPermissions?: CopilotAgentPermissions;
      } & PresetExtraArgsVariables
    >();
    const cursorOk: CursorPresetLumpVariables = validCursorLump;
    const copilotOk: CopilotPresetLumpVariables = validCopilotLump;
    void cursorOk;
    void copilotOk;
  });

  it('P5: options are the preset permissions and outputDetail', () => {
    expectTypeOf<CursorPresetOptions>().toEqualTypeOf<{
      permissions?: CursorAgentPermissions;
      outputDetail?: OutputDetail;
    }>();
    expectTypeOf<CopilotPresetOptions>().toEqualTypeOf<{
      permissions?: CopilotAgentPermissions;
      outputDetail?: OutputDetail;
    }>();
    const cursorOk: CursorPresetOptions = {
      permissions: validCursorLump.agentPermissions,
      outputDetail: 'quiet',
    };
    void cursorOk;
  });

  it('P6: session keys are gone from lump contracts', () => {
    // @ts-expect-error — newChat is no preset variable
    const bad: CursorPresetLumpVariables = { newChat: true };
    void bad;
  });

  it('P7: closed keys reject excess on lump variables and options', () => {
    // Fresh literals — excess property checking does not apply to widened variables.
    // @ts-expect-error — closed CursorPresetLumpVariables
    const badCursorLump: CursorPresetLumpVariables = { model: 'auto', unknownPresetOption: 1 };
    // @ts-expect-error — closed CopilotPresetLumpVariables
    const badCopilotLump: CopilotPresetLumpVariables = { model: 'auto', unknownPresetOption: 1 };
    // @ts-expect-error — closed CursorPresetOptions: model is no option
    const badCursorOptions: CursorPresetOptions = { model: 'auto' };
    // @ts-expect-error — closed CopilotPresetOptions
    const badCopilotOptions: CopilotPresetOptions = { unknownPresetOption: 1 };
    void excessKeyBag;
    void badCursorLump;
    void badCopilotLump;
    void badCursorOptions;
    void badCopilotOptions;
  });

  it('P8: wrong value types rejected', () => {
    // @ts-expect-error — model must be string
    const bad: CursorPresetLumpVariables = { model: 1 };
    // @ts-expect-error — outputDetail is loud | quiet
    const badDetail: CursorPresetOptions = { outputDetail: 'verbose' };
    // @ts-expect-error — permissions are the preset's own
    const badPermissions: CopilotPresetOptions = { permissions: { cursorConfigDir: '.cursor' } };
    void bad;
    void badDetail;
    void badPermissions;
  });

  it('P9: & Extra accepts customKey and preset fields', () => {
    type Lump = CursorPresetLumpVariables & Extra;
    const lump: Lump = { model: 'auto', customKey: 'x', agentPermissions: { cursorConfigDir: '.cursor' } };
    void lump;
    expectTypeOf(lump.customKey).toEqualTypeOf<string>();
  });

  it('P10: consumer pattern defineConfig<Preset & Extra, RV>', () => {
    const cfg = defineConfig<CursorPresetLumpVariables & Extra, CursorPresetLumpVariables & Extra>({
      lumpVariables: { model: 'auto', customKey: 'x' },
      contexts: [],
      workflow: async () => ({ variables: { customKey: 'x' } }),
    });
    void cfg;
  });

  it('P11: no open index signature (excess key must error — see P7)', () => {
    type ClosedCursorLump = {
      model?: string;
      agentPermissions?: CursorAgentPermissions;
    } & PresetExtraArgsVariables;
    expectTypeOf<CursorPresetLumpVariables>().toEqualTypeOf<ClosedCursorLump>();
  });
});

describe('claude-code / opencode / codex preset contracts (T1–T9)', () => {
  it('T1: nine new preset type names resolve from package root', () => {
    expectTypeOf<ClaudeCodeAgentPermissions>().not.toBeNever();
    expectTypeOf<ClaudeCodePresetLumpVariables>().not.toBeNever();
    expectTypeOf<ClaudeCodePresetOptions>().not.toBeNever();
    expectTypeOf<OpenCodeAgentPermissions>().not.toBeNever();
    expectTypeOf<OpenCodePresetLumpVariables>().not.toBeNever();
    expectTypeOf<OpenCodePresetOptions>().not.toBeNever();
    expectTypeOf<CodexAgentPermissions>().not.toBeNever();
    expectTypeOf<CodexPresetLumpVariables>().not.toBeNever();
    expectTypeOf<CodexPresetOptions>().not.toBeNever();
  });

  it('T2: each *AgentPermissions equals the closed field set', () => {
    expectTypeOf<ClaudeCodeAgentPermissions>().toEqualTypeOf<{
      permissionMode?:
        | 'default'
        | 'acceptEdits'
        | 'plan'
        | 'auto'
        | 'dontAsk'
        | 'bypassPermissions';
      allowedTools?: readonly string[];
      disallowedTools?: readonly string[];
      bare?: boolean;
      addDirs?: readonly string[];
    }>();
    expectTypeOf<OpenCodeAgentPermissions>().toEqualTypeOf<{
      auto?: boolean;
      agent?: string;
    }>();
    expectTypeOf<CodexAgentPermissions>().toEqualTypeOf<{
      sandbox?: 'read-only' | 'workspace-write' | 'danger-full-access';
      dangerouslyBypassApprovalsAndSandbox?: boolean;
      addDirs?: readonly string[];
    }>();
  });

  it('T3: each *PresetLumpVariables is model, agentPermissions, and extraArgs', () => {
    expectTypeOf<ClaudeCodePresetLumpVariables>().toEqualTypeOf<
      {
        model?: string;
        agentPermissions?: ClaudeCodeAgentPermissions;
      } & PresetExtraArgsVariables
    >();
    expectTypeOf<OpenCodePresetLumpVariables>().toEqualTypeOf<
      {
        model?: string;
        agentPermissions?: OpenCodeAgentPermissions;
      } & PresetExtraArgsVariables
    >();
    expectTypeOf<CodexPresetLumpVariables>().toEqualTypeOf<
      {
        model?: string;
        agentPermissions?: CodexAgentPermissions;
      } & PresetExtraArgsVariables
    >();
    const claudeOk: ClaudeCodePresetLumpVariables = validClaudeCodeLump;
    const openCodeOk: OpenCodePresetLumpVariables = validOpenCodeLump;
    const codexOk: CodexPresetLumpVariables = validCodexLump;
    void claudeOk;
    void openCodeOk;
    void codexOk;
  });

  it('T4: each *PresetOptions is the preset permissions and outputDetail', () => {
    expectTypeOf<ClaudeCodePresetOptions>().toEqualTypeOf<{
      permissions?: ClaudeCodeAgentPermissions;
      outputDetail?: OutputDetail;
    }>();
    expectTypeOf<OpenCodePresetOptions>().toEqualTypeOf<{
      permissions?: OpenCodeAgentPermissions;
      outputDetail?: OutputDetail;
    }>();
    expectTypeOf<CodexPresetOptions>().toEqualTypeOf<{
      permissions?: CodexAgentPermissions;
      outputDetail?: OutputDetail;
    }>();
    const claudeOk: ClaudeCodePresetOptions = {
      permissions: validClaudeCodeLump.agentPermissions,
      outputDetail: 'loud',
    };
    void claudeOk;
  });

  it('T5: session keys are gone from lump contracts', () => {
    // @ts-expect-error — newChat is no preset variable
    const badClaude: ClaudeCodePresetLumpVariables = { newChat: true };
    // @ts-expect-error — chatIdIndex is no preset variable
    const badOpenCode: OpenCodePresetLumpVariables = { chatIdIndex: '0' };
    // @ts-expect-error — newChat is no preset variable
    const badCodex: CodexPresetLumpVariables = { newChat: true };
    void badClaude;
    void badOpenCode;
    void badCodex;
  });

  it('T6: closed keys reject excess on lump variables and options', () => {
    // Fresh literals — excess property checking does not apply to widened variables.
    // @ts-expect-error — closed ClaudeCodePresetLumpVariables
    const badClaudeLump: ClaudeCodePresetLumpVariables = { model: 'auto', unknownPresetOption: 1 };
    // @ts-expect-error — closed OpenCodePresetLumpVariables
    const badOpenCodeLump: OpenCodePresetLumpVariables = { model: 'auto', unknownPresetOption: 1 };
    // @ts-expect-error — closed CodexPresetLumpVariables
    const badCodexLump: CodexPresetLumpVariables = { model: 'auto', unknownPresetOption: 1 };
    // @ts-expect-error — closed ClaudeCodePresetOptions
    const badClaudeOptions: ClaudeCodePresetOptions = { model: 'auto' };
    // @ts-expect-error — closed OpenCodePresetOptions
    const badOpenCodeOptions: OpenCodePresetOptions = { unknownPresetOption: 1 };
    // @ts-expect-error — closed CodexPresetOptions
    const badCodexOptions: CodexPresetOptions = { extraArgs: ['--x'] };
    void excessKeyBag;
    void badClaudeLump;
    void badOpenCodeLump;
    void badCodexLump;
    void badClaudeOptions;
    void badOpenCodeOptions;
    void badCodexOptions;
  });

  it('T7: wrong value types rejected', () => {
    // @ts-expect-error — model must be string
    const badModel: ClaudeCodePresetLumpVariables = { model: 1 };
    // @ts-expect-error — bare must be boolean
    const badBare: ClaudeCodeAgentPermissions = { bare: 'yes' };
    // @ts-expect-error — auto must be boolean
    const badAuto: OpenCodeAgentPermissions = { auto: 'yes' };
    // @ts-expect-error — sandbox must be the closed union
    const badSandbox: CodexAgentPermissions = { sandbox: 'full' };
    // @ts-expect-error — permissions are typed per preset
    const badOptions: CodexPresetOptions = { permissions: { sandbox: 'full' } };
    void badOptions;
    void badModel;
    void badBare;
    void badAuto;
    void badSandbox;
  });

  it('T8: & Extra accepts customKey and preset fields; defineConfig compiles', () => {
    type ClaudeLump = ClaudeCodePresetLumpVariables & Extra;
    type OpenCodeLump = OpenCodePresetLumpVariables & Extra;
    type CodexLump = CodexPresetLumpVariables & Extra;

    const claudeLump: ClaudeLump = {
      model: 'auto',
      customKey: 'x',
      agentPermissions: { permissionMode: 'acceptEdits', bare: true },
    };
    const openCodeLump: OpenCodeLump = {
      model: 'provider/model',
      customKey: 'x',
      agentPermissions: { auto: false, agent: 'build' },
    };
    const codexLump: CodexLump = {
      model: 'auto',
      customKey: 'x',
      agentPermissions: { sandbox: 'read-only' },
    };
    void claudeLump;
    void openCodeLump;
    void codexLump;
    expectTypeOf(claudeLump.customKey).toEqualTypeOf<string>();

    const claudeCfg = defineConfig<ClaudeLump, ClaudeLump>({
      lumpVariables: { model: 'auto', customKey: 'x' },
      contexts: [],
      workflow: async () => ({ variables: { customKey: 'x' } }),
    });
    const openCodeCfg = defineConfig<OpenCodeLump, OpenCodeLump>({
      lumpVariables: { customKey: 'x' },
      contexts: [],
      workflow: async () => ({ variables: { customKey: 'x' } }),
    });
    const codexCfg = defineConfig<CodexLump, CodexLump>({
      lumpVariables: { model: 'auto', customKey: 'x' },
      contexts: [],
      workflow: async () => ({ variables: { customKey: 'x' } }),
    });
    void claudeCfg;
    void openCodeCfg;
    void codexCfg;
  });

  it('T9: no open index signature (exact toEqualTypeOf against closed aliases)', () => {
    type ClosedClaudeCodeLump = {
      model?: string;
      agentPermissions?: ClaudeCodeAgentPermissions;
    } & PresetExtraArgsVariables;
    type ClosedOpenCodeLump = {
      model?: string;
      agentPermissions?: OpenCodeAgentPermissions;
    } & PresetExtraArgsVariables;
    type ClosedCodexLump = {
      model?: string;
      agentPermissions?: CodexAgentPermissions;
    } & PresetExtraArgsVariables;
    expectTypeOf<ClaudeCodePresetLumpVariables>().toEqualTypeOf<ClosedClaudeCodeLump>();
    expectTypeOf<OpenCodePresetLumpVariables>().toEqualTypeOf<ClosedOpenCodeLump>();
    expectTypeOf<CodexPresetLumpVariables>().toEqualTypeOf<ClosedCodexLump>();
  });
});

describe('extraArgs on shipped preset variables', () => {
  it('accepts a string list on lump variables', () => {
    const cursorLump: CursorPresetLumpVariables = { extraArgs: ['--x'] };
    const copilotLump: CopilotPresetLumpVariables = { extraArgs: ['--x'] };
    const claudeLump: ClaudeCodePresetLumpVariables = { extraArgs: ['--x'] };
    const openCodeLump: OpenCodePresetLumpVariables = { extraArgs: ['--x'] };
    const codexLump: CodexPresetLumpVariables = { extraArgs: ['--x'] };
    void cursorLump;
    void copilotLump;
    void claudeLump;
    void openCodeLump;
    void codexLump;
  });

  it('rejects a string extraArgs', () => {
    // @ts-expect-error — extraArgs must be an array of strings
    const badCursorLump: CursorPresetLumpVariables = { extraArgs: '--x' };
    // @ts-expect-error — extraArgs must be an array of strings
    const badCopilotLump: CopilotPresetLumpVariables = { extraArgs: '--x' };
    // @ts-expect-error — extraArgs must be an array of strings
    const badClaudeLump: ClaudeCodePresetLumpVariables = { extraArgs: '--x' };
    // @ts-expect-error — extraArgs must be an array of strings
    const badOpenCodeLump: OpenCodePresetLumpVariables = { extraArgs: '--x' };
    // @ts-expect-error — extraArgs must be an array of strings
    const badCodexLump: CodexPresetLumpVariables = { extraArgs: '--x' };
    void badCursorLump;
    void badCopilotLump;
    void badClaudeLump;
    void badOpenCodeLump;
    void badCodexLump;
  });
});

describe('preset options are JSON (AgentCommandModule<Options extends JsonObject>)', () => {
  it('every *PresetOptions and *PresetLumpVariables is a JsonObject', () => {
    expectTypeOf<ClaudeCodePresetOptions>().toMatchTypeOf<JsonObject>();
    expectTypeOf<CodexPresetOptions>().toMatchTypeOf<JsonObject>();
    expectTypeOf<CopilotPresetOptions>().toMatchTypeOf<JsonObject>();
    expectTypeOf<CursorPresetOptions>().toMatchTypeOf<JsonObject>();
    expectTypeOf<GrokPresetOptions>().toMatchTypeOf<JsonObject>();
    expectTypeOf<OpenCodePresetOptions>().toMatchTypeOf<JsonObject>();
    expectTypeOf<ClaudeCodePresetLumpVariables>().toMatchTypeOf<JsonObject>();
    expectTypeOf<CodexPresetLumpVariables>().toMatchTypeOf<JsonObject>();
    expectTypeOf<CopilotPresetLumpVariables>().toMatchTypeOf<JsonObject>();
    expectTypeOf<CursorPresetLumpVariables>().toMatchTypeOf<JsonObject>();
    expectTypeOf<OpenCodePresetLumpVariables>().toMatchTypeOf<JsonObject>();
  });
});
