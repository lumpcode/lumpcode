/**
 * define* helpers from @lumpcode/cli-utils (canonical consumer home) — D1–D10.
 * D4 / D6 (defineCommand / defineCommandModule) are in defineCommandOptions.types.test.ts.
 */
import * as path from 'node:path';
import ts from 'typescript';
import { describe, expect, it, expectTypeOf } from 'vitest';
import type {
  BranchFn,
  GitAddCommitFn,
  GitCommitMessageFn,
  GitPushFn,
} from '@lumpcode/core';
import {
  defineBranchFn,
  defineConfig,
  defineContextMatchFn,
  defineContextOptionsFn,
  defineGetContextListFn,
  defineGitAddCommitFn,
  defineGitCommitMessageFn,
  defineGitPushFn,
  type ContextMatchFn,
  type GetContextListFn,
  type LumpJsConfig,
} from '@lumpcode/cli-utils';

/** Type-checks one in-memory module in this folder (`@lumpcode/*` mapped to sources) and returns its error messages. */
function semanticErrors(source: string): string[] {
  const fileName = path.join(__dirname, '__probe__.ts');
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

const probeHeader = `import { defineConfig, fromPathTemplate, matchFiles } from '@lumpcode/cli-utils';
import type { JsonObject, LumpJsConfig, LumpVariables } from '@lumpcode/cli-utils';
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
`;

type V = { model?: string; myHookFlag: boolean };
type RV = { model?: string; newChat?: boolean; stepOnly: number };

describe('define* helpers @lumpcode/cli-utils (D1–D10)', () => {
  it('D1: defineConfig<V, RV> returns LumpJsConfig<V, RV>; excess keys error', () => {
    const cfg = defineConfig<V, RV>({
      baseBranch: 'main',
      lumpVariables: { myHookFlag: true, model: 'auto' },
      workflow: async ({ lumpVariables }) => {
        expectTypeOf(lumpVariables).toEqualTypeOf<V>();
        return { variables: { stepOnly: 1, newChat: true, model: 'auto' } };
      },
    });
    expectTypeOf(cfg).toEqualTypeOf<LumpJsConfig<V, RV>>();
    expectTypeOf(cfg.lumpVariables).toEqualTypeOf<V | undefined>();

    defineConfig<V, RV>({
      // @ts-expect-error — closed V
      lumpVariables: { myHookFlag: true, notALumpKey: 1 },
      workflow: async () => {},
    });
  });

  it('D7: lump-only define* refine V without forcing RV', () => {
    const branch = defineBranchFn<V>((params) => {
      expectTypeOf(params.lumpVariables).toEqualTypeOf<V>();
      return 'b';
    });
    const getList = defineGetContextListFn<V>((params) => {
      expectTypeOf(params.lumpVariables).toEqualTypeOf<V>();
      expectTypeOf(params.discoveryBranch).toEqualTypeOf<string>();
      return [];
    });
    const commitMsg = defineGitCommitMessageFn<V>((params) => {
      expectTypeOf(params.lumpVariables).toEqualTypeOf<V>();
      return 'm';
    });
    const match = defineContextMatchFn<V>((params) => {
      expectTypeOf(params.lumpVariables).toEqualTypeOf<V>();
      expectTypeOf(params.discoveryBranch).toEqualTypeOf<string>();
      return { contextName: 'c', filePathVariableName: 'F' };
    });
    expectTypeOf(branch).toEqualTypeOf<BranchFn<V>>();
    expectTypeOf(getList).toEqualTypeOf<GetContextListFn<V>>();
    expectTypeOf(commitMsg).toEqualTypeOf<GitCommitMessageFn<V>>();
    expectTypeOf(match).toEqualTypeOf<ContextMatchFn<V>>();
  });

  it('D8: git / contextOptions helpers stay unparameterized', () => {
    const addCommit = defineGitAddCommitFn((input) =>
      ({ success: true as const, data: `git add . && git commit -m ${input.commitMessage}` }),
    );
    const push = defineGitPushFn(() => ({ success: true as const, data: 'git push' }));
    const opts = defineContextOptionsFn(() => undefined);
    expectTypeOf(addCommit).toEqualTypeOf<GitAddCommitFn>();
    expectTypeOf(push).toEqualTypeOf<GitPushFn>();
    void opts;
    // @ts-expect-error — no new type params on defineGitAddCommitFn
    defineGitAddCommitFn<V>(() => ({ success: true as const, data: 'git add' }));
  });

  it('D9: defineConfig without type args infers lumpVariables', () => {
    const cfg = defineConfig({
      baseBranch: 'main',
      lumpVariables: { anything: 1 },
      workflow: async () => ({ variables: { alsoAnything: true } }),
    });
    // lumpVariables is inferred since contexts (no NoInfer): V is the literal's type, not LumpVariables.
    expectTypeOf(cfg).toExtend<LumpJsConfig<{ anything: number }>>();
  });

  it('D10: erasure guard — return is LumpJsConfig<V, RV> not bare LumpJsConfig', () => {
    const cfg = defineConfig<V, RV>({
      lumpVariables: { myHookFlag: true },
      workflow: async () => ({ variables: { stepOnly: 1 } }),
    });
    expectTypeOf(cfg).toEqualTypeOf<LumpJsConfig<V, RV>>();
    expectTypeOf(cfg).not.toEqualTypeOf<LumpJsConfig>();
  });
});

describe('dynamic-discovery-branch author discoveryBranch types (G1t/G2t)', () => {
  it('G1t/G2t: author GetContextListFn / ContextMatchFn require discoveryBranch', () => {
    const getList = defineGetContextListFn<V>((params) => {
      expectTypeOf(params.discoveryBranch).toEqualTypeOf<string>();
      return [];
    });
    const match = defineContextMatchFn<V>((params) => {
      expectTypeOf(params.discoveryBranch).toEqualTypeOf<string>();
      return { contextName: 'c', filePathVariableName: 'F' };
    });
    expectTypeOf(getList).toEqualTypeOf<GetContextListFn<V>>();
    expectTypeOf(match).toEqualTypeOf<ContextMatchFn<V>>();
  });
});

// Compiled at run time: contexts, matchFiles, fromPathTemplate and the inference only exist after the impl.
// contexts: unskip in the impl stage.
describe('defineConfig infers context variables and lumpVariables (contexts)', () => {
  it('types context.variables in workflow from a list, matchFiles, fromPathTemplate, or an inline function first', () => {
    expect(semanticErrors(`${probeHeader}
export const fromList = defineConfig({
  contexts: [{ name: 'a', variables: { FILE: 'src/a.ts', size: 3 } }],
  workflow: async ({ context }) => {
    const file: Equal<typeof context.variables.FILE, string> = true;
    const size: Equal<typeof context.variables.size, number> = true;
    // @ts-expect-error a key absent from the variables
    void context.variables.OTHER;
    void file; void size;
  },
});
export const fromMatch = defineConfig({
  contexts: matchFiles((file) => (file.path.endsWith('.ts') ? { name: 'x', variables: { FILE: file.path } } : undefined)),
  workflow: async ({ context }) => {
    const file: Equal<typeof context.variables.FILE, string> = true;
    // @ts-expect-error a key absent from the variables
    void context.variables.OTHER;
    void file;
  },
});
export const fromTemplate = defineConfig({
  contexts: fromPathTemplate({ FILE: 'src/{NAME}.ts', TEST: 'test/{NAME}.ts' }, { options: () => ({ priority: 1 }) }),
  workflow: async ({ context }) => {
    const variables: Equal<typeof context.variables, Record<'FILE' | 'TEST', string>> = true;
    // @ts-expect-error a key absent from the template
    void context.variables.OTHER;
    void variables;
  },
});
export const inlineFirst = defineConfig({
  contexts: async ({ files }) => (await files()).map((file) => ({ name: 'n', variables: { FILE: file.path, nested: { depth: 1 } } })),
  workflow: async ({ context }) => {
    const file: Equal<typeof context.variables.FILE, string> = true;
    const depth: Equal<typeof context.variables.nested.depth, number> = true;
    void file; void depth;
  },
});
`)).toEqual([]);
  }, 60_000);

  it('an inline contexts function after workflow compiles and gives JsonObject (the accepted limit)', () => {
    expect(semanticErrors(`${probeHeader}
export const inlineAfter = defineConfig({
  workflow: async ({ context }) => {
    const variables: Equal<typeof context.variables, JsonObject> = true;
    void variables;
  },
  contexts: async ({ files }) => (await files()).map((file) => ({ name: 'n', variables: { FILE: file.path } })),
});
`)).toEqual([]);
  }, 60_000);

  it('types lumpVariables in workflow and contexts without generics; none gives LumpVariables', () => {
    expect(semanticErrors(`${probeHeader}
type Inferred = { testCommand: string; retries: number };
export const typed = defineConfig({
  lumpVariables: { testCommand: 'npm test', retries: 2 },
  contexts: ({ lumpVariables }) => {
    const inContexts: Equal<typeof lumpVariables, Inferred> = true;
    void inContexts;
    return [{ name: 'a', variables: { FILE: 'a.ts' } }];
  },
  workflow: async ({ lumpVariables }) => {
    const inWorkflow: Equal<typeof lumpVariables, Inferred> = true;
    void inWorkflow;
  },
});
export const untyped = defineConfig({
  contexts: [{ name: 'a', variables: {} }],
  workflow: async ({ lumpVariables }) => {
    const bag: Equal<typeof lumpVariables, LumpVariables> = true;
    void bag;
  },
});
`)).toEqual([]);
  }, 60_000);

  it('reuses a lump with one spread of lumpVariables; a new key widens, a wrong type errors', () => {
    expect(semanticErrors(`${probeHeader}
const base = defineConfig({
  lumpVariables: { testCommand: 'npm test', other: 'kept' },
  contexts: [{ name: 'a', variables: { FILE: 'a.ts' } }],
  workflow: async ({ lumpVariables, context }) => {
    const command: string = lumpVariables.testCommand;
    const file: string = context.variables.FILE;
    void command; void file;
  },
});
export const reuse = defineConfig({ ...base, lumpVariables: { ...base.lumpVariables, testCommand: 'npm run test:unit' } });
export const widened = defineConfig({ ...base, lumpVariables: { ...base.lumpVariables, extra: true } });
export const wrong = defineConfig({
  ...base,
  // @ts-expect-error testCommand is a string in base
  lumpVariables: { ...base.lumpVariables, testCommand: 1 },
});
`)).toEqual([]);
  }, 60_000);

  it('a template-shaped defineLump<V, RV, CV> wrapper keeps inference; explicit <V, RV, CV> still works', () => {
    expect(semanticErrors(`${probeHeader}
function defineLump<
  V extends LumpVariables = LumpVariables,
  RV extends JsonObject = JsonObject,
  CV extends JsonObject = JsonObject,
>(config: LumpJsConfig<V, RV, CV>): LumpJsConfig<V, RV, CV> {
  return defineConfig<V, RV, CV>({ baseBranch: 'main', ...config });
}
export const wrapped = defineLump({
  lumpVariables: { testCommand: 'npm test' },
  contexts: matchFiles((file) => ({ name: 'x', variables: { FILE: file.path } })),
  workflow: async ({ context, lumpVariables }) => {
    const file: Equal<typeof context.variables.FILE, string> = true;
    const command: Equal<typeof lumpVariables.testCommand, string> = true;
    void file; void command;
  },
});
type V = { myHookFlag: boolean };
type RV = { stepOnly: number };
type CV = { FILE: string };
export const explicit = defineConfig<V, RV, CV>({
  lumpVariables: { myHookFlag: true },
  contexts: [{ name: 'a', variables: { FILE: 'a.ts' } }],
  workflow: async ({ context }) => {
    const file: Equal<typeof context.variables, CV> = true;
    void file;
    return { variables: { stepOnly: 1 } };
  },
});
export const explicitWrong = defineConfig<V, RV, CV>({
  lumpVariables: { myHookFlag: true },
  // @ts-expect-error FILE is a string in CV
  contexts: [{ name: 'a', variables: { FILE: 1 } }],
  workflow: async () => {},
});
`)).toEqual([]);
  }, 60_000);
});
