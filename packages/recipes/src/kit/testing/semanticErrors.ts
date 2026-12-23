import * as path from 'node:path';

import ts from 'typescript';

const RECIPES_ROOT = path.join(__dirname, '..', '..', '..');

/** Type-checks one in-memory module in `src/kit/` (`@lumpcode/*` and `lumpcode` mapped to their sources); returns its errors. */
export function semanticErrors(source: string, probeName = '__probe__.ts'): string[] {
  const fileName = path.join(RECIPES_ROOT, 'src', 'kit', probeName);
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2020,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    skipLibCheck: true,
    noEmit: true,
    baseUrl: RECIPES_ROOT,
    paths: {
      '@lumpcode/cli-utils': ['../apps/cli/cli-utils/src/index.ts'],
      '@lumpcode/cli-types': ['../apps/cli/cli-types/src/index.ts'],
      '@lumpcode/core': ['../core/src/index.ts'],
      '@lumpcode/recipes': ['./src/index.ts'],
      'lumpcode': ['../apps/cli-meta/src/index.ts'],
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
