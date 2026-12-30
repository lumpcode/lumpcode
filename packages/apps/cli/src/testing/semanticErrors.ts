import * as path from 'node:path';

import ts from 'typescript';

const CLI_ROOT = path.join(__dirname, '..', '..');

/** Type-checks one in-memory module in `src/types/` (`@lumpcode/*` and `lumpcode` mapped to their sources); returns its errors. */
export function semanticErrors(source: string): string[] {
  const fileName = path.join(CLI_ROOT, 'src', 'types', '__probe__.ts');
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
