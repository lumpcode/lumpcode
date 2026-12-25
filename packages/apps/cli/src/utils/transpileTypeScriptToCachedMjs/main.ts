import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

import type { Failure, Success } from '@lumpcode/core';
import { failure, success } from '@lumpcode/core';
import type { Plugin } from 'esbuild';

import { CLI_VERSION } from '../cliVersion';
import {
  AUTHORING_SPECIFIER_FILTER,
  authoringPackageNameOf,
  type AuthoringPackageSource,
  resolveAuthoringPackage,
} from '../resolveAuthoringPackage';
import { writeJsonFile } from '../writeJsonFile';
import {
  type AuthoringImportRecord,
  type BuildKey,
  cacheKeyMs,
  type CacheMeta,
  cachePathsForSource,
  currentLibraryDir,
  dependencyMtimesForBundledEntry,
  isCacheValid,
  outPathForKey,
  resolveCacheRoot,
  uniqueAuthoringSources,
} from './cache';

export { isTypeScriptModulePath, needsTypeScriptTranspile } from './cache';

/** Authoring packages used by each transpiled module in this process (last transpile wins). Read by `lump-plan`, `run` and the worker processes. */
const authoringPackagesBySource = new Map<string, AuthoringPackageSource[]>();

/** The authoring package copies the last transpile of `sourcePath` used, or `undefined` when it was not transpiled in this process. */
export function authoringPackagesUsedBy(sourcePath: string): AuthoringPackageSource[] | undefined {
  return authoringPackagesBySource.get(path.resolve(sourcePath));
}

function formatEsbuildError(sourceAbsolutePath: string, error: unknown): string {
  if (error && typeof error === 'object' && 'errors' in error) {
    const buildFailure = error as { errors?: Array<{ text?: string }> };
    const snippet = buildFailure.errors?.map((e) => e.text).filter(Boolean).join('; ');
    if (snippet) {
      return `Failed to transpile ${sourceAbsolutePath}: ${snippet}`;
    }
  }
  return `Failed to transpile ${sourceAbsolutePath}: ${String(error)}`;
}

/** Keep npm deps external; relative lump-local modules are bundled. Output is unchanged for entries with no relative import. */
const ESBUILD_PACKAGES_EXTERNAL = 'external' as const;

/**
 * The bundle runs from the cache folder: each bundled file's `import.meta.url` becomes its own
 * source file URL, so a shared helper resolves paths beside itself, not beside the entry.
 */
function importMetaUrlPlugin(): Plugin {
  return {
    name: 'lumpcode-import-meta-url',
    setup(build) {
      build.onLoad({ filter: /\.[cm]?[jt]s$/ }, async (args) => {
        const source = await fs.readFile(args.path, 'utf-8');
        if (!source.includes('import.meta.url')) return undefined;
        return {
          contents: source.split('import.meta.url').join(JSON.stringify(pathToFileURL(args.path).href)),
          loader: /\.[cm]?ts$/.test(args.path) ? 'ts' : 'js',
          resolveDir: path.dirname(args.path),
        };
      });
    },
  };
}

/**
 * Routes authoring imports through `resolveAuthoringPackage`: a project copy keeps its bare specifier, the copy
 * installed with `lumpcode` is imported by absolute file URL (still external), and no copy fails the build.
 */
function authoringPackagesPlugin(records: AuthoringImportRecord[]): Plugin {
  return {
    name: 'lumpcode-authoring-packages',
    setup(build) {
      build.onResolve({ filter: AUTHORING_SPECIFIER_FILTER }, (args) => {
        if (!authoringPackageNameOf(args.path)) return undefined;
        const importerPath = args.importer || path.join(args.resolveDir, '__lumpcode_entry__.ts');
        const resolved = resolveAuthoringPackage({ specifier: args.path, importerPath });
        if (!resolved.success) return { errors: [{ text: resolved.data }] };

        records.push({ ...resolved.data, specifier: args.path, importerPath });
        if (resolved.data.source === 'lumpcode') {
          return { path: pathToFileURL(resolved.data.resolvedPath).href, external: true };
        }
        return { path: args.path, external: true };
      });
    },
  };
}

