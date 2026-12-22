/**
 * Closed preset contracts (P1–P12 copilot/grok; T1–T9 claude-code/opencode/codex): per-call options.
 * Since agent-config the lump sets them in agent.options (LumpAgentConfig.types.test.ts), not in lumpVariables.
 * Source files live under cli-utils/src/presets/ (barrel-exported from package root).
 */
import * as path from 'node:path';

import type {
  AntigravityAgentPermissions,
  AntigravityPresetOptions,
  ClaudeCodeAgentPermissions,
  ClaudeCodePresetOptions,
  CodexAgentPermissions,
  CodexPresetOptions,
  CopilotAgentPermissions,
  CopilotPresetOptions,
  DshAgentPermissions,
  DshPresetOptions,
  GrokAgentPermissions,
  GrokPresetOptions,
  OpenCodeAgentPermissions,
  OpenCodePresetOptions,
  OutputDetail,
} from '@lumpcode/cli-utils';
import type { JsonObject } from '@lumpcode/core';
import ts from 'typescript';
import { describe, expect, expectTypeOf, it } from 'vitest';

const validGrokPermissions = { sandbox: 'strict', allowedTools: ['Read'] } as const;

const validClaudeCodePermissions = {
  permissionMode: 'acceptEdits',
  allowedTools: ['Read'],
  disallowedTools: ['Bash(git commit *)'],
  bare: true,
  addDirs: ['/tmp'],
} as const;

describe('preset contracts from @lumpcode/cli-utils (P1–P12)', () => {
  it('P1: preset type names resolve from package root', () => {
    expectTypeOf<GrokAgentPermissions>().not.toBeNever();
    expectTypeOf<CopilotAgentPermissions>().not.toBeNever();
    expectTypeOf<GrokPresetOptions>().not.toBeNever();
    expectTypeOf<CopilotPresetOptions>().not.toBeNever();
  });

  it('P2: OutputDetail is loud | quiet', () => {
    expectTypeOf<OutputDetail>().toEqualTypeOf<'loud' | 'quiet'>();
  });

  it('P3: GrokAgentPermissions / CopilotAgentPermissions exact fields', () => {
    expectTypeOf<GrokAgentPermissions>().toEqualTypeOf<{
      sandbox?: string;
      allowedTools?: readonly string[];
      disallowedTools?: readonly string[];
    }>();
    expectTypeOf<CopilotAgentPermissions>().toEqualTypeOf<{
      writablePaths?: readonly string[];
      denyShell?: readonly string[];
    }>();
  });

  it('P5: options are the preset permissions and outputDetail', () => {
    expectTypeOf<GrokPresetOptions>().toEqualTypeOf<{
      permissions?: GrokAgentPermissions;
      outputDetail?: OutputDetail;
    }>();
    expectTypeOf<CopilotPresetOptions>().toEqualTypeOf<{
      permissions?: CopilotAgentPermissions;
      outputDetail?: OutputDetail;
    }>();
    const grokOk: GrokPresetOptions = {
      permissions: validGrokPermissions,
      outputDetail: 'quiet',
    };
    void grokOk;
  });

  it('P7: closed keys reject excess on options', () => {
    // Fresh literals — excess property checking does not apply to widened variables.
    // @ts-expect-error — closed GrokPresetOptions: model is no option
    const badGrokOptions: GrokPresetOptions = { model: 'auto' };
    // @ts-expect-error — closed CopilotPresetOptions
    const badCopilotOptions: CopilotPresetOptions = { unknownPresetOption: 1 };
    void badGrokOptions;
    void badCopilotOptions;
  });

  it('P8: wrong value types rejected', () => {
    // @ts-expect-error — outputDetail is loud | quiet
    const badDetail: GrokPresetOptions = { outputDetail: 'verbose' };
    // @ts-expect-error — permissions are the preset's own
    const badPermissions: CopilotPresetOptions = { permissions: { sandbox: 'strict' } };
    void badDetail;
    void badPermissions;
  });
});

describe('claude-code / opencode / codex preset contracts (T1–T9)', () => {
  it('T1: preset type names resolve from package root', () => {
    expectTypeOf<ClaudeCodeAgentPermissions>().not.toBeNever();
    expectTypeOf<ClaudeCodePresetOptions>().not.toBeNever();
    expectTypeOf<OpenCodeAgentPermissions>().not.toBeNever();
    expectTypeOf<OpenCodePresetOptions>().not.toBeNever();
    expectTypeOf<CodexAgentPermissions>().not.toBeNever();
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
      permissions: validClaudeCodePermissions,
      outputDetail: 'loud',
    };
    void claudeOk;
  });

  it('T6: closed keys reject excess on options', () => {
    // Fresh literals — excess property checking does not apply to widened variables.
    // @ts-expect-error — closed ClaudeCodePresetOptions
    const badClaudeOptions: ClaudeCodePresetOptions = { model: 'auto' };
    // @ts-expect-error — closed OpenCodePresetOptions
    const badOpenCodeOptions: OpenCodePresetOptions = { unknownPresetOption: 1 };
    // @ts-expect-error — closed CodexPresetOptions
    const badCodexOptions: CodexPresetOptions = { extraArgs: ['--x'] };
    void badClaudeOptions;
    void badOpenCodeOptions;
    void badCodexOptions;
  });

  it('T7: wrong value types rejected', () => {
    // @ts-expect-error — bare must be boolean
    const badBare: ClaudeCodeAgentPermissions = { bare: 'yes' };
    // @ts-expect-error — auto must be boolean
    const badAuto: OpenCodeAgentPermissions = { auto: 'yes' };
    // @ts-expect-error — sandbox must be the closed union
    const badSandbox: CodexAgentPermissions = { sandbox: 'full' };
    // @ts-expect-error — permissions are typed per preset
    const badOptions: CodexPresetOptions = { permissions: { sandbox: 'full' } };
    void badOptions;
    void badBare;
    void badAuto;
    void badSandbox;
  });
});

