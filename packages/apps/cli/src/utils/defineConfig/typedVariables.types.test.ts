/**
 * Type-level defineConfig cases (CLI-local helper). Identity runtime tests stay in unit.test.ts.
 */
import * as path from 'node:path';

import ts from 'typescript';
import { describe, expect, expectTypeOf, it } from 'vitest';

import type { LumpJsConfig } from '../../types';
import { defineConfig } from './main';

/** Type-checks one in-memory module next to this file and returns its error messages. */
function semanticErrors(source: string): string[] {
  const fileName = path.join(__dirname, '__probe__.ts');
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

type V = { model?: string; myHookFlag: boolean };
type RV = { model?: string; newChat?: boolean; stepOnly: number };

describe('defineConfig types (CLI)', () => {
  it('defineConfig<V, RV> returns LumpJsConfig<V, RV> without erasing bags', () => {
    const cfg = defineConfig<V, RV>({
      baseBranch: 'main',
      contexts: [],
      lumpVariables: { myHookFlag: true, model: 'auto' },
      workflow: async ({ lumpVariables }) => {
        expectTypeOf(lumpVariables).toEqualTypeOf<V>();
        return { variables: { stepOnly: 1, newChat: true, model: 'auto' } };
      },
    });
    expectTypeOf(cfg).toEqualTypeOf<LumpJsConfig<V, RV>>();
    expectTypeOf(cfg.lumpVariables).toEqualTypeOf<V | undefined>();

    // @ts-expect-error — workflow is required
    defineConfig<V, RV>({ lumpVariables: { myHookFlag: true } });
  });

  it('defineConfig without type args infers lumpVariables', () => {
    const untyped = defineConfig({
      baseBranch: 'main',
      contexts: [],
      lumpVariables: { anything: 1 },
      workflow: async () => ({ variables: { alsoAnything: true } }),
    });
    // lumpVariables is inferred since contexts (no NoInfer): V is the literal's type, not LumpVariables.
    expectTypeOf(untyped).toExtend<LumpJsConfig<{ anything: number }>>();
  });

  // Compiled at run time: contexts and the inference only exist after the impl. contexts: unskip in the impl stage.
  it('infers lumpVariables and context variables like the cli-types defineConfig', () => {
    expect(semanticErrors(`import { defineConfig } from './main';
import { matchFiles } from '../matchFiles';
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
export const fromList = defineConfig({
  lumpVariables: { testCommand: 'npm test', retries: 2 },
  contexts: [{ name: 'a', variables: { FILE: 'src/a.ts', meta: { size: 3 } } }],
  workflow: async ({ context, lumpVariables }) => {
    const file: Equal<typeof context.variables.FILE, string> = true;
    const size: Equal<typeof context.variables.meta.size, number> = true;
    const bag: Equal<typeof lumpVariables, { testCommand: string; retries: number }> = true;
    // @ts-expect-error a key absent from the variables
    void context.variables.OTHER;
    void file; void size; void bag;
  },
});
export const fromMatch = defineConfig({
  contexts: matchFiles((file) => ({ name: 'x', variables: { FILE: file.path } })),
  workflow: async ({ context }) => {
    const file: Equal<typeof context.variables.FILE, string> = true;
    void file;
  },
});
`)).toEqual([]);
  }, 60_000);
});