async function runEsbuildTranspile(input: {
  absolutePath: string;
  cacheDir: string;
}): Promise<{ code: string; authoringImports: AuthoringImportRecord[] }> {
  const authoringImports: AuthoringImportRecord[] = [];
  const esbuild = await import('esbuild');
  const result = await esbuild.build({
    absWorkingDir: path.dirname(input.absolutePath),
    bundle: true,
    entryPoints: [input.absolutePath],
    format: 'esm',
    packages: ESBUILD_PACKAGES_EXTERNAL,
    platform: 'node',
    target: 'node22',
    write: false,
    outfile: path.join(input.cacheDir, 'out.mjs'),
    logLevel: 'silent',
    plugins: [authoringPackagesPlugin(authoringImports), importMetaUrlPlugin()],
  });
  const output = result.outputFiles?.find((file) => file.path.endsWith('.mjs')) ?? result.outputFiles?.[0];
  if (!output) throw new Error('esbuild produced no output');
  return { code: output.text, authoringImports };
}

export type TranspiledModule = {
  outPath: string;
  /** Authoring package copies the module (and every file it bundles) imports. */
  authoringPackages: AuthoringPackageSource[];
};

export async function transpileTypeScriptToCachedMjs(
  sourceAbsolutePath: string,
): Promise<Success<string> | Failure<string>> {
  const result = await transpileTypeScriptModule(sourceAbsolutePath);
  if (!result.success) return result;
  return success(result.data.outPath);
}

/** Transpiles (or reuses the cache for) a lump module and reports the authoring package copies it uses. */
export async function transpileTypeScriptModule(
  sourceAbsolutePath: string,
): Promise<Success<TranspiledModule> | Failure<string>> {
  const absolutePath = path.resolve(sourceAbsolutePath);

  let sourceStat;
  let sourceContent: string;
  try {
    sourceStat = await fs.stat(absolutePath);
    sourceContent = await fs.readFile(absolutePath, 'utf-8');
  } catch (error) {
    return failure(`Failed to transpile ${absolutePath}: ${String(error)}`);
  }

  const cacheRoot = await resolveCacheRoot(absolutePath);
  const paths = cachePathsForSource(cacheRoot, absolutePath);

  const cached = await isCacheValid(absolutePath, sourceStat.mtimeMs, sourceContent, paths);
  if (cached) {
    const authoringPackages = uniqueAuthoringSources(cached.authoringImports);
    authoringPackagesBySource.set(absolutePath, authoringPackages);
    return success({ outPath: cached.outPath, authoringPackages });
  }

  const dependencyMtimes = await dependencyMtimesForBundledEntry(absolutePath, sourceContent);

  try {
    await fs.mkdir(paths.cacheDir, { recursive: true });
    const { code, authoringImports } = await runEsbuildTranspile({ absolutePath, cacheDir: paths.cacheDir });
    const buildKey: BuildKey = {
      cliVersion: CLI_VERSION,
      libraryDir: currentLibraryDir(),
      authoringImports,
    };
    const outPath = outPathForKey({
      cacheDir: paths.cacheDir,
      keyMs: cacheKeyMs(sourceStat.mtimeMs, dependencyMtimes),
      buildKey,
    });
    await fs.mkdir(path.dirname(outPath), { recursive: true });
    await fs.writeFile(outPath, code, 'utf-8');

    const meta: CacheMeta = {
      sourcePath: absolutePath,
      sourceMtimeMs: sourceStat.mtimeMs,
      outPath,
      dependencyMtimes,
      ...buildKey,
    };
    const metaWrite = await writeJsonFile({ filePath: paths.metaPath, data: meta, pretty: true });
    if (!metaWrite.success) throw new Error(metaWrite.data);

    const authoringPackages = uniqueAuthoringSources(authoringImports);
    authoringPackagesBySource.set(absolutePath, authoringPackages);
    return success({ outPath, authoringPackages });
  } catch (error) {
    return failure(formatEsbuildError(absolutePath, error));
  }
}