describe('preset options are JSON (AgentCommandModule<Options extends JsonObject>)', () => {
  it('every *PresetOptions is a JsonObject', () => {
    expectTypeOf<AntigravityPresetOptions>().toMatchTypeOf<JsonObject>();
    expectTypeOf<ClaudeCodePresetOptions>().toMatchTypeOf<JsonObject>();
    expectTypeOf<CodexPresetOptions>().toMatchTypeOf<JsonObject>();
    expectTypeOf<CopilotPresetOptions>().toMatchTypeOf<JsonObject>();
    expectTypeOf<DshPresetOptions>().toMatchTypeOf<JsonObject>();
    expectTypeOf<GrokPresetOptions>().toMatchTypeOf<JsonObject>();
    expectTypeOf<OpenCodePresetOptions>().toMatchTypeOf<JsonObject>();
  });
  it('antigravity preset options and permissions are closed', () => {
    expectTypeOf<AntigravityAgentPermissions>().toEqualTypeOf<{
      mode?: 'accept-edits' | 'auto' | 'plan';
      sandbox?: boolean;
      dangerouslySkipPermissions?: boolean;
      allow?: readonly string[];
      deny?: readonly string[];
      ask?: readonly string[];
      addDirs?: readonly string[];
      agent?: string;
      disableSlashCommands?: boolean;
    }>();
    expectTypeOf<AntigravityPresetOptions>().toEqualTypeOf<{
      permissions?: AntigravityAgentPermissions;
      outputDetail?: OutputDetail;
    }>();
    // @ts-expect-error — closed AntigravityPresetOptions
    const badAntigravityOptions: AntigravityPresetOptions = { model: 'gemini-4-neon-high' };
    // @ts-expect-error — mode is a closed union
    const badAntigravityMode: AntigravityAgentPermissions = { mode: 'yolo' };
    void badAntigravityOptions;
    void badAntigravityMode;
  });
  it('deepseek-harness preset options and permissions are closed', () => {
    expectTypeOf<DshAgentPermissions>().toEqualTypeOf<{
      permissionMode?: string;
      approvalPolicy?: 'ask' | 'never';
      addDirs?: readonly string[];
    }>();
    expectTypeOf<DshPresetOptions>().toEqualTypeOf<{
      permissions?: DshAgentPermissions;
      outputDetail?: OutputDetail;
    }>();
    const customMode: DshAgentPermissions = { permissionMode: 'my-preset', approvalPolicy: 'ask', addDirs: ['/repo/.git'] };
    // @ts-expect-error — closed DshPresetOptions (model comes from the dsh profile)
    const badDshOptions: DshPresetOptions = { model: 'deepseek-v4' };
    // @ts-expect-error — approvalPolicy is ask | never
    const badApprovalPolicy: DshAgentPermissions = { approvalPolicy: 'always' };
    // @ts-expect-error — closed DshAgentPermissions
    const badDshPermission: DshAgentPermissions = { sandbox: 'strict' };
    void customMode;
    void badDshOptions;
    void badApprovalPolicy;
    void badDshPermission;
  });
});

/** Type-checks one in-memory module in this folder (`@lumpcode/*` and `lumpcode` mapped to sources) and returns its error messages. */
function semanticErrors(source: string): string[] {
  const fileName = path.join(__dirname, '__preset_probe__.ts');
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2020,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    skipLibCheck: true,
    noEmit: true,
    baseUrl: path.join(__dirname, '..', '..'),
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

// Compiled at run time: PresetOptions.ts in cli-types lands with the impl.
describe('preset option types move to cli-types (agent-config)', () => {
  it('the lumpcode root, cli-utils and cli-types export the same preset option types and tag map', () => {
    const names = [
      'AntigravityAgentPermissions',
      'AntigravityPresetOptions',
      'ClaudeCodeAgentPermissions',
      'ClaudeCodePresetOptions',
      'CodexAgentPermissions',
      'CodexPresetOptions',
      'CopilotAgentPermissions',
      'CopilotPresetOptions',
      'DshAgentPermissions',
      'DshPresetOptions',
      'GrokAgentPermissions',
      'GrokPresetOptions',
      'OpenCodeAgentPermissions',
      'OpenCodePresetOptions',
      'PresetOptionsByTag',
    ];
    const source = [
      `import type * as Root from 'lumpcode';`,
      `import type * as Utils from '@lumpcode/cli-utils';`,
      `import type * as Types from '@lumpcode/cli-types';`,
      `type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;`,
      ...names.flatMap((name) => [
        `export const root_${name}: Equal<Root.${name}, Types.${name}> = true;`,
        `export const utils_${name}: Equal<Utils.${name}, Types.${name}> = true;`,
      ]),
      `export const antigravity: Equal<Types.PresetOptionsByTag['antigravity'], Types.AntigravityPresetOptions> = true;`,
      `export const claude: Equal<Types.PresetOptionsByTag['claude-code'], Types.ClaudeCodePresetOptions> = true;`,
      `export const grok: Equal<Types.PresetOptionsByTag['grok'], Types.GrokPresetOptions> = true;`,
      `export const deepseekHarness: Equal<Types.PresetOptionsByTag['deepseek-harness'], Types.DshPresetOptions> = true;`,
      `export const noCursor: Equal<'cursor' extends keyof Types.PresetOptionsByTag ? true : false, false> = true;`,
      '',
    ].join('\n');
    expect(semanticErrors(source)).toEqual([]);
  }, 60_000);
});
