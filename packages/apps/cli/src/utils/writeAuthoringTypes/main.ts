import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { failure, nodeErrnoCode, pathExists, success, type Failure, type Success } from '@lumpcode/core';

import { appendMissingGitignoreLines } from '../appendMissingGitignoreLines';
import { CLI_VERSION } from '../cliVersion';
import { AUTHORING_PACKAGES, lumpcodeLibraryDir } from '../resolveAuthoringPackage';
import { writeJsonFile } from '../writeJsonFile';

/** The package lumps import from. */
const LUMPCODE_PACKAGE = 'lumpcode';

/** First line of the TypeScript stubs `setup` and `lump-create` write: a type-only import, erased at runtime. */
export const STUB_LUMP_CONFIG_TYPE_IMPORT = `import type { LumpJsConfig } from '${LUMPCODE_PACKAGE}';`;

/** Root `.gitignore` line for the generated editor types (never committed). */
export const AUTHORING_TYPES_GITIGNORE_LINE = '.lumpcode/.types/';

const TYPES_DIR_NAME = '.types';
const VERSION_FILE_NAME = '.version';
const DECLARATION_FILE = /\.d\.[cm]?ts$/;

function lumpcodeDirOf(projectRoot: string): string {
    return path.join(projectRoot, '.lumpcode');
}

/** Node's lookup of `<dir>/node_modules/<name>` from `fromDir` upwards. */
async function findInstalledPackageDir(name: string, fromDir: string): Promise<string | undefined> {
    let current = fromDir;
    while (true) {
        const candidate = path.join(current, 'node_modules', ...name.split('/'));
        if (await pathExists(path.join(candidate, 'package.json'))) return candidate;
        const parent = path.dirname(current);
        if (parent === current) return undefined;
        current = parent;
    }
}

/** Copies `package.json` and every declaration file (outside `node_modules`) from `sourceDir` to `targetDir`. */
async function copyPackageTypes(sourceDir: string, targetDir: string): Promise<void> {
    const realSource = await fs.realpath(sourceDir);
    await fs.mkdir(targetDir, { recursive: true });
    await fs.copyFile(path.join(realSource, 'package.json'), path.join(targetDir, 'package.json'));

    async function walk(relativeDir: string): Promise<void> {
        const entries = await fs.readdir(path.join(realSource, relativeDir), { withFileTypes: true });
        for (const entry of entries) {
            const relative = path.join(relativeDir, entry.name);
            if (entry.isDirectory()) {
                if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
                await walk(relative);
            } else if (entry.isFile() && DECLARATION_FILE.test(entry.name)) {
                await fs.mkdir(path.join(targetDir, relativeDir), { recursive: true });
                await fs.copyFile(path.join(realSource, relative), path.join(targetDir, relative));
            }
        }
    }
    await walk('');
}

async function readTypesVersion(typesDir: string): Promise<string | undefined> {
    try {
        return (await fs.readFile(path.join(typesDir, VERSION_FILE_NAME), 'utf-8')).trim();
    } catch (error: unknown) {
        if (nodeErrnoCode(error) === 'ENOENT') return undefined;
        throw error;
    }
}

/**
 * Owns `.lumpcode/.types/`: copies `package.json` and `.d.ts` files of `lumpcode` and the four scoped packages (nested under `lumpcode/node_modules/`) from
 * `LUMPCODE_LIBRARY_DIR`, keyed by `.lumpcode/.types/.version`, and the root `.gitignore` line.
 */
export async function writeAuthoringTypes(input: { projectRoot: string }): Promise<Success<void> | Failure<string>> {
    const libraryDir = lumpcodeLibraryDir();
    if (!libraryDir) return success(undefined);

    const typesDir = path.join(lumpcodeDirOf(input.projectRoot), TYPES_DIR_NAME);
    try {
        if ((await readTypesVersion(typesDir)) !== CLI_VERSION) {
            await fs.rm(typesDir, { recursive: true, force: true });
            const lumpcodeTypesDir = path.join(typesDir, 'lumpcode');
            await copyPackageTypes(libraryDir, lumpcodeTypesDir);
            for (const name of AUTHORING_PACKAGES) {
                if (name === 'lumpcode') continue;
                const installedDir = await findInstalledPackageDir(name, libraryDir);
                if (!installedDir) continue;
                await copyPackageTypes(installedDir, path.join(lumpcodeTypesDir, 'node_modules', ...name.split('/')));
            }
            await fs.writeFile(path.join(typesDir, VERSION_FILE_NAME), `${CLI_VERSION}\n`, 'utf-8');
        }
    } catch (error: unknown) {
        return failure(`Cannot write ${typesDir}: ${String(error)}`);
    }

    return appendMissingGitignoreLines({ projectRoot: input.projectRoot, lines: [AUTHORING_TYPES_GITIGNORE_LINE] });
}

/** `@types/node` installed in the project (or a folder above it), the way TypeScript looks it up. */
async function projectHasTypesNode(projectRoot: string): Promise<boolean> {
    return (await findInstalledPackageDir('@types/node', projectRoot)) !== undefined;
}

/** Writes `.lumpcode/tsconfig.json` only when it is missing. */
export async function ensureLumpcodeTsconfig(input: { projectRoot: string }): Promise<Success<void> | Failure<string>> {
    const tsconfigPath = path.join(lumpcodeDirOf(input.projectRoot), 'tsconfig.json');
    if (await pathExists(tsconfigPath)) return success(undefined);

    const typesNode = await projectHasTypesNode(input.projectRoot);
    const tsconfig = {
        compilerOptions: {
            target: 'ES2022',
            module: 'ESNext',
            moduleResolution: 'Bundler',
            strict: true,
            noEmit: true,
            skipLibCheck: true,
            resolveJsonModule: true,
            allowImportingTsExtensions: true,
            ...(typesNode ? { types: ['node'] } : {}),
            paths: {
                lumpcode: ['../node_modules/lumpcode', './.types/lumpcode'],
            },
        },
        include: ['**/*.ts'],
        exclude: ['worktrees', 'node_modules'],
    };
    const written = await writeJsonFile({
        filePath: tsconfigPath,
        data: tsconfig,
        pretty: true,
        trailingNewline: true,
        mkdir: true,
    });
    if (!written.success) return failure(`Cannot write ${tsconfigPath}: ${written.data}`);
    return success(undefined);
}
