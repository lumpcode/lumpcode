import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

import type { Plugin } from 'esbuild';

import { failure, Failure, pathExists, success, Success } from '@lumpcode/core';

import { appendMissingGitignoreLines } from '../appendMissingGitignoreLines';
import { CLI_VERSION } from '../cliVersion';
import { readJsonFile } from '../readJsonFile';
import {
    AUTHORING_SPECIFIER_FILTER,
    authoringPackageNameOf,
    lumpcodeLibraryDir,
    resolveAuthoringPackage,
    type AuthoringPackageSource,
} from '../resolveAuthoringPackage';
import { writeJsonFile } from '../writeJsonFile';

const CACHE_GITIGNORE_LINE = '.lumpcode/.cache/';

export function isTypeScriptModulePath(filePath: string): boolean {
    return filePath.endsWith('.ts');
}

/** `.js` / `.mjs` only. `.cjs` ends with `.js` and stays on Node's native loader. */
function isJavaScriptModulePath(filePath: string): boolean {
    if (filePath.endsWith('.mjs')) return true;
    if (filePath.endsWith('.cjs')) return false;
    return filePath.endsWith('.js');
}

async function findLumpcodeRoot(sourceAbsolutePath: string): Promise<string | null> {
    let normalized = path.resolve(sourceAbsolutePath);
    try {
        normalized = await fs.realpath(normalized);
    } catch {
        // keep resolved path when source is being created
    }

    let current = path.dirname(normalized);
    const root = path.parse(normalized).root;
    while (current !== root) {
        if (path.basename(current) === '.lumpcode') {
            return current;
        }
        current = path.dirname(current);
    }
    return null;
}

/** Roots whose cache folder was already made ignored by this process (one git check each). */
const cacheIgnoredRoots = new Set<string>();

async function resolveCacheRoot(sourceAbsolutePath: string): Promise<string> {
    const lumpcodeRoot = await findLumpcodeRoot(sourceAbsolutePath);
    if (lumpcodeRoot) {
        const projectRoot = path.dirname(lumpcodeRoot);
        if (!cacheIgnoredRoots.has(projectRoot)) {
            cacheIgnoredRoots.add(projectRoot);
            await appendMissingGitignoreLines({ projectRoot, lines: [CACHE_GITIGNORE_LINE] });
        }
        return path.join(lumpcodeRoot, '.cache', 'transpile');
    }
    return path.join(os.tmpdir(), 'lumpcode-transpile');
}

function hashSourcePath(sourceAbsolutePath: string): string {
    return crypto.createHash('sha256').update(sourceAbsolutePath).digest('hex');
}

type CachePaths = {
    cacheDir: string;
    metaPath: string;
};

/**
 * `<mtime>/<key>/out.mjs`: the key covers the CLI version, `LUMPCODE_LIBRARY_DIR` and each authoring import's
 * copy, so a rebuild for another copy gets a fresh URL (Node caches imported modules by URL).
 */
function outPathForKey(input: { cacheDir: string; keyMs: number; buildKey: BuildKey }): string {
    const keyHash = crypto.createHash('sha256').update(JSON.stringify(input.buildKey)).digest('hex').slice(0, 16);
    return path.join(input.cacheDir, String(Math.trunc(input.keyMs)), keyHash, 'out.mjs');
}

function cacheKeyMs(sourceMtimeMs: number, dependencyMtimes: Record<string, number> | undefined): number {
    if (!dependencyMtimes || Object.keys(dependencyMtimes).length === 0) {
        return sourceMtimeMs;
    }

    const maxDependencyMtimeMs = Math.max(...Object.values(dependencyMtimes));
    return Math.max(sourceMtimeMs, maxDependencyMtimeMs);
}

function cachePathsForSource(cacheRoot: string, sourceAbsolutePath: string): CachePaths {
    const cacheDir = path.join(cacheRoot, hashSourcePath(sourceAbsolutePath));
    return {
        cacheDir,
        metaPath: path.join(cacheDir, 'meta.json'),
    };
}

/** One authoring import seen while bundling, and the copy `resolveAuthoringPackage` chose for it. */
type AuthoringImportRecord = AuthoringPackageSource & {
    specifier: string;
    importerPath: string;
};

type BuildKey = {
    cliVersion: string;
    libraryDir: string | null;
    authoringImports: AuthoringImportRecord[];
};

