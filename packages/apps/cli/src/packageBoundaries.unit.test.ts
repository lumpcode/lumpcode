import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

const cliPackageDir = path.resolve(__dirname, '..');
const cliSrcDir = path.join(cliPackageDir, 'src');
const cliTypesDtsPath = path.join(cliPackageDir, 'cli-types', 'dist', 'index.d.ts');

const FORBIDDEN_LIBRARY_PACKAGES = ['@lumpcode/cli-utils', '@lumpcode/recipes', '@lumpcode/cli-types'];

/** Runtime CLI sources: tests, test helpers and E2E files are excluded. */
async function listCliRuntimeSources(dir: string): Promise<string[]> {
    const out: string[] = [];
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            if (
                entry.name === 'testing'
                || entry.name === 'e2e'
                || entry.name === '__fixtures__'
                || entry.name === 'node_modules'
            ) {
                continue;
            }
            out.push(...(await listCliRuntimeSources(full)));
            continue;
        }
        if (!/\.(ts|js|mjs|cjs)$/.test(entry.name)) continue;
        if (/\.test\.(ts|mjs)$/.test(entry.name)) continue;
        out.push(full);
    }
    return out;
}

function importedSpecifiers(source: string): string[] {
    const patterns = [
        /\b(?:import|export)\s+(?:type\s+)?(?:[\w*{}\s,$]*\sfrom\s+)?['"]([^'"]+)['"]/g,
        /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g,
        /\brequire\(\s*['"]([^'"]+)['"]\s*\)/g,
    ];
    return patterns.flatMap((pattern) => [...source.matchAll(pattern)].map((match) => match[1]!));
}

describe('@lumpcode/cli package boundaries', () => {
    it('PB1 depends on no @lumpcode/* package other than @lumpcode/core', async () => {
        const pkg = JSON.parse(await fs.readFile(path.join(cliPackageDir, 'package.json'), 'utf-8')) as {
            dependencies?: Record<string, string>;
        };
        const internal = Object.keys(pkg.dependencies ?? {}).filter(
            (name) => name.startsWith('@lumpcode/') || name === 'lumpcode',
        );
        expect(internal).toEqual(['@lumpcode/core']);
    });

    it('PB2 no CLI source file imports cli-utils, recipes, cli-types or lumpcode', async () => {
        const offenders: string[] = [];
        for (const file of await listCliRuntimeSources(cliSrcDir)) {
            const source = await fs.readFile(file, 'utf-8');
            for (const specifier of importedSpecifiers(source)) {
                const isForbidden =
                    specifier === 'lumpcode' ||
                    specifier.startsWith('lumpcode/') ||
                    FORBIDDEN_LIBRARY_PACKAGES.some((name) => specifier === name || specifier.startsWith(`${name}/`));
                if (isForbidden) offenders.push(`${path.relative(cliPackageDir, file)}: ${specifier}`);
            }
        }
        expect(offenders).toEqual([]);
    });
});

describe('@lumpcode/cli-types published typings', () => {
    it('CT1 dist/index.d.ts does not import zod', async () => {
        // Built by the CLI `pretest` script (`npm run build -w=@lumpcode/cli-types`).
        const dts = await fs.readFile(cliTypesDtsPath, 'utf-8');
        expect(dts).not.toMatch(/from\s+['"]zod['"]/);
        expect(dts).not.toMatch(/import\(\s*['"]zod['"]\s*\)/);
        expect(dts).toContain('ResolvedProjectLocalConfig');
    });
});