type CacheMeta = BuildKey & {
    sourcePath: string;
    sourceMtimeMs: number;
    outPath: string;
    /** Absolute paths and mtimes of bundled relative `.ts` dependencies, including ones reached through relative `.js` / `.mjs` files (entry excluded). */
    dependencyMtimes?: Record<string, number>;
};

/** Authoring packages used by each transpiled module in this process (last transpile wins). Read by `lump-plan`, `run` and the worker processes. */
const authoringPackagesBySource = new Map<string, AuthoringPackageSource[]>();

/** The authoring package copies the last transpile of `sourcePath` used, or `undefined` when it was not transpiled in this process. */
export function authoringPackagesUsedBy(sourcePath: string): AuthoringPackageSource[] | undefined {
    return authoringPackagesBySource.get(path.resolve(sourcePath));
}

function uniqueAuthoringSources(records: AuthoringImportRecord[]): AuthoringPackageSource[] {
    const byKey = new Map<string, AuthoringPackageSource>();
    for (const { name, source, version, resolvedPath } of records) {
        const key = `${name}\u0000${source}\u0000${version}`;
        if (!byKey.has(key)) byKey.set(key, { name, source, version, resolvedPath });
    }
    return [...byKey.values()];
}

function currentLibraryDir(): string | null {
    return lumpcodeLibraryDir() ?? null;
}

/** Every recorded authoring import still resolves to the same copy. */
function areAuthoringImportsUnchanged(records: AuthoringImportRecord[]): boolean {
    for (const record of records) {
        const resolved = resolveAuthoringPackage({ specifier: record.specifier, importerPath: record.importerPath });
        if (
            !resolved.success
            || resolved.data.source !== record.source
            || resolved.data.resolvedPath !== record.resolvedPath
            || resolved.data.version !== record.version
        ) {
            return false;
        }
    }
    return true;
}

async function readStoredMeta(metaPath: string): Promise<CacheMeta | null> {
    const result = await readJsonFile<CacheMeta>({ filePath: metaPath, ifMissing: 'undefined' });
    if (!result.success || result.data === undefined) {
        return null;
    }
    return result.data;
}

function extractRelativeImportSpecifiers(sourceContent: string): string[] {
    const specifiers: string[] = [];
    const patterns = [
        /\b(?:import|export)\s+(?:type\s+)?(?:[\w*{}\s,\n/$]*\sfrom\s+)?['"](\.[^'"]+)['"]/g,
        /\bimport\s+['"](\.[^'"]+)['"]/g,
    ];

    for (const pattern of patterns) {
        for (const match of sourceContent.matchAll(pattern)) {
            const specifier = match[1];
            if (specifier) specifiers.push(specifier);
        }
    }

    return specifiers;
}

async function resolveRelativeModule(fromFile: string, specifier: string): Promise<string | null> {
    const base = path.resolve(path.dirname(fromFile), specifier);
    const candidates = [base, `${base}.ts`, path.join(base, 'index.ts')];

    for (const candidate of candidates) {
        try {
            const stat = await fs.stat(candidate);
            if (stat.isFile()) {
                return path.resolve(candidate);
            }
        } catch {
            // try next candidate
        }
    }

    return null;
}

function isWalkableRelativeModulePath(filePath: string): boolean {
    return isTypeScriptModulePath(filePath) || isJavaScriptModulePath(filePath);
}

/** Relative `.ts` files reachable from the entry, walking through relative `.js` / `.mjs` modules. */
async function collectBundledDependencyPaths(entryAbsolutePath: string): Promise<string[]> {
    const visited = new Set<string>([entryAbsolutePath]);
    const dependencyPaths: string[] = [];
    const queue = [entryAbsolutePath];

    while (queue.length > 0) {
        const current = queue.pop();
        if (!current) continue;

        let sourceContent: string;
        try {
            sourceContent = await fs.readFile(current, 'utf-8');
        } catch {
            continue;
        }

        for (const specifier of extractRelativeImportSpecifiers(sourceContent)) {
            const resolved = await resolveRelativeModule(current, specifier);
            if (!resolved || !isWalkableRelativeModulePath(resolved) || visited.has(resolved)) continue;
            visited.add(resolved);
            if (isTypeScriptModulePath(resolved)) {
                dependencyPaths.push(resolved);
            }
            queue.push(resolved);
        }
    }

    return dependencyPaths.sort();
}

export async function needsTypeScriptTranspile(absolutePath: string): Promise<boolean> {
    const resolved = path.resolve(absolutePath);
    if (isTypeScriptModulePath(resolved)) return true;
    if (!isJavaScriptModulePath(resolved)) return false;
    const dependencyPaths = await collectBundledDependencyPaths(resolved);
    return dependencyPaths.length > 0;
}

async function dependencyMtimesForBundledEntry(
    entryAbsolutePath: string,
    sourceContent: string,
): Promise<Record<string, number> | undefined> {
    if (!shouldBundleEntry(entryAbsolutePath, sourceContent)) return undefined;

    const dependencyPaths = await collectBundledDependencyPaths(entryAbsolutePath);
    const dependencyMtimes: Record<string, number> = {};

    for (const dependencyPath of dependencyPaths) {
        const stat = await fs.stat(dependencyPath);
        dependencyMtimes[dependencyPath] = stat.mtimeMs;
    }

    return dependencyMtimes;
}

async function areStoredDependencyMtimesValid(
    entryAbsolutePath: string,
    sourceContent: string,
    storedDependencyMtimes: Record<string, number> | undefined,
): Promise<boolean> {
    if (!shouldBundleEntry(entryAbsolutePath, sourceContent)) return true;
    if (!storedDependencyMtimes) return false;

    const currentDependencyPaths = await collectBundledDependencyPaths(entryAbsolutePath);
    const storedPaths = Object.keys(storedDependencyMtimes).sort();
    if (
        currentDependencyPaths.length !== storedPaths.length
        || !currentDependencyPaths.every((dependencyPath, index) => dependencyPath === storedPaths[index])
    ) {
        return false;
    }

    for (const dependencyPath of currentDependencyPaths) {
        try {
            const stat = await fs.stat(dependencyPath);
            if (stat.mtimeMs !== storedDependencyMtimes[dependencyPath]) {
                return false;
            }
        } catch {
            return false;
        }
    }

    return true;
}

async function isCacheValid(
    sourceAbsolutePath: string,
    sourceMtimeMs: number,
    sourceContent: string,
    paths: CachePaths,
): Promise<CacheMeta | null> {
    const stored = await readStoredMeta(paths.metaPath);
    if (!stored || stored.sourcePath !== sourceAbsolutePath || stored.sourceMtimeMs !== sourceMtimeMs) {
        return null;
    }
    if (stored.cliVersion !== CLI_VERSION || (stored.libraryDir ?? null) !== currentLibraryDir()) {
        return null;
    }
    if (!Array.isArray(stored.authoringImports) || !areAuthoringImportsUnchanged(stored.authoringImports)) {
        return null;
    }
    if (!(await areStoredDependencyMtimesValid(sourceAbsolutePath, sourceContent, stored.dependencyMtimes))) {
        return null;
    }
    if (!(await pathExists(stored.outPath))) {
        return null;
    }
    return stored;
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

function shouldBundleSource(sourceContent: string): boolean {
    return /from\s+['"]\.{1,2}\//.test(sourceContent);
}

/** `.js` / `.mjs` entries are always bundled. `.ts` entries bundle only when they import a relative module. */
function shouldBundleEntry(absolutePath: string, sourceContent: string): boolean {
    if (isJavaScriptModulePath(absolutePath)) return true;
    return shouldBundleSource(sourceContent);
}

/** Keep npm deps external; relative lump-local modules are bundled. Output is unchanged for entries with no relative import. */
const ESBUILD_PACKAGES_EXTERNAL = 'external' as const;

function patchImportMetaUrl(source: string, sourceAbsolutePath: string): string {
    if (!source.includes('import.meta.url')) return source;

    return [
        `import { pathToFileURL as __lumpPathToFileURL } from 'node:url';`,
        `const __lumpImportMetaUrl = __lumpPathToFileURL(${JSON.stringify(sourceAbsolutePath)}).href;`,
        source.split('import.meta.url').join('__lumpImportMetaUrl'),
    ].join('\n');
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
        plugins: [authoringPackagesPlugin(authoringImports)],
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
        await fs.writeFile(outPath, patchImportMetaUrl(code, absolutePath), 'utf-8');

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
